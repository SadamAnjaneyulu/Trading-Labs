"""Selling the call and the put at the 1 standard deviation levels from 12:30, on NIFTY, BANKNIFTY and SENSEX.

Asked by the owner on 30 December 2026. Choices fixed before the run (all of them option A on the owner's card):
Level    at 12:30 the forecast of how far the index will still move before the close: engine.update_study's updated
         forecast of the variance still to come (the sum of squared 5 minute log moves from 12:30 on), fitted on earlier
         days only. 1 SD = sqrt of it. Upper level = index open of the 12:30 minute x exp(+SD), lower = x exp(-SD).
Trade    in at the open of the 12:30 minute, out at the close of the 14:59 minute (15:00). Sell the call at the first
         strike at or above the upper level and the put at the first strike at or below the lower level (never inside
         the level). No stop, no wings. One trade a day. A day without a price for either leg at the entry open or the
         exit close has no trade; nothing is filled from nearby minutes.
Days     every session with a forecast, from the first day any trade is priced; the all days view and, apart, expiry days
         (the nearest expiry file is that day). Choosing days end on 17 November 2024; later days to 24 December 2026
         are seen (CONTAMINATED OOS).
Costs    1 point slippage an order and engine.option_orb.charges for each leg (as the sweep).
Also     how often the index stayed inside the levels: at the close, never touching them until 15:00, and never touching
         them until the close; and the same trade one minute later, at 3 points of slippage, without the best 5 days, a
         bootstrap range for the average trade, and the worst trades.
Run: python -m engine.bias_sd OUTPUT_DIR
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
from . import bias_sweep as bias
from . import day_study as ds
from . import update_study as us
from .lake import Lake
from .option_orb import HOURS, SESSION_MINUTES, _day_minute, charges
from .vol_study import START

SYMBOLS = ("NIFTY", "BANKNIFTY", "SENSEX")
ENTRY, LAST = 195, 344                 # minutes after 09:15: 12:30 open, 14:59 bar (out at 15:00)
BARS_BEFORE = ENTRY // 5               # 5 minute bars already closed at 12:30
SD = 1.0
EPOCH = date(1970, 1, 1)
VARIANTS = ("as specified", "1 minute later", "3 points slippage")


def levels(spot: float, var: float) -> tuple[float, float]:
    """(lower, upper) = spot x exp(-/+ SD x sqrt(var)); NaN when either input is missing."""
    if not (np.isfinite(spot) and np.isfinite(var) and var > 0):
        return np.nan, np.nan
    s = SD * float(np.sqrt(var))
    return spot * float(np.exp(-s)), spot * float(np.exp(s))


def strikes_for(lower: float, upper: float, step: float) -> tuple[float, float]:
    """(put strike, call strike): the first strike at or beyond each level, so never inside it."""
    return float(np.floor(lower / step + 1e-9) * step), float(np.ceil(upper / step - 1e-9) * step)


def leg(chain: tuple, right: str, strike: float, entry: int, last: int, slip: float, lot: int):
    """(net points, entry price) of one sold option, or None when it has no price at the entry open or exit close."""
    strikes, o, c = chain
    i = int(np.searchsorted(strikes, strike))
    if i >= len(strikes) or strikes[i] != strike:
        return None
    r = 0 if right == "C" else 1
    first, final = o[r, i, entry], c[r, i, last]
    if not (first > 0 and final > 0):
        return None
    sold, bought = max(first - slip, 0.0), final + slip
    return sold - bought - charges(bought, sold, lot), float(first)


def trade(chain: tuple, put_strike: float, call_strike: float, entry: int, last: int, slip: float, lot: int):
    """(net points, premium collected) of the two sold options, or None."""
    call = leg(chain, "C", call_strike, entry, last, slip, lot)
    put = leg(chain, "P", put_strike, entry, last, slip, lot)
    if call is None or put is None:
        return None
    return call[0] + put[0], call[1] + put[1]


def inside(lower: float, upper: float, high: np.ndarray, low: np.ndarray, close: np.ndarray) -> dict | None:
    """Stayed inside, from 12:30 on: at the close, never touching to 15:00, never touching to the close."""
    if not (np.isfinite(lower) and np.isfinite(upper)):
        return None
    h, l = high[ENTRY:], low[ENTRY:]
    if not (np.isfinite(h).any() and np.isfinite(l).any()):
        return None
    cut = LAST - ENTRY + 1
    last_close = close[SESSION_MINUTES - 1]
    if not np.isfinite(last_close):
        last_close = close[~np.isnan(close)][-1]
    return {"close": bool(lower < last_close < upper),
            "to_exit": bool(np.nanmax(h[:cut]) < upper and np.nanmin(l[:cut]) > lower),
            "to_close": bool(np.nanmax(h) < upper and np.nanmin(l) > lower)}


def read_index(lake: Lake, market: str, symbol: str, end: str):
    """Sessions and the 1 minute open, high, low, close of each, [session, minute], plus the 5 minute Days."""
    bars = lake.read_bars(market, symbol, "1m", START, end, hours=HOURS)
    day, minute = _day_minute(bars["ts"])
    keep = (minute >= 0) & (minute < SESSION_MINUTES)
    ns = np.unique(day[keep])
    at = (np.searchsorted(ns, day[keep]), minute[keep])
    arrays = {}
    for k in ("open", "high", "low", "close"):
        a = np.full((len(ns), SESSION_MINUTES), np.nan)
        a[at] = bars[k].to_numpy(zero_copy_only=False)[keep]
        arrays[k] = a
    sessions = [date.fromordinal(EPOCH.toordinal() + int(n)) for n in ns]
    return sessions, arrays, ds.to_days(bars)


def india_vix(lake: Lake, end: str) -> dict:
    t = lake.read_bars("nse", "INDIAVIX", "1m", START, end, hours=HOURS)
    out = {d: float(v) for d, v in zip(t["session_date"].to_pylist(), t["close"].to_pylist())}
    if len(out) < 1000:
        raise SystemExit(f"India VIX is stored for only {len(out)} days; the forecast needs it.")
    return out


def remaining_variance(days: ds.Days, vix: dict) -> dict:
    """{date: the forecast, made at 12:30 from earlier days, of the variance still to come}."""
    f = us.forecasts(days, vix)
    row = us.TIMES.index(BARS_BEFORE)
    return {d: float(v) for d, v in zip(days.dates, f["updated"][row])}


def price_all(lake: Lake, symbol: str, sessions: list, put_k: np.ndarray, call_k: np.ndarray, step: float):
    """For every variant and session: (net points, premium) or NaN. Also whether the session is an expiry day."""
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
    net = {v: np.full(n, np.nan) for v in VARIANTS}
    prem = np.full(n, np.nan)
    expiry_day = np.zeros(n, bool)
    lot = bias.LOT[symbol]
    spec = {"as specified": (ENTRY, LAST, bias.SLIP), "1 minute later": (ENTRY + 1, LAST + 1, bias.SLIP),
            "3 points slippage": (ENTRY, LAST, 3.0)}
    ns = np.array([(d - EPOCH).days for d in sessions])

    def one(item):
        e, idx = item
        raw = lake.store.get(f"{prefix}{e.isoformat()}/data.parquet")
        if raw is None:
            return 0
        t = pq.read_table(io.BytesIO(raw), columns=["ts", "strike", "right", "open", "close"])
        d, m = _day_minute(t["ts"])
        keep = np.isin(d, ns[idx]) & (m >= 0) & (m < SESSION_MINUTES)
        if not keep.any():
            return 0
        strike, opens, closes = (np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float)[keep]
                                 for k in ("strike", "open", "close"))
        call = np.asarray(t["right"].to_numpy(zero_copy_only=False))[keep] == "C"
        chains = bias.day_arrays(d[keep], strike, call, m[keep], opens, closes)
        for i in idx:
            expiry_day[i] = e == sessions[i]
            chain = chains.get(int(ns[i]))
            if chain is None:
                continue
            for name, (a, z, slip) in spec.items():
                r = trade(chain, put_k[i], call_k[i], a, z, slip, lot)
                if r is not None:
                    net[name][i] = r[0]
                    if name == "as specified":
                        prem[i] = r[1]
        return len(idx)

    with ThreadPoolExecutor(6) as pool:
        list(pool.map(one, sorted(by.items())))
    for e, idx in by.items():
        for i in idx:
            expiry_day[i] = e == sessions[i]
    return net, prem, expiry_day


def summarise(net: np.ndarray, spot: np.ndarray, keep: np.ndarray) -> dict:
    """The seven metrics and extras on the kept sessions; every kept session counts, a day without a trade as 0."""
    with np.errstate(invalid="ignore"):
        ret = (net[keep] / spot[keep] * 100)[:, None]
    m = bias.grid_metrics(ret)
    x = net[keep]
    x = x[np.isfinite(x)]
    bp = (net[keep] / spot[keep] * 1e4)
    bp = bp[np.isfinite(bp)]
    lo = hi = np.nan
    if len(bp) > 1:
        means = np.random.default_rng(oos.SEED).choice(bp, (5000, len(bp))).mean(1)
        lo, hi = (float(v) for v in np.percentile(means, [2.5, 97.5]))
    best5 = float(np.sort(np.nan_to_num(ret[:, 0]))[-5:].sum())
    return {"trades": int(m["trades"][0]), "win": float(m["win"][0]), "pf": float(m["pf"][0]),
            "sharpe": float(m["sharpe"][0]), "return": float(m["return"][0]), "max_dd": float(m["max_dd"][0]),
            "per_day": float(m["trades_per_day"][0]), "mean_points": float(x.mean()) if len(x) else np.nan,
            "mean_bp": float(bp.mean()) if len(bp) else np.nan, "low_bp": lo, "high_bp": hi,
            "return_without_best_5": float(m["return"][0]) - best5,
            "worst": ";".join(f"{v:.0f}" for v in np.sort(x)[:3]) if len(x) else ""}


def run_symbol(lake: Lake, symbol: str, vix: dict, end: str, out: list) -> None:
    market, step, _ = bias.INDIA[symbol]
    sessions, a, days = read_index(lake, market, symbol, end)
    var_by_day = remaining_variance(days, vix)
    spot = a["open"][:, ENTRY]
    var = np.array([var_by_day.get(d, np.nan) for d in sessions])
    lower = np.full(len(sessions), np.nan)
    upper = lower.copy()
    for i in range(len(sessions)):
        lower[i], upper[i] = levels(spot[i], var[i])
    put_k, call_k = np.full(len(sessions), np.nan), np.full(len(sessions), np.nan)
    for i in np.flatnonzero(np.isfinite(lower)):
        put_k[i], call_k[i] = strikes_for(lower[i], upper[i], step)
    net, prem, expiry_day = price_all(lake, symbol, sessions, put_k, call_k, step)
    priced = np.isfinite(net["as specified"])
    if not priced.any():
        print(f"{symbol}: no day was priced", flush=True)
        return
    first = int(np.flatnonzero(priced)[0])
    use = np.arange(len(sessions)) >= first
    forecast = np.isfinite(lower) & use
    sd_pct = np.where(forecast, (np.log(upper / spot)) * 100, np.nan)
    print(f"{symbol}: {len(sessions)} sessions, {int(forecast.sum())} with levels from {sessions[first]}, "
          f"{int(priced.sum())} priced, {int((priced & expiry_day).sum())} priced on expiry days; "
          f"average 1 SD = {np.nanmean(sd_pct):.2f}% of the index", flush=True)
    chosen = np.array([d <= bias.INDIA_END for d in sessions])
    views = {"all days": np.ones(len(sessions), bool), "expiry days": expiry_day}
    ins = [inside(lower[i], upper[i], a["high"][i], a["low"][i], a["close"][i]) if forecast[i] else None
           for i in range(len(sessions))]
    for sample, s in (("choosing", chosen), ("seen", ~chosen)):
        for view, v in views.items():
            keep = use & s & v
            got = [ins[i] for i in np.flatnonzero(keep) if ins[i] is not None]
            if got:
                out.append({"kind": "inside", "symbol": symbol, "sample": sample, "view": view, "days": len(got)} |
                           {k: float(np.mean([g[k] for g in got]) * 100) for k in ("close", "to_exit", "to_close")})
            for name in VARIANTS:
                out.append({"kind": "metrics", "symbol": symbol, "sample": sample, "view": view, "variant": name,
                            "mean_premium": float(np.nanmean(np.where(keep, prem, np.nan))) if priced[keep].any() else np.nan}
                           | summarise(net[name], spot, keep))
    for y in sorted({d.year for d in sessions}):
        k = use & np.array([d.year == y for d in sessions]) & priced
        if k.any():
            x = net["as specified"][k]
            out.append({"kind": "year", "symbol": symbol, "year": y, "trades": int(k.sum()),
                        "win": float((x > 0).mean() * 100), "mean_points": float(x.mean()), "sum_points": float(x.sum())})


def main(out_dir: str) -> None:
    lake = Lake.from_env()
    os.makedirs(out_dir, exist_ok=True)
    end = f"{oos.END.isoformat()}T23:59:00+00:00"
    vix = india_vix(lake, end)
    out: list[dict] = []
    for symbol in SYMBOLS:
        run_symbol(lake, symbol, vix, end, out)
    pd.DataFrame(out).to_csv(os.path.join(out_dir, "bias_sd.csv"), index=False, float_format="%.4f")
    print("i|symbol|sample|view|days|close_inside_%|no_touch_to_15:00_%|no_touch_to_close_%")
    for r in out:
        if r["kind"] == "inside":
            print(f"i|{r['symbol']}|{r['sample']}|{r['view']}|{r['days']}|{r['close']:.1f}|{r['to_exit']:.1f}|{r['to_close']:.1f}")
    print("m|symbol|sample|view|variant|trades|win|pf|sharpe|return|max_dd|per_day|mean_points|mean_bp|low_bp|high_bp|"
          "return_without_best_5|worst3|mean_premium")
    for r in out:
        if r["kind"] == "metrics":
            print(f"m|{r['symbol']}|{r['sample']}|{r['view']}|{r['variant']}|{r['trades']}|{r['win']:.1f}|{r['pf']:.2f}|"
                  f"{r['sharpe']:.2f}|{r['return']:.2f}|{r['max_dd']:.2f}|{r['per_day']:.2f}|{r['mean_points']:.1f}|"
                  f"{r['mean_bp']:.1f}|{r['low_bp']:.1f}|{r['high_bp']:.1f}|{r['return_without_best_5']:.2f}|{r['worst']}|"
                  f"{r['mean_premium']:.1f}")
    print("y|symbol|year|trades|win|mean_points|sum_points")
    for r in out:
        if r["kind"] == "year":
            print(f"y|{r['symbol']}|{r['year']}|{r['trades']}|{r['win']:.1f}|{r['mean_points']:.1f}|{r['sum_points']:.0f}")
    print("SUMMARY " + json.dumps({"symbols": list(SYMBOLS)}))


if __name__ == "__main__":
    main(sys.argv[1])
