"""The NSE puller against made up files: no network and no real prices."""
import gzip
import http.client
import io
import json
import zipfile
from datetime import date, timedelta

import pyarrow.parquet as pq
import pytest

from engine import nse_history as nh
from engine.lake import Lake

NEW_HEAD = ("TradDt,BizDt,Sgmt,Src,FinInstrmTp,TckrSymb,XpryDt,StrkPric,OptnTp,OpnPric,HghPric,LwPric,ClsPric,"
            "UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,NewBrdLotQty")
OLD_HEAD = ("INSTRUMENT,SYMBOL,EXPIRY_DT,STRIKE_PR,OPTION_TYP,OPEN,HIGH,LOW,CLOSE,SETTLE_PR,CONTRACTS,VAL_INLAKH,"
            "OPEN_INT,CHG_IN_OI,TIMESTAMP,")


def zipped(text: str) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("fo.csv", text)
    return buf.getvalue()


def fo_file(day: date) -> bytes:
    if day >= nh.UDIFF_FROM:
        d = day.isoformat()
        return zipped("\n".join([
            NEW_HEAD,
            f"{d},{d},FO,NSE,IDF,NIFTY,2027-01-28,,,10,12,9,11,100,11,500,5,20,65",
            f"{d},{d},FO,NSE,IDO,NIFTY,2027-01-28,24000,CE,1,2,1,2,100,2,700,-7,30,65",
            f"{d},{d},FO,NSE,STO,SECRETSTOCK,2027-01-28,10,CE,1,2,1,2,9,2,7,1,3,100"]))
    d = day.strftime("%d-%b-%Y").upper()
    return zipped("\n".join([
        OLD_HEAD,
        f"FUTIDX,NIFTY,31-JUL-2024,0,XX,10,12,9,11,11,20,1,500,5,{d},",
        f"OPTIDX,BANKNIFTY,31-JUL-2024,50000,PE,1,2,1,2,2,30,1,700,-7,{d},",
        f"OPTSTK,SECRETSTOCK,31-JUL-2024,10,CE,1,2,1,2,2,3,1,7,1,{d},"]))


def participant_file(day: date, report: str) -> bytes:
    rows = "\n".join(f"{who},1,2,3,4,5,6,7,8,9,10,11,12,13,14" for who in ("Client", "DII", "FII", "Pro", "TOTAL"))
    return (f'"Participant wise {report} as on {day:%b %d, %Y}",,,\n'
            "Client Type,Future Index Long,Future Index Short,Future Stock Long,Future Stock Short\t,"
            "Option Index Call Long,Option Index Put Long,Option Index Call Short,Option Index Put Short,"
            "Option Stock Call Long,Option Stock Put Long,Option Stock Call Short,Option Stock Put Short,"
            "Total Long Contracts\t,Total Short Contracts\n" + rows).encode()


def equity_file(day: date) -> bytes:
    d = day.strftime("%d-%b-%Y")
    return ("SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, "
            "AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER\n"
            f"ABC, EQ, {d}, 10, 10, 11, 9, 10, 10.5, 10.2, 1000, 0.1, 50, 400, 40.00\n"
            f"GOV, GB, {d}, 10, 10, 11, 9, 10, 10.5, 10.2, 5, 0.1, 1, -, -\n").encode()


class FakeNse:
    def __init__(self, sessions, status=None):
        self.sessions, self.status, self.asked = set(sessions), status or {}, []

    def __call__(self, url):
        self.asked.append(url)
        for part, code in self.status.items():
            if part in url:
                return code, b"", None
        for day in self.sessions:
            for d in nh.DATASETS:
                if url == nh.url_of(d, day):
                    body = (fo_file(day) if d == "fo" else equity_file(day) if d == "equity"
                            else participant_file(day, d))
                    return 200, body, "Wed, 23 Dec 2026 13:30:00 GMT"
        return 404, b"", None


def client(fake):
    return nh.Client(get=fake, sleep=lambda s: None)


def quiet(*a):
    pass


TODAY = date(2026, 12, 24)
SESSIONS = [date(2024, 7, 5), date(2024, 7, 8)]


def test_pull_stores_both_formats_without_stock_derivatives(tmp_path):
    lake, fake = Lake(str(tmp_path)), FakeNse(SESSIONS)
    r = nh.download(lake, client(fake), nh.DATASETS, date(2024, 7, 20), since=date(2024, 7, 5), say=quiet)
    assert r["stopped"] is None and r["datasets"]["fo"]["stored"] == 2
    nh.rebuild(lake, say=quiet)
    t = pq.read_table(io.BytesIO(lake.store.get("nse/fo_index/year=2024/data.parquet"))).to_pylist()
    assert {x["format"] for x in t} == {"legacy", "udiff"} and len(t) == 4
    assert {x["symbol"] for x in t} == {"NIFTY", "BANKNIFTY"}
    assert all(x["strike"] is None for x in t if x["instrument"] == "future")
    assert b"SECRETSTOCK" not in gzip.decompress(lake.store.get(nh.raw_key("fo", date(2024, 7, 8))))
    p = pq.read_table(io.BytesIO(lake.store.get("nse/participant/data.parquet"))).to_pylist()
    assert len(p) == 2 * 2 * 5 and p[0]["published"].endswith("GMT")
    assert p[0]["future_index_long"] == 1 and p[0]["total_short_contracts"] == 14
    e = pq.read_table(io.BytesIO(lake.store.get("nse/equity/year=2024/data.parquet"))).to_pylist()
    assert len(e) == 4 and {x["delivery_pct"] for x in e} == {40.0, None}


def test_a_second_run_asks_only_for_what_is_new(tmp_path):
    lake, fake = Lake(str(tmp_path)), FakeNse(SESSIONS)
    args = dict(datasets=nh.DATASETS, today=date(2024, 7, 20), since=date(2024, 7, 5), say=quiet)
    nh.download(lake, client(fake), **args)
    fake.asked.clear()
    nh.download(lake, client(fake), **args)
    # only the last few days, which may not be published yet, are asked again
    assert fake.asked and all(any(f"{d:02d}072024" in u or f"202407{d:02d}" in u or f"{d:02d}JUL2024" in u
                                  for d in range(15, 21)) for u in fake.asked)


def test_a_weekend_without_an_fo_file_is_asked_once(tmp_path):
    fake = FakeNse([])
    nh.download(Lake(str(tmp_path)), client(fake), nh.DATASETS, TODAY, since=date(2024, 7, 6), say=quiet,
                max_minutes=10_000)
    asked = [u for u in fake.asked if "06072024" in u or "06JUL2024" in u]
    assert len(asked) == 1


@pytest.mark.parametrize("code", [403, 401])
def test_a_refusal_ends_the_run_at_once(tmp_path, code):
    lake, fake = Lake(str(tmp_path)), FakeNse(SESSIONS, status={"nsearchives": code})
    r = nh.download(lake, client(fake), nh.DATASETS, date(2024, 7, 8), say=quiet)
    assert "refused" in r["stopped"] and len(fake.asked) == 1
    assert nh.coverage(lake)["fo"]["days"] == 0


def test_silence_ends_the_run(tmp_path):
    def get(url):
        raise TimeoutError

    r = nh.download(Lake(str(tmp_path)), nh.Client(get=get, sleep=lambda s: None), ("fo",), TODAY, say=quiet)
    assert "stopped answering" in r["stopped"] and r["requests"] == 9


def test_a_file_of_another_day_or_a_web_page_is_not_stored():
    with pytest.raises(nh.BadFile):
        nh.check("fo", date(2024, 7, 9), fo_file(date(2024, 7, 8)))
    with pytest.raises(nh.BadFile):
        nh.check("equity", date(2024, 7, 9), equity_file(date(2024, 7, 8)))
    with pytest.raises(nh.BadFile):
        nh.check("participant_oi", date(2024, 7, 8), b"<html>Access Denied</html>")


def test_sample_prints_columns_and_no_data():
    said = []
    r = nh.sample(client(FakeNse([nh.SAMPLE_DAYS[0]])), nh.DATASETS, say=said.append)
    assert r == {"files": 4, "stopped": None}
    text = "\n".join(said)
    assert "OpnIntrst" in text and "ABC, EQ" not in text and "NIFTY,2027" not in text


def test_the_2012_participant_header_is_read():
    day = date(2012, 1, 2)
    old = participant_file(day, "participant_oi").replace(b"Client Type", b"CLIENT_TYPE")
    kept, rows = nh.check("participant_oi", day, old)
    assert rows == 5 and nh.participant_rows(day, "oi", kept, None)[0]["client_type"] == "CLIENT"


def test_urls_follow_nse_names():
    assert nh.url_of("fo", date(2024, 7, 5)).endswith("/DERIVATIVES/2024/JUL/fo05JUL2024bhav.csv.zip")
    assert nh.url_of("fo", date(2024, 7, 8)).endswith("BhavCopy_NSE_FO_0_0_0_20240708_F_0000.csv.zip")
    assert nh.url_of("participant_oi", date(2026, 12, 11)).endswith("/nsccl/fao_participant_oi_11122026.csv")
    assert nh.url_of("equity", date(2020, 1, 2)).endswith("/sec_bhavdata_full_02012020.csv")


def test_bare_carriage_returns_are_line_endings():
    day = date(2022, 8, 1)
    for dataset, body in (("participant_oi", participant_file(day, "participant_oi")), ("equity", equity_file(day))):
        kept, rows = nh.check(dataset, day, body.replace(b"\n", b"\r"))
        assert rows == (2 if dataset == "equity" else 5)
    assert len(nh.equity_rows(day, kept)) == 2


def test_a_row_cut_short_is_not_stored():
    day = date(2022, 8, 1)
    with pytest.raises(nh.BadFile):
        nh.check("participant_oi", day, participant_file(day, "participant_oi").replace(b"FII,1,2,", b"FII,1,2\r,"))


class HolidayNse(FakeNse):
    """Answers every equity request for a holiday with an older day's file, as NSE does."""
    def __call__(self, url):
        status, body, modified = super().__call__(url)
        if status == 404 and "sec_bhavdata_full" in url:
            return 200, equity_file(date(2020, 1, 1)), modified
        return status, body, modified


def test_a_resumed_run_is_not_stopped_by_old_holiday_answers(tmp_path):
    sessions = [date(2024, 1, 1) + timedelta(days=i) for i in range(0, 214) if i % 7 in (0, 1, 2, 3)]  # Fridays shut
    lake, fake = Lake(str(tmp_path)), HolidayNse(sessions)
    args = dict(datasets=("fo", "equity"), today=date(2024, 8, 1), since=date(2024, 1, 1), say=quiet)
    first = nh.download(lake, client(fake), **args)
    assert first["stopped"] is None and first["datasets"]["equity"]["bad"] > 20
    again = nh.download(lake, client(fake), **args)
    assert again["stopped"] is None and again["datasets"]["equity"]["bad"] < 10      # only the last few days


def test_an_unexpected_error_still_saves_what_was_done(tmp_path):
    lake, fake = Lake(str(tmp_path)), FakeNse(SESSIONS)

    def get(url):
        if "05JUL2024" in url:
            raise RuntimeError("boom")
        return fake(url)

    with pytest.raises(RuntimeError):
        nh.download(lake, nh.Client(get=get, sleep=lambda s: None), ("fo",), date(2024, 7, 8), say=quiet)
    assert nh.coverage(lake)["fo"]["days"] == 1


def test_the_site_reads_coverage_and_no_market_data(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from engine.api import app
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    empty = TestClient(app).get("/lake/nse").json()
    assert empty["datasets"]["fo"] == {"days": 0, "first": None, "last": None, "missing_weekdays_inside": 0, "bad": 0}
    nh.download(Lake(str(tmp_path)), client(FakeNse(SESSIONS)), nh.DATASETS, date(2024, 7, 20), since=date(2024, 7, 5), say=quiet)
    got = TestClient(app).get("/lake/nse").json()
    assert got["datasets"]["fo"] == {"days": 2, "first": "2024-07-05", "last": "2024-07-08", "missing_weekdays_inside": 0, "bad": 0}
    assert got["as_of"] and "NIFTY" not in json.dumps(got)


def test_a_download_cut_half_way_is_asked_again():
    calls = []

    def get(url):
        calls.append(url)
        if len(calls) == 1:
            raise http.client.IncompleteRead(b"half", 10)
        return 200, b"whole", None

    assert nh.Client(get=get, sleep=lambda s: None).fetch("u") == (b"whole", None) and len(calls) == 2


def test_title_dates_are_read_however_written():
    for line in ('"... as on Dec 23, 2026",,,', "as on December 23,2026", 'as on Dec 23,"2026""""",,,', "as on 23-Dec-2026", "as on 23/12/2026"):
        assert nh.title_date(line) == date(2026, 12, 23), line
    assert nh.title_date("Participant wise open interest") is None


def test_verify_finds_a_wrong_day_title_and_prints_no_positions(tmp_path):
    lake = Lake(str(tmp_path))

    nh.download(lake, client(FakeNse(SESSIONS)), nh.DATASETS, date(2024, 7, 20), since=date(2024, 7, 5), say=quiet)
    # a file stored before the loader compared title dates
    lake.store.put(nh.raw_key("participant_oi", date(2024, 7, 8)),
                   gzip.compress(participant_file(date(2024, 7, 5), "participant_oi")))
    nh.rebuild(lake, say=quiet)
    said = []
    nh.verify(lake, say=said.append)
    text = "\n".join(said)
    assert "participant_oi: 2 files, 1 with another day's title" in text and "2024-07-08 holds 2024-07-05" in text
    assert "participant_vol: 2 files, 0 with another day's title" in text
    assert "2024-07 udiff future oi" in text and "2024-07 legacy option volume" in text
    assert "NIFTY" not in text


def test_a_participant_file_of_another_day_is_not_stored():
    old = participant_file(date(2024, 7, 5), "participant_oi").replace(b"Jul 05, 2024", b"Jul 05 2024")
    assert nh.check("participant_oi", date(2024, 7, 5), old)[1] == 5
    with pytest.raises(nh.OtherDay):
        nh.check("participant_oi", date(2024, 7, 8), old)


def test_web_pages_instead_of_files_end_the_run(tmp_path):
    fake_calls = []

    def get(url):
        fake_calls.append(url)
        return 200, b"<!DOCTYPE html><html></html>", None

    r = nh.download(Lake(str(tmp_path)), nh.Client(get=get, sleep=lambda s: None), nh.DATASETS, TODAY, say=quiet)
    assert "web pages" in r["stopped"] and len(fake_calls) == 3
