"""The Dhan history downloader against a simulated Dhan: no network and no real prices."""
import gzip
import io
import json
from datetime import date, datetime, timedelta, timezone

import pyarrow.parquet as pq
import pytest

from engine import dhan_history as dh
from engine.lake import Lake

IST = timezone(timedelta(hours=5, minutes=30))
MASTER = """SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_SMST_SECURITY_ID,SEM_INSTRUMENT_NAME,SEM_EXPIRY_CODE,SEM_TRADING_SYMBOL,SEM_LOT_UNITS,SEM_CUSTOM_SYMBOL,SEM_EXPIRY_DATE,SEM_STRIKE_PRICE,SEM_OPTION_TYPE,SEM_TICK_SIZE,SEM_EXPIRY_FLAG,SEM_EXCH_INSTRUMENT_TYPE,SEM_SERIES,SM_SYMBOL_NAME
NSE,I,13,INDEX,0,NIFTY,1.0,Nifty 50,,,XX,0.05,,INDEX,X,NIFTY
NSE,I,25,INDEX,0,BANKNIFTY,1.0,Nifty Bank,,,XX,0.05,,INDEX,X,BANKNIFTY
BSE,I,51,INDEX,0,SENSEX,1.0,Sensex,,,XX,0.05,,INDEX,X,SENSEX
NSE,E,2885,EQUITY,0,RELIANCE,1.0,Reliance Industries,,,XX,5.0,,ES,EQ,RELIANCE INDUSTRIES LTD
NSE,E,2031,EQUITY,0,M&M,1.0,Mahindra,,,XX,5.0,,ES,EQ,MAHINDRA
NSE,E,9999,EQUITY,0,RELIANCE,1.0,Reliance warrant,,,XX,5.0,,ES,W1,RELIANCE WARRANT
NSE,E,500,EQUITY,0,OLDSTAR,1.0,Old Star,,,XX,5.0,,ES,EQ,OLD STAR
NSE,E,600,EQUITY,0,TINY,1.0,Tiny,,,XX,5.0,,ES,EQ,TINY
NSE,E,700,EQUITY,0,NIFTYBEES,1.0,Nifty ETF,,,XX,5.0,,ETF,EQ,NIFTY BEES
NSE,D,777,FUTIDX,0,NIFTY-Dec2026-FUT,65.0,NIFTY DEC FUT,2026-12-29 14:30:00,-0.01,XX,10.0,M,FUT,,NIFTY
NSE,D,778,FUTIDX,0,NIFTYNXT50-Dec2026-FUT,25.0,NIFTYNXT50 DEC FUT,2026-12-29 14:30:00,-0.01,XX,10.0,M,FUT,,X
NSE,M,777,FUTIDX,0,NIFTY-Dec2026-FUT,65.0,OTHER SEGMENT,2026-12-29 14:30:00,-0.01,XX,10.0,M,FUT,,X
BSE,D,901,FUTIDX,0,SENSEX-31Dec2026-FUT,20.0,SENSEX DEC FUT,2026-12-31 14:30:00,-0.01,XX,5.0,M,IF,,BSXFUT
"""


def epoch(d: date, hh: int, mm: int) -> int:
    return int(datetime(d.year, d.month, d.day, hh, mm, tzinfo=IST).timestamp())


class FakeDhan:
    """Two bars on every weekday of the requested range, in Dhan's documented response shapes."""

    def __init__(self):
        self.calls, self.fail, self.edit = [], [], lambda kind, body, out: out

    def __call__(self, method, url, headers, body):
        if url.endswith("scrip-master.csv"):
            return 200, MASTER.encode()
        assert headers["access-token"] == "tok"
        self.calls.append((url.rsplit("/", 1)[1], body))
        if self.fail:
            return self.fail.pop(0)
        kind = self.calls[-1][0]
        if kind == "historical":
            return self.daily(body)
        a, b = date.fromisoformat(body["fromDate"][:10]), date.fromisoformat(body["toDate"][:10])
        if kind == "intraday":
            b += timedelta(days=1)          # toDate is inclusive there, not inclusive for rollingoption
        days = [a + timedelta(days=i) for i in range((b - a).days)]
        ts = [epoch(d, 9, m) for d in days if d.weekday() < 5 for m in (15, 16)]
        n = len(ts)
        out = {"open": [10.0] * n, "high": [12.0] * n, "low": [9.0] * n, "close": [11.0] * n,
               "volume": [100] * n, "timestamp": ts}
        if kind == "intraday":
            if body["oi"]:
                out["open_interest"] = [5] * n
            out = self.edit(kind, body, out)
            return 200, json.dumps(out).encode()
        out |= {"iv": [15.5] * n, "oi": [7] * n, "strike": [24000.0] * n, "spot": [24010.0] * n}
        out = self.edit(kind, body, out)
        side = "ce" if body["drvOptionType"] == "CALL" else "pe"
        return 200, json.dumps({"data": {"ce": None, "pe": None, side: out}}).encode()


    # Daily volume by security id: (before 2024, from 2024 on). Price is always 10.
    volumes = {"2885": (900, 900), "2031": (100, 800), "500": (800, 100), "600": (1, 1), "700": (9999, 9999)}

    def daily(self, body):
        a, b = date.fromisoformat(body["fromDate"]), date.fromisoformat(body["toDate"])
        days = [a + timedelta(days=i) for i in range((b - a).days)]
        if a >= date(2026, 1, 1):               # the daily bars a download is checked against
            days = [d for d in days if d.weekday() < 5]
            n = len(days)
            out = {"open": [10.0] * n, "high": [12.0] * n, "low": [9.0] * n, "close": [11.0] * n,
                   "volume": [200] * n, "timestamp": [epoch(d, 0, 0) for d in days]}
            return 200, json.dumps(self.edit("historical", body, out)).encode()
        early, late = self.volumes[body["securityId"]]
        return 200, json.dumps({"close": [10.0] * len(days), "volume": [early if d.year < 2024 else late for d in days],
                                "timestamp": [epoch(d, 0, 0) for d in days]}).encode()


@pytest.fixture()
def fake():
    return FakeDhan()


@pytest.fixture()
def api(fake):
    return dh.DhanApi("id", "tok", send=fake, per_second=1e6, sleep=lambda s: None)


@pytest.fixture()
def lake(tmp_path):
    return Lake(str(tmp_path))


def run(lake, api, jobs, start=date(2026, 1, 1), end=date(2026, 7, 31), **kw):
    return dh.Runner(lake, api, start, end, workers=2, log=lambda s: None, **kw).run(jobs)


def stock_job(sym="RELIANCE"):
    return dh.plan(["stocks"], dh.parse_master(MASTER.encode()), date(2026, 1, 1), date(2026, 7, 31), stocks=[sym])[0]


# ---------------------------------------------------------------- planning
def test_windows_cover_every_day_once_and_never_exceed_the_limit():
    w = dh.windows(date(2021, 12, 21), date(2026, 12, 20), 90)
    assert w[0][0] == date(2021, 12, 21) and w[-1][1] == date(2026, 12, 20)
    assert all((b - a).days + 1 <= 90 for a, b in w)
    assert all(w[i + 1][0] == w[i][1] + timedelta(days=1) for i in range(len(w) - 1))


def test_stock_ids_come_from_the_eq_series_only():
    assert stock_job().security_id == "2885"
    assert stock_job("M&M").symbol == "M_M"        # lake keys do not allow &


def test_an_unknown_stock_stops_the_plan_instead_of_being_skipped():
    with pytest.raises(dh.DhanError, match="NOSUCH"):
        dh.plan(["stocks"], dh.parse_master(MASTER.encode()), date(2026, 1, 1), date(2026, 2, 1), stocks=["NOSUCH"])


def test_futures_plan_takes_only_the_three_indices_from_the_derivatives_segment():
    jobs = dh.plan(["futures"], dh.parse_master(MASTER.encode()), date(2026, 1, 1), date(2026, 7, 31))
    assert [(j.symbol, j.security_id, j.segment) for j in jobs] == [
        ("NIFTY_FUT_2026-12-29", "777", "NSE_FNO"), ("SENSEX_FUT_2026-12-31", "901", "BSE_FNO")]


def test_options_plan_uses_the_documented_strike_width():
    jobs = dh.plan(["options"], {}, date(2026, 1, 1), date(2026, 1, 10))
    near = [j for j in jobs if j.symbol == "NIFTY" and j.expiry_flag == "WEEK" and j.expiry_code == 1]
    nxt = [j for j in jobs if j.symbol == "NIFTY" and j.expiry_flag == "WEEK" and j.expiry_code == 2]
    assert near[0].width == 10 and nxt[0].width == 3
    assert {j.segment for j in jobs if j.symbol == "SENSEX"} == {"BSE_FNO"}
    assert len(dh.requests_for(near[0], date(2026, 1, 1), date(2026, 1, 10))) == 42


# ---------------------------------------------------------------- downloading
def test_stock_bars_land_in_the_lake_with_exchange_dates(lake, api):
    rep = run(lake, api, [stock_job()])
    t = lake.read_bars("nse", "RELIANCE", "1m")
    weekdays = sum((date(2026, 1, 1) + timedelta(days=i)).weekday() < 5 for i in range(212))
    assert t.num_rows == weekdays * 2 and rep["done"] == 1
    assert t["ts"][0].as_py().isoformat() == "2026-01-01T03:45:00+00:00"
    assert t["session_date"][0].as_py() == date(2026, 1, 1)
    assert rep["session_open"]["stocks"] == {"09:15": weekdays}


def test_a_finished_job_is_not_downloaded_again(lake, api, fake):
    run(lake, api, [stock_job()])
    n = len(fake.calls)
    rep = run(lake, api, [stock_job()])
    assert len(fake.calls) == n and rep["skipped"] == 1


def test_a_later_end_date_fetches_only_the_new_days(lake, api, fake):
    run(lake, api, [stock_job()], end=date(2026, 3, 31))
    before = len(fake.calls)
    run(lake, api, [stock_job()], end=date(2026, 4, 10))
    new = [c for c in fake.calls[before:] if c[0] == "intraday"]
    assert [(b["fromDate"][:10], b["toDate"][:10]) for _, b in new] == [("2026-04-01", "2026-04-10")]
    assert lake.read_bars("nse", "RELIANCE", "1m")["session_date"][-1].as_py() == date(2026, 4, 10)


def test_bad_bars_are_left_out_and_counted(lake, api, fake):
    def edit(kind, body, out):
        if body["fromDate"].startswith("2026-01-01"):
            out["high"][0] = 1.0            # below open and close
        return out
    fake.edit = edit
    rep = run(lake, api, [stock_job()], end=date(2026, 1, 31))
    assert rep["bad_bars"] == 1
    led = json.loads(lake.store.get(dh.LEDGER_KEY))
    assert led["stocks/nse/RELIANCE"]["bad_bars"] == 1
    assert lake.read_bars("nse", "RELIANCE", "1m")["ts"][0].as_py().minute == 46


def test_columns_of_different_length_fail_the_job(lake, api, fake):
    fake.edit = lambda k, b, out: out | {"close": out["close"][:-1]}
    rep = run(lake, api, [stock_job()])
    assert rep["failed"] == 1 and rep["done"] == 0
    assert lake.store.list("bars/") == []


def test_rate_limit_and_server_errors_are_retried(lake, api, fake):
    fake.fail = [(429, b'{"errorCode":"DH-904"}'), (500, b"oops"), (200, b'{"errorCode":"DH-908"}')]
    assert run(lake, api, [stock_job()], end=date(2026, 1, 31))["done"] == 1


def test_an_expired_token_stops_the_run_and_nothing_is_marked_done(lake, api, fake):
    fake.fail = [(401, b'{"errorCode":"DH-901","errorMessage":"expired"}')] * 50
    with pytest.raises(dh.DhanAuthError, match="DHAN_ACCESS_TOKEN"):
        run(lake, api, [stock_job(), stock_job("M&M")])
    assert "stocks/nse/RELIANCE" not in json.loads(lake.store.get(dh.LEDGER_KEY) or b"{}")


def test_no_data_is_recorded_as_empty_not_as_a_download(lake, api, fake):
    fake.fail = [(400, b'{"errorCode":"DH-907"}')] * 3
    rep = run(lake, api, [stock_job()])
    assert rep["empty"] == 1 and rep["done"] == 0
    n = len(fake.calls)
    run(lake, api, [stock_job()])
    assert len(fake.calls) == n
    assert run(lake, api, [stock_job()], retry_empty=True)["done"] == 1


def test_a_refused_request_is_reported_as_failed(lake, api, fake):
    fake.fail = [(400, b'{"errorCode":"DH-905"}')]
    rep = run(lake, api, [stock_job()])
    assert rep["failed"] == 1 and "DH-905" in rep["failures"][0]


def test_call_budget_stops_cleanly_and_the_next_run_continues(lake, fake):
    api = dh.DhanApi("id", "tok", send=fake, per_second=1e6, max_calls=4, sleep=lambda s: None)
    jobs = [stock_job(), stock_job("M&M")]
    rep = dh.Runner(lake, api, date(2026, 1, 1), date(2026, 7, 31), workers=1, log=lambda s: None).run(jobs)
    assert rep["done"] == 1 and rep["unfinished"] == 1
    api2 = dh.DhanApi("id", "tok", send=fake, per_second=1e6, sleep=lambda s: None)
    rep = run(lake, api2, jobs)
    assert rep["done"] == 1 and rep["skipped"] == 1 and rep["unfinished"] == 0


def test_index_bars_without_volume_are_stored_as_zero_but_stocks_are_refused(lake, api, fake):
    fake.edit = lambda k, b, out: {x: v for x, v in out.items() if x != "volume"}
    m = dh.parse_master(MASTER.encode())
    idx = dh.plan(["indices"], m, date(2026, 1, 1), date(2026, 1, 31))
    rep = run(lake, api, idx + [stock_job()], end=date(2026, 1, 31))
    assert rep["done"] == 3 and rep["failed"] == 1
    assert set(lake.read_bars("nse", "NIFTY", "1m")["volume"].to_pylist()) == {0.0}


def test_options_keep_the_strike_and_the_offset_and_no_invented_expiry(lake, api, fake):
    jobs = [j for j in dh.plan(["options"], {}, date(2026, 1, 1), date(2026, 1, 10))
            if j.symbol == "SENSEX" and j.expiry_flag == "MONTH" and j.expiry_code == 2]
    rep = run(lake, api, jobs, end=date(2026, 1, 10))
    assert rep["done"] == len(jobs)
    keys = [k for k, _ in lake.store.list("options_rolling/")]
    t = pq.read_table(io.BytesIO(lake.store.get(keys[0])))
    assert set(t["offset"].to_pylist()) == set(range(-3, 4)) and set(t["right"].to_pylist()) == {"C", "P"}
    assert "expiry" not in t.column_names and t["strike"][0].as_py() == 24000.0
    assert max(t["session_date"].to_pylist()) == date(2026, 1, 9)
    body = fake.calls[0][1]
    assert body["securityId"] == 51 and body["exchangeSegment"] == "BSE_FNO" and body["expiryFlag"] == "MONTH"
    # toDate is not inclusive for this endpoint
    assert max(b["toDate"] for _, b in fake.calls) == "2026-01-11"


def test_a_refused_strike_fails_the_whole_option_window(lake, api, fake):
    jobs = [j for j in dh.plan(["options"], {}, date(2026, 1, 1), date(2026, 1, 10)) if j.symbol == "NIFTY"][:1]
    fake.fail = [(400, b'{"errorCode":"DH-905"}')]
    rep = run(lake, api, jobs, end=date(2026, 1, 10))
    assert rep["failed"] == 1 and lake.store.list("options_rolling/") == []


def test_download_refuses_to_start_when_free_storage_is_nearly_full(lake, api, fake):
    lake.store.put("bars/x", b"0" * 100)
    with pytest.raises(dh.DhanError, match="storage"):
        run(lake, api, [stock_job()], max_bytes=50)
    assert fake.calls == []


def test_storage_check_writes_reads_lists_and_removes_its_file(lake):
    assert dh.check_storage(lake)["bytes_stored"] == 0
    assert lake.store.list("") == []


# ---------------------------------------------------------------- choosing stocks
SPAN = (date(2021, 12, 21), date(2026, 12, 20))


def test_most_traded_in_each_year_keeps_a_stock_that_faded_later(lake, api):
    u = dh.universe(lake, api, dh.parse_master(MASTER.encode()), *SPAN, top=2)
    assert u["symbols"] == ["M&M", "OLDSTAR", "RELIANCE"]       # not TINY, and not the ETF
    assert len(u["years"]) == 5 and all(len(y["symbols"]) == 2 for y in u["years"])
    assert "OLDSTAR" in u["years"][0]["symbols"] and "OLDSTAR" not in u["years"][-1]["symbols"]


def test_the_stock_choice_is_saved_and_reused(lake, api, fake):
    m = dh.parse_master(MASTER.encode())
    first = dh.universe(lake, api, m, *SPAN, top=2)
    n = len(fake.calls)
    assert dh.universe(lake, api, m, *SPAN, top=2) == first and len(fake.calls) == n


def test_the_stock_choice_is_not_saved_when_many_stocks_could_not_be_ranked(lake, api, fake):
    fake.fail = [(400, b'{"errorCode":"DH-905"}')]
    with pytest.raises(dh.DhanError, match="could not be ranked"):
        dh.universe(lake, api, dh.parse_master(MASTER.encode()), *SPAN, top=2)
    assert lake.store.get(dh.UNIVERSE_KEY) is None


def test_ranking_needs_enough_shares_to_choose_from(lake, api):
    with pytest.raises(dh.DhanError, match="4 company shares"):
        dh.universe(lake, api, dh.parse_master(MASTER.encode()), *SPAN, top=1000)


# ---------------------------------------------------------------- originals
def test_dhans_answers_are_kept_and_rebuild_the_bars_without_dhan(lake, api, fake, tmp_path):
    run(lake, api, [stock_job()], end=date(2026, 3, 31))
    run(lake, api, [stock_job()], end=date(2026, 4, 10))
    raws = [k for k, _ in lake.store.list("raw/dhan/")]
    assert raws == ["raw/dhan/stocks/nse/RELIANCE/2026-01-01_2026-03-31.jsonl.gz",
                    "raw/dhan/stocks/nse/RELIANCE/2026-04-01_2026-04-10.jsonl.gz"]
    before = lake.read_bars("nse", "RELIANCE", "1m")
    for k, _ in lake.store.list("bars/") + lake.store.list("quality/"):
        lake.store.delete(k)
    n = len(fake.calls)
    rep = dh.rebuild(lake, log=lambda s: None)
    assert rep["files"] == 2 and rep["failed"] == 0 and len(fake.calls) == n
    assert lake.read_bars("nse", "RELIANCE", "1m").equals(before)


def test_originals_are_kept_even_when_they_cannot_be_read(lake, api, fake):
    fake.edit = lambda k, b, out: out | {"close": out["close"][:-1]} if k == "intraday" else out
    assert run(lake, api, [stock_job()], end=date(2026, 1, 31))["failed"] == 1
    raw = gzip.decompress(lake.store.get(lake.store.list("raw/dhan/")[0][0])).decode().splitlines()
    assert json.loads(raw[0])["job"]["symbol"] == "RELIANCE" and json.loads(raw[1])["response"]["close"]


def test_option_originals_rebuild_the_option_files(lake, api):
    jobs = [j for j in dh.plan(["options"], {}, date(2026, 1, 1), date(2026, 1, 10)) if j.symbol == "NIFTY"][-1:]
    run(lake, api, jobs, end=date(2026, 1, 10))
    key = lake.store.list("options_rolling/")[0][0]
    before = pq.read_table(io.BytesIO(lake.store.get(key)))
    lake.store.delete(key)
    dh.rebuild(lake, log=lambda s: None)
    assert pq.read_table(io.BytesIO(lake.store.get(key))).equals(before)


# ---------------------------------------------------------------- quality
def quality(lake, key="stocks/nse/RELIANCE"):
    return json.loads(lake.store.get(f"quality/{key}.json"))


def test_missing_minutes_are_counted_and_never_filled(lake, api):
    rep = run(lake, api, [stock_job()], end=date(2026, 1, 2))
    q = quality(lake)
    assert q["days"]["2026-01-01"] == {"missing_minutes": 373}
    assert q["totals"]["missing_minutes"] == 746 and rep["flags"]["missing_minutes"] == 746
    assert lake.read_bars("nse", "RELIANCE", "1m").num_rows == 4


def test_a_day_dhans_daily_bars_have_but_the_minutes_lack_is_flagged(lake, api, fake):
    def edit(kind, body, out):
        if kind == "intraday":
            return {k: v[2:] for k, v in out.items()}       # drop the first day
        return out
    fake.edit = edit
    run(lake, api, [stock_job()], end=date(2026, 1, 2))
    assert quality(lake)["days"]["2026-01-01"] == {"no_minute_bars": 1}


def test_jumps_off_session_bars_and_daily_mismatches_are_flagged(lake, api, fake):
    def edit(kind, body, out):
        if kind == "intraday":
            out["timestamp"][1] = epoch(date(2026, 1, 1), 18, 0)        # outside 09:15 to 15:30
            for c, v in (("open", 20.0), ("high", 22.0), ("low", 19.0), ("close", 21.0)):
                out[c][2:] = [v] * (len(out[c]) - 2)                    # price doubles on day two
        return out
    fake.edit = edit
    run(lake, api, [stock_job()], end=date(2026, 1, 2))
    days = quality(lake)["days"]
    assert days["2026-01-01"]["off_session"] == 1 and "daily_mismatch" not in days["2026-01-01"]
    assert days["2026-01-02"]["jump_pct"] == 81.8 and days["2026-01-02"]["daily_mismatch"] == ["high", "low"]


def test_repeated_and_impossible_bars_are_counted_per_day(lake, api, fake):
    def edit(kind, body, out):
        if kind == "intraday":
            out = {k: v + v[:1] for k, v in out.items()}        # the first bar twice
            out["high"][1] = 1.0
        return out
    fake.edit = edit
    run(lake, api, [stock_job()], end=date(2026, 1, 1))
    day = quality(lake)["days"]["2026-01-01"]
    assert day["duplicates"] == 1 and day["bad_bars"] == 1


def test_a_later_run_adds_to_the_report_and_keeps_earlier_days(lake, api, fake):
    run(lake, api, [stock_job()], end=date(2026, 1, 2))
    fake.edit = lambda k, b, out: out | {"open": [20.0] * 2, "high": [22.0] * 2, "low": [19.0] * 2,
                                         "close": [21.0] * 2} if k == "intraday" else out
    run(lake, api, [stock_job()], end=date(2026, 1, 5))
    days = quality(lake)["days"]
    assert days["2026-01-01"] == {"missing_minutes": 373} and days["2026-01-05"]["jump_pct"] == 81.8


def test_a_missing_daily_answer_does_not_fail_the_download(lake, api, fake):
    real = fake.daily
    fake.daily = lambda body: (400, b'{"errorCode":"DH-905"}')
    rep = run(lake, api, [stock_job()], end=date(2026, 1, 2))
    fake.daily = real
    assert rep["done"] == 1 and quality(lake)["daily_check"] is False


# ---------------------------------------------------------------- catalog
def test_coverage_uses_the_catalog_and_rereads_only_what_changed(lake, api, monkeypatch):
    run(lake, api, [stock_job(), stock_job("M&M")], end=date(2026, 1, 31))
    assert lake.store.get("catalog/stats.json") is not None      # built by the download
    seen = []
    real = lake.store.get
    monkeypatch.setattr(lake.store, "get", lambda k: (seen.append(k), real(k))[1])
    first = lake.coverage()
    assert seen == ["catalog/stats.json"] and len(first) == 2
    run(lake, api, [stock_job()], end=date(2026, 2, 6))
    lake.store.put("catalog/stats.json", real("catalog/stats.json"))
    stale = json.loads(real("catalog/stats.json"))
    for k in stale:
        if "M_M" not in k:
            stale[k]["bytes"] -= 1
    lake.store.put("catalog/stats.json", json.dumps(stale).encode())
    seen.clear()
    cov = lake.coverage()
    assert [c["rows"] for c in cov] == [first[0]["rows"], first[1]["rows"] + 10]
    assert seen == ["catalog/stats.json", "bars/market=nse/symbol=RELIANCE/timeframe=1m/year=2026/stats.json"]


def test_the_plan_counts_the_daily_check_call_too():
    job = stock_job()
    start, end = date(2026, 1, 1), date(2026, 6, 30)
    assert dh.call_counts([job], start, end) == {"stocks": len(dh.requests_for(job, start, end)) + 1}


def test_fetching_older_days_later_keeps_the_newest_close_for_the_jump_check(lake, api):
    run(lake, api, [stock_job()], date(2026, 4, 1), date(2026, 4, 30))
    newest = json.loads(lake.store.get("quality/stocks/nse/RELIANCE.json"))["last_close"]
    older = next(k for k, _ in lake.store.list("raw/dhan/stocks/nse/RELIANCE/"))
    lines = gzip.decompress(lake.store.get(older)).decode().splitlines()
    records = [json.loads(x) for x in lines[1:]]
    for r in records:
        r["response"]["timestamp"] = [t - 90 * 86400 for t in r["response"]["timestamp"]]
    dh.ingest(lake, stock_job(), date(2026, 1, 1), date(2026, 1, 30), records)
    assert json.loads(lake.store.get("quality/stocks/nse/RELIANCE.json"))["last_close"] == newest
