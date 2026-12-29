"""Trying to break the rows that beat luck on the new days (engine.bias_oos): SENSEX, sell the call and put one
strike out, 09:15 to 10:15, on four sets of days counted from expiry. Nothing is chosen here.

Rows      the four, and the same trade on all days as the yardstick.
Variants  as tested; in and out 1 minute later and 5 minutes later; 2 and 3 points slippage an order instead of 1.
Also      without the best 5 and 10 days; each half year of the new days; days the set asked for against days that
          had prices to trade.
Run: python -m engine.bias_stress OUTPUT_DIR
"""
from __future__ import annotations

import os
import sys

import numpy as np
import pandas as pd

from . import bias_days as days_
from . import bias_oos as oos
from . import bias_sweep as bias
from .lake import Lake
from .trade_metrics import metrics

SYMBOL, STRATEGY, MINUTES = "SENSEX", "Sell OTM1 call and put", 60
SETS = ("0d+3d", "0d+2d+3d", "0d+3d+4d+", "0d+2d+3d+4d+", "All days")
STARTS = {"as tested": 0, "1 min later": 1, "5 min later": 5}
SLIPS = (2.0, 3.0)
KEYS = ("total_trades", "win_rate", "profit_factor", "sharpe", "return_pct", "max_drawdown_pct", "trades_per_day")


def seven(sessions: list, on: np.ndarray, net: np.ndarray, base: np.ndarray) -> str:
    """The desk's seven numbers for one column on the chosen days."""
    on = on & np.isfinite(net)
    got = metrics(pd.DataFrame({"day": np.array(sessions)[on], "pnl_points": net[on].astype(float),
                                "base": base[on].astype(float)}), sessions)
    return "|".join("" if got[k] is None else f"{got[k]:.2f}" for k in KEYS)


def without_best(sessions: list, on: np.ndarray, net: np.ndarray, base: np.ndarray, n: int) -> np.ndarray:
    """The chosen days less the n that made the most."""
    with np.errstate(invalid="ignore"):
        ret = np.where(on & np.isfinite(net), net / base, -np.inf)
    out = on.copy()
    out[np.argsort(ret)[::-1][:n]] = False
    return out


def report(parts: dict, end) -> str:
    """parts[slip]: a part of engine.bias_sweep.india with the three start times, at that slippage."""
    out = ["s|days|variant|period|trades|win|pf|sharpe|return|max_dd|per_day"]
    part = parts[1.0]
    sessions = part["sessions"]
    group = np.minimum(part["to_expiry"], 4)
    old = np.array([d <= end for d in sessions])

    def column(p: dict, shift: int) -> int:
        a = bias.label(shift, MINUTES, 9 * 60 + 15)
        return next(i for i, c in enumerate(p["cells"]) if c[1] == STRATEGY and c[2] == MINUTES and c[3] == a)

    for name in SETS:
        chosen = days_.SETS[oos.LEFT_NAMES.index(name)][group] & (part["to_expiry"] >= 0)
        for period, mask in (("choosing", old), ("new", ~old)):
            days = [d for d, k in zip(sessions, mask) if k]
            on = chosen[mask]
            variants = [(v, parts[1.0], s) for v, s in STARTS.items()]
            variants += [(f"slippage {s:g}", parts[s], 0) for s in SLIPS]
            for variant, p, shift in variants:
                j = column(p, shift)
                out.append(f"s|{name}|{variant}|{period}|{seven(days, on, p['net'][mask, j], p['base'][mask, j])}")
            j = column(part, 0)
            net, base = part["net"][mask, j], part["base"][mask, j]
            for n in (5, 10):
                left = without_best(days, on, net, base, n)
                out.append(f"s|{name}|without best {n}|{period}|{seven(days, left, net, base)}")
            out.append(f"d|{name}|{period}|days asked {int(on.sum())}|days traded {int((on & np.isfinite(net)).sum())}")
        halves = np.array([f"{d.year}H{1 if d.month <= 6 else 2}" for d in sessions])
        j = column(part, 0)
        for half in sorted(set(halves[~old])):
            mask = ~old & (halves == half)
            days = [d for d, k in zip(sessions, mask) if k]
            out.append(f"h|{name}|{half}|{seven(days, chosen[mask], part['net'][mask, j], part['base'][mask, j])}")
    return "\n".join(out)


def main(out_dir: str) -> None:
    lake = Lake.from_env()
    os.makedirs(out_dir, exist_ok=True)
    wins = [(MINUTES, shift) for shift in STARTS.values()]
    parts = {}
    for slip in (1.0, *SLIPS):
        bias.SLIP = slip
        parts[slip] = bias.india(lake, SYMBOL, end=oos.END, wins=wins)
        print(f"priced at slippage {slip:g}: {parts[slip]['coverage']['second_pricing_differences']} second pricing "
              "differences", flush=True)
    bias.SLIP = 1.0
    text = report(parts, bias.INDIA_END)
    with open(os.path.join(out_dir, "bias_stress.txt"), "w") as f:
        f.write(text)
    print(text)


if __name__ == "__main__":
    main(sys.argv[1])
