"""SENSEX expiry day short straddle, expiry by expiry: ATM, and 1, 2 and 3 strikes out of the money.

Days     every session that is an expiry day (bias_sweep's to_expiry == 0), 1 January 2023 to 24 December 2026. The
         first 67 end on 17 November 2024 (choosing days); later days are seen (CONTAMINATED OOS).
Trade    as engine.bias_fly: in at the 12:45 open, out at the 14:44 close (14:45), sell the call and the put, no stop,
         no wings. ATM is the strike nearest the index open of the entry minute; out of the money is that many 100
         point strikes away on each side. 1 point slippage an order and engine.option_orb.charges for each leg. A day
         without a price for a leg at the entry open or the exit close has no trade for that strike.
Output   one line a expiry (net points of the call and put together, and the premium collected, a day without a trade
         blank), and the seven metrics for each strike on each sample. Rupees a lot are worked out later from the
         points; no lot size is used here except in the charges (bias_sweep.LOT).
Run: python -m engine.bias_straddle OUTPUT_DIR
"""
from __future__ import annotations

import json
import os
import sys

import numpy as np
import pandas as pd

from . import bias_fly as fly
from . import bias_hyp as hyp
from . import bias_sweep as bias
from .lake import Lake
from .option_orb import charges

STRIKES = (0, 1, 2, 3)
NAMES = {0: "ATM straddle", 1: "OTM 1 strike straddle", 2: "OTM 2 strikes straddle", 3: "OTM 3 strikes straddle"}


def leg(chain, right: str, strike: float, entry: int, last: int, slip: float):
    """(net points, entry price) of one sold option, or None when it has no price at the entry open or the exit close."""
    strikes, o, h, c = chain
    i = fly.find(strikes, strike)
    if i is None:
        return None
    r = 0 if right == "C" else 1
    first, final = o[r, i, entry], c[r, i, last]
    if not (first > 0 and final > 0):
        return None
    sold, bought = max(first - slip, 0.0), final + slip
    return sold - bought - charges(bought, sold, fly.LOT), float(first)


def straddle(chain, spot: float, k: int, entry: int = fly.ENTRY, last: int = fly.LAST, slip: float = bias.SLIP):
    """(net points, premium collected) of the short straddle k strikes out, or None."""
    if not np.isfinite(spot):
        return None
    atm = float(np.floor(spot / fly.STEP + 0.5) * fly.STEP)
    call = leg(chain, "C", atm + k * fly.STEP, entry, last, slip)
    put = leg(chain, "P", atm - k * fly.STEP, entry, last, slip)
    if call is None or put is None:
        return None
    return call[0] + put[0], call[1] + put[1]


def main(out_dir: str) -> None:
    lake = Lake.from_env()
    os.makedirs(out_dir, exist_ok=True)
    wins = [(fly.LAST - fly.ENTRY + 1, fly.ENTRY)]
    part = bias.india(lake, fly.SYMBOL, end=fly.EXPIRY_END, wins=wins)
    sessions = part["sessions"]
    col = hyp.keys(part, 0, hyp.OPEN_IN)[(hyp.STRATEGY, fly.LAST - fly.ENTRY + 1, fly.ENTRY)]
    spot = part["base"][:, col].astype(float)
    expiry_day = part["to_expiry"] == 0
    days = fly.load(lake, sessions, expiry_day)
    net = {k: np.full(len(sessions), np.nan) for k in STRIKES}
    prem = {k: np.full(len(sessions), np.nan) for k in STRIKES}
    for i, chain in days.items():
        for k in STRIKES:
            t = straddle(chain, spot[i], k)
            if t is not None:
                net[k][i], prem[k][i] = t
    ref = part["net"][:, col].astype(float)
    differ = int((~np.isclose(np.where(expiry_day, net[0], np.nan), np.where(expiry_day, ref, np.nan), atol=0.01,
                              equal_nan=True)).sum())
    print(f"{fly.SYMBOL}: {int(expiry_day.sum())} expiry days, {len(days)} with option rows; ATM straddle differs from "
          f"the sweep on {differ} days", flush=True)
    rows = []
    for i in np.flatnonzero(expiry_day):
        rows.append({"date": str(sessions[i]), "weekday": sessions[i].strftime("%a"), "index_open_1245": spot[i]}
                    | {f"{NAMES[k]} net points": net[k][i] for k in STRIKES}
                    | {f"{NAMES[k]} premium": prem[k][i] for k in STRIKES})
    table = pd.DataFrame(rows)
    table.to_csv(os.path.join(out_dir, "bias_straddle_by_expiry.csv"), index=False, float_format="%.2f")
    samples = {"choosing": np.array([d <= bias.INDIA_END for d in sessions]),
               "seen": np.array([d > bias.INDIA_END for d in sessions])}
    metrics = []
    for name, keep in samples.items():
        with np.errstate(invalid="ignore"):
            ret = np.column_stack([net[k][keep] / spot[keep] * 100 for k in STRIKES])
        m = bias.grid_metrics(ret)
        for j, k in enumerate(STRIKES):
            x = net[k][keep]
            metrics.append({"sample": name, "strike": NAMES[k], "trades": int(m["trades"][j]), "win": m["win"][j],
                            "pf": m["pf"][j], "sharpe": m["sharpe"][j], "return": m["return"][j],
                            "max_dd": m["max_dd"][j], "per_day": m["trades_per_day"][j],
                            "mean_points": float(np.nanmean(x)), "mean_premium": float(np.nanmean(prem[k][keep]))})
    pd.DataFrame(metrics).to_csv(os.path.join(out_dir, "bias_straddle_metrics.csv"), index=False, float_format="%.4f")
    print("SUMMARY " + json.dumps({"expiry_days": int(expiry_day.sum()), "with_option_rows": len(days),
                                   "atm_differs_from_sweep_days": differ}))
    print("m|sample|strike|trades|win|pf|sharpe|return|max_dd|per_day|mean_points|mean_premium")
    for d in metrics:
        print(f"m|{d['sample']}|{d['strike']}|{d['trades']}|{d['win']:.2f}|{d['pf']:.2f}|{d['sharpe']:.2f}|"
              f"{d['return']:.2f}|{d['max_dd']:.2f}|{d['per_day']:.2f}|{d['mean_points']:.2f}|{d['mean_premium']:.2f}")
    print("e|date|spot|" + "|".join(f"net{k}|prem{k}" for k in STRIKES))
    f = lambda v: "" if np.isnan(v) else f"{v:.1f}"
    for i in np.flatnonzero(expiry_day):
        print(f"e|{sessions[i]}|{spot[i]:.0f}|" + "|".join(f"{f(net[k][i])}|{f(prem[k][i])}" for k in STRIKES))


if __name__ == "__main__":
    main(sys.argv[1])
