"""The Groww history downloader against a simulated Groww: no network and no real prices.

The response shapes are the ones real calls returned on 2026-12-21: candles are
[IST timestamp, open, high, low, close, volume, open interest], with null prices on some pre-open rows of a stock
and null volume on index rows.
"""
import gzip
import hashlib
import http.client
import io
import json
from datetime import date, datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine import groww_history as gh
from engine.lake import Lake

INSTRUMENTS = """exchange,exchange_token,trading_symbol,groww_symbol,name,instrument_type,segment,series,isin,underlying_symbol,expiry_date
NSE,1,RELIANCE,NSE-RELIANCE,Reliance,EQ,CASH,EQ,INE002A01018,,
NSE,2,M&M,NSE-M&M,Mahindra,EQ,CASH,EQ,INE101A01026,,
NSE,3,TINY,NSE-TINY,Tiny,EQ,CASH,BE,INE000000001,,
NSE,4,NIFTYBEES,NSE-NIFTYBEES,Nifty ETF,EQ,CASH,EQ,INF204KB14I2,,
NSE,5,SMALLCO,NSE-SMALLCO,SME,EQ,CASH,SM,INE000000002,,
BSE,6,RELIANCE,BSE-RELIANCE,Reliance,EQ,CASH,A,INE002A01018,,
NSE,7,NIFTY,NSE-NIFTY,Nifty 50,IDX,CASH,,NIFTY,,
NSE,8,RELIANCE26DECFUT,NSE-RELIANCE-29Dec26-FUT,Reliance,FUT,FNO,,,RELIANCE,2026-12-29
NSE,9,NIFTY27JANFUT,NSE-NIFTY-28Jan27-FUT,Nifty,FUT,FNO,,,NIFTY,2027-01-28
NSE,10,NIFTY27JAN24000CE,NSE-NIFTY-28Jan27-24000-CE,Nifty,CE,FNO,,,NIFTY,2027-01-28
"""


class FakeGroww:
    """One stray pre-open row, two session minutes and one row after the close on every weekday asked for."""

    def __init__(self):
        self.calls, self.tokens, self.fail = [], 0, []
        self.approved = True
        self.expiries = {"NIFTY": ["2026-01-29"]}
        self.contracts = {("NIFTY", "2026-01-29"): [
            "NSE-NIFTY-29Jan26-FUT", "NSE-NIFTY-29Jan26-24000-CE", "NSE-NIFTY-29Jan26-24000-PE"]}
        self.listed_from = date(2025, 12, 1)            # F&O contracts have no rows before this
        self.daily_volume = {"NSE-RELIANCE": (900, 900), "NSE-M&M": (100, 800), "NSE-TINY": (800, 100)}
        self.edit = lambda symbol, rows: rows

    def __call__(self, method, url, headers, body):
        parts = urlsplit(url)
        q = {k: v[0] for k, v in parse_qs(parts.query).items()}
        if url.endswith("instrument.csv"):
            return 200, {}, INSTRUMENTS.encode()
        if parts.path.endswith("/token/api/access"):
            sent = json.loads(body)
            assert headers["Authorization"] == "Bearer key"
            assert sent["checksum"] == hashlib.sha256(("secret" + sent["timestamp"]).encode()).hexdigest()
            if not self.approved:
                return 400, {}, b'{"status":"FAILURE","error":{"code":"GA005","message":"not approved"}}'
            self.tokens += 1
            return 200, {}, json.dumps({"token": f"tok{self.tokens}"}).encode()
        assert headers["Authorization"] == f"Bearer tok{self.tokens}" and headers["X-API-VERSION"] == "1.0"
        self.calls.append((parts.path.rsplit("/", 1)[1], q))
        if self.fail:
            return self.fail.pop(0)
        return 200, {}, json.dumps({"status": "SUCCESS", "payload": self.payload(self.calls[-1][0], q)}).encode()

    def payload(self, kind, q):
        if kind == "expiries":
            assert int(q["year"]) <= 2026, "Groww refuses a year in the future"
            month = f"{q['year']}-{int(q['month']):02d}"
            return {"expiries": [e for e in self.expiries.get(q["underlying_symbol"], []) if e.startswith(month)]}
        if kind == "contracts":
            return {"contracts": self.contracts[q["underlying_symbol"], q["expiry_date"]]}
        symbol = q["groww_symbol"]
        a, b = date.fromisoformat(q["start_time"][:10]), date.fromisoformat(q["end_time"][:10])
        assert (b - a).days < 30 or q["candle_interval"] == "1day"
        if q["segment"] == "FNO":
            a = max(a, self.listed_from)
        days = [a + timedelta(days=i) for i in range((b - a).days + 1)]
        days = [d for d in days if d.weekday() < 5]
        if q["candle_interval"] == "1day":
            early, late = self.daily_volume.get(symbol, (10, 10))
            return {"candles": [[f"{d}T00:00:00", None, 12.0, 9.0, 10.0, early if d.year < 2026 else late, None]
                                for d in days]}
        oi = 50 if q["segment"] == "FNO" else None
        volume = None if symbol in ("NSE-NIFTY", "NSE-BANKNIFTY", "BSE-SENSEX") else 100
        rows = []
        for d in days:
            rows += [[f"{d}T09:00:00", None, None, None, None, 7, None],
                     [f"{d}T09:15:00", 10.0, 12.0, 9.0, 11.0, volume, oi],
                     [f"{d}T09:16:00", 11.0, 12.0, 10.0, 11.5, volume, oi],
                     [f"{d}T15:59:00", 11.5, 11.5, 11.5, 11.5, volume, oi]]
        return {"candles": self.edit(symbol, rows)}


@pytest.fixture
def fake():
    return FakeGroww()


@pytest.fixture
def api(fake):
    api = gh.GrowwApi("key", "secret", send=fake, per_second=1e9, sleep=lambda s: None)
    api.today = date(2026, 12, 21)
    return api


@pytest.fixture
def lake(tmp_path):
    return Lake(str(tmp_path / "lake"))


def run(lake, api, jobs, start=date(2026, 1, 1), end=date(2026, 1, 9)):
    return gh.GrowwRunner(lake, api, start, end, workers=2, log=lambda *_: None).run(jobs)


def index_job():
    return gh.Job("indices", "nse", "NIFTY", "NSE-NIFTY", "CASH")


def stock_job():
    return gh.Job("stocks", "nse", "RELIANCE", "NSE-RELIANCE", "CASH")


def option_job(expiry="2026-01-29"):
    return gh.Job("options", "nse", "NIFTY", "NIFTY", "FNO", expiry)


def future_job(expiry="2026-01-29"):
    return gh.Job("futures", "nse", f"NIFTY_FUT_{expiry}", "NIFTY", "FNO", expiry)


def times(table):
    return sorted({t.astimezone(gh.IST).strftime("%H:%M") for t in table["ts"].to_pylist()})


def raw_lines(lake, prefix):
    out = []
    for key, _ in lake.store.list("raw/groww/" + prefix):
        out += [json.loads(x) for x in gzip.decompress(lake.store.get(key)).decode().splitlines()]
    return out


# ---------------------------------------------------------------- login and errors
def test_an_expired_token_is_renewed_once(api, fake):
    params = {"exchange": "NSE", "underlying_symbol": "NIFTY", "year": 2026, "month": 1}
    api.get("historical/expiries", params)
    fake.fail = [(401, {}, b'{"status":"FAILURE","error":{"code":"GA005","message":"expired"}}')]
    assert api.get("historical/expiries", params) == {"expiries": ["2026-01-29"]}
    assert fake.tokens == 2


def test_an_unapproved_key_stops_with_what_to_do(api, fake):
    fake.approved = False
    with pytest.raises(gh.GrowwAuthError, match="api-keys"):
        api.get("historical/expiries", {})


def test_rate_limits_and_server_timeouts_are_retried_and_slow_the_pace(fake):
    waits = []
    api = gh.GrowwApi("key", "secret", send=fake, per_second=10, sleep=waits.append)
    fake.fail = [(429, {"Retry-After": "7"}, b""),
                 (500, {}, b'{"status":"FAILURE","error":{"code":"GA000","message":"timeout"}}')]
    out = api.get("historical/expiries", {"underlying_symbol": "NIFTY", "year": 2026, "month": 1})
    assert out["expiries"] == ["2026-01-29"] and 7 in waits and api.gap > 0.1


def test_entity_not_found_means_no_data_and_a_bad_request_is_an_error(api, fake):
    fake.fail = [(404, {}, b'{"status":"FAILURE","error":{"code":"GA004","message":"no"}}')]
    assert api.get("historical/candles", {}) is None
    fake.fail = [(400, {}, b'{"status":"FAILURE","error":{"code":"GA001","message":"bad"}}')]
    with pytest.raises(gh.GrowwError, match="GA001: bad.*historical/candles.*symbol"):
        api.get("historical/candles", {"groww_symbol": "NSE-X"})


# ---------------------------------------------------------------- instruments and planning
def test_only_company_shares_on_nse_can_be_ranked(api):
    assert gh.parse_instruments(api.instruments()) == {
        "RELIANCE": "NSE-RELIANCE", "M&M": "NSE-M&M", "TINY": "NSE-TINY"}


def test_stocks_are_the_most_traded_of_each_calendar_year(lake, api):
    shares = {"RELIANCE": "NSE-RELIANCE", "M&M": "NSE-M&M", "TINY": "NSE-TINY"}
    u = gh.universe(lake, api, shares, date(2025, 1, 1), date(2026, 1, 9), top=2, log=lambda *_: None)
    assert [y["symbols"] for y in u["years"]] == [["RELIANCE", "TINY"], ["RELIANCE", "M&M"]]
    assert u["symbols"] == ["M&M", "RELIANCE", "TINY"]


def test_expiries_that_cannot_be_listed_stop_the_plan_instead_of_being_skipped(lake, fake):
    api = gh.GrowwApi("key", "secret", send=fake, per_second=1e9, sleep=lambda s: None)
    fake.fail = [(500, {}, b'{"status":"FAILURE","error":{"code":"GA000","message":"timeout"}}')] * 20
    with pytest.raises(gh.GrowwError, match="did not answer"):
        gh.plan(["futures"], lake, api, date(2026, 1, 1), date(2026, 1, 9))


def test_plan_lists_one_job_per_index_future_and_option_expiry(lake, api):
    jobs = gh.plan(["indices", "futures", "options", "stocks"], lake, api, date(2026, 1, 1), date(2026, 1, 9),
                   {"M&M": "NSE-M&M"})
    assert [j.key for j in jobs] == [
        "indices/nse/NIFTY", "indices/nse/BANKNIFTY", "indices/bse/SENSEX", "futures/nse/NIFTY_FUT_2026-01-29",
        "futures/nse/NIFTY_FUT_2027-01-28", "stocks/nse/M_M", "options/nse/NIFTY/2026-01-29",
        "options/nse/NIFTY/2027-01-28"]


# ---------------------------------------------------------------- what is stored
def test_every_priced_row_is_kept_and_rows_outside_market_hours_are_counted(lake, api):
    rep = run(lake, api, [index_job()], end=date(2026, 1, 2))
    bars = lake.read_bars("nse", "NIFTY", "1m")
    assert rep["done"] == 1 and times(bars) == ["09:15", "09:16", "15:59"]     # the 09:00 row has no price
    assert bars["volume"].to_pylist() == [0.0] * 6                             # an index has no volume
    day = json.loads(lake.store.get("quality/indices/nse/NIFTY.json"))["days"]["2026-01-01"]
    assert day == {"off_session": 1, "no_price": 1, "missing_minutes": 373}


def test_a_pre_open_row_with_a_price_stays_in_the_clean_bars(lake, api, fake):
    fake.edit = lambda s, rows: [r if r[1] is not None else [r[0], 10.0, 10.0, 10.0, 10.0, 7, None] for r in rows]
    run(lake, api, [stock_job()], end=date(2026, 1, 2))
    assert times(lake.read_bars("nse", "RELIANCE", "1m"))[0] == "09:00"


@pytest.mark.parametrize("day, fno, outside", [
    (date(2026, 7, 31), True, 3), (date(2026, 8, 3), True, 2), (date(2026, 12, 7), True, 1),
    (date(2026, 12, 7), False, 3)])
def test_what_counts_as_market_hours_follows_the_exchange_timings_of_the_day(lake, api, fake, day, fno, outside):
    fake.listed_from = date(2026, 1, 1)
    fake.edit = lambda s, rows: [[f"{rows[0][0][:10]}T{h}:00", 10.0, 12.0, 9.0, 11.0, 1, 1]
                                 for h in ("09:15", "15:30", "15:40", "15:45")]
    job = future_job(str(day + timedelta(days=20))) if fno else stock_job()
    fake.contracts["NIFTY", job.expiry] = ["NSE-NIFTY-29Jan26-FUT"]
    run(lake, api, [job], start=day, end=day)
    report = json.loads(lake.store.get(f"quality/{job.key}.json"))
    assert lake.read_bars("nse", job.symbol, "1m").num_rows == 4 and report["days"][str(day)]["off_session"] == outside


def test_a_future_is_walked_back_from_its_expiry_until_it_has_no_rows(lake, api, fake):
    run(lake, api, [future_job()], start=date(2020, 1, 1), end=date(2026, 2, 27))
    bars = lake.read_bars("nse", "NIFTY_FUT_2026-01-29", "1m")
    assert bars["session_date"].to_pylist()[0] == date(2025, 12, 1) and bars["open_interest"][0].as_py() == 50
    starts = [q["start_time"][:10] for k, q in fake.calls if k == "candles"]
    assert len(starts) == 4 and max(q["end_time"][:10] for k, q in fake.calls if k == "candles") == "2026-01-29"


def test_options_of_one_expiry_go_into_one_file_with_strike_and_side(lake, api, fake):
    rep = run(lake, api, [option_job()], start=date(2025, 12, 1), end=date(2026, 2, 27))
    key = "options/market=nse/underlying=NIFTY/expiry=2026-01-29/data.parquet"
    t = pq.read_table(io.BytesIO(lake.store.get(key)))
    assert rep["done"] == 1 and set(t["right"].to_pylist()) == {"C", "P"} and set(t["strike"].to_pylist()) == {24000.0}
    assert set(t["expiry"].to_pylist()) == {date(2026, 1, 29)} and times(t) == ["09:15", "09:16", "15:59"]
    assert not any(q.get("groww_symbol", "").endswith("FUT") for _, q in fake.calls)


def test_the_contract_list_of_an_expired_expiry_is_asked_for_once(lake, api, fake):
    gh.contracts(lake, api, "nse", "NIFTY", "2026-01-29")
    gh.contracts(lake, api, "nse", "NIFTY", "2026-01-29")
    assert [k for k, _ in fake.calls] == ["contracts"]


def test_a_second_run_skips_finished_jobs_and_adds_new_days_to_live_ones(lake, api, fake):
    jobs = [stock_job(), option_job()]
    run(lake, api, jobs, start=date(2026, 1, 1), end=date(2026, 1, 9))
    before = len(fake.calls)
    assert run(lake, api, jobs, end=date(2026, 1, 9))["skipped"] == 2 and len(fake.calls) == before
    run(lake, api, jobs, end=date(2026, 1, 16))
    later = [q["start_time"][:10] for k, q in fake.calls[before:] if k == "candles"]
    assert set(later) == {"2026-01-10"}
    key = "options/market=nse/underlying=NIFTY/expiry=2026-01-29/data.parquet"
    days = set(pq.read_table(io.BytesIO(lake.store.get(key)))["ts"].to_pylist())
    assert min(days).date() <= date(2026, 1, 1) and max(days).date() == date(2026, 1, 16)
    assert lake.read_bars("nse", "RELIANCE", "1m").num_rows == 12 * 3


def test_rebuild_remakes_bars_options_and_reports_without_groww(lake, api):
    run(lake, api, [stock_job(), option_job()])
    want = lake.read_bars("nse", "RELIANCE", "1m")
    quality = lake.store.get("quality/stocks/nse/RELIANCE.json")
    for prefix in ("bars/", "options/", "quality/", "catalog/"):
        for key, _ in lake.store.list(prefix):
            lake.store.delete(key)
    out = gh.rebuild(lake, log=lambda *_: None)
    assert out["failed"] == 0 and lake.read_bars("nse", "RELIANCE", "1m").equals(want)
    assert lake.store.get("quality/stocks/nse/RELIANCE.json") == quality and lake.store.list("options/")


def test_an_unapproved_key_stops_the_run_and_keeps_what_was_stored(lake, api, fake):
    run(lake, api, [stock_job()])
    fake.approved, api.token = False, None
    with pytest.raises(gh.GrowwAuthError):
        run(lake, api, [index_job()])
    assert "stocks/nse/RELIANCE" in json.loads(lake.store.get("groww/ledger.json"))


def test_the_sample_writes_nothing_to_the_bucket(lake, api, fake):
    fake.listed_from = date(2019, 1, 1)
    fake.expiries = {"NIFTY": ["2020-01-30", "2026-01-29"]}
    fake.contracts["NIFTY", "2020-01-30"] = ["NSE-NIFTY-30Jan20-FUT", "NSE-NIFTY-30Jan20-12000-CE"]
    out = gh.sample(api, gh.parse_instruments(api.instruments()), date(2026, 1, 16), log=lambda *_: None)
    assert out["recent"]["failed"] == 0 and out["2020"]["rows"] > 0 and lake.store.list("") == []


def test_contracts_of_next_year_come_from_the_instrument_list_because_groww_refuses_the_year(lake, api, fake):
    assert gh.expiries(api, "NIFTY", date(2026, 1, 1), date(2026, 12, 20)) == ["2026-01-29", "2027-01-28"]
    before = len(fake.calls)
    assert gh.contracts(lake, api, "nse", "NIFTY", "2027-01-28") == [
        "NSE-NIFTY-28Jan27-FUT", "NSE-NIFTY-28Jan27-24000-CE"]
    assert len(fake.calls) == before


def test_a_live_future_comes_from_the_instrument_list_because_the_contract_list_leaves_it_out(lake, api, fake):
    fake.expiries["NIFTY"] = ["2026-12-29"]
    fake.contracts["NIFTY", "2026-12-29"] = ["NSE-NIFTY-29Dec26-24000-CE"]
    api._instruments = (INSTRUMENTS + "NSE,11,NIFTY26DECFUT,NSE-NIFTY-29Dec26-FUT,Nifty,FUT,FNO,,,NIFTY,2026-12-29\n").encode()
    assert gh.contracts(lake, api, "nse", "NIFTY", "2026-12-29") == [
        "NSE-NIFTY-29Dec26-24000-CE", "NSE-NIFTY-29Dec26-FUT"]


def test_the_pace_recovers_after_a_rate_limit(fake):
    api = gh.GrowwApi("key", "secret", send=fake, per_second=10, sleep=lambda s: None)
    params = {"underlying_symbol": "NIFTY", "year": 2026, "month": 1}
    fake.fail = [(429, {}, b"")] * 3
    api.get("historical/expiries", params)
    assert api.gap > 0.19 and api.rate_limited == 3
    for _ in range(300):
        api.get("historical/expiries", params)
    assert api.gap == pytest.approx(0.1)


def test_a_run_stops_when_the_bucket_fills_up_while_it_is_running(lake, api):
    runner = gh.GrowwRunner(lake, api, date(2026, 1, 1), date(2026, 1, 9), workers=1, max_bytes=100,
                            log=lambda *_: None)
    runner.size_check_every = 0
    rep = runner.run([stock_job(), index_job()])
    assert rep["done"] == 1 and rep["unfinished"] == 1


MORE = """NSE,20,SOFTSME,NSE-SOFTSME,SME,EQ,CASH,SM,INE000000020,,
NSE,21,SOMEBOND,NSE-SOMEBOND,Bond,EQ,CASH,N1,INE000000021,,
BSE,22,ONLYBSE,BSE-ONLYBSE,Only BSE,EQ,CASH,X,INE000000022,,
NSE,23,NIFTYMIDCAP,NSE-NIFTYMIDCAP,Midcap,IDX,CASH,,NIFTYMIDCAP,,
NSE,24,NIFTYIT,NSE-NIFTYIT,IT,IDX,CASH,,NIFTYIT,,
NSE,25,NIFTYMIDCAPFUT,NSE-NIFTYMIDCAP-29Dec26-FUT,Midcap,FUT,FNO,,,NIFTYMIDCAP,2026-12-29
"""


@pytest.fixture
def wide(api):
    api._instruments = (INSTRUMENTS + MORE).encode()
    return api


def test_everything_else_is_every_other_share_etf_and_index_but_no_bonds_or_stock_derivatives(lake, wide, fake):
    fake.expiries["NIFTYMIDCAP"] = ["2026-01-27"]
    jobs = gh.plan(["other-indices", "other-futures", "other-options", "other-stocks"], lake, wide,
                   date(2026, 1, 1), date(2026, 1, 9))
    assert [j.key for j in jobs] == [
        "indices/nse/NIFTYIT", "indices/nse/NIFTYMIDCAP",
        "futures/nse/NIFTYMIDCAP_FUT_2026-01-27",
        "options/nse/NIFTYMIDCAP/2026-01-27",
        "stocks/nse/M_M", "stocks/nse/NIFTYBEES", "stocks/nse/RELIANCE", "stocks/nse/SMALLCO", "stocks/nse/SOFTSME",
        "stocks/nse/TINY",
        "stocks/bse/ONLYBSE"]


def test_all_runs_the_main_data_before_everything_else():
    assert gh.DATASETS == ("indices", "futures", "stocks", "options",
                           "other-indices", "other-futures", "other-options", "other-stocks")


def test_an_answer_cut_off_half_way_is_asked_for_again(api, fake):
    real, cut = api._send, [True]

    def send(method, url, headers, body):
        if "historical/expiries" in url and cut.pop() if cut else False:
            raise http.client.IncompleteRead(b"half")
        return real(method, url, headers, body)
    api._send = send
    params = {"underlying_symbol": "NIFTY", "year": 2026, "month": 1}
    assert api.get("historical/expiries", params) == {"expiries": ["2026-01-29"]}


def test_coverage_says_which_of_the_most_traded_stocks_are_saved_and_in_full(tmp_path):
    lake = Lake(str(tmp_path))

    def bars(symbol, *days):
        n = len(days)
        ts = [datetime(d.year, d.month, d.day, 3, 45, tzinfo=timezone.utc) for d in days]
        lake.write_bars(pa.table({"ts": pa.array(ts, pa.timestamp("us", tz="UTC")),
                                  "session_date": pa.array(list(days), pa.date32()),
                                  **{c: [100.0] * n for c in ("open", "high", "low", "close", "volume")},
                                  "open_interest": pa.nulls(n, pa.float64())}), "nse", symbol, "1m")

    bars("FULL", date(2020, 1, 1), date(2026, 12, 21))
    bars("LATE", date(2024, 5, 2), date(2026, 12, 21))
    bars("HALF", date(2020, 1, 1))                      # written, but the run was cut before it was recorded
    bars("NIFTY", date(2020, 1, 1))                     # an index, not one of the stocks
    lake.store.put(gh.UNIVERSE_KEY, json.dumps({
        "years": [{"from": "2020-01-01", "symbols": ["HALF", "FULL", "GONE"]},
                  {"from": "2026-01-01", "symbols": ["SBIN", "FULL", "LATE"]}],
        "symbols": ["FULL", "GONE", "HALF", "LATE", "SBIN"]}).encode())
    lake.store.put(gh.LEDGER_KEY, json.dumps({
        "stocks/nse/FULL": {"status": "done"}, "stocks/nse/LATE": {"status": "done"},
        "indices/nse/NIFTY": {"status": "done"}}).encode())

    out = gh.coverage(lake, date(2020, 1, 1))

    assert out["chosen"] == 5 and out["saved"] == 2 and out["half_saved"] == ["HALF"]
    assert out["from_the_start"] == 1 and out["started_later"] == 1 and out["stopped_trading"] == 0
    assert out["by_year"]["2026"] == {"listed": 3, "saved_of_top_100": 2, "saved_of_top_500": 2, "saved": 2,
                                      "top_missing": ["SBIN"]}
    assert out["dropped_from_latest_year"] == {"total": 2, "saved": 0}
    assert out["missing_by_latest_rank"] == ["SBIN", "GONE", "HALF"]
    assert "symbol=FULL" in str(lake.store.get("catalog/stats.json"))


def test_the_latest_years_most_traded_stocks_can_be_fetched_first():
    universe = {"symbols": ["AAA", "BBB", "GONE", "OLD", "ZZZ"],
                "years": [{"symbols": ["OLD", "AAA"]}, {"symbols": ["ZZZ", "GONE", "BBB", "AAA"]}]}
    shares = {s: f"NSE-{s}" for s in ("AAA", "BBB", "OLD", "ZZZ")}

    assert list(gh.chosen_stocks(universe, shares)) == ["AAA", "BBB", "OLD", "ZZZ"]
    assert list(gh.chosen_stocks(universe, shares, 3)) == ["ZZZ", "BBB"]   # rank order, GONE is no longer listed


def test_option_expiries_run_newest_first_and_far_dated_ones_last(lake, api, fake):
    fake.expiries = {"NIFTY": ["2026-01-29", "2026-12-17", "2026-12-24", "2026-12-31"]}
    api.today = date(2026, 12, 21)

    jobs = gh.plan(["options"], lake, api, date(2026, 1, 1), date(2026, 12, 20))

    assert [j.expiry for j in jobs if j.symbol == "NIFTY"] == [
        "2026-12-31", "2026-12-24", "2026-12-17", "2026-01-29", "2027-01-28"]


def test_india_vix_can_be_fetched_on_its_own_and_runs_first(lake, fake):
    api = gh.GrowwApi("key", "secret", send=fake, per_second=1e9, sleep=lambda s: None)
    api.today = date(2026, 12, 21)
    api._instruments = (INSTRUMENTS + "NSE,12,INDIAVIX,NSE-INDIAVIX,India VIX,IDX,CASH,,,,\n").encode()

    jobs = gh.plan(["vix", "options"], lake, api, date(2026, 1, 1), date(2026, 1, 9))

    assert jobs[0].key == "indices/nse/INDIAVIX" and jobs[0].groww == "NSE-INDIAVIX"
    assert all(j.dataset == "options" for j in jobs[1:])


def test_india_vix_is_planned_once_when_the_other_indices_are_asked_for_too(lake, wide):
    wide._instruments = wide.instruments() + b"NSE,12,INDIAVIX,NSE-INDIAVIX,India VIX,IDX,CASH,,,,\n"
    jobs = gh.plan(["vix", "other-indices"], lake, wide, date(2026, 1, 1), date(2026, 1, 9))
    keys = [j.key for j in jobs]
    assert len(keys) == len(set(keys))
    assert [j.symbol for j in jobs].count("INDIAVIX") == 1 and jobs[0].symbol == "INDIAVIX"


def test_a_totp_code_matches_the_published_example():
    # RFC 6238, SHA-1: the secret "12345678901234567890" at 59 seconds gives 94287082 (last six: 287082)
    assert gh.totp_code("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59) == "287082"
    assert gh.totp_code("gezd gnbv gy3t qojq gezd gnbv gy3t qojq", 59) == "287082"


def test_a_totp_key_logs_in_with_a_code_instead_of_an_approval(monkeypatch, fake):
    sent = []

    def send(method, url, headers, body):
        if url.endswith("/token/api/access"):
            sent.append((headers["Authorization"], json.loads(body)))
            return 200, {}, b'{"token": "session"}'
        return fake(method, url, headers, body)

    for k in ("GROWW_API_KEY", "GROWW_API_SECRET"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("GROWW_TOTP_TOKEN", "totp-token")
    monkeypatch.setenv("GROWW_TOTP_SECRET", "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")

    api = gh.GrowwApi.from_env(send=send, per_second=1e9, sleep=lambda s: None)
    api._token(None)

    auth, body = sent[0]
    assert auth == "Bearer totp-token"
    assert body["key_type"] == "totp" and len(body["totp"]) == 6 and set(body) == {"key_type", "totp"}
