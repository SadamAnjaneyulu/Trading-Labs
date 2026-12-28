"""Hand checked cases for the 15 minute windows, and the second pricing agreeing with the first."""
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine.option_orb import Day, charges
from engine.window_sweep import WINDOWS, Sweep, run, text

EPOCH = date(1970, 1, 1)
TUE, WED = date(2024, 1, 2), date(2024, 1, 3)


def stamp(d, minute):
    return datetime(d.year, d.month, d.day, 3, 45, tzinfo=timezone.utc) + timedelta(minutes=int(minute))


def day(d, spot):
    m = np.arange(375)
    p = np.asarray(spot, dtype=float)
    return Day((d - EPOCH).days, m, p, p, p, p)


def index(days):
    rows = [(stamp(EPOCH + timedelta(days=d.n), m), float(d.o[m])) for d in days for m in d.minute]
    return pa.table({"ts": pa.array([r[0] for r in rows], pa.timestamp("us", tz="UTC")), "open": [r[1] for r in rows]})


def options(bars):
    """bars: (day, minute, strike, right, open, close)."""
    return pa.table({"ts": pa.array([stamp(b[0], b[1]) for b in bars], pa.timestamp("us", tz="UTC")),
                     "strike": [float(b[2]) for b in bars], "right": [b[3] for b in bars],
                     "open": [float(b[4]) for b in bars], "high": [float(b[4]) for b in bars],
                     "close": [float(b[5]) for b in bars]})


def test_each_window_takes_its_own_strike_and_the_last_one_the_last_trade():
    spot = np.where(np.arange(375) < 360, 21_710.0, 21_790.0)      # moves to the next strike at 15:15
    days = [day(TUE, spot)]
    bars = [(TUE, m, k, r, 100 - m // 15, 100 - m // 15) for m in range(375) for k in (21_700, 21_800) for r in "CP"]
    bars = [b if b[1] != 374 else (*b[:5], 10) for b in bars]
    r = run(Sweep(), days, [WED], lambda e: options(bars), index(days))
    assert len(WINDOWS) == 25 and len(r["rows"]) == 50
    by = {(x["window"], x["leg"]): x for x in r["rows"]}
    assert by[("09:15", "C")]["strike"] == 21_700 and by[("09:15", "C")]["gross"] == 1
    assert by[("15:15", "P")]["strike"] == 21_800 and by[("15:15", "P")]["gross"] == 76 - 10
    assert by[("09:15", "C")]["net"] == pytest.approx(1 - 2 - charges(100, 99, 65))
    both = next(s for s in r["summary"] if s["legs"] == "Call and put" and s["window"] == "09:15-09:30"
                and s["basis"] == "before costs")
    assert both["total_trades"] == 1 and both["points_a_trade"] == 2
    assert r["agreement"].endswith("only in the first 0, only in the second 0, different price 0")
    assert "Put,15:15-15:30,after costs,1," in text(r["summary"])


def test_second_pricing_agrees_on_gaps_and_late_bars():
    rng = np.random.default_rng(1)
    days = [day(d, 21_700 + np.cumsum(rng.normal(0, 4, 375))) for d in (TUE, WED)]
    bars = [(d, m, k, r, rng.uniform(5, 200), rng.uniform(5, 200))
            for d in (TUE, WED) for m in range(375) for k in range(21_500, 21_950, 50) for r in "CP"
            if rng.random() > 0.35]
    r = run(Sweep(), days, [WED], lambda e: options(bars), index(days))
    assert len(r["rows"]) > 50
    assert r["agreement"].endswith("only in the first 0, only in the second 0, different price 0")
