"""The Breeze downloader against a simulated Breeze: no network and no real prices."""
import io
import json
import urllib.parse
import zipfile
from datetime import date, datetime, timedelta

import pytest

from engine import breeze_history as bh
from engine.lake import Lake

EXPIRIES = {date(2025, 12, 30), date(2026, 1, 27), date(2026, 2, 24), date(2026, 3, 30)}


class FakeBreeze:
    """Two bars on every weekday asked for. Futures exist only for the real expiry dates above."""

    def __init__(self):
        self.calls, self.fail, self.cap, self.lenient = [], [], None, False

    def __call__(self, url, headers, body=None):
        if url == bh.LOGIN:
            assert json.loads(body) == {"SessionToken": "123", "AppKey": "key"}
            return 200, b'{"Success": {"session_token": "tok"}, "Status": 200}'
        assert headers["X-SessionToken"] == "tok" and headers["apikey"] == "key"
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
        self.calls.append(q)
        if self.fail:
            return self.fail.pop(0)
        a, b = date.fromisoformat(q["from_date"][:10]), date.fromisoformat(q["to_date"][:10])
        if q["product_type"] == "futures":
            expiry = date.fromisoformat(q["expiry_date"][:10])
            if not self.lenient:
                if expiry not in EXPIRIES:
                    return 200, b'{"Success": [], "Status": 200, "Error": null}'
                b = min(b, expiry)
        clocks = ["00:00:00"] if q["interval"] == "1day" else ["09:15:00", "09:16:00"]
        rows = [{"datetime": f"{d} {c}", "open": 10, "high": 12, "low": 9, "close": 11,
                 "volume": 200 if q["interval"] == "1day" else 100}
                for d in (a + timedelta(days=i) for i in range((b - a).days + 1)) if d.weekday() < 5 for c in clocks]
        if self.cap:
            rows = rows[:self.cap]
        return 200, json.dumps({"Success": rows, "Status": 200, "Error": None}).encode()


@pytest.fixture()
def fake():
    return FakeBreeze()


@pytest.fixture()
def api(fake):
    return bh.BreezeApi("key", "123", send=fake, per_minute=1e9, sleep=lambda s: None)


@pytest.fixture()
def lake(tmp_path):
    return Lake(str(tmp_path))


def quiet(*_):
    pass


def nifty(a=date(2026, 1, 1), b=date(2026, 1, 31)):
    return [j for j in bh.cash_jobs("indices", a, b) if j.symbol == "NIFTY"]


def test_chunks_cover_every_day_once_with_at_most_two_weekdays():
    got = bh.chunks(date(2026, 1, 1), date(2026, 3, 1))
    days = [a + timedelta(days=i) for a, b in got for i in range((b - a).days + 1)]
    assert days == [date(2026, 1, 1) + timedelta(days=i) for i in range(60)]
    assert all(sum((a + timedelta(days=i)).weekday() < 5 for i in range((b - a).days + 1)) <= 2 for a, b in got)


def test_bars_are_stored_apart_from_dhan_with_exchange_time(lake, api):
    rep = bh.run(lake, api, nifty(), log=quiet)
    t = lake.read_bars("nse_breeze", "NIFTY", "1m")
    assert rep["done"] == 1 and rep["rows"] == t.num_rows == 44 and rep["session_open"] == {"09:15": 22}
    assert t["ts"][0].as_py().isoformat() == "2026-01-01T03:45:00+00:00"
    assert lake.read_bars("nse", "NIFTY", "1m").num_rows == 0


def test_a_finished_month_is_skipped_and_a_longer_one_fetches_only_new_days(lake, api, fake):
    bh.run(lake, api, nifty(b=date(2026, 1, 15)), log=quiet)
    n = len(fake.calls)
    assert bh.run(lake, api, nifty(b=date(2026, 1, 15)), log=quiet)["skipped"] == 1 and len(fake.calls) == n
    bh.run(lake, api, nifty(), log=quiet)
    assert min(q["from_date"][:10] for q in fake.calls[n:]) == "2026-01-16"
    assert lake.read_bars("nse_breeze", "NIFTY", "1m").num_rows == 44


def test_an_answer_at_the_limit_is_split_until_it_fits(api, fake, monkeypatch):
    monkeypatch.setattr(bh, "MAX_BARS", 3)
    fake.cap = 3
    rows = bh.fetch(api, nifty()[0].params, date(2026, 1, 5), date(2026, 1, 6))
    assert len(rows) == 4 and len(fake.calls) == 3
    fake.cap = 1
    monkeypatch.setattr(bh, "MAX_BARS", 1)
    with pytest.raises(bh.BreezeError, match="may be missing"):
        bh.fetch(api, nifty()[0].params, date(2026, 1, 5), date(2026, 1, 5))


def test_the_call_budget_stops_the_run_and_the_next_one_continues(lake, fake):
    jobs = nifty(b=date(2026, 3, 31))
    one = bh.BreezeApi("key", "123", send=fake, per_minute=1e9, sleep=lambda s: None, max_calls=15)
    rep = bh.run(lake, one, jobs, log=quiet)
    assert rep["done"] == 1 and rep["unfinished"] == 2 and not rep["failures"]
    two = bh.BreezeApi("key", "123", send=fake, per_minute=1e9, sleep=lambda s: None)
    rep = bh.run(lake, two, jobs, log=quiet)
    assert rep["skipped"] == 1 and rep["done"] == 2


def test_a_dead_session_stops_everything_and_nothing_is_marked_done(lake, api, fake):
    fake.fail = [(200, b'{"Success": null, "Status": 500, "Error": "Invalid session."}')]
    rep = bh.run(lake, api, nifty(), log=quiet)
    assert rep["unfinished"] == 1 and rep["failures"] and lake.store.get(bh.LEDGER_KEY) is None


def test_server_errors_are_retried_and_refusals_fail_the_job(lake, api, fake):
    fake.fail = [(503, b"busy"), (200, b'{"Status": 500, "Error": "try later"}')]
    assert bh.run(lake, api, nifty(), log=quiet)["done"] == 1
    fake.fail = [(200, b'{"Status": 400, "Error": "bad stock code"}')]
    assert bh.run(lake, api, nifty(date(2026, 2, 1), date(2026, 2, 28)), log=quiet)["failed"] == 1


def test_expiry_dates_come_from_the_data_and_contracts_hold_the_near_month(lake, api):
    problems: list = []
    jobs = bh.futures_jobs(api, lake, date(2026, 1, 1), date(2026, 3, 31), problems=problems, log=quiet)
    got = [(j.symbol, j.start, j.end) for j in jobs if j.symbol.startswith("NIFTY_")]
    assert got == [("NIFTY_FUT_2026-01-27", date(2026, 1, 1), date(2026, 1, 27)),
                   ("NIFTY_FUT_2026-02-24", date(2026, 1, 28), date(2026, 2, 24)),
                   ("NIFTY_FUT_2026-03-30", date(2026, 2, 25), date(2026, 3, 30))]
    assert {j.market for j in jobs if j.symbol.startswith("SENSEX")} == {"bse_breeze"}
    assert not problems
    assert bh.run(lake, api, jobs, log=quiet)["failed"] == 0


def test_expiry_dates_are_not_trusted_when_every_day_looks_like_one(api, fake):
    fake.lenient = True
    with pytest.raises(bh.BreezeError, match="none is trusted"):
        bh.find_expiry(api, "NFO", "NIFTY", date(2026, 1, 1))


def test_stock_codes_come_from_icicis_master_and_unknown_names_stop_the_run():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("NSEScripMaster.txt", '"Token", "ShortName", "Series", "ExchangeCode"\n'
                                         '"2885", "RELIND", "EQ", "RELIANCE"\n"9", "RELWAR", "W1", "RELIANCE"\n')
    assert bh.stock_codes(["RELIANCE"], buf.getvalue()) == {"RELIANCE": "RELIND"}
    with pytest.raises(bh.BreezeError, match="NOPE"):
        bh.stock_codes(["NOPE"], buf.getvalue())


def test_sample_reports_what_came_back_and_stores_nothing(api):
    out = bh.sample(api, date(2026, 3, 31), log=quiet)
    assert out["recent"]["failures"] == [] and {s["symbol"] for s in out["five_years_ago"]["series"]} == {
        "NIFTY", "BANKNIFTY", "SENSEX", "RELIANCE"}


def test_days_without_minute_bars_are_asked_again(lake, api, fake):
    real = fake.__call__

    def holey(url, headers, body=None):
        status, raw = real(url, headers, body)
        out = json.loads(raw)
        if "interval=1minute" in url:
            out["Success"] = [r for r in out["Success"] if not r["datetime"].startswith("2026-01-20")]
        return status, json.dumps(out).encode()

    api._send = holey
    bh.run(lake, api, nifty(), log=quiet)
    assert json.loads(lake.store.get(bh.LEDGER_KEY))["indices/nse_breeze/NIFTY/2026-01"]["to"] == "2026-01-19"
    api._send = real
    bh.run(lake, api, nifty(), log=quiet)
    assert lake.read_bars("nse_breeze", "NIFTY", "1m").num_rows == 44


def test_a_refused_daily_check_keeps_the_minute_bars(lake, api, fake):
    real = fake.__call__
    api._send = lambda url, h, body=None: ((200, b'{"Status": 400, "Error": "nope"}') if "interval=1day" in url
                                           else real(url, h, body))
    assert bh.run(lake, api, nifty(), log=quiet)["rows"] == 44


def test_an_old_empty_month_is_not_asked_again_unless_told(lake, api, fake):
    empty = (200, b'{"Success": [], "Status": 200, "Error": null}')
    api._send = lambda url, h, body=None: empty if "historicalcharts" in url else fake(url, h, body)
    assert bh.run(lake, api, nifty(), log=quiet)["empty"] == 1
    assert bh.run(lake, api, nifty(), log=quiet)["skipped"] == 1
    assert bh.run(lake, api, nifty(), log=quiet, retry_empty=True)["empty"] == 1


def test_a_bar_with_a_missing_price_is_left_out_not_the_month(lake, api, fake):
    real = fake.__call__

    def one_bad(url, headers, body=None):
        status, raw = real(url, headers, body)
        out = json.loads(raw)
        if "interval=1minute" in url and out["Success"]:
            out["Success"][0]["open"] = None
        return status, json.dumps(out).encode()

    api._send = one_bad
    rep = bh.run(lake, api, nifty(), log=quiet)
    assert rep["failed"] == 0 and rep["bad_bars"] > 0 and rep["rows"] + rep["bad_bars"] == 44
