"""SENSEX expiry day iron butterfly, as the owner specified it on 30 December 2026.

Days     sessions that are an expiry day (engine.bias_sweep's to_expiry == 0). Choosing days: 1 January 2023 to
         17 November 2024. Seen days: 18 November 2024 to 24 December 2026, all CONTAMINATED OOS (already read).
Trade    in at the open of the 12:45 bar, out at the close of the 14:44 bar (14:45). Sell the ATM call and put (ATM =
         the strike nearest the index open of the entry minute). Buy a call and a put WING_PCT of the index away from
         ATM, rounded to the strike step. One trade a day.
Stop     each SOLD leg on its own: bought back when a 1 minute high reaches STOP_PCT above its entry price (the open of
         the entry minute), checked from the entry minute on, filled at the stop price, or at the bar's open when that
         is already above it. The other legs stay in until 14:45, wings included.
Costs    1 point slippage an order and engine.option_orb.charges for each leg, as the sweep. A day without a price at
         the entry open or the 14:44 close for any leg is left out, and counted. Nothing is filled from nearby minutes.
Metrics  engine.bias_sweep.grid_metrics: every session of the sample counts, a day without a trade as 0. Return is
         profit as a % of the index level at entry.
Also     (not part of the spec, to see what each piece does) the same without the stop, the straddle without wings
         with and without the stop, entering and leaving 1 minute later, 3 points slippage, without the best 5 days,
         and a bootstrap range for the average result a trade. The straddle without the stop must reproduce
         engine.bias_hyp's SENSEX 12:45-14:45 expiry-day row; the run counts the days where it does not.
Run: python -m engine.bias_fly OUTPUT_DIR
"""
from __future__ import annotations

import io
import json
import os
import sys
from datetime import date

import numpy as np
import pandas as pd
import pyarrow.parquet as pq

from . import bias_hyp as hyp
from . import bias_oos as oos
from . import bias_sweep as bias
from .lake import Lake
from .option_orb import SESSION_MINUTES, _day_minute, charges

SYMBOL, STEP, LOT = "SENSEX", 100.0, bias.LOT["SENSEX"]
ENTRY, LAST = 210, 329                       # minutes after 09:15: 12:45 open, 14:44 bar (out at 14:45)
WING_PCT, STOP_PCT = 2.5, 1.5
EXPIRY_END = oos.END
VARIANTS = ("Butterfly with stop (the spec)", "Butterfly, no stop", "Straddle, no stop", "Straddle with stop",
            "Straddle, no stop, days the butterfly is priced")


def chains(n, strike, call, minute, opens, highs, closes) -> dict:
    """{day: (strikes, open, high, close)}; each [right, strike, minute] with right 0 the call."""
    out = {}
    for d in np.unique(n):
        m = n == d
        strikes = np.unique(strike[m])
        shape = (2, len(strikes), SESSION_MINUTES)
        o, h, c = (np.full(shape, np.nan) for _ in range(3))
        at = (np.where(call[m], 0, 1), np.searchsorted(strikes, strike[m]), minute[m])
        o[at], h[at], c[at] = opens[m], highs[m], closes[m]
        out[int(d)] = (strikes, o, h, c)
    return out


def find(strikes: np.ndarray, want: float) -> int | None:
    i = int(np.searchsorted(strikes, want))
    return i if i < len(strikes) and strikes[i] == want else None


def sold_leg(chain, right, strike, entry, last, slip, stop):
    """Net points and gross points of one sold option, or None if it has no price. Also the minute it was stopped."""
    strikes, o, h, c = chain
    i = find(strikes, strike)
    if i is None:
        return None
    r = 0 if right == "C" else 1
    first, final = o[r, i, entry], c[r, i, last]
    if not (first > 0 and final > 0):
        return None
    leave, stopped = final, None
    if stop is not None:
        level = first * (1 + stop / 100)
        top = h[r, i, entry:last + 1]
        top = np.where(np.isfinite(top), top, np.fmax(o[r, i, entry:last + 1], c[r, i, entry:last + 1]))
        hit = np.flatnonzero(top >= level)
        if len(hit):
            stopped = int(hit[0])
            gap = o[r, i, entry + stopped]
            leave = gap if np.isfinite(gap) and gap > level else level
    sold, bought = max(first - slip, 0.0), leave + slip
    return sold - bought - charges(bought, sold, LOT), first - leave, stopped


def bought_leg(chain, right, strike, entry, last, slip):
    strikes, o, h, c = chain
    i = find(strikes, strike)
    if i is None:
        return None
    r = 0 if right == "C" else 1
    first, final = o[r, i, entry], c[r, i, last]
    if not (first > 0 and final > 0):
        return None
    bought, sold = first + slip, max(final - slip, 0.0)
    return sold - bought - charges(bought, sold, LOT), final - first


def wing(spot: float) -> float:
    return float(np.floor(WING_PCT / 100 * spot / STEP + 0.5) * STEP)


def trade(chain, spot: float, entry: int, last: int, slip: float, wings: bool, stop: float | None) -> dict | None:
    """One day. {'net', 'gross', 'stopped': {'C': minute or None, 'P': ...}} or None when a leg has no price."""
    if not np.isfinite(spot):
        return None
    atm = float(np.floor(spot / STEP + 0.5) * STEP)
    net = gross = 0.0
    stopped = {}
    for right in "CP":
        leg = sold_leg(chain, right, atm, entry, last, slip, stop)
        if leg is None:
            return None
        net, gross, stopped[right] = net + leg[0], gross + leg[1], leg[2]
        if wings:
            far = atm + wing(spot) if right == "C" else atm - wing(spot)
            w = bought_leg(chain, right, far, entry, last, slip)
            if w is None:
                return None
            net, gross = net + w[0], gross + w[1]
    return {"net": net, "gross": gross, "stopped": stopped}


def run(days: dict, spot: np.ndarray, entry: int, last: int, slip: float) -> dict:
    """days: {session index: chain}. For every variant the net points, NaN for a day with no trade, per session."""
    n = len(spot)
    out = {v: np.full(n, np.nan) for v in VARIANTS}
    stops = {"call": 0, "put": 0, "both": 0, "priced": 0, "minute": []}
    for i, chain in days.items():
        full = trade(chain, spot[i], entry, last, slip, True, STOP_PCT)
        plain = trade(chain, spot[i], entry, last, slip, False, None)
        out["Straddle, no stop"][i] = np.nan if plain is None else plain["net"]
        s = trade(chain, spot[i], entry, last, slip, False, STOP_PCT)
        out["Straddle with stop"][i] = np.nan if s is None else s["net"]
        if full is None:
            continue
        out[VARIANTS[0]][i] = full["net"]
        out["Straddle, no stop, days the butterfly is priced"][i] = plain["net"]
        out["Butterfly, no stop"][i] = trade(chain, spot[i], entry, last, slip, True, None)["net"]
        stops["priced"] += 1
        c, p = full["stopped"]["C"], full["stopped"]["P"]
        stops["call"] += c is not None
        stops["put"] += p is not None
        stops["both"] += c is not None and p is not None
        stops["minute"] += [m for m in (c, p) if m is not None]
    return out | {"_stops": stops}


def metrics_rows(net: dict, spot: np.ndarray, sessions: list, keep: np.ndarray) -> pd.DataFrame:
    """Seven numbers a variant on the kept sessions, plus the average result a trade and the return without the best 5 days."""
    names = [v for v in VARIANTS]
    with np.errstate(invalid="ignore"):
        ret = np.column_stack([net[v][keep] / spot[keep] * 100 for v in names])
    m = bias.grid_metrics(ret)
    bp = np.column_stack([net[v][keep] / spot[keep] * 1e4 for v in names])
    rng = np.random.default_rng(oos.SEED)
    lo, hi = [], []
    for j in range(len(names)):
        x = bp[:, j][np.isfinite(bp[:, j])]
        if len(x) < 2:
            lo.append(np.nan), hi.append(np.nan)
            continue
        means = rng.choice(x, (5000, len(x))).mean(1)
        lo.append(float(np.percentile(means, 2.5))), hi.append(float(np.percentile(means, 97.5)))
    gone = np.sort(np.nan_to_num(ret), axis=0)[-5:].sum(0)
    return pd.DataFrame({"variant": names, "trades": m["trades"], "win": m["win"], "pf": m["pf"], "sharpe": m["sharpe"],
                         "return": m["return"], "max_dd": m["max_dd"], "trades_per_day": m["trades_per_day"],
                         "mean_net_bp": np.nanmean(bp, 0), "mean_low_bp": lo, "mean_high_bp": hi,
                         "return_without_best_5": m["return"] - gone})


def load(lake: Lake, sessions: list, expiry_day: np.ndarray) -> dict:
    """{session index: chain} for the expiry days, read from the expiry files."""
    under = f"options/market=bse/underlying={SYMBOL}/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(k[len(prefix):].split("/")[0]) for k, _ in lake.store.list(under)
                      if k.startswith(prefix))
    by = {}
    for i in np.flatnonzero(expiry_day):
        e = next((e for e in expiries if e >= sessions[i]), None)
        if e is not None:
            by.setdefault(e, []).append(i)
    days = {}
    epoch = date(1970, 1, 1)
    for e, idx in sorted(by.items()):
        raw = lake.store.get(f"{prefix}{e.isoformat()}/data.parquet")
        if raw is None:
            continue
        t = pq.read_table(io.BytesIO(raw), columns=["ts", "strike", "right", "open", "high", "close"])
        n, m = _day_minute(t["ts"])
        want = np.array([(sessions[i] - epoch).days for i in idx])
        keep = np.isin(n, want) & (m >= 0) & (m < SESSION_MINUTES)
        if not keep.any():
            continue
        f = lambda k: np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float)[keep]
        call = np.asarray(t["right"].to_numpy(zero_copy_only=False))[keep] == "C"
        built = chains(n[keep], f("strike"), call, m[keep], f("open"), f("high"), f("close"))
        for i in idx:
            c = built.get(int((sessions[i] - epoch).days))
            if c is not None:
                days[int(i)] = c
    return days


def main(out_dir: str) -> None:
    lake = Lake.from_env()
    os.makedirs(out_dir, exist_ok=True)
    wins = [(LAST - ENTRY + 1, ENTRY), (LAST - ENTRY + 1, ENTRY + 1)]
    part = bias.india(lake, SYMBOL, end=EXPIRY_END, wins=wins)
    sessions = part["sessions"]
    k = hyp.keys(part, 0, hyp.OPEN_IN)
    cols = [k[(hyp.STRATEGY, LAST - ENTRY + 1, ENTRY)], k[(hyp.STRATEGY, LAST - ENTRY + 1, ENTRY + 1)]]
    spot = np.where(np.isfinite(part["base"][:, cols[0]]), part["base"][:, cols[0]], np.nan).astype(float)
    spot_late = part["base"][:, cols[1]].astype(float)
    expiry_day = part["to_expiry"] == 0
    days = load(lake, sessions, expiry_day)
    print(f"{SYMBOL}: {int(expiry_day.sum())} expiry days, {len(days)} with option rows", flush=True)

    sample = {"Choosing days (to 17 Nov 2024)": np.array([d <= bias.INDIA_END for d in sessions]),
              "Seen days (CONTAMINATED OOS, 18 Nov 2024 to 24 Dec 2026)": np.array([d > bias.INDIA_END for d in sessions])}
    runs = {"as specified": run(days, spot, ENTRY, LAST, bias.SLIP),
            "1 minute later": run(days, spot_late, ENTRY + 1, LAST + 1, bias.SLIP),
            "3 points slippage": run(days, spot, ENTRY, LAST, 3.0)}
    # The plain straddle must be the sweep's own trade.
    ref = part["net"][:, cols[0]].astype(float)
    mine = runs["as specified"]["Straddle, no stop"]
    differ = int((~np.isclose(np.where(expiry_day, mine, np.nan), np.where(expiry_day, ref, np.nan), atol=0.01,
                              equal_nan=True)).sum())
    frames, found = [], {"expiry_days": int(expiry_day.sum()), "with_option_rows": len(days),
                         "straddle_differs_from_sweep_days": differ}
    for name, keep in sample.items():
        on = expiry_day & keep
        priced = int(np.isfinite(runs["as specified"][VARIANTS[0]][on]).sum())
        found[name] = {"expiry_days": int(on.sum()), "butterfly_priced": priced,
                       "straddle_priced": int(np.isfinite(runs["as specified"]["Straddle, no stop"][on]).sum())}
        for how, r in runs.items():
            t = metrics_rows({v: r[v] for v in VARIANTS}, spot if how != "1 minute later" else spot_late, sessions, keep)
            frames.append(t.assign(sample=name, how=how))
    table = pd.concat(frames, ignore_index=True)
    table.to_csv(os.path.join(out_dir, "bias_fly.csv"), index=False, float_format="%.4f")
    s = runs["as specified"]["_stops"]
    found["stops_as_specified"] = {k2: (v if k2 != "minute" else
                                        (float(np.median(v)) if v else None)) for k2, v in s.items()}
    with open(os.path.join(out_dir, "bias_fly_summary.json"), "w") as f:
        json.dump(found, f, indent=1)
    print("SUMMARY " + json.dumps(found))
    print(lines(table))
    # One line a expiry day of the as specified run, to see which days had prices (a blank is no trade).
    r = runs["as specified"]
    cell = lambda v: "" if np.isnan(v) else f"{v:.1f}"
    print("b|date|butterfly_with_stop|butterfly_no_stop|straddle_no_stop|straddle_with_stop")
    for i in np.flatnonzero(expiry_day):
        print(f"b|{sessions[i]}|" + "|".join(cell(r[v][i]) for v in (VARIANTS[0], VARIANTS[1], VARIANTS[2], VARIANTS[3])))


def lines(table: pd.DataFrame) -> str:
    num = lambda v: "" if pd.isna(v) else f"{v:.2f}"
    out = ["f|sample|how|variant|trades|win|pf|sharpe|return|max_dd|per_day|mean_bp|low_bp|high_bp|return_without_best_5"]
    for d in table.to_dict("records"):
        out.append(f"f|{d['sample'][:6]}|{d['how']}|{d['variant']}|{d['trades']:.0f}|{num(d['win'])}|{num(d['pf'])}|"
                   f"{num(d['sharpe'])}|{num(d['return'])}|{num(d['max_dd'])}|{num(d['trades_per_day'])}|"
                   f"{num(d['mean_net_bp'])}|{num(d['mean_low_bp'])}|{num(d['mean_high_bp'])}|"
                   f"{num(d['return_without_best_5'])}")
    return "\n".join(out)


if __name__ == "__main__":
    main(sys.argv[1])
