"""The reel tests: the rules that are easy to get wrong, no peeking ahead, and one run over a made up lake."""
import math
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine import reel_study as rs
from engine.lake import BARS_SCHEMA, Lake


def weekdays(first: date, n: int) -> list:
    out, d = [], first
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def made_up(n: int, seed: int, first=date(2020, 1, 1)) -> rs.Days:
    rng = np.random.default_rng(seed)
    path = 10_000 * np.exp(np.cumsum(rng.normal(0, 0.0006, n * rs.MINUTES)))
    c = path.reshape(n, rs.MINUTES)
    o = np.r_[path[0], path[:-1]].reshape(n, rs.MINUTES) * (1 + rng.normal(0, 0.003, n))[:, None] ** np.r_[1, np.zeros(rs.MINUTES - 1)]
    h, l = np.maximum(o, c) * 1.0002, np.minimum(o, c) * 0.9998
    return rs.Days(weekdays(first, n), o, h, l, c, rng.integers(1, 100, (n, rs.MINUTES)).astype(float))


def test_holm_counts_every_try():
    assert rs.holm([0.001, 0.5], tries=59) == [pytest.approx(0.059), 1.0]
    assert rs.chance(np.full(100, 0.0)) == 1.0
    assert rs.chance(np.random.default_rng(1).normal(1, 1, 200), reps=2000) < 0.01


def test_expiry_days_follow_the_calendar_and_holidays():
    days = [d for d in weekdays(date(2023, 8, 28), 160) if d != date(2023, 9, 13)]     # a Wednesday holiday
    bank = rs.expiry_days(days, "BANKNIFTY")
    assert date(2023, 8, 31) in bank and date(2023, 9, 6) in bank
    assert date(2023, 9, 12) in bank                                  # the Tuesday before the holiday
    assert date(2023, 9, 28) in bank and date(2023, 9, 27) not in bank     # monthly week: the last Thursday
    assert date(2024, 3, 27) in bank                                  # monthly moved to Wednesday
    assert date(2023, 9, 7) in rs.expiry_days(days, "NIFTY")


def test_a_trade_pays_charges_and_a_point_each_way():
    assert rs.net(1, 10_000, 10_100) == pytest.approx((100 - 10_000 * rs.COST_SHARE - 2) / 10_000)
    assert rs.net(-1, 10_000, 10_100) < -0.01


@pytest.mark.parametrize("test", ["gaps", "forced", "markov", "vwap"])
def test_later_days_change_nothing_earlier(test, monkeypatch):
    """Everything after day 300 is replaced; every trade and score up to then must stay as it was."""
    a, b = made_up(360, 1), made_up(360, 1)
    other = made_up(360, 2)
    for name in ("o", "h", "l", "c", "v"):
        getattr(b, name)[300:] = getattr(other, name)[300:]
    seen = []

    def keep(name, dates, trades, scored, need):
        seen.append([(i, round(float(r), 12)) for i, r in trades if i < 300])
        return {"name": name, "p": 1.0, "ok": False}

    def score(name, gain, ok=True, **extra):
        seen.append(np.round(np.nan_to_num(np.asarray(gain)[:300]), 12).tolist())
        return {"name": name, "p": 1.0, "ok": False}

    monkeypatch.setattr(rs, "trade_report", keep)
    monkeypatch.setattr(rs, "score_report", score)
    out = []
    for d in (a, b):
        seen.clear()
        var = dict.fromkeys(d.dates, 1e-4)
        if test == "gaps":
            rs.gaps(d, "NIFTY", [2020, 2021], 1)
        elif test == "forced":
            rs.forced(d, var, "NIFTY", [2020, 2021], 1)
        elif test == "markov":
            monkeypatch.setattr(rs, "trade_report", lambda *a, **k: {"name": "", "p": 1.0, "ok": False})
            rs.markov_blocks(d, "NIFTY")
            rs.markov_day(d, rs.measured_variance(d), "NIFTY")
        else:
            seen.append([(i, round(float(r), 12)) for i, r in rs.vwap_trades(d, 1.5) if i < 300])
        out.append(list(seen))
    assert out[0] == out[1] and any(any(x) for x in out[0])


def table(d: rs.Days) -> pa.Table:
    rows = {k: [] for k in BARS_SCHEMA.names}
    for i, day in enumerate(d.dates):
        start = datetime(day.year, day.month, day.day, 3, 45, tzinfo=timezone.utc)
        rows["ts"] += [start + timedelta(minutes=m) for m in range(rs.MINUTES)]
        rows["session_date"] += [day] * rs.MINUTES
        for k, x in (("open", d.o), ("high", d.h), ("low", d.l), ("close", d.c), ("volume", d.v)):
            rows[k] += x[i].tolist()
        rows["open_interest"] += [None] * rs.MINUTES
    return pa.Table.from_pydict(rows, schema=BARS_SCHEMA)


def test_the_whole_run_counts_59_tries(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path / "lake"))
    lake = Lake.from_env()
    n = 420
    for market, symbol, seed in (("nse", "NIFTY", 1), ("nse", "BANKNIFTY", 3), ("nse", "NIFTY_FUT_2021-12-30", 1),
                                 ("nse", "BANKNIFTY_FUT_2021-12-30", 3), ("nse", "AAA", 4), ("nse", "BBB", 5)):
        lake.write_bars(table(made_up(n, seed)), market, symbol, "1m")
    days = made_up(n, 1).dates
    vix = {d: 15.0 + (i % 7) for i, d in enumerate(days)}
    vix_days = made_up(n, 6)
    for x in (vix_days.o, vix_days.h, vix_days.l, vix_days.c):
        x[:] = 15.0
    lake.write_bars(table(vix_days), "nse", "INDIAVIX", "1m")
    monkeypatch.setattr(rs, "stored_vix", lambda lake: vix)
    monkeypatch.setattr(rs, "_get", lambda url: b"")
    monkeypatch.setattr(rs, "shares", lambda raw: {"AAA", "BBB"})
    monkeypatch.setattr(rs, "option_odds", lambda lake, vix: rs.score_report("options", np.zeros(0)))
    monkeypatch.setattr(rs, "REPS", 200)
    monkeypatch.setattr(rs.chance, "__defaults__", (200, 7))
    out = rs.run(lake)
    assert len(out["tries"]) == 59 and all(r["verdict"] in ("PASS", "fail") for r in out["tries"])
    assert out["passed"] == []                                   # nothing should pass on made up random data


def test_option_odds_come_from_the_two_strikes_around_the_level():
    leg = lambda price: (np.array([15]), np.array([price]), np.array([price]))
    chain = {(100.0, "C"): leg(5.0), (110.0, "C"): leg(2.0), (100.0, "P"): leg(2.0), (110.0, "P"): leg(9.0)}
    assert rs.chain_odds(chain, 104, "C") == pytest.approx(0.3)
    assert rs.chain_odds(chain, 104, "P") == pytest.approx(0.7)
    assert rs.chain_odds(chain, 200, "C") is None


def test_stock_ranking_runs_and_needs_to_beat_both_rivals():
    calendar = weekdays(date(2020, 1, 1), 600)
    rng = np.random.default_rng(3)
    c = 100 * np.exp(np.cumsum(rng.normal(0, 0.01, (600, 60)), axis=0))
    o = c * (1 + rng.normal(0, 0.002, c.shape))
    out = rs.ranking(calendar, o, c, c * 1000, pick=50, hold=5)
    assert [r["Weeks"] > 20 for r in out] == [True, True] and not any(r["ok"] and r["p"] < 0.001 for r in out)


def test_vix_comes_from_stored_bars_only_and_too_few_is_said(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path / "lake"))
    lake = Lake.from_env()
    lake.write_bars(table(made_up(30, 1)), "nse", "INDIAVIX", "1m")
    with pytest.raises(RuntimeError, match="Only 30 days of India VIX"):
        rs.stored_vix(lake)


def test_a_missing_option_open_uses_the_close_before_it():
    leg = (np.array([14, 15]), np.array([4.0, np.nan]), np.array([4.5, 9.0]))
    assert rs._price(leg, 15) == 4.5                                  # not the 9.0 printed at the end of the minute
    assert rs._price((np.array([15]), np.array([np.nan]), np.array([9.0])), 15) is None


def test_an_open_past_the_average_is_filled_before_the_stop():
    wave = 100 + np.sin(2 * np.pi * np.arange(rs.MINUTES) / 100)
    c = np.tile(wave, (21, 1))
    c[20] = 100.0
    o, h, l = c.copy(), c.copy(), c.copy()
    v = np.ones_like(c)
    d = rs.Days(weekdays(date(2024, 1, 1), 21), o, h, l, c, v)
    g = c[:20] - np.cumsum(c[:20], axis=1) / np.arange(1, rs.MINUTES + 1)
    drop = 100 - 2.0 * math.sqrt(float((g ** 2).mean())) * 30 / 29      # 2 usual gaps under VWAP: buys, stop 3 under
    for x in (o, h, l, c):
        x[20, 29] = drop
        x[20, 30] = drop
    o[20, 31], h[20, 31], l[20, 31], c[20, 31] = 101.0, 101.0, 60.0, 100.0
    assert rs.vwap_trades(d, 1.5)[0] == (20, pytest.approx(rs.net(1, drop, 101.0)))


def test_no_trade_is_opened_past_its_own_stop():
    wave = 100 + np.sin(2 * np.pi * np.arange(rs.MINUTES) / 100)
    c = np.tile(wave, (21, 1))
    c[20] = 100.0
    g = c[:20] - np.cumsum(c[:20], axis=1) / np.arange(1, rs.MINUTES + 1)
    c[20, 29:33] = 100 - 4.0 * math.sqrt(float((g ** 2).mean()))        # beyond the stop, 3 usual gaps under VWAP
    d = rs.Days(weekdays(date(2024, 1, 1), 21), c.copy(), c.copy(), c.copy(), c.copy(), np.ones_like(c))
    assert [t for t in rs.vwap_trades(d, 1.5) if t[0] == 20] == []


def test_a_holding_week_keeps_a_stock_with_a_missing_last_close_and_skips_a_split():
    o = np.array([[100.0, 100.0]])
    c = np.array([[110.0, 110.0], [np.nan, 55.0], [np.nan, 60.5]])
    o = np.vstack([o, c[1:]])
    assert rs.held_return(o, c, 0, 2) == pytest.approx([0.10, 1.1 * 1.1 - 1])


def test_stock_picks_do_not_change_with_the_week_they_are_held(monkeypatch):
    calendar = weekdays(date(2020, 1, 1), 600)
    rng = np.random.default_rng(3)
    c = 100 * np.exp(np.cumsum(rng.normal(0, 0.01, (600, 60)), axis=0))
    o = c * (1 + rng.normal(0, 0.002, c.shape))
    last_week = [i for i, d in enumerate(calendar) if d.isocalendar()[:2] == calendar[-1].isocalendar()[:2]]
    changed = c.copy()
    changed[last_week[1], :10] *= 2                                   # a jump over 25% inside the holding week
    changed[last_week[-1], 10:20] = np.nan                            # and no close on the day it would be sold
    seen = []
    monkeypatch.setattr(rs, "_ic", lambda score, later: seen.append(np.asarray(score).round(10).tolist()) or 0.0)
    out = []
    for closes in (c, changed):
        seen.clear()
        rs.ranking(calendar, o, closes, c * 1000, pick=50, hold=5)
        out.append(list(seen))
    assert out[0] == out[1] and out[0]


def test_a_week_in_which_nothing_can_be_bought_is_left_out():
    calendar = weekdays(date(2020, 1, 1), 600)
    rng = np.random.default_rng(3)
    c = 100 * np.exp(np.cumsum(rng.normal(0, 0.01, (600, 60)), axis=0))
    o = c * (1 + rng.normal(0, 0.002, c.shape))
    whole = rs.ranking(calendar, o, c, c * 1000, pick=50, hold=5)
    last = calendar[-1].isocalendar()[:2]
    first = next(i for i, d in enumerate(calendar) if d.isocalendar()[:2] == last)
    o[first] = np.nan                                                 # no opening prices at the start of the last week
    cut = rs.ranking(calendar, o, c, c * 1000, pick=50, hold=5)
    assert [r["Weeks"] for r in cut] == [r["Weeks"] - 1 for r in whole]
    assert all(math.isfinite(r["Rank score over 1 week reversal"]) for r in cut)
