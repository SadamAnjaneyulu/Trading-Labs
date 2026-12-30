"""Forced flow study, India: trades built on traders who must trade, tested on built on days only.

The rules below were written before any result was read (docs/FORCED_FLOW_INDIA.md has the reasons and sources).

Data      Built on days only: every row is read with session_date before 2024-11-18, where held back days start.
          F1 uses NSE's daily equity file (nse/equity, from Jan 2019); returns are chained from close / previous
          close, so splits and bonuses on the ex day do not show as moves. Market leg: NIFTYBEES.
          F2 uses Nifty futures closes (nse/fo_index, from 2015) and Sensex index closes (Groww 1m, from 2023).
          F3 uses Nifty and Sensex 1 minute index bars (Groww, Nifty from 2020, Sensex from 2023), 09:15 to 15:30.
F1        Index replacements (engine/data/forced_flow_events.json, scheduled reviews only). Groups by the net sign of
          the passive trade: Nifty 50 in (buy), Nifty 50 out (sell), Nifty Next 50 in not from Nifty 50 (buy),
          Nifty Next 50 out not into Nifty 50 (sell).
          R1 ride: from the close of the first session after the announcement to the close of the last session
             before the effective date, in the direction of the passive trade.
          R2 fade: from that close to 5 sessions later, against it.
          Return: stock minus NIFTYBEES over the same sessions.
F2        Month turn. M1: long from the close of the session before the month's last session to the close of
          the third session of the next month (the last session and the first three). M2 (the public "SIP day" claim): long for one session on the first
          session on or after the 1st, 5th, 10th and 15th of each month.
F3        Index rebalance closes (MSCI: last session of Feb, May, Aug, Nov; Nifty: the close-of day of each review).
          At the 15:29 bar's close, go against the move from 15:00 to then. C1 exits at the next session's 09:19 bar
          close, C2 at the next session's 15:29 bar close.
Costs     Shares (F1): 0.111% each fill (published delivery charges, baseCosts.ts) + 0.05% slippage each fill
          (assumption) on the stock leg, 0.03% each fill on the index leg. Index (F2, F3): 0.03% each fill plus
          2 ticks of 0.05 slippage each fill.
Chance    F1: 2000 placebo draws, the same stocks and window lengths at random dates away from any review.
          F2: 2000 circular shifts of the month calendar against the returns. F3: 5000 random sets of other days.
          One sided, then Holm over all 16 tries.
Pass      Holm p below 0.05, mean net return a trade above 0, and the same sign in both halves of the sample.

Run: python -m engine.forced_flow_india coverage | study OUTPUT.json
"""
from __future__ import annotations

import io
import json
import math
import sys
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from .lake import Lake

CUT = date(2024, 11, 18)
CUT_TS = "2024-11-18T03:45:00+00:00"
START_1M = "2020-01-01T03:45:00+00:00"
HOURS = "09:15-15:30 Asia/Kolkata"
EVENTS = Path(__file__).with_name("data") / "forced_flow_events.json"
STOCK_FILL, SLIP_FILL, INDEX_FILL, TICKS = 0.00111, 0.0005, 0.0003, 0.1
FADE_DAYS, AWAY, DRAWS, SHIFTS, SETS, TRIES, SEED = 5, 30, 2000, 2000, 5000, 16, 20261226
MSCI_MONTHS = (2, 5, 8, 11)


# ------------------------------------------------------------------ data
def _table(lake: Lake, key: str, columns: list[str], filters: list) -> pa.Table | None:
    data = lake.store.get(key)
    if data is None:
        return None
    return pq.read_table(io.BytesIO(data), columns=columns, filters=filters)


def equity(lake: Lake, symbols: set[str], first: date = date(2019, 1, 1), last: date = CUT
           ) -> dict[str, tuple[list[date], np.ndarray]]:
    """symbol -> (sessions, chained daily gross return close / prev close). EQ wins over BE on the same day.
    Rows from `first` up to but not including `last`."""
    rows: dict[str, dict[date, tuple[str, float]]] = {}
    for year in range(first.year, last.year + 1):
        t = _table(lake, f"nse/equity/year={year}/data.parquet", ["session_date", "symbol", "series", "close", "prev_close"],
                   [("session_date", ">=", first), ("session_date", "<", last), ("symbol", "in", sorted(symbols)),
                    ("series", "in", ["EQ", "BE"])])
        if t is None:
            continue
        for r in t.to_pylist():
            c, p = r["close"], r["prev_close"]
            if not c or not p or c <= 0 or p <= 0:
                continue
            day = rows.setdefault(r["symbol"], {})
            if r["session_date"] not in day or r["series"] == "EQ":
                day[r["session_date"]] = (r["series"], c / p)
    return {s: (sorted(d), np.array([d[k][1] for k in sorted(d)])) for s, d in rows.items()}


def nifty_futures(lake: Lake) -> tuple[list[date], np.ndarray, np.ndarray]:
    """(sessions, daily return of the nearest contract that is still open the next day, price)."""
    by_day: dict[date, dict[date, float]] = {}
    for year in range(2015, CUT.year + 1):
        t = _table(lake, f"nse/fo_index/year={year}/data.parquet", ["session_date", "instrument", "symbol", "expiry", "close"],
                   [("session_date", "<", CUT), ("symbol", "=", "NIFTY"), ("instrument", "=", "future")])
        if t is None:
            continue
        for r in t.to_pylist():
            if r["close"] and r["close"] > 0 and r["expiry"]:
                by_day.setdefault(r["session_date"], {})[r["expiry"]] = r["close"]
    days = sorted(by_day)
    out_d, ret, px = [], [], []
    for a, b in zip(days, days[1:]):
        live = [e for e in by_day[a] if e >= b and e in by_day[b]]
        if not live:
            continue
        e = min(live)
        out_d.append(b)
        ret.append(by_day[b][e] / by_day[a][e] - 1)
        px.append(by_day[a][e])
    return out_d, np.array(ret), np.array(px)


def minute_days(lake: Lake, market: str, symbol: str) -> dict[date, dict[str, float]]:
    """session -> closes of the bars that open at 09:19, 14:59 and the last bar (15:29 on a full day)."""
    t = lake.read_bars(market, symbol, "1m", START_1M, CUT_TS, hours=HOURS)
    sec = np.asarray(t["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
    ist = (sec + 19800) % 86400 // 60
    close = np.asarray(t["close"].to_numpy(zero_copy_only=False), dtype=float)
    days = t["session_date"].to_pylist()
    out: dict[date, dict[str, float]] = {}
    for d, m, c in zip(days, ist, close):
        row = out.setdefault(d, {})
        if m == 9 * 60 + 19:
            row["c0919"] = c
        if m == 14 * 60 + 59:
            row["c1459"] = c
        if m == 15 * 60 + 29:
            row["c1529"] = c
        row["last"] = c
    return out


def daily_from_minutes(md: dict[date, dict[str, float]]) -> tuple[list[date], np.ndarray, np.ndarray]:
    days = [d for d in sorted(md) if "c1529" in md[d]]
    c = np.array([md[d]["c1529"] for d in days])
    return days[1:], c[1:] / c[:-1] - 1, c[:-1]


# ------------------------------------------------------------------ numbers
def metrics(trade_net: np.ndarray, daily: np.ndarray) -> dict:
    """The seven numbers asked for. `daily` is the book's return on every session of the span, 0 when flat."""
    n = len(trade_net)
    if n == 0:
        return {"total_trades": 0}
    gains, losses = trade_net[trade_net > 0].sum(), -trade_net[trade_net < 0].sum()
    eq = np.cumprod(1 + daily)
    peak = np.maximum.accumulate(np.concatenate([[1.0], eq]))[1:]
    sd = daily.std(ddof=1) if len(daily) > 1 else 0.0
    return {"total_trades": int(n), "win_rate": float((trade_net > 0).mean()),
            "profit_factor": float(gains / losses) if losses > 0 else None,
            "sharpe": float(daily.mean() / sd * math.sqrt(252)) if sd > 0 else None,
            "return": float(eq[-1] - 1), "max_drawdown": float((1 - eq / peak).max()),
            "trades_per_day": float(n / len(daily)), "mean_net_trade": float(trade_net.mean())}


def holm(ps: list[float]) -> list[float]:
    order = sorted(range(len(ps)), key=lambda i: ps[i])
    out, run = [1.0] * len(ps), 0.0
    for rank, i in enumerate(order):
        run = max(run, min(1.0, (len(ps) - rank) * ps[i]))
        out[i] = run
    return out


def halves_agree(days: list[date], net: np.ndarray) -> bool:
    if len(net) < 4:
        return False
    mid = days[0] + (days[-1] - days[0]) / 2
    a = np.array([x for d, x in zip(days, net) if d <= mid])
    b = np.array([x for d, x in zip(days, net) if d > mid])
    return len(a) > 0 and len(b) > 0 and a.mean() > 0 and b.mean() > 0


# ------------------------------------------------------------------ F1 index replacements
GROUPS = {"N50_in": 1, "N50_out": -1, "NN50_in": 1, "NN50_out": -1}


def events() -> list[dict]:
    """One row per stock per review: group, announced, close_of. Built from the frozen release list."""
    raw = json.loads(EVENTS.read_text())
    out = []
    for rel in raw["releases"]:
        if not rel.get("use", True) or date.fromisoformat(rel["close_of"]) >= CUT:
            continue
        n50_in, n50_out = set(rel["N50"]["included"]), set(rel["N50"]["excluded"])
        rows = [("N50_in", s) for s in n50_in] + [("N50_out", s) for s in n50_out]
        rows += [("NN50_in", s) for s in rel["NN50"]["included"] if s not in n50_out]
        rows += [("NN50_out", s) for s in rel["NN50"]["excluded"] if s not in n50_in]
        for g, s in rows:
            if s in rel.get("skip", []):
                continue
            out.append({"group": g, "symbol": s, "announced": rel["announced"], "close_of": rel["close_of"]})
    return out


def _window(days: list[date], g: np.ndarray, i: int, j: int) -> float:
    """Gross return from the close of session i to the close of session j."""
    return float(np.prod(g[i + 1:j + 1]) - 1)


def f1(eq: dict, evs: list[dict], rng: np.random.Generator, groups: dict = GROUPS, rules=("R1", "R2")) -> dict:
    cal, bees = eq["NIFTYBEES"]
    pos = {d: k for k, d in enumerate(cal)}
    cost = 2 * (STOCK_FILL + SLIP_FILL) + 2 * INDEX_FILL
    review_dates = sorted({date.fromisoformat(e["close_of"]) for e in evs})
    out, skipped = {}, []
    for rule in rules:
        for group, sign in groups.items():
            sign = sign if rule == "R1" else -sign
            trades, null_windows = [], []
            for e in (x for x in evs if x["group"] == group):
                if e["symbol"] not in eq:
                    skipped.append((e["symbol"], "no rows"))
                    continue
                sd, sg = eq[e["symbol"]]
                spos = {d: k for k, d in enumerate(sd)}
                a, c = date.fromisoformat(e["announced"]), date.fromisoformat(e["close_of"])
                first = next((d for d in cal if d > a), None)
                if first is None or c not in pos:
                    skipped.append((e["symbol"], "dates"))
                    continue
                i0, i1 = (pos[first], pos[c]) if rule == "R1" else (pos[c], pos[c] + FADE_DAYS)
                if i1 >= len(cal) or i0 >= i1:
                    skipped.append((e["symbol"], "window"))
                    continue
                d0, d1 = cal[i0], cal[i1]
                if d0 not in spos or d1 not in spos:
                    skipped.append((e["symbol"], "stock not trading"))
                    continue
                s0, s1 = spos[d0], spos[d1]
                if s1 - s0 != i1 - i0:
                    skipped.append((e["symbol"], "missing sessions"))
                    continue
                if np.any(np.abs(sg[s0 + 1:s1 + 1] - 1) > 0.35):
                    skipped.append((e["symbol"], "jump over 35%"))
                    continue
                abn = _window(sd, sg, s0, s1) - _window(cal, bees, i0, i1)
                trades.append({"symbol": e["symbol"], "review": e["close_of"], "entry": d0, "exit": d1,
                               "net": sign * abn - cost, "sign": sign, "s": (s0, s1), "i": (i0, i1)})
                null_windows.append((e["symbol"], i1 - i0))
            key = f"F1 {rule} {group}"
            if not trades:
                out[key] = {"total_trades": 0, "p": 1.0}
                continue
            net = np.array([t["net"] for t in trades])
            # book: each review's trades share the capital equally
            per_review: dict[str, int] = {}
            for t in trades:
                per_review[t["review"]] = per_review.get(t["review"], 0) + 1
            span0, span1 = min(t["i"][0] for t in trades), max(t["i"][1] for t in trades)
            daily = np.zeros(span1 - span0)
            for t in trades:
                sd, sg = eq[t["symbol"]]
                w = 1 / per_review[t["review"]]
                (s0, s1), (i0, i1) = t["s"], t["i"]
                for k in range(1, i1 - i0 + 1):
                    daily[i0 + k - 1 - span0] += w * t["sign"] * ((sg[s0 + k] - 1) - (bees[i0 + k] - 1))
                daily[i1 - 1 - span0] -= w * cost
            # placebo: same stocks and lengths, random starts at least AWAY sessions from any review
            away = np.zeros(len(cal), dtype=bool)
            for r in review_dates:
                if r in pos:
                    away[max(0, pos[r] - AWAY):pos[r] + AWAY + 1] = True
            spos_of = {sym: {d: x for x, d in enumerate(eq[sym][0])} for sym, _ in null_windows}
            draws = np.empty(DRAWS)
            for k in range(DRAWS):
                vals = []
                for t, (sym, length) in zip(trades, null_windows):
                    sd, sg = eq[sym]
                    spos = spos_of[sym]
                    for _ in range(20):
                        i0 = int(rng.integers(0, len(cal) - length - 1))
                        if away[i0:i0 + length + 1].any() or cal[i0] not in spos or cal[i0 + length] not in spos:
                            continue
                        s0, s1 = spos[cal[i0]], spos[cal[i0 + length]]
                        if s1 - s0 != length:
                            continue
                        vals.append(t["sign"] * (_window(sd, sg, s0, s1) - _window(cal, bees, i0, i0 + length)) - cost)
                        break
                draws[k] = np.mean(vals) if vals else np.nan
            draws = draws[~np.isnan(draws)]
            p = float((1 + (draws >= net.mean()).sum()) / (1 + len(draws)))
            rev = {}
            for t in trades:
                rev.setdefault(t["review"], []).append(t["net"])
            rm = np.array([np.mean(v) for v in rev.values()])
            out[key] = {**metrics(net, daily), "p": p, "null_mean": float(draws.mean()),
                        "reviews": len(rm), "review_t": float(rm.mean() / (rm.std(ddof=1) / math.sqrt(len(rm))))
                        if len(rm) > 1 and rm.std(ddof=1) > 0 else None,
                        "halves": halves_agree([t["entry"] for t in trades], net),
                        "trades": [{"symbol": t["symbol"], "review": t["review"], "net": round(t["net"], 5)} for t in trades]}
    out["skipped"] = skipped
    return out


# ------------------------------------------------------------------ F2 month turn
def month_masks(days: list[date]) -> dict[str, np.ndarray]:
    """Which sessions' returns (close before to close) each rule holds."""
    n = len(days)
    m1, m2 = np.zeros(n, dtype=bool), np.zeros(n, dtype=bool)
    months: dict[tuple[int, int], list[int]] = {}
    for k, d in enumerate(days):
        months.setdefault((d.year, d.month), []).append(k)
    keys = sorted(months)
    for a, b in zip(keys, keys[1:]):
        last, nxt = months[a][-1], months[b][:3]
        if len(months[a]) >= 2 and len(nxt) == 3:
            m1[[last] + nxt] = True
    for (y, mo), idx in months.items():
        for anchor in (1, 5, 10, 15):
            hit = next((k for k in idx if days[k].day >= anchor), None)
            if hit is not None:
                m2[hit] = True
    return {"M1": m1, "M2": m2}


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    out, k = [], 0
    while k < len(mask):
        if mask[k]:
            j = k
            while j + 1 < len(mask) and mask[j + 1]:
                j += 1
            out.append((k, j))
            k = j + 1
        else:
            k += 1
    return out


def f2_one(days: list[date], ret: np.ndarray, px: np.ndarray, name: str, rule: str, mask: np.ndarray,
           rng: np.random.Generator) -> dict:
    fill = INDEX_FILL + TICKS / px
    # M2 trades are single sessions even when two are next to each other: each pays its own costs
    runs = _runs(mask) if rule == "M1" else [(k, k) for k in np.flatnonzero(mask)]
    daily = np.where(mask, ret, 0.0)
    net = []
    for a, b in runs:
        c = 2 * fill[a]
        daily[b] -= c
        net.append(float(np.prod(1 + ret[a:b + 1]) - 1 - c))
    net = np.array(net)
    obs = ret[mask].mean() - ret[~mask].mean()
    shifts = rng.integers(20, len(ret) - 20, SHIFTS)
    null = np.array([ret[np.roll(mask, s)].mean() - ret[~np.roll(mask, s)].mean() for s in shifts])
    p = float((1 + (null >= obs).sum()) / (1 + len(null)))
    return {**metrics(net, daily), "p": p, "in_minus_out_daily": float(obs), "null_mean": float(null.mean()),
            "halves": halves_agree([days[a] for a, _ in runs], net), "first": days[0].isoformat(),
            "last": days[-1].isoformat()}


# ------------------------------------------------------------------ F3 rebalance closes
def rebalance_days(sessions: list[date], close_of: list[date]) -> set[date]:
    out = set(d for d in close_of if d in set(sessions))
    by_month: dict[tuple[int, int], date] = {}
    for d in sessions:
        if d.month in MSCI_MONTHS:
            by_month[(d.year, d.month)] = max(by_month.get((d.year, d.month), d), d)
    return out | set(by_month.values())


def f3_one(md: dict[date, dict[str, float]], name: str, close_of: list[date], rng: np.random.Generator) -> dict:
    days = [d for d in sorted(md) if {"c1459", "c1529"} <= set(md[d])]
    ev = rebalance_days(days, close_of)
    res = {}
    for rule, exit_key in (("C1", "c0919"), ("C2", "c1529")):
        rows = []
        for a, b in zip(days, days[1:]):
            if exit_key not in md[b]:
                continue
            c0, c_in = md[a]["c1459"], md[a]["c1529"]
            move = c_in / c0 - 1
            if move == 0:
                continue
            gross = -np.sign(move) * (md[b][exit_key] / c_in - 1)
            rows.append((a, a in ev, gross, 2 * (INDEX_FILL + TICKS / c_in)))
        g = np.array([r[2] for r in rows])
        is_ev = np.array([r[1] for r in rows])
        cost = np.array([r[3] for r in rows])
        net_ev = g[is_ev] - cost[is_ev]
        obs = g[is_ev].mean() - g[~is_ev].mean()
        k = int(is_ev.sum())
        pool = g[~is_ev]
        null = np.array([rng.choice(pool, k, replace=False).mean() for _ in range(SETS)]) - pool.mean()
        p = float((1 + (null >= obs).sum()) / (1 + SETS))
        # book on the event days: one session in the market each time
        ev_days = [r[0] for r in rows if r[1]]
        all_days = [r[0] for r in rows]
        daily = np.zeros(len(all_days))
        idx = {d: i for i, d in enumerate(all_days)}
        for d, x in zip(ev_days, net_ev):
            daily[idx[d]] = x
        res[f"F3 {rule} {name}"] = {**metrics(net_ev, daily), "p": p, "event_minus_other_gross": float(obs),
                                    "other_days_gross_mean": float(pool.mean()), "events": k,
                                    "halves": halves_agree(ev_days, net_ev),
                                    "first": days[0].isoformat(), "last": days[-1].isoformat()}
    return res


# ------------------------------------------------------------------ held back exam (one try, asked for on 26 Dec 2026)
EXAM = Path(__file__).with_name("data") / "forced_flow_exam_events.json"


def exam_events() -> list[dict]:
    """The one lead from the built on days, fixed before the held back days were read: buy what the funds sold.
    Nifty 50 exits plus Nifty Next 50 exits that did not move into Nifty 50, pooled, rule R2."""
    out = []
    for rel in json.loads(EXAM.read_text())["releases"]:
        n50_in = set(rel["N50"]["included"])
        syms = list(rel["N50"]["excluded"]) + [s for s in rel["NN50"]["excluded"] if s not in n50_in]
        for s in syms:
            if s not in rel.get("skip", []):
                out.append({"group": "OUT", "symbol": s, "announced": rel["announced"], "close_of": rel["close_of"]})
    return out


def exam(lake: Lake) -> dict:
    rng = np.random.default_rng(SEED)
    evs = exam_events()
    eq = equity(lake, {e["symbol"] for e in evs} | {"NIFTYBEES"}, first=CUT, last=date(2100, 1, 1))
    res = f1(eq, evs, rng, groups={"OUT": -1}, rules=("R2",))
    skipped = res.pop("skipped")
    r = res["F1 R2 OUT"]
    r["pass"] = bool(r.get("p", 1) < 0.05 and r.get("mean_net_trade", -1) > 0)
    cal = eq["NIFTYBEES"][0]
    by = {}
    for t in r.get("trades", []):
        by.setdefault(t["review"], []).append(t["net"])
    return {"tries": 1, "first": cal[0].isoformat(), "last": cal[-1].isoformat(), "events": len(evs),
            "skipped": skipped, "by_review": {k: [len(v), float(np.mean(v))] for k, v in by.items()},
            "results": {"EXAM R2 OUT": r}}


# ------------------------------------------------------------------ run
def coverage(lake: Lake) -> dict:
    out = {}
    for year in range(2019, CUT.year + 1):
        t = _table(lake, f"nse/equity/year={year}/data.parquet", ["session_date", "symbol"],
                   [("session_date", "<", CUT), ("symbol", "=", "NIFTYBEES")])
        out[f"equity {year} NIFTYBEES rows"] = None if t is None else t.num_rows
    d, r, _ = nifty_futures(lake)
    out["nifty futures"] = [d[0].isoformat(), d[-1].isoformat(), len(d)] if d else None
    for market, sym in (("nse", "NIFTY"), ("bse", "SENSEX")):
        md = minute_days(lake, market, sym)
        full = [k for k in sorted(md) if {"c0919", "c1459", "c1529"} <= set(md[k])]
        out[f"{sym} 1m sessions (full)"] = [full[0].isoformat(), full[-1].isoformat(), len(full)] if full else None
    return out


def run(lake: Lake) -> dict:
    rng = np.random.default_rng(SEED)
    evs = events()
    eq = equity(lake, {e["symbol"] for e in evs} | {"NIFTYBEES"})
    results = f1(eq, evs, rng)
    skipped = results.pop("skipped")
    nd, nr, npx = nifty_futures(lake)
    md_n, md_s = minute_days(lake, "nse", "NIFTY"), minute_days(lake, "bse", "SENSEX")
    sd, sr, spx = daily_from_minutes(md_s)
    for name, (d, r, px) in (("NIFTYFUT", (nd, nr, npx)), ("SENSEX index", (sd, sr, spx))):
        for rule, mask in month_masks(d).items():
            results[f"F2 {rule} {name}"] = f2_one(d, r, px, name, rule, mask, rng)
    close_of = sorted({date.fromisoformat(e["close_of"]) for e in evs})
    results.update(f3_one(md_n, "NIFTY", close_of, rng))
    results.update(f3_one(md_s, "SENSEX", close_of, rng))
    keys = [k for k in results if k.startswith("F")]
    assert len(keys) == TRIES, keys
    adj = holm([results[k]["p"] for k in keys])
    for k, a in zip(keys, adj):
        r = results[k]
        r["holm_p"] = a
        r["pass"] = bool(a < 0.05 and r.get("mean_net_trade", -1) > 0 and r.get("halves"))
    return {"tries": TRIES, "cut": CUT.isoformat(), "events": len(evs), "skipped": skipped, "results": results}


def _clean(x):
    if isinstance(x, dict):
        return {k: _clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_clean(v) for v in x]
    if isinstance(x, (date,)):
        return x.isoformat()
    if isinstance(x, float) and not math.isfinite(x):
        return None
    if isinstance(x, np.bool_):
        return bool(x)
    if isinstance(x, (np.floating, np.integer)):
        return _clean(x.item())
    return x


def table(res: dict) -> str:
    lines = ["try | trades | win | PF | Sharpe | return | max DD | trades/day | p | Holm p | pass"]
    for k, r in res["results"].items():
        if not r.get("total_trades"):
            lines.append(f"{k} | 0")
            continue
        pf = "n/a" if r["profit_factor"] is None else f"{r['profit_factor']:.2f}"
        sh = "n/a" if r["sharpe"] is None else f"{r['sharpe']:.2f}"
        lines.append(f"{k} | {r['total_trades']} | {r['win_rate']:.1%} | {pf} | {sh} | {r['return']:.1%} | "
                     f"{r['max_drawdown']:.1%} | {r['trades_per_day']:.3f} | {r['p']:.4f} | {r['holm_p']:.4f} | {r['pass']}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    lake = Lake.from_env()
    if argv and argv[0] == "exam":
        res = _clean(exam(lake))
        r = res["results"]["EXAM R2 OUT"]
        res["results"]["EXAM R2 OUT"]["holm_p"] = r.get("p", 1.0)
        print(table(res))
        print("EXAM " + json.dumps(res))
        return 0
    if argv and argv[0] == "coverage":
        print(json.dumps(coverage(lake), indent=1))
        return 0
    res = _clean(run(lake))
    print(table(res))
    print("SKIPPED " + json.dumps(res["skipped"]))
    print("RESULT " + json.dumps({k: {x: y for x, y in v.items() if x != "trades"} for k, v in res["results"].items()}))
    if len(argv) > 1:
        Path(argv[1]).write_text(json.dumps(res, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
