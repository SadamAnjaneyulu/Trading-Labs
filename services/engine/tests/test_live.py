"""The live signal layer must give exactly the backtest's trades when history is replayed one bar at a time.

`replay` is a stand in for the trading platform. It only sees what `decide` returns and the bar being formed, and
fills with the backtest's execution rules (stop_first).
"""
from datetime import date, datetime, timedelta

import numpy as np
import pytest

from engine.backtest import PAST_TARGET, Bars, Execution, simulate
from engine.live import LiveError, decide, warmup_bars

MINUTE = 60_000_000
SLIP = 0.25
EX = Execution(point_value=2, contracts=1, cost_per_contract=0, slippage_points=SLIP, intrabar="stop_first",
               capital=10_000)


def market(seed: int, sessions: int = 25, minutes: int = 60, step: float = 4.0) -> Bars:
    """Random bars with overnight gaps, on a quarter point grid. Sessions open 14:30 UTC (09:30 New York in January)."""
    rng = np.random.default_rng(seed)
    q = lambda x: np.round(x * 4) / 4
    ts, sess, days, o, h, l, c = [], [], [], [], [], [], []
    price, day = 20_000.0, date(2025, 1, 6)
    for s in range(sessions):
        price += rng.normal(0, 40)
        start = ((day - date(1970, 1, 1)).days * 1440 + 870) * MINUTE
        days.append(day)
        for i in range(minutes):
            op = q(price + rng.normal(0, 1))
            cl = q(op + rng.normal(0, step))
            hi = max(op, cl) + q(abs(rng.normal(0, step / 2)))
            lo = min(op, cl) - q(abs(rng.normal(0, step / 2)))
            ts.append(start + i * MINUTE); sess.append(s)
            o.append(op); h.append(hi); l.append(lo); c.append(cl)
            price = cl
        day += timedelta(days=1 if day.weekday() < 4 else 3)
    a = lambda x: np.array(x, dtype=float)
    return Bars(np.array(ts, dtype=np.int64), np.array(sess, dtype=np.int32), days, a(o), a(h), a(l), a(c))


def head(b: Bars, n: int) -> Bars:
    days = b.session_date[: int(b.session[n - 1]) + 1] if n else []
    return Bars(b.ts[:n], b.session[:n], days, b.o[:n], b.h[:n], b.l[:n], b.c[:n])


def replay(template: str, p: dict, b: Bars):
    """Trades as (entry_ts, exit_ts, side, entry, exit, reason), plus how many bars touched both resting orders."""
    first, last = b.session_bounds()
    trades, pos, both = [], None, 0

    def close(j, price, why, slip=True):
        nonlocal pos
        side = pos["side"]
        px = price - side * SLIP if slip else price
        trades.append((int(b.ts[pos["j"]]), int(b.ts[j]), side, round(float(pos["px"]), 6), round(float(px), 6), why))
        pos = None

    for j in range(b.n):
        intent = decide(template, p, head(b, j), next_ts=int(b.ts[j]), next_open=float(b.o[j]),
                        session_date=b.session_date[b.session[j]], bars_after=int(last[b.session[j]] - j))
        if pos and (intent.close_long if pos["side"] > 0 else intent.close_short):
            close(j, b.o[j], "signal")
        if not pos and intent.entries:
            chosen, fill = None, None
            if intent.entries[0].limit is None:                    # market order at the open
                chosen, fill = intent.entries[0], b.o[j]
            else:
                # The backtest knows the bar touched both bands and drops it. A live order cannot know that.
                upper, lower = intent.band
                if b.h[j] > upper and b.l[j] < lower:
                    both += 1
                else:
                    for e in intent.entries:
                        if (e.side < 0 and b.h[j] > e.limit) or (e.side > 0 and b.l[j] < e.limit):
                            chosen = e
                            fill = max(b.o[j], e.limit) if e.side < 0 else min(b.o[j], e.limit)
            if chosen:
                stop, tgt = chosen.bracket(p, fill)
                pos = {"j": j, "side": chosen.side, "px": fill + chosen.side * SLIP, "stop": stop, "tgt": tgt,
                       "inside": fill != b.o[j]}
        if pos:
            side, stop, tgt, at_entry = pos["side"], pos["stop"], pos["tgt"], pos["j"] == j
            past = None if tgt is None else tgt + side * abs(tgt) * PAST_TARGET
            s_hit = stop is not None and (b.l[j] <= stop if side > 0 else b.h[j] >= stop)
            t_hit = tgt is not None and (b.h[j] > past if side > 0 else b.l[j] < past)
            if at_entry and pos["inside"] and tgt is not None:
                t_hit = side * (b.c[j] - past) > 0
            if s_hit or t_hit:
                if stop is not None and (b.o[j] - stop) * side <= 0:
                    close(j, b.o[j], "stop")
                elif tgt is not None and (b.o[j] - past) * side > 0 and not at_entry:
                    close(j, b.o[j], "target", slip=False)
                elif s_hit:
                    close(j, stop, "stop")
                else:
                    close(j, tgt, "target", slip=False)
        if pos and intent.last_bar:
            close(j, b.c[j], "session_end")
    return trades, both


def backtest(template, p, b):
    first, last = b.session_bounds()
    out, _, _ = simulate(template, p, b, EX, first, last)
    us = lambda t: round(datetime.fromisoformat(t).timestamp() * 1e6)
    return [(us(d["entry_ts"]), us(d["exit_ts"]), 1 if d["side"] == "long" else -1, d["entry"], d["exit"], d["reason"])
            for _, d in out]


def params(**kw):
    return {"direction": "both", "stop_type": "none", "stop_value": 0.0, "target_type": "none", "target_value": 0.0,
            "intraday": True, **kw}


CASES = [
    ("opening_range_breakout", params(range_bars=5, stop_type="range", target_type="r", target_value=1.5)),
    ("opening_range_breakout", params(range_bars=15, direction="long", stop_type="points", stop_value=10.0)),
    ("gap", params(gap_pct=0.05, mode="follow", stop_type="pct", stop_value=0.1, target_type="pct", target_value=0.15)),
    ("gap", params(gap_pct=0.0, mode="fade", target_type="points", target_value=12.0)),
    ("ma_cross", params(fast=3, slow=8)),
    ("ma_cross", params(fast=5, slow=20, stop_type="points", stop_value=8.0, target_type="r", target_value=2.0)),
    ("rsi_reversion", params(period=5, lower=30.0, upper=70.0, exit_level=50.0)),
    ("rsi_reversion", params(period=3, lower=20.0, upper=80.0, exit_level=55.0, direction="short",
                             stop_type="pct", stop_value=0.08)),
    ("band_fade", params(length=10, mult=2.0, stop_type="points", stop_value=6.0, target_type="mid")),
    ("band_fade", params(length=20, mult=1.5, stop_type="pct", stop_value=0.05, target_type="r", target_value=1.0)),
    ("band_fade", params(length=10, mult=2.0, direction="long", target_type="points", target_value=5.0)),
    ("time_slot", params(entry_time="09:45", tz="America/New_York", hold_bars=10, direction="long",
                         stop_type="points", stop_value=9.0, target_type="points", target_value=9.0)),
    ("time_slot", params(entry_time="10:20", tz="America/New_York", hold_bars=30, direction="short")),
]


@pytest.mark.parametrize("template,p", CASES, ids=[f"{t}-{i}" for i, (t, _) in enumerate(CASES)])
def test_replaying_bar_by_bar_gives_the_backtest_trades(template, p):
    total = 0
    for seed in (1, 2):
        b = market(seed)
        live, _ = replay(template, p, b)
        expected = backtest(template, p, b)
        assert live == expected
        total += len(expected)
    assert total >= 10, "too few trades to prove anything"


def test_band_fade_places_both_orders_even_though_the_backtest_drops_a_bar_that_touches_both():
    """Known difference, kept visible: live cannot cancel an order because of what the bar does later."""
    b = market(3, sessions=2)
    j = 40
    intent = decide("band_fade", params(length=10, mult=2.0, target_type="mid", stop_type="points", stop_value=50.0),
                    head(b, j), next_ts=int(b.ts[j]), next_open=float(b.c[j - 1]),
                    session_date=b.session_date[0], bars_after=19)
    assert sorted(e.side for e in intent.entries) == [-1, 1]


def test_swing_rules_are_refused_because_funded_accounts_must_be_flat_by_the_close():
    b = market(1, sessions=2)
    with pytest.raises(LiveError, match="intraday"):
        decide("ma_cross", params(fast=3, slow=8, intraday=False), head(b, 50), next_ts=int(b.ts[50]),
               next_open=float(b.o[50]), session_date=b.session_date[0], bars_after=9)


def test_history_that_is_not_in_the_past_is_refused():
    b = market(1, sessions=1)
    with pytest.raises(LiveError, match="after the last closed bar"):
        decide("ma_cross", params(fast=3, slow=8), head(b, 20), next_ts=int(b.ts[19]), next_open=1.0,
               session_date=b.session_date[0], bars_after=40)


def test_warmup_covers_what_each_template_looks_back_on():
    assert warmup_bars("ma_cross", params(fast=5, slow=20)) >= 21
    assert warmup_bars("band_fade", params(length=20, mult=2.0)) >= 20
    assert warmup_bars("rsi_reversion", params(period=14, lower=30, upper=70, exit_level=50)) >= 14 * 30
