"""The 1 SD strangle from 12:30 with the owner's stop: when the index breaks a line, buy back that side only.

Asked by the owner on 30 December 2026. Everything of engine.bias_sd stays the same (levels at 12:30 from update_study,
call at the first strike at or above the upper level, put at the first strike at or below the lower level, in at the
12:30 open, out at 15:00, 1 point slippage an order plus charges, one trade a day).
Stop     the call is bought back when a 1 minute CLOSE of the index is above the upper level, the put when a 1 minute
         close is below the lower level (the owner: "whenever we close above that 1 SD line, close that side"). Checked
         from the entry minute to the 14:58 bar. The other side stays in until 15:00. No re-entry. Both sides can stop.
Fill     as specified: the OPEN of that option's next minute (the trigger bar has closed, the order goes after it).
         Also shown: the close of the trigger minute (an optimistic fill). A day whose option has no price at the fill
         minute has no trade in that variant (nothing is filled from nearby minutes), and is counted.
Samples  the owner's split. NIFTY and BANKNIFTY: in sample 1 January 2022 to 31 December 2024 (3 years), out of sample
         1 January 2025 to 24 December 2026. SENSEX: in sample from its first priced day (November 2023) to
         31 December 2025, out of sample 2026. Sessions count from the first priced day on or after the start. All of these days were already seen in earlier tests, so the out of
         sample rows are labelled CONTAMINATED OOS: not independent evidence.
Also     the same trade without a stop on the same days, one minute later, 3 points slippage, and the number of stops.
Run: python -m engine.bias_sd_stop OUTPUT_DIR
"""
from __future__ import annotations

import io
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date

import numpy as np
import pandas as pd
import pyarrow.parquet as pq

from . import bias_oos as oos
from . import bias_sd as sd
from . import bias_sweep as bias
from .lake import Lake
from .option_orb import SESSION_MINUTES, _day_minute, charges

SPLIT = {"NIFTY": (date(2022, 1, 1), date(2025, 1, 1)), "BANKNIFTY": (date(2022, 1, 1), date(2025, 1, 1)),
         "SENSEX": (date(2023, 1, 1), date(2026, 1, 1))}
# name -> (entry minute, exit minute, slippage, stop, fill: "next" open or "close" of the trigger minute)
SCENARIOS = {"no stop": (sd.ENTRY, sd.LAST, 1.0, False, "next"),
             "stop, fill at next minute open": (sd.ENTRY, sd.LAST, 1.0, True, "next"),
             "stop, fill at trigger minute close": (sd.ENTRY, sd.LAST, 1.0, True, "close"),
             "stop, 1 minute later": (sd.ENTRY + 1, sd.LAST + 1, 1.0, True, "next"),
             "stop, 3 points slippage": (sd.ENTRY, sd.LAST, 3.0, True, "next")}
MAIN = "stop, fill at next minute open"


def trigger(close: np.ndarray, level: float, above: bool, entry: int, last: int) -> int | None:
    """First minute in [entry, last - 1] whose 1 minute close is beyond the level, or None."""
    seg = close[entry:last]
    with np.errstate(invalid="ignore"):
        hit = np.flatnonzero(seg > level if above else seg < level)
    return int(entry + hit[0]) if len(hit) else None


def leg(chain: tuple, right: str, strike: float, entry: int, last: int, slip: float, lot: int,
        stop_at: int | None, fill: str):
    """(net points, entry price, stopped) of one sold option; None when a needed price is missing."""
    strikes, o, c = chain
    i = int(np.searchsorted(strikes, strike))
    if i >= len(strikes) or strikes[i] != strike:
        return None
    r = 0 if right == "C" else 1
    first = o[r, i, entry]
    if stop_at is not None:
        back = o[r, i, stop_at + 1] if fill == "next" else c[r, i, stop_at]
    else:
        back = c[r, i, last]
    if not (first > 0 and back > 0):
        return None
    sold, bought = max(first - slip, 0.0), back + slip
    return sold - bought - charges(bought, sold, lot), float(first), stop_at is not None


def trade(chain: tuple, put_k: float, call_k: float, lower: float, upper: float, close: np.ndarray, spec: tuple, lot: int):
    """(net points, premium, call stopped, put stopped) or None."""
    entry, last, slip, stop, fill = spec
    t_call = trigger(close, upper, True, entry, last) if stop else None
    t_put = trigger(close, lower, False, entry, last) if stop else None
    call = leg(chain, "C", call_k, entry, last, slip, lot, t_call, fill)
    put = leg(chain, "P", put_k, entry, last, slip, lot, t_put, fill)
    if call is None or put is None:
        return None
    return call[0] + put[0], call[1] + put[1], call[2], put[2]


def price_all(lake: Lake, symbol: str, sessions: list, put_k, call_k, lower, upper, close):
    market = bias.INDIA[symbol][0]
    under = f"options/market={market}/underlying={symbol}/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(k[len(prefix):].split("/")[0]) for k, _ in lake.store.list(under)
                      if k.startswith(prefix))
    by: dict[date, list[int]] = {}
    for i, d in enumerate(sessions):
        if not (np.isfinite(put_k[i]) and np.isfinite(call_k[i])):
            continue
        e = next((e for e in expiries if e >= d), None)
        if e is not None and (e - d).days <= 7:
            by.setdefault(e, []).append(i)
    n = len(sessions)
    net = {v: np.full(n, np.nan) for v in SCENARIOS}
    prem = np.full(n, np.nan)
    stops = np.zeros((n, 2), bool)
    expiry_day = np.zeros(n, bool)
    lot = bias.LOT[symbol]
    ns = np.array([(d - sd.EPOCH).days for d in sessions])

    def one(item):
        e, idx = item
        raw = lake.store.get(f"{prefix}{e.isoformat()}/data.parquet")
        if raw is None:
            return
        t = pq.read_table(io.BytesIO(raw), columns=["ts", "strike", "right", "open", "close"])
        d, m = _day_minute(t["ts"])
        keep = np.isin(d, ns[idx]) & (m >= 0) & (m < SESSION_MINUTES)
        if not keep.any():
            return
        strike, opens, closes = (np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float)[keep]
                                 for k in ("strike", "open", "close"))
        call = np.asarray(t["right"].to_numpy(zero_copy_only=False))[keep] == "C"
        chains = bias.day_arrays(d[keep], strike, call, m[keep], opens, closes)
        for i in idx:
            expiry_day[i] = e == sessions[i]
            chain = chains.get(int(ns[i]))
            if chain is None:
                continue
            for name, spec in SCENARIOS.items():
                r = trade(chain, put_k[i], call_k[i], lower[i], upper[i], close[i], spec, lot)
                if r is not None:
                    net[name][i] = r[0]
                    if name == MAIN:
                        prem[i] = r[1]
                        stops[i] = r[2], r[3]

    with ThreadPoolExecutor(6) as pool:
        list(pool.map(one, sorted(by.items())))
    return net, prem, stops, expiry_day


def run_symbol(lake: Lake, symbol: str, vix: dict, end: str, out: list) -> None:
    market, step, _ = bias.INDIA[symbol]
    sessions, a, days = sd.read_index(lake, market, symbol, end)
    var_by_day = sd.remaining_variance(days, vix)
    spot = a["open"][:, sd.ENTRY]
    lower = np.full(len(sessions), np.nan)
    upper, put_k, call_k = lower.copy(), lower.copy(), lower.copy()
    for i, d in enumerate(sessions):
        lower[i], upper[i] = sd.levels(spot[i], var_by_day.get(d, np.nan))
        if np.isfinite(lower[i]):
            put_k[i], call_k[i] = sd.strikes_for(lower[i], upper[i], step)
    net, prem, stops, expiry_day = price_all(lake, symbol, sessions, put_k, call_k, lower, upper, a["close"])
    start, cut = SPLIT[symbol]
    first = [i for i, d in enumerate(sessions) if d >= start and np.isfinite(net["no stop"][i])]
    if not first:
        print(f"{symbol}: no day was priced", flush=True)
        return
    use = np.zeros(len(sessions), bool)
    use[first[0]:] = True
    in_sample = np.array([d < cut for d in sessions])
    print(f"{symbol}: {int(np.isfinite(lower[use]).sum())} sessions with levels from {sessions[first[0]]}; priced without "
          f"a stop {int(np.isfinite(net['no stop'][use]).sum())}, with the stop {int(np.isfinite(net[MAIN][use]).sum())}",
          flush=True)
    views = {"all days": np.ones(len(sessions), bool), "expiry days": expiry_day}
    for sample, s in (("in sample", in_sample), ("out of sample (CONTAMINATED OOS)", ~in_sample)):
        for view, v in views.items():
            keep = use & s & v
            ok = keep & np.isfinite(net["no stop"])
            out.append({"kind": "stops", "symbol": symbol, "sample": sample, "view": view,
                        "days": int(ok.sum()), "priced_with_stop": int((keep & np.isfinite(net[MAIN])).sum()),
                        "call_stopped": int((stops[keep & np.isfinite(net[MAIN]), 0]).sum()),
                        "put_stopped": int((stops[keep & np.isfinite(net[MAIN]), 1]).sum()),
                        "both": int(stops[keep & np.isfinite(net[MAIN])].all(1).sum())})
            for name in SCENARIOS:
                out.append({"kind": "metrics", "symbol": symbol, "sample": sample, "view": view, "variant": name}
                           | sd.summarise(net[name], spot, keep))
    for y in sorted({d.year for d in sessions}):
        for name in ("no stop", MAIN):
            k = use & np.array([d.year == y for d in sessions]) & np.isfinite(net[name])
            if k.any():
                x = net[name][k]
                out.append({"kind": "year", "symbol": symbol, "year": y, "variant": name, "trades": int(k.sum()),
                            "win": float((x > 0).mean() * 100), "mean_points": float(x.mean()),
                            "sum_points": float(x.sum())})


def main(out_dir: str) -> None:
    lake = Lake.from_env()
    os.makedirs(out_dir, exist_ok=True)
    end = f"{oos.END.isoformat()}T23:59:00+00:00"
    vix = sd.india_vix(lake, end)
    out: list[dict] = []
    for symbol in sd.SYMBOLS:
        run_symbol(lake, symbol, vix, end, out)
    pd.DataFrame(out).to_csv(os.path.join(out_dir, "bias_sd_stop.csv"), index=False, float_format="%.4f")
    print("s|symbol|sample|view|days_no_stop|priced_with_stop|call_stopped|put_stopped|both_stopped")
    for r in out:
        if r["kind"] == "stops":
            print(f"s|{r['symbol']}|{r['sample']}|{r['view']}|{r['days']}|{r['priced_with_stop']}|{r['call_stopped']}|"
                  f"{r['put_stopped']}|{r['both']}")
    print("m|symbol|sample|view|variant|trades|win|pf|sharpe|return|max_dd|per_day|mean_points|mean_bp|low_bp|high_bp|"
          "return_without_best_5|worst3")
    for r in out:
        if r["kind"] == "metrics":
            print(f"m|{r['symbol']}|{r['sample']}|{r['view']}|{r['variant']}|{r['trades']}|{r['win']:.1f}|{r['pf']:.2f}|"
                  f"{r['sharpe']:.2f}|{r['return']:.2f}|{r['max_dd']:.2f}|{r['per_day']:.2f}|{r['mean_points']:.1f}|"
                  f"{r['mean_bp']:.1f}|{r['low_bp']:.1f}|{r['high_bp']:.1f}|{r['return_without_best_5']:.2f}|{r['worst']}")
    print("y|symbol|year|variant|trades|win|mean_points|sum_points")
    for r in out:
        if r["kind"] == "year":
            print(f"y|{r['symbol']}|{r['year']}|{r['variant']}|{r['trades']}|{r['win']:.1f}|{r['mean_points']:.1f}|"
                  f"{r['sum_points']:.0f}")
    print("SUMMARY " + json.dumps({"symbols": list(sd.SYMBOLS)}))


if __name__ == "__main__":
    main(sys.argv[1])
