"""The US index futures downloader against simulated vendors: no network and no real prices."""
import json
import re
from datetime import date, datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit

import pyarrow as pa
import pytest

from engine import us_futures as uf
from engine.lake import Lake

# Two weeks of March 2026. Each session trades two minutes, at 17:00 the evening before and at 10:00 Chicago time.
DAYS = [date(2026, 3, d) for d in (2, 3, 4, 5, 6, 9, 10, 11)]
OLD, NEW = "ESH2026", "ESM2026"
# (old contract volume, new contract volume) per session: the new one overtakes on 5 March
VOLUME = dict(zip(DAYS, [(100, 1), (90, 5), (80, 20), (30, 70), (60, 40), (10, 90), (5, 95), (1, 99)]))
SPREAD = 50.0          # the new contract trades this much above the old one


def minutes(day):
    """The two UTC minutes of a session. Chicago is UTC-6 until 8 March 2026 and UTC-5 from then."""
    offset = 6 if day < date(2026, 3, 9) else 5
    before = day - timedelta(days=3 if day.weekday() == 0 else 1)
    evening = datetime(before.year, before.month, before.day, 17, tzinfo=timezone.utc) + timedelta(hours=offset)
    if day.weekday() == 0:                                  # Monday's session opens on Sunday evening
        evening = datetime(day.year, day.month, day.day, 17, tzinfo=timezone.utc) - timedelta(days=1, hours=-offset)
    return evening, datetime(day.year, day.month, day.day, 10, tzinfo=timezone.utc) + timedelta(hours=offset)


def bar(day, contract):
    price = 6000.0 + DAYS.index(day) * 10 + (SPREAD if contract == NEW else 0)
    half = VOLUME[day][contract == NEW] / 2
    return [(ts, price, price + 1, price - 1, price + 0.25, half) for ts in minutes(day)]


def table(days=DAYS, priority=0):
    rows = [(c, ts.strftime("%Y-%m-%dT%H:%M:%S.000000000Z"), o, h, low, close, v, priority)
            for d in days for c in (OLD, NEW) for ts, o, h, low, close, v in bar(d, c)]
    cols = list(zip(*rows))
    return pa.table(dict(zip(("contract", "ts", "open", "high", "low", "close", "volume", "priority"), map(list, cols))))


def test_contract_labels_take_the_year_from_when_they_traded():
    assert uf.contract_label("ES", "ESZ6", date(2026, 10, 1)) == "ESZ2026"
    assert uf.contract_label("ES", "ESH7", date(2026, 12, 20)) == "ESH2027"
    assert uf.contract_label("ES", "ESZ6", date(2016, 10, 1)) == "ESZ2016"
    assert uf.contract_label("ES", "ESH6-ESM6", date(2026, 1, 1)) is None
    assert uf.contract_label("ES", "MESH6", date(2026, 1, 1)) is None


def test_only_the_uncovered_dates_are_asked_for_year_by_year():
    assert uf.missing([], date(2024, 6, 1), date(2026, 2, 1)) == [
        (date(2024, 6, 1), date(2025, 1, 1)), (date(2025, 1, 1), date(2026, 1, 1)), (date(2026, 1, 1), date(2026, 2, 1))]
    assert uf.missing([(date(2025, 1, 1), date(2025, 7, 1))], date(2025, 3, 1), date(2025, 9, 1)) == [
        (date(2025, 7, 1), date(2025, 9, 1))]
    assert uf.missing([(date(2025, 1, 1), date(2025, 7, 1))], date(2025, 2, 1), date(2025, 6, 1)) == []


def test_the_roll_uses_the_session_before_and_never_goes_back():
    volume = {d: {OLD: a, NEW: b} for d, (a, b) in VOLUME.items()}
    got = uf.roll_schedule(DAYS, volume)
    # 5 March is the first session where the new contract traded more, so it is used from 6 March.
    assert [c for _, c, _ in got] == [OLD, OLD, OLD, NEW, NEW, NEW, NEW]
    assert got[3][0] == date(2026, 3, 6) and not any(f for *_, f in got)


def test_a_contract_that_stops_trading_is_left_and_flagged():
    d = DAYS[:3]
    got = uf.roll_schedule(d, {d[0]: {OLD: 9, NEW: 1}, d[1]: {OLD: 9, NEW: 1}, d[2]: {NEW: 1}})
    assert got == [(d[1], OLD, False), (d[2], NEW, True)]


def test_sessions_shifted_prices_and_traded_prices():
    adjusted, traded, report = uf.continuous(table(), date(2026, 3, 1), date(2026, 3, 12))
    a, t = adjusted.to_pydict(), traded.to_pydict()
    # the first session only sets the volume; the evening bar belongs to the next date, in both clock regimes
    assert sorted(set(a["session_date"])) == DAYS[1:]
    assert a["ts"][0] == datetime(2026, 3, 2, 23, tzinfo=timezone.utc)
    assert datetime(2026, 3, 8, 22, tzinfo=timezone.utc) in a["ts"] and a["session_date"][a["ts"].index(
        datetime(2026, 3, 8, 22, tzinfo=timezone.utc))] == date(2026, 3, 9)
    assert report["rolls"] == [{"session": "2026-03-06", "from": OLD, "to": NEW, "gap": SPREAD, "forced": False}]
    # older bars move up by the gap, the current contract's stay as traded
    assert [x - y for x, y in zip(a["close"], t["close"])] == [SPREAD] * 6 + [0.0] * 8
    steps = {a["session_date"][i]: a["open"][i] for i in range(len(a["open"]))}
    assert [steps[d] for d in DAYS[1:]] == [6000 + SPREAD + 10 * i for i in range(1, 8)]     # no jump at the roll


def test_later_data_does_not_change_earlier_choices():
    short = uf.continuous(table(DAYS[:5]), date(2026, 3, 1), date(2026, 3, 12))[1].to_pydict()
    full = uf.continuous(table(), date(2026, 3, 1), date(2026, 3, 12))[1].to_pydict()
    assert full["close"][:len(short["close"])] == short["close"]


def test_part_days_at_the_ends_of_a_download_are_left_out():
    adjusted, _, _ = uf.continuous(table(), date(2026, 3, 2), date(2026, 3, 11))
    assert sorted(set(adjusted.to_pydict()["session_date"])) == DAYS[2:-1]


def test_a_roll_without_a_shared_minute_stops_instead_of_guessing():
    t = table().to_pylist()
    apart = [r for r in t if not (r["contract"] == NEW and r["ts"] < "2026-03-05T22")]
    apart += [{**r, "contract": NEW, "ts": r["ts"].replace(":00:00.", ":01:00.")}
              for r in t if r["contract"] == NEW and r["ts"] < "2026-03-05T22"]
    with pytest.raises(uf.FuturesError, match="never traded in the same minute"):
        uf.continuous(pa.Table.from_pylist(apart), date(2026, 3, 1), date(2026, 3, 12))


class FakeDatabento:
    IDS = {OLD: (101, "ESH6"), NEW: (102, "ESM6")}

    def __init__(self, price="1.5"):
        self.calls, self.price = [], price

    def __call__(self, method, url, headers, body):
        path = urlsplit(url).path.rsplit("/", 1)[1]
        form = {k: v[0] for k, v in parse_qs(body.decode()).items()}
        self.calls.append((path, form))
        assert headers["Authorization"].startswith("Basic ")
        if path == "metadata.get_cost":
            return 200, {}, self.price.encode()
        if path == "symbology.resolve":
            return 200, {}, json.dumps({"result": {str(i): [{"d0": form["start_date"], "d1": form["end_date"], "s": s}]
                                                   for i, s in self.IDS.values()}}).encode()
        lines = ["ts_event,rtype,publisher_id,instrument_id,open,high,low,close,volume"]
        for d in DAYS:
            for c, (ident, _) in self.IDS.items():
                for ts, o, h, low, close, v in bar(d, c):
                    if form["start"] <= str(ts.date()) < form["end"]:
                        lines.append(f"{ts:%Y-%m-%dT%H:%M:%S}.000000000Z,33,1,{ident},{o:.9f},{h:.9f},{low:.9f},"
                                     f"{close:.9f},{int(v)}")
        return 200, {}, ("\n".join(lines) + "\n").encode()


SPAN = (date(2026, 3, 1), date(2026, 3, 12))


def test_a_download_over_the_cap_spends_nothing(tmp_path):
    lake, fake = Lake(str(tmp_path)), FakeDatabento("60")
    api = uf.Databento("key", fake)
    with pytest.raises(uf.FuturesError, match="cap"):
        uf.databento_download(lake, api, ["ES", "NQ"], *SPAN, max_cost=100, log=lambda _: None)
    assert [p for p, _ in fake.calls] == ["metadata.get_cost"] * 2
    assert lake.store.list("raw/") == []


def test_what_was_paid_for_is_kept_counted_and_not_bought_again(tmp_path):
    lake, fake, said = Lake(str(tmp_path)), FakeDatabento(), []
    api = uf.Databento("very-secret", fake)
    uf.databento_download(lake, api, ["ES"], *SPAN, log=said.append)
    bought = [p for p, _ in fake.calls].count("timeseries.get_range")
    uf.databento_download(lake, api, ["ES"], *SPAN, log=said.append)
    assert bought == [p for p, _ in fake.calls].count("timeseries.get_range") == 1
    assert uf._spent(lake) == 1.5
    out = uf.build(lake, ["ES"], log=said.append)
    assert out["ES"]["rolls"] == 1 and out["ES"]["sessions"] == 7
    stored = lake.read_bars("cme", "ES", "1m").to_pydict()
    raw = lake.read_bars("cme", "ES_RAW", "1m").to_pydict()
    assert len(stored["close"]) == len(raw["close"]) == 14
    assert stored["close"][0] - raw["close"][0] == SPREAD
    # logs are public: no key and no price
    assert not any("very-secret" in line or re.search(r"\b6\d{3}\.\d", line) for line in said)


def test_the_plan_only_asks_for_quotes(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    monkeypatch.setenv("DATABENTO_API_KEY", "key")
    fake = FakeDatabento()
    assert uf.main(["plan", "--roots", "es", "--start", "2026-03-01", "--end", "2026-03-12"], send=fake) == 0
    assert [p for p, _ in fake.calls] == ["metadata.get_cost"]
    assert fake.calls[0][1]["symbols"] == "ES.c.0,ES.c.1"
    assert "quoted $1.50" in capsys.readouterr().out


class FakeMassive:
    def __init__(self, next_host=uf.MASSIVE):
        self.calls, self.next_host = [], next_host

    def __call__(self, method, url, headers, body):
        parts = urlsplit(url)
        q = {k: v[0] for k, v in parse_qs(parts.query).items()}
        self.calls.append((parts.path, q))
        assert headers == {"Authorization": "Bearer key"}
        if parts.path.endswith("/contracts"):
            results = [{"ticker": t, "last_trade_date": last} for t, last in
                       (("ESH6", "2026-03-20"), ("ESM6", "2026-06-19"), ("ESH6-ESM6", "2026-03-20"))]
            return 200, {}, json.dumps({"results": results}).encode()
        contract = OLD if parts.path.endswith("/ESH6") else NEW
        rows = [{"window_start": int(ts.timestamp()) * 10**9, "open": o, "high": h, "low": low, "close": c, "volume": v}
                for d in DAYS for ts, o, h, low, c, v in bar(d, contract)
                if q.get("window_start.gte", "") <= str(ts.date()) < q.get("window_start.lt", "9999")]
        if q.get("page") != "2":                                           # two pages per window
            return 200, {}, json.dumps({"results": rows[:3], "next_url":
                                        f"{self.next_host}{parts.path}?{parts.query}&page=2"}).encode()
        return 200, {}, json.dumps({"results": rows[3:]}).encode()


def test_massive_contracts_are_downloaded_once_and_built(tmp_path):
    lake, fake = Lake(str(tmp_path)), FakeMassive()
    api = uf.Massive("key", fake, sleep=lambda _: None)
    assert uf.massive_download(lake, api, ["ES"], *SPAN, log=lambda _: None)["windows"] == 2
    assert uf.massive_download(lake, api, ["ES"], *SPAN, log=lambda _: None)["windows"] == 0
    assert uf.build(lake, ["ES"], log=lambda _: None)["ES"]["rolls"] == 1
    assert lake.read_bars("cme", "ES", "1m").num_rows == 14


def test_the_massive_key_is_not_sent_to_another_host(tmp_path):
    api = uf.Massive("key", FakeMassive(next_host="https://elsewhere.example"), sleep=lambda _: None)
    with pytest.raises(uf.FuturesError, match="another host"):
        uf.massive_download(Lake(str(tmp_path)), api, ["ES"], *SPAN, log=lambda _: None)


def test_one_source_tops_up_the_other(tmp_path):
    lake = Lake(str(tmp_path))
    uf.databento_download(lake, uf.Databento("key", FakeDatabento()), ["ES"], date(2026, 3, 1), date(2026, 3, 7),
                          log=lambda _: None)
    uf.massive_download(lake, uf.Massive("key", FakeMassive(), sleep=lambda _: None), ["ES"], date(2026, 3, 5),
                        date(2026, 3, 12), log=lambda _: None)
    out = uf.build(lake, ["ES"], log=lambda _: None)["ES"]
    assert (out["sessions"], out["rows"], out["rolls"]) == (7, 14, 1)


def test_a_rebuilt_series_replaces_the_old_one(tmp_path):
    lake = Lake(str(tmp_path))
    bars = uf.continuous(table(), date(2026, 3, 1), date(2026, 3, 12))[0]
    lake.replace_bars(bars, "cme", "ES", "1m")
    lake.replace_bars(bars.slice(0, 4), "cme", "ES", "1m")
    assert lake.read_bars("cme", "ES", "1m").num_rows == 4
    next_year = bars.slice(0, 2).set_column(1, "session_date", pa.array([date(2027, 1, 4)] * 2, pa.date32()))
    lake.replace_bars(next_year, "cme", "ES", "1m")
    assert lake.years("cme", "ES", "1m") == [2027]


def test_an_unexpected_error_never_echoes_what_the_vendor_sent(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    monkeypatch.setenv("DATABENTO_API_KEY", "key")

    def send(method, url, headers, body):
        if url.endswith("metadata.get_cost"):
            return 200, {}, b"1"
        return 200, {}, b"ts_event,instrument_id,open,high,low,close,volume\nx,101,secret-price,1,1,1,1\n"

    assert uf.main(["download", "--roots", "ES", "--start", "2026-03-01", "--end", "2026-03-12"], send=send) == 1
    assert "secret-price" not in capsys.readouterr().out
