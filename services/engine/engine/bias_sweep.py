"""Intraday direction bias, in bulk: every strategy over every time window, on all days and on each weekday.

Days      NIFTY and BANKNIFTY from 1 January 2020, SENSEX from 1 January 2023, to 17 November 2024. ES and NQ from
          28 December 2021 to 25 June 2025. Later days are held back for the final exam and are never read.
Windows   5, 15, 30 and 60 minutes, back to back: 09:15 to 15:30 India time, 09:30 to 16:00 New York time. A
          leftover shorter than the window at the end of the day is not a window. In at the open of the window's
          first minute, out at the close of its last. One trade a window a day. No stop, no target.
India     Sell the call, the put or both, at the money or 1, 2 or 3 strikes out. At the money is the strike step
          nearest the index open of the entry minute, a new one every window. Nearest expiry, at most 7 days out.
          A trade without both prices for every leg is left out. 1 point slippage an order and today's published
          charges (engine.option_orb.charges). Return is profit as a % of the index level at entry.
US        Buy, and sell, the front contract as traded. Costs, holidays and half days are engine.window_study's.
Metrics   engine.trade_metrics' definitions. Every session of the range counts in Sharpe, a day without a trade as
          0, so a weekday row is the yearly Sharpe of trading only that weekday.
Luck      Each day's results are centred to average zero and the days resampled 1,000 times: how many rows would
          still show a Sharpe above 1, and how high the best would be, with no edge after costs anywhere.
No minimum number of trades. Run: python -m engine.bias_sweep OUTPUT_DIR
"""
from __future__ import annotations

import io
import json
import os
import sys
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

import numpy as np
import pandas as pd
import pyarrow.parquet as pq

from . import window_study as ws
from .lake import Lake
from .option_orb import EPOCH, HOURS, SESSION_MINUTES, _day_minute, charges
from .trade_metrics import metrics

INDIA = {"NIFTY": ("nse", 50.0, date(2020, 1, 1)), "BANKNIFTY": ("nse", 100.0, date(2020, 1, 1)),
         "SENSEX": ("bse", 100.0, date(2023, 1, 1))}
INDIA_END = date(2024, 11, 17)
US = ("ES", "NQ")
US_START, US_END = date(2021, 12, 28), date(2025, 6, 25)
LOT = {"NIFTY": 65, "BANKNIFTY": 30, "SENSEX": 20}
STEPS = (5, 15, 30, 60)
OTM = (0, 1, 2, 3)
SLIP = 1.0
BAR = 1.0                   # a row passes with a Sharpe above this, after costs
DRAWS, SEED = 1000, 7
CHECK_EVERY = 10            # one expiry file in ten is priced a second time, one trade at a time
VIEWS = ("All days",) + ws.WEEKDAYS
STATS = ("trades", "win", "pf", "sharpe", "return", "max_dd", "trades_per_day")
_charges = np.vectorize(charges, otypes=[float], excluded=[2])


def name_of(k: int, legs: str) -> str:
    where = "ATM" if k == 0 else f"OTM{k}"
    return f"Sell {where} " + {"C": "call", "P": "put", "CP": "call and put"}[legs]


STRATEGIES = [(k, legs) for k in OTM for legs in ("C", "P", "CP")]


def windows(minutes: int) -> list[tuple[int, int]]:
    """(window length, minutes after the open) of every window of a day."""
    return [(step, a) for step in STEPS for a in range(0, minutes - step + 1, step)]


# ------------------------------------------------------------------ India
def day_arrays(n: np.ndarray, strike, call, minute, opens, closes) -> dict:
    """One expiry's rows as {day: (strikes, open[right, strike, minute], close[...])}; right 0 is the call."""
    out = {}
    for d in np.unique(n):
        m = n == d
        strikes = np.unique(strike[m])
        o = np.full((2, len(strikes), SESSION_MINUTES), np.nan)
        c = o.copy()
        at = (np.where(call[m], 0, 1), np.searchsorted(strikes, strike[m]), minute[m])
        o[at], c[at] = opens[m], closes[m]
        out[int(d)] = (strikes, o, c)
    return out


def price_day(spot: np.ndarray, chain: tuple, step: float, lot: int, entry: np.ndarray, leave: np.ndarray):
    """spot[minute]: the index open. Returns (net points, gross points), each [strategy, window], NaN for no trade."""
    strikes, o, c = chain
    at = spot[entry]
    atm = np.floor(at / step + 0.5) * step
    legs = {}
    for k in OTM:
        for right, side, sign in (("C", 0, 1), ("P", 1, -1)):
            want = atm + sign * k * step
            i = np.clip(np.searchsorted(strikes, want), 0, len(strikes) - 1)
            sold_at, bought_at = o[side, i, entry], c[side, i, leave]
            ok = (strikes[i] == want) & np.isfinite(at) & (sold_at > 0) & (bought_at > 0)
            sold = np.maximum(sold_at[ok] - SLIP, 0.0)
            bought = bought_at[ok] + SLIP
            net, gross = np.full(len(entry), np.nan), np.full(len(entry), np.nan)
            if ok.any():
                net[ok] = sold - bought - _charges(bought, sold, lot)
                gross[ok] = sold_at[ok] - bought_at[ok]
            legs[k, right] = net, gross
    net = np.full((len(STRATEGIES), len(entry)), np.nan)
    gross = net.copy()
    for s, (k, which) in enumerate(STRATEGIES):
        net[s] = sum(legs[k, r][0] for r in which)          # NaN unless every leg priced
        gross[s] = sum(legs[k, r][1] for r in which)
    return net, gross


def price_day_slowly(spot, rows: dict, step: float, lot: int, wins: list) -> np.ndarray:
    """The same net points one trade at a time from a plain table of bars, to check price_day."""
    out = np.full((len(STRATEGIES), len(wins)), np.nan)
    for w, (length, a) in enumerate(wins):
        if not np.isfinite(spot[a]):
            continue
        atm = int(spot[a] / step + 0.5) * step
        for s, (k, which) in enumerate(STRATEGIES):
            total = 0.0
            for right in which:
                strike = atm + k * step if right == "C" else atm - k * step
                first, last = rows.get((right, strike, a)), rows.get((right, strike, a + length - 1))
                if first is None or last is None or not (first[0] > 0 and last[1] > 0):
                    total = np.nan
                    break
                sold, bought = max(first[0] - SLIP, 0.0), last[1] + SLIP
                total += sold - bought - charges(bought, sold, lot)
            out[s, w] = total
    return out


def india(lake: Lake, symbol: str, start: date | None = None, end: date = INDIA_END,
          wins: list[tuple[int, int]] | None = None) -> dict:
    market, step, first = INDIA[symbol]
    first = start or first
    bars = lake.read_bars(market, symbol, "1m", first.isoformat(), f"{end.isoformat()}T23:59:00+00:00", hours=HOURS)
    under = f"options/market={market}/underlying={symbol}/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(k[len(prefix):].split("/")[0]) for k, _ in lake.store.list(under)
                      if k.startswith(prefix))
    if bars.num_rows == 0 or not expiries:
        raise SystemExit(f"{symbol}: 1 minute index bars or option files are not stored.")
    day, minute = _day_minute(bars["ts"])
    inside = (minute >= 0) & (minute < SESSION_MINUTES)
    day, minute = day[inside], minute[inside]
    ns = np.unique(day)
    spot = np.full((len(ns), SESSION_MINUTES), np.nan)
    spot[np.searchsorted(ns, day), minute] = bars["open"].to_numpy()[inside]
    sessions = [EPOCH + timedelta(days=int(n)) for n in ns]

    wins = windows(SESSION_MINUTES) if wins is None else wins
    entry = np.array([a for _, a in wins])
    leave = np.array([a + length - 1 for length, a in wins])
    by_expiry: dict[date, list[int]] = {}
    no_expiry = 0
    for i, d in enumerate(sessions):
        e = next((e for e in expiries if e >= d), None)
        if e is None or (e - d).days > 7:
            no_expiry += 1
        else:
            by_expiry.setdefault(e, []).append(i)

    net = np.full((len(sessions), len(STRATEGIES), len(wins)), np.nan, dtype=np.float32)
    gross = net.copy()

    def one(job) -> tuple[int, int, int]:
        nth, (e, days) = job
        raw = lake.store.get(f"{prefix}{e.isoformat()}/data.parquet")
        if raw is None:
            return 0, 0, len(days)
        t = pq.read_table(io.BytesIO(raw), columns=["ts", "strike", "right", "open", "close"])
        n, m = _day_minute(t["ts"])
        keep = np.isin(n, ns[days]) & (m >= 0) & (m < SESSION_MINUTES)
        if not keep.any():
            return 0, 0, len(days)
        strike, opens, closes = (np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float)[keep]
                                 for k in ("strike", "open", "close"))
        call = np.asarray(t["right"].to_numpy(zero_copy_only=False))[keep] == "C"
        n, m = n[keep], m[keep]
        chains = day_arrays(n, strike, call, m, opens, closes)
        checked = differ = missing = 0
        for i in days:
            chain = chains.get(int(ns[i]))
            if chain is None:
                missing += 1
                continue
            net[i], gross[i] = price_day(spot[i], chain, step, LOT[symbol], entry, leave)
            if nth % CHECK_EVERY == 0:
                on = n == ns[i]
                rows = {("C" if cp else "P", k, mm): (o, c) for cp, k, mm, o, c in
                        zip(call[on], strike[on], m[on], opens[on], closes[on])}
                again = price_day_slowly(spot[i], rows, step, LOT[symbol], wins).astype(np.float32)
                differ += int((~np.isclose(again, net[i], atol=0.01, equal_nan=True)).sum())
                checked += again.size
        return checked, differ, missing

    # Sessions from each day to the expiry it trades: 0 on expiry day, -1 for a day with none within 7 days.
    to_expiry = np.full(len(sessions), -1)
    for e, days in by_expiry.items():
        upto = bisect_right(sessions, e)
        beyond = int(np.busday_count(sessions[-1] + timedelta(days=1), e + timedelta(days=1))) if e > sessions[-1] else 0
        for i in days:
            to_expiry[i] = upto - 1 - i + beyond

    with ThreadPoolExecutor(6) as pool:
        done = list(pool.map(one, enumerate(sorted(by_expiry.items()))))
    checked, differ, no_file = (sum(x[i] for x in done) for i in range(3))

    cells = [(symbol, name_of(k, legs), length, label(a, length, 9 * 60 + 15)) for k, legs in STRATEGIES
             for length, a in wins]
    base = spot[:, entry].astype(np.float32)
    return {
        "symbol": symbol, "sessions": sessions, "cells": cells, "to_expiry": to_expiry,
        "net": net.reshape(len(sessions), -1), "gross": gross.reshape(len(sessions), -1),
        "base": np.tile(base, (1, len(STRATEGIES))),
        "coverage": {"first_day": str(sessions[0]), "last_day": str(sessions[-1]), "sessions": len(sessions),
                     "days_without_a_weekly_expiry": no_expiry, "days_without_option_rows": no_file,
                     "trades_priced_pct": round(float(np.isfinite(net).mean() * 100), 2),
                     "second_pricing_checked": checked, "second_pricing_differences": differ},
    }


def label(a: int, length: int, opens: int) -> str:
    return f"{ws.clock(opens + a)}-{ws.clock(opens + a + length)}"


# ------------------------------------------------------------------ US
def us(lake: Lake, symbol: str, start: date = US_START, end: date = US_END,
       wins: list[tuple[int, int]] | None = None) -> dict:
    bars = ws.us_bars(lake, symbol, start, end)
    wins = windows(ws.US_CLOSE - ws.US_OPEN) if wins is None else wins
    asked = set(wins)
    parts, cells, sessions = [], [], None
    for side in ("buy", "sell"):
        for step in STEPS:
            # One call prices every window of a length that starts the same number of minutes off the grid.
            for off in sorted({a % step for length, a in asked if length == step}):
                days, t = ws.us_trades(bars, symbol, side, step, ws.US_OPEN + off, ws.US_CLOSE, start, end)
                sessions = sessions or days
                for window, sub in t.groupby("window", sort=True):
                    if (step, ws.minute_of(window[:5]) - ws.US_OPEN) not in asked:
                        continue
                    sub = sub.set_index("day").reindex(days)
                    parts.append(sub[["pnl_points", "gross_points", "base"]].to_numpy(np.float32))
                    cells.append((symbol, f"{side.capitalize()} the future", step, window))
    stack = np.stack(parts, axis=1)
    return {
        "symbol": symbol, "sessions": sessions, "cells": cells,
        "net": stack[:, :, 0], "gross": stack[:, :, 1], "base": stack[:, :, 2],
        "coverage": {"first_day": str(sessions[0]), "last_day": str(sessions[-1]), "sessions": len(sessions),
                     "trades_priced_pct": round(float(np.isfinite(stack[:, :, 0]).mean() * 100), 2)},
    }


# ------------------------------------------------------------------ metrics and luck
def view_masks(sessions: list) -> list[np.ndarray]:
    weekday = np.array([d.weekday() for d in sessions])
    return [np.ones(len(sessions), bool)] + [weekday == i for i in range(5)]


def grid_metrics(ret: np.ndarray) -> dict[str, np.ndarray]:
    """engine.trade_metrics for many columns at once. ret[day, row]: % return, NaN for no trade."""
    have = np.isfinite(ret)
    x = np.where(have, ret, 0.0).astype(np.float64)
    n = have.sum(0)
    gains, losses = np.where(x > 0, x, 0.0).sum(0), -np.where(x < 0, x, 0.0).sum(0)
    sd = x.std(0, ddof=1)
    eq = np.cumsum(x, axis=0)
    high = np.maximum(np.maximum.accumulate(eq, axis=0), 0.0)
    with np.errstate(invalid="ignore", divide="ignore"):
        return {
            "trades": n,
            "win": np.where(n > 0, (x > 0).sum(0) / n * 100, np.nan),
            "pf": np.where(losses > 0, gains / losses, np.nan),
            "sharpe": np.where((sd > 1e-12) & (n > 0), x.mean(0) / sd * np.sqrt(252), np.nan),
            "return": x.sum(0),
            "max_dd": (high - eq).max(0),
            "trades_per_day": n / len(x),
        }


def luck(x: np.ndarray, draws: int = DRAWS, seed: int = SEED, chunk: int = 2000) -> dict:
    """x[day, row]: % return, 0 for no trade. Rows above the bar, and the best row, when no row has an edge."""
    days = len(x)
    rng = np.random.default_rng(seed)
    w = np.stack([np.bincount(rng.integers(0, days, days), minlength=days) for _ in range(draws)]).astype(np.float32)
    passed, best = np.zeros(draws), np.full(draws, -np.inf)
    for i in range(0, x.shape[1], chunk):
        c = x[:, i:i + chunk].astype(np.float32)
        c = c - c.mean(0)
        mean = (w @ c) / days
        var = ((w @ (c * c)) - days * mean * mean) / (days - 1)
        with np.errstate(invalid="ignore", divide="ignore"):
            s = np.where(var > 1e-12, mean / np.sqrt(var) * np.sqrt(252), -np.inf)
        passed += (s > BAR).sum(1)
        best = np.maximum(best, s.max(1))
    return {"passed_typical": float(np.median(passed)), "passed_95": float(np.percentile(passed, 95)),
            "best_typical": float(np.median(best)), "best_95": float(np.percentile(best, 95))}


def summarise(part: dict) -> tuple[pd.DataFrame, dict]:
    """Every row's metrics, and what the run of this symbol found against luck and against the desk's function."""
    sessions = part["sessions"]
    with np.errstate(invalid="ignore"):
        ret = part["net"] / part["base"] * 100
        gross = part["gross"] / part["base"] * 100
    frames, centred, gross_passed = [], [], 0
    head = pd.DataFrame(part["cells"], columns=["symbol", "strategy", "minutes", "window"])
    masks = view_masks(sessions)
    for view, mask in zip(VIEWS, masks):
        r = np.where(mask[:, None], ret, np.nan)
        frames.append(head.assign(day=view, **grid_metrics(r)))
        centred.append(np.nan_to_num(r))
        gross_passed += int((grid_metrics(np.where(mask[:, None], gross, np.nan))["sharpe"] > BAR).sum())
    table = pd.concat(frames, ignore_index=True)

    # The same numbers from the desk's own function, for every passing row and 200 others.
    passing = np.flatnonzero(table["sharpe"].to_numpy() > BAR)
    others = np.random.default_rng(SEED).choice(len(table), min(200, len(table)), replace=False)
    differ = 0
    for i in np.union1d(passing, others):
        v, j = divmod(int(i), len(head))
        rows = masks[v] & np.isfinite(ret[:, j])
        own = metrics(pd.DataFrame({"day": np.array(sessions)[rows], "pnl_points": part["net"][rows, j].astype(float),
                                    "base": part["base"][rows, j].astype(float)}), sessions)
        a, b = table.iloc[i], own
        same = a["trades"] == b["total_trades"] and all(
            (b[src] is None and pd.isna(a[k])) or (b[src] is not None and abs(a[k] - b[src]) < 1e-3)
            for k, src in (("sharpe", "sharpe"), ("return", "return_pct"), ("max_dd", "max_drawdown_pct")))
        differ += not same
    found = {
        "rows": len(table), "passed": int(len(passing)), "passed_before_costs": gross_passed,
        "best_sharpe": None if table["sharpe"].isna().all() else float(table["sharpe"].max()),
        "luck": luck(np.hstack(centred)), "metric_checks": int(len(np.union1d(passing, others))),
        "metric_differences": differ,
    }
    return table, found


def report(table: pd.DataFrame, found: dict) -> str:
    """Plain text: coverage and luck first, then every row above the bar."""
    lines = []
    for symbol, f in found.items():
        lines.append(f"{symbol}: {json.dumps(f)}")
    top = table[table["sharpe"] > BAR].sort_values(["symbol", "sharpe"], ascending=[True, False])
    lines.append(f"ROWS ABOVE SHARPE {BAR:g} AFTER COSTS: {len(top)} of {len(table)}")
    lines.append("symbol|strategy|min|window|day|trades|win|pf|sharpe|return|max_dd|per_day")
    for d in top.head(600).to_dict("records"):      # itertuples would rename the "return" column
        lines.append(f"{d['symbol']}|{d['strategy']}|{d['minutes']}|{d['window']}|{d['day'][:3]}|{d['trades']}|"
                     f"{d['win']:.1f}|{d['pf']:.2f}|{d['sharpe']:.2f}|{d['return']:.2f}|{d['max_dd']:.2f}|"
                     f"{d['trades_per_day']:.2f}")
    if len(top) > 600:
        lines.append(f"({len(top) - 600} more in the CSV file)")
    return "\n".join(lines)


def week(table: pd.DataFrame) -> pd.DataFrame:
    """Sharpe on all days and on each weekday, one row for every setup that passes on any of them."""
    setup = ["symbol", "strategy", "minutes", "window"]
    wide = table.pivot(index=setup, columns="day", values="sharpe")[list(VIEWS)]
    return wide[(wide > BAR).any(axis=1)].sort_values(["symbol", "All days"], ascending=[True, False]).reset_index()


def week_text(wide: pd.DataFrame) -> str:
    lines = [f"WEEK SHARPE: {len(wide)} setups", "w|symbol|strategy|min|window|" + "|".join(v[:3] for v in VIEWS)]
    for r in wide.itertuples(index=False):
        symbol, strategy, minutes, window, *sharpes = r
        lines.append(f"w|{symbol}|{strategy}|{minutes}|{window}|"
                     + "|".join("" if pd.isna(v) else f"{v:.2f}" for v in sharpes))
    return "\n".join(lines)


def main(out_dir: str) -> None:
    lake = Lake.from_env()
    os.makedirs(out_dir, exist_ok=True)
    tables, found = [], {}
    for symbol in (*INDIA, *US):
        part = india(lake, symbol) if symbol in INDIA else us(lake, symbol)
        table, f = summarise(part)
        tables.append(table)
        found[symbol] = part["coverage"] | f
        print(f"{symbol} done: {json.dumps(found[symbol])}", flush=True)
    table = pd.concat(tables, ignore_index=True)
    table.to_csv(os.path.join(out_dir, "bias_all_rows.csv.gz"), index=False, float_format="%.4f")
    table[table["sharpe"] > BAR].sort_values(["symbol", "sharpe"], ascending=[True, False]).to_csv(
        os.path.join(out_dir, "bias_above_1.csv"), index=False, float_format="%.4f")
    with open(os.path.join(out_dir, "bias_summary.json"), "w") as f:
        json.dump(found, f, indent=1)
    wide = week(table)
    wide.to_csv(os.path.join(out_dir, "bias_week_sharpe.csv"), index=False, float_format="%.4f")
    print(report(table, found))
    print(week_text(wide))


if __name__ == "__main__":
    main(sys.argv[1])
