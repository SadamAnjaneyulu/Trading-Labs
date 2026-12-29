"""The four hypotheses, on made up numbers."""
from datetime import date, timedelta

import numpy as np
import pandas as pd

from engine import bias_hyp as hyp
from engine import bias_sweep as bias


def part(days=80, shift=0, edge=1.0):
    sessions = [d for d in (date(2024, 1, 1) + timedelta(days=i) for i in range(days * 2)) if d.weekday() < 5][:days]
    wins = hyp.h1_wins()
    cells = [("NIFTY", hyp.STRATEGY, n, bias.label(a + shift, n, hyp.OPEN_IN)) for n, a in wins]
    rng = np.random.default_rng(1)
    net = (rng.normal(0, 3, (days, len(wins))) + edge).astype(np.float32)
    return {"symbol": "NIFTY", "sessions": sessions, "cells": cells, "net": net, "gross": net + 2.0,
            "base": np.full_like(net, 20000.0), "to_expiry": np.arange(days) % 5}


def test_rows_expiry_days_and_survival():
    p = part(edge=3.0)
    late, hard = part(edge=3.0, shift=1), part(edge=-5.0)
    every = np.ones(80, bool)
    t, bar = hyp.judge("H1 all days", {"base": p, "late": late, "hard": hard}, set(hyp.h1_wins()), every, hyp.OPEN_IN, 200)
    assert len(t) == len(hyp.h1_wins()) == 56 and (t["trades"] == 80).all()
    assert not t["survives"].any()                                    # 3 points slippage loses everywhere
    assert np.allclose(t["gross_bp"] - t["net_bp"], 2 / 20000 * 1e4, atol=1e-3)     # 1 bp of cost, in basis points
    ok, _ = hyp.judge("H1 all days", {"base": p, "late": late, "hard": p}, set(hyp.h1_wins()), every, hyp.OPEN_IN, 200)
    assert ok["late_return"].notna().all() and (ok["hard_slip_return"] == ok["return"]).all()
    only, _ = hyp.judge("H2 expiry days", {"base": p, "late": late, "hard": p}, set(hyp.h1_wins()),
                        p["to_expiry"] == 0, hyp.OPEN_IN, 200)
    assert (only["trades"] == 16).all()
    assert "t|H2 expiry days|NIFTY|" in hyp.lines(only)


def test_us_days_use_only_earlier_days():
    days = pd.bdate_range("2024-01-02", periods=100)
    rows = []
    for i, d in enumerate(days):
        o = 100.0 + (10 if i == 90 else 0)                       # one huge gap, on day 90
        for minute, (price, hi, lo) in enumerate([(o, o + 1, o - 1), (100.0, 101, 99)]):
            ts = pd.Timestamp(d.date().isoformat() + " 14:30", tz="UTC") + pd.Timedelta(minutes=minute * 389)
            rows.append({"ts": ts, "open": price, "high": hi, "low": lo, "close": 100.0})
    on = hyp.us_days(pd.DataFrame(rows), [d.date() for d in days])
    assert not on[:hyp.MIN_HISTORY].any() and on[90]


def test_us_rows_gross_over_cost():
    days = 70
    sessions = [d.date() for d in pd.bdate_range("2024-01-02", periods=days)]
    wins = hyp.h4_wins()

    def us(shift, gross):
        cells = [("ES", f"{s} the future", n, bias.label(a + shift, n, hyp.ws.US_OPEN)) for s in ("Buy", "Sell") for n, a in wins]
        net = np.full((days, len(cells)), gross - 1.0, dtype=np.float32)          # a cost of 1 point
        return {"symbol": "ES", "sessions": sessions, "cells": cells, "net": net, "gross": net + 1.0,
                "base": np.full_like(net, 5000.0)}

    mask = np.arange(days) % 2 == 0
    t, _ = hyp.judge_us({"base": us(0, 4.0), "late": us(1, 2.0)}, mask, 100)
    assert len(t) == 2 * len(wins) and (t["days"] == 35).all()
    assert np.allclose(t["gross_over_cost"], 4.0) and np.allclose(t["late_gross_over_cost"], 2.0)
    assert not t["survives"].any()                                                   # late is under 3 times the cost
    t2, _ = hyp.judge_us({"base": us(0, 4.0), "late": us(1, 4.0)}, mask, 100)
    assert t2["survives"].all()
