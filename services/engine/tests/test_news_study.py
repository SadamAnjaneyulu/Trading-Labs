"""The news test on made up prices: it has to find a planted effect and stay silent without one."""
from datetime import date, timedelta

import numpy as np
import pytest

from engine import news_dates as nd
from engine import news_study as n

FIRST_DAY, DAYS = date(2022, 1, 3), 420


def weekdays(start=FIRST_DAY, count=DAYS):
    out, d = [], start
    while len(out) < count:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def release(kind, day, hour, minute, timed=True):
    zone = n.IST if kind == "rbi" else n.NY
    return n.Release(kind, day, n.stamp(day, hour, minute, zone) if timed else None)


def monthly(kind, hour, minute, weekday, count=18):
    """The first `weekday` on or after the 8th of each month."""
    out = []
    for i in range(count):
        d = date(2022 + i // 12, i % 12 + 1, 8)
        d += timedelta(days=(weekday - d.weekday()) % 7)
        out.append(release(kind, d, hour, minute))
    return out


def bars(name, effect=(), carry=(), seed=1, first=(8, 0), minutes=510, zone=n.NY):
    """Random minutes. `effect`: release times after which moves are 4 times as big for an hour.
    `carry`: release times after which the price keeps drifting the way it starts."""
    rng = np.random.default_rng(seed)
    t = np.concatenate([n.stamp(d, *first, zone) + 60 * np.arange(minutes) for d in weekdays()])
    step = rng.normal(0, 0.0004, len(t))
    for at in effect:
        i, z = np.searchsorted(t, at), np.searchsorted(t, at + 3600)
        step[i:z] *= 4
    for at in carry:
        i, z = np.searchsorted(t, at), np.searchsorted(t, at + 3600)
        step[i:z] += 0.001
    close = 15000 * np.exp(np.cumsum(step))
    open_ = np.r_[15000, close[:-1]]
    wick = np.abs(rng.normal(0, 0.0001, len(t)))
    return n.make(name, t, open_, np.maximum(open_, close) * (1 + wick), np.minimum(open_, close) * (1 - wick), close)


CPI = monthly("cpi", 8, 30, 1)


def one(b, items, kind, what, **kw):
    return n.run_try(b, items, n.Calendar(items), kind, what, **kw)


def test_138_tries():
    t = n.tries()
    assert len(t) == n.TRIES == len(set(t))
    assert sum(w.startswith("size") or w == "gap" for _, _, w in t) == 60


def test_finds_a_planted_move_and_its_direction():
    at = [r.at for r in CPI]
    r = one(bars("NQ", effect=at), CPI, "cpi", "size15")
    assert r["cases"] == 17 and r["p"] < 0.001 and r["times usual"] > 2.5      # the first month has no 20 days before
    f = one(bars("NQ", carry=at), CPI, "cpi", "follow_60")
    assert f["trade"] == "carry on" and f["p"] < 0.001 and f["money"] and f["Win Rate %"] == 100


def test_quiet_on_random_prices():
    b = bars("NQ")
    assert one(b, CPI, "cpi", "size60")["p"] > 0.01
    assert one(b, CPI, "cpi", "follow_close")["p"] > 0.01


def test_nothing_after_the_window_changes_the_result():
    at = [r.at for r in CPI]
    b = bars("NQ", effect=at)
    before = one(b, CPI, "cpi", "size15")
    rng = np.random.default_rng(5)
    for r in CPI:                                      # wreck the rest of each release day after the window
        i, z = b.span(r.at + 900, r.at + 8 * 3600)
        b.h[i:z] *= 1 + rng.random(z - i)
    after = one(b, CPI, "cpi", "size15")
    assert after["times usual"] == before["times usual"] and after["p"] == before["p"]


def test_comparison_days_have_no_release_and_oil_uses_other_weekdays():
    oil = [release("oil", d, 10, 30) for d in weekdays() if d.weekday() == 2]
    items = CPI + oil
    b = bars("NQ")
    got = n.cases(b, items, n.Calendar(items), "oil", "size60")
    assert len(got["events"]) > 60
    free = sum(d.weekday() != 2 for d in b.days)       # CPI at 08:30 is outside the 10:30 window
    assert 0.9 * (free - 20) <= len(got["pools"][0]) <= free
    wednesday_cpi = [release("cpi", date(2023, 2, 8), 8, 30)]
    calendar = n.Calendar(wednesday_cpi + oil)
    close = n.cases(b, wednesday_cpi + oil, calendar, "cpi", "follow_close")
    hour = n.cases(b, wednesday_cpi + oil, calendar, "cpi", "follow_60")
    assert len(close["pools"][0]) > 3 * len(hour["pools"][0]) > 0  # 4 other weekdays against Wednesdays only


def test_a_shifted_oil_release_is_not_tested_and_blocks_its_morning():
    late = [release("oil", date(2022, 6, 2), 0, 0, timed=False)]
    calendar = n.Calendar(late)
    assert n.cases(bars("NQ"), late, calendar, "oil", "size60")["skipped"] == {"no time": 1}
    at = lambda h, m: n.stamp(date(2022, 6, 2), h, m, n.NY)
    assert calendar.busy(at(10, 30), at(11, 30)) and not calendar.busy(at(8, 30), at(9, 30))


def test_india_gap_is_the_first_open_after_the_release():
    b = bars("NIFTY", first=(9, 15), minutes=375, zone=n.IST)
    r = release("cpi", date(2022, 3, 8), 8, 30)        # Tuesday 18:00 in India
    assert n.event_day(b, r, "gap") == date(2022, 3, 9)
    assert n.event_day(b, r, "size15") == date(2022, 3, 8)
    k = int(np.searchsorted(b.t, n.stamp(date(2022, 3, 9), 9, 15, n.IST)))
    b.o[k] = b.c[k - 1] * 1.01                          # made up days run on without a gap, so plant one
    seen = n.gap(b, date(2022, 3, 9))
    assert seen.start < r.at < seen.end and seen.value >= 0
    trade = n.gap_follow(b, date(2022, 3, 9), "1015")
    assert trade is not None and trade.end == n.stamp(date(2022, 3, 9), 10, 15, n.IST)


def test_holm_and_newer_days_need_the_same_side():
    assert n.holm([0.001, 0.5, 0.01], 138) == pytest.approx([0.138, 1.0, 1.0])
    b = bars("NQ", carry=[r.at for r in CPI])
    assert not one(b, CPI, "cpi", "follow_60", side=-1)["money"]


def test_newer_days_only_run_what_passed():
    at = [r.at for r in CPI]
    loaded = []

    def bars_of(name):
        loaded.append(name)
        return bars(name, effect=at)

    older = {"tries": [{"release": "cpi", "market": "NQ", "what": "size15", "passed": True},
                       {"release": "cpi", "market": "ES", "what": "size15", "passed": False}]}
    out = n.run(bars_of, CPI, older)
    assert [r["what"] for r in out] == ["size15"] and loaded == ["NQ"] and out[0]["passed"]


def test_release_days_drop_revisions_and_keep_oil_times():
    page = 'x/archive/2026/2026_01_07/wpsr_2026_01_07.php y/archive/2026/2026_01_22/wpsr_2026_01_22.php'
    assert nd.eia_days(page) == [date(2026, 1, 7), date(2026, 1, 22)]
    saved = {kind: "File Created: 2026-12-01\n" + "\n".join(nd.NOT_RELEASES[kind].split()) + "\n2022-03-10\n"
             for kind in nd.MONTHLY}
    saved["oil"] = "archive/2020/2020_01_08/wpsr_ archive/2026/2026_01_08/wpsr_"
    saved["fed"] = " ".join(f"monetary{d:%Y%m%d}a" for d, _ in nd.listed(nd.FED, "14:00"))
    rows = nd.collect(saved.__getitem__)
    assert [d for k, d, _ in rows if k == "cpi"] == [date(2022, 3, 10), date(2026, 12, 10)]
    assert ("oil", date(2020, 1, 8), "10:30") in rows and ("oil", date(2026, 1, 8), "") in rows
    assert ("rbi", date(2022, 5, 4), "14:00") in rows and ("fed", date(2026, 12, 9), "14:00") in rows


def test_both_runs_go_through_the_stored_bars(tmp_path, monkeypatch, capsys):
    """main() against a real local lake (bitcoin, which is downloaded, is stood in)."""
    import json
    from datetime import datetime, timezone

    import pyarrow as pa

    from engine import binance
    from engine.lake import BARS_SCHEMA, Lake

    def table(first, days, zone, hour, minute, minutes):
        t = np.concatenate([n.stamp(d, hour, minute, zone) + 60 * np.arange(minutes) for d in weekdays(first, days)])
        at = [datetime.fromtimestamp(int(x), timezone.utc) for x in t]
        price = 15000 * np.exp(np.cumsum(np.random.default_rng(len(t)).normal(0, 0.0004, len(t))))
        price = price.astype(float)
        cols = {"ts": at, "session_date": [a.astimezone(zone).date() for a in at], "open": price,
                "high": price * 1.0002, "low": price * 0.9998, "close": price * 1.0001, "volume": np.ones(len(t)),
                "open_interest": np.zeros(len(t))}
        return pa.table({f.name: pa.array(cols[f.name], f.type) for f in BARS_SCHEMA}, schema=BARS_SCHEMA)

    lake = Lake(str(tmp_path / "lake"))
    for first in (date(2023, 1, 2), date(2025, 7, 10)):
        for name in ("NQ", "ES"):
            lake.write_bars(table(first, 50, n.NY, 8, 0, 510), "cme", f"{name}_RAW", "1m")
        for name in n.INDIA:
            market = "bse" if name == "SENSEX" else "nse"
            lake.write_bars(table(first, 50, n.IST, 9, 15, 375), market, name, "1m")
    asked = []

    def btc(market, symbol, timeframe, start, end):
        asked.append((start[:10], end[:10]))
        return table(date.fromisoformat(start[:10]), 50, n.NY, 0, 0, 1440)

    monkeypatch.setattr(binance, "read_bars", btc)
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path / "lake"))
    older, newer = tmp_path / "older.json", tmp_path / "newer.json"
    n.main(["older", str(older)])
    got = json.loads(older.read_text())
    assert len(got["tries"]) == 138 and sum(r["cases"] > 0 for r in got["tries"]) > 40
    assert asked == [("2020-01-01", "2024-11-15")]
    for r in got["tries"]:
        r["passed"] = False
    got["tries"][0]["passed"] = True                      # open one try on the newer days
    older.write_text(json.dumps(got))
    n.main(["newer", str(newer), str(older)])
    assert len(json.loads(newer.read_text())["tries"]) == 1 and asked[-1] == ("2025-07-10", "2026-12-27")
    with pytest.raises(SystemExit):
        n.main(["newer", str(newer), str(older)])
