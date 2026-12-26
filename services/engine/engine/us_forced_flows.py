"""Forced flow study, US markets: trade only where a known group of traders has to buy or sell at a known time.

Rules written before the first run on real data (26 December 2026). Every version below is a try and is counted.
Run once on the built on days. The held back days are never read here.

Held back   ES and NQ: sessions on and after 2025-07-01 (the desk's split for these futures, set by next15_markets.py).
            The daily ETF stand ins for ES and NQ (SPY, QQQ) use the same date. Gold (GLD): the newest 30% of its
            sessions, cut by dates only. Prices on or after a cut are dropped before anything is computed.

H1 Close hedging (leveraged ETFs and short gamma option dealers must trade with the day's move near 16:00 ET).
   Sources: Baltussen, Da, Lammers, Martens (JFE 2021); Barbon, Beckmeyer, Buraschi, Moerke (2021); Gao, Han, Li,
   Zhou (JFE 2018). Data: lake cme ES and NQ, 1 minute, 09:30 to 16:00 New York, as traded within a day, the
   stitched series for the move since the previous close.
   Signal  r = price at entry time / previous session's 16:00 price - 1 (price at T = close of the bar before T).
   Entry   at the open of the bar at T, T in {15:00, 15:30}, on the side of r, only when abs(r) >= k * s,
           k in {0, 0.5, 1.0}, s = standard deviation of the 20 previous 16:00 to 16:00 returns.
   Exit    the close of the 15:59 bar (the 16:00 price). No stop and no target: the hold is 30 or 60 minutes.
   Days    a session needs bars at T-1, T and 15:59 and a previous session close, so half days drop out.
   Checks  bigger moves must give bigger follow through (top third of abs(r)/s against bottom third, k = 0);
           both halves of the days; a placebo window 11:00 to 11:30 with the same signal (no close hedging there);
           what follows from 16:00 to the next day's 15:30 (the papers find a reversal).
H2 Month end 60/40 rebalancing (Harvey, Mazzoleni, Melone, NBER w33554). Calendar rebalancers trade on the last
   business day back to 60% stocks. Signal at the close of T-4 (T = last trading day of the month):
   w - 0.6, w = 0.6(1+Rs) / (0.6(1+Rs) + 0.4(1+Rb)), Rs and Rb = SPY and IEF total return since the close of the
   previous month's last day. Trade the other way to the signal from the close of T-4 to the close of T.
   Versions: every month, or only when abs(signal) >= the median of all earlier months (24 months needed first).
   On ES (SPY) and NQ (QQQ, same signal). Check: last week returns of overweight months minus underweight months
   must be below zero, which also removes the usual turn of month drift.
H3 Turn of month cash (Etula, Rinne, Suominen, Vaittinen, RFS 2020; McConnell and Xu, FAJ 2008). Pension payments
   are due on T and T+1, so institutions sell by the last day that settles in time and buy back after.
   a  Long from the close of T-1 to the close of T+3 (McConnell and Xu window).
   b  Long over the reversal days after the last settling sale: from the close of T-(n+1) to the close of T-1, with n
      the settlement lag of the day (3 to 2017-09-04, 2 to 2024-05-27, 1 after).
   c  As b, only when the 5 days up to the entry close fell (more selling, more reversal).
   On ES and NQ, and a and b on gold as a placebo: no pension cash need runs through gold, so a gold effect of the
   same size would point to something else.
H4 Trend rules that CTAs follow (Hurst, Ooi, Pedersen; Moskowitz, Ooi, Pedersen JFE 2012). At each month's last
   close take the side of the excess return over the last L months, L in {1, 3, 12}, hold one month.
   On ES, NQ and gold.
H5 Option expiry week (Stivers and Sun, JBF 2013): long from the close of the week before the third Friday to the
   close of the third Friday (the trading day before it if it is a holiday). On ES and NQ. Check: the fourth
   Friday week, which the paper finds weak.

Daily prices are ETF total returns minus the 13 week bill rate (^IRX), which is what a futures position earns.
Costs: the desk's published micro costs (apps/web/src/lib/baseCosts.ts), round trip plus 0.5 point slippage a fill
for MES and MNQ and 0.2 for MGC, turned into a share of one contract's value with the front future's daily close.
Each trade is one micro contract. Capital = one contract's value, so a return is the move without leverage.

Luck: two sided p of a Newey Westt on the per trade net return, times TRIES (Bonferroni). Earlier desk tries on ES
and NQ (next15_markets.py and others) are not added, so the bar is lower than it should be.
Prints counts, rates and metrics only, never price rows. Writes nothing to the lake.
Run: python -m engine.us_forced_flows OUTPUT.json
"""
from __future__ import annotations

import json
import math
import sys
import time
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np

from .metrics import compute_metrics
from .trades import Trade

CUT_US = date(2025, 7, 1)          # first held back session, ES and NQ
GOLD_SHARE = 0.7                    # oldest 70% of gold sessions are built on
NY = ZoneInfo("America/New_York")
TRIES = 35
SEVEN = ("total_trades", "win_rate", "profit_factor", "sharpe", "return_pct", "max_drawdown_pct", "trades_per_day")

# One micro contract: point value, round trip cost in dollars, slippage points per fill (baseCosts.ts).
MICRO = {"ES": (5.0, 1.88, 0.5), "NQ": (2.0, 1.88, 0.5), "GC": (10.0, 2.58, 0.2)}
ETF = {"ES": "SPY", "NQ": "QQQ", "GC": "GLD"}
FUT = {"ES": "ES=F", "NQ": "NQ=F", "GC": "GC=F"}
SETTLE = ((date(2017, 9, 5), 3), (date(2024, 5, 28), 2), (date(9999, 1, 1), 1))   # lag in force before each date


def settle_lag(d: date) -> int:
    for until, lag in SETTLE:
        if d < until:
            return lag
    return 1


# ------------------------------------------------------------------ statistics
def nw_t(x: np.ndarray, lags: int | None = None) -> tuple[float, float]:
    """Mean and Newey West t of a series (Bartlett weights)."""
    x = np.asarray(x, float)
    n = len(x)
    if n < 3:
        return float("nan"), float("nan")
    lags = int(4 * (n / 100) ** (2 / 9)) if lags is None else lags
    m = x.mean()
    e = x - m
    v = e @ e / n
    for k in range(1, lags + 1):
        v += 2 * (1 - k / (lags + 1)) * (e[k:] @ e[:-k]) / n
    return float(m), float(m / math.sqrt(v / n)) if v > 0 else float("nan")


def two_sided_p(t: float) -> float:
    return float(math.erfc(abs(t) / math.sqrt(2))) if math.isfinite(t) else float("nan")


def summary(x) -> dict:
    x = np.asarray(x, float)
    m, t = nw_t(x)
    p = two_sided_p(t)
    half = len(x) // 2
    return {"n": int(len(x)), "mean_bps": m * 1e4 if math.isfinite(m) else None, "t": t, "p": p,
            "p_all_tries": min(1.0, p * TRIES) if math.isfinite(p) else None,
            "first_half_bps": float(x[:half].mean() * 1e4) if half else None,
            "second_half_bps": float(x[half:].mean() * 1e4) if len(x) - half else None,
            "share_up": float((x > 0).mean()) if len(x) else None}


def seven(trades: list[Trade], capital: float, first: date, last: date) -> dict:
    m = compute_metrics(trades, capital, 252, n_trials=TRIES, window=(first, last)) if trades else None
    d = m.to_dict() if m else {}
    out = {k: (d.get(k) if d else (0 if k == "total_trades" else None)) for k in SEVEN}
    if d:
        out["extra"] = {k: d.get(k) for k in ("dsr", "psr", "top1_share", "top5_share", "top10_share",
                                              "longest_loss_streak", "net_pnl")}
    return out


# ------------------------------------------------------------------ H1 intraday
@dataclass
class Day:
    session: date
    minute: np.ndarray      # minutes after midnight New York, bar open times
    open: np.ndarray        # as traded
    close: np.ndarray
    shift: np.ndarray       # stitched minus as traded, per bar


def days_from_tables(raw, joined) -> list[Day]:
    if raw.num_rows != joined.num_rows or not raw["ts"].equals(joined["ts"]):
        raise RuntimeError("the stitched and as-traded series do not have the same bars")
    ts = raw["ts"].to_pylist()
    sd = raw["session_date"].to_pylist()
    o = np.asarray(raw["open"].to_numpy(zero_copy_only=False), float)
    c = np.asarray(raw["close"].to_numpy(zero_copy_only=False), float)
    sh = np.asarray(joined["close"].to_numpy(zero_copy_only=False), float) - c
    mins = np.array([(t.astimezone(NY).hour * 60 + t.astimezone(NY).minute) for t in ts])
    out, i = [], 0
    n = len(ts)
    while i < n:
        j = i
        while j < n and sd[j] == sd[i]:
            j += 1
        s = sd[i] if isinstance(sd[i], date) else date.fromisoformat(str(sd[i]))
        if s < CUT_US:
            out.append(Day(s, mins[i:j], o[i:j], c[i:j], sh[i:j]))
        i = j
    return out


def _at(day: Day, minute: int) -> int | None:
    k = np.searchsorted(day.minute, minute)
    return int(k) if k < len(day.minute) and day.minute[k] == minute else None


def close_hedging_rows(days: list[Day]) -> list[dict]:
    """One row per usable session with what every H1 version needs. Stitched prices for moves across days."""
    rows = []
    prev_close_st = None      # previous 16:00 price, stitched
    prev_close_raw = None
    rets: list[float] = []
    for d in days:
        last = _at(d, 15 * 60 + 59)
        here = {}
        for name, t in (("1500", 15 * 60), ("1530", 15 * 60 + 30), ("1100", 11 * 60)):
            a, b = _at(d, t - 1), _at(d, t)
            here[name] = (a, b)
        if last is not None and prev_close_st is not None and len(rets) >= 20:
            sigma = float(np.std(rets[-20:], ddof=1))
            row = {"session": d.session, "sigma": sigma, "exit": float(d.close[last]), "raw_prev": prev_close_raw}
            for name, (a, b) in here.items():
                if a is None or b is None:
                    row[name] = None
                    continue
                move = (d.close[a] + d.shift[a] - prev_close_st) / prev_close_raw
                row[name] = {"r": float(move), "entry": float(d.open[b])}
            if "1100" in row and row["1100"] is not None:
                e = _at(d, 11 * 60 + 29)
                row["1100"]["exit"] = float(d.close[e]) if e is not None else None
            row["next_1530"] = None
            rows.append(row)
        if last is not None:
            st = float(d.close[last] + d.shift[last])
            if prev_close_st is not None:
                rets.append(st / prev_close_st - 1)
            prev_close_st, prev_close_raw = st, float(d.close[last])
        else:
            # A day with no 16:00 price (a holiday's short session) is skipped, and so is the next day, which has
            # no previous session close. The 20 day sd keeps the returns it has (run 1 restarted it here: a bug).
            prev_close_st = None
    # what follows: from today's 16:00 to the next session's 15:30, signed later
    for i in range(len(rows) - 1):
        nxt = rows[i + 1]
        if nxt.get("1530") and (nxt["session"] - rows[i]["session"]).days <= 4:
            # next 15:30 price as move since today's close: r of the next row is exactly that
            rows[i]["next_1530"] = nxt["1530"]["r"]
    return rows


def h1(rows: list[dict], sym: str) -> dict:
    pv, cost, slip = MICRO[sym]
    out = {}
    first, last = rows[0]["session"], rows[-1]["session"]
    for entry in ("1500", "1530"):
        for k in (0.0, 0.5, 1.0):
            trades, nets, gross = [], [], []
            for i, r in enumerate(rows):
                x = r.get(entry)
                if not x or abs(x["r"]) < k * r["sigma"] or x["r"] == 0:
                    continue
                side = 1.0 if x["r"] > 0 else -1.0
                pts = side * (r["exit"] - x["entry"]) - 2 * slip
                pnl = pts * pv - cost
                trades.append(Trade(r["session"], f"{r['session']}T16:00", pnl, idx=i))
                nets.append(pnl / (pv * x["entry"]))
                gross.append(side * (r["exit"] / x["entry"] - 1))
            capital = pv * rows[0][entry]["entry"] if rows[0].get(entry) else pv * rows[0]["exit"]
            name = f"{sym} close hedging, entry {entry[:2]}:{entry[2:]} ET, move >= {k} x 20 day sd"
            out[name] = {"metrics": seven(trades, capital, first, last), "net": summary(nets), "gross": summary(gross)}
    # checks on k = 0, entry 15:30
    xs = [(r["1530"]["r"] / r["sigma"], (1 if r["1530"]["r"] > 0 else -1) * (r["exit"] / r["1530"]["entry"] - 1), r)
          for r in rows if r.get("1530") and r["1530"]["r"] != 0]
    z = np.array([abs(a) for a, _, _ in xs])
    g = np.array([b for _, b, _ in xs])
    lo, hi = np.quantile(z, [1 / 3, 2 / 3])
    checks = {"bottom_third": summary(g[z <= lo]), "middle_third": summary(g[(z > lo) & (z <= hi)]),
              "top_third": summary(g[z > hi]), "top_minus_bottom_bps": float((g[z > hi].mean() - g[z <= lo].mean()) * 1e4)}
    plac = [(1 if r["1100"]["r"] > 0 else -1) * (r["1100"]["exit"] / r["1100"]["entry"] - 1)
            for r in rows if r.get("1100") and r["1100"].get("exit") and r["1100"]["r"] != 0]
    checks["placebo_1100_to_1130"] = summary(plac)
    after = [(1 if r["1530"]["r"] > 0 else -1) * r["next_1530"] for _, _, r in xs if r["next_1530"] is not None]
    checks["after_close_to_next_1530"] = summary(after)
    years = {}
    for a, b, r in xs:
        years.setdefault(r["session"].year, []).append(b)
    checks["by_year_bps"] = {str(y): {"n": len(v), "mean_bps": float(np.mean(v) * 1e4)} for y, v in sorted(years.items())}
    return {"versions": out, "checks": checks, "days": {"first": first.isoformat(), "last": last.isoformat(), "sessions": len(rows)}}


# ------------------------------------------------------------------ daily data
def yahoo_daily(symbol: str, tries: int = 4) -> tuple[list[date], np.ndarray, np.ndarray]:
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.request.quote(symbol)}"
           f"?period1=725846400&period2={int(time.time())}&interval=1d&events=div%2Csplit&includeAdjustedClose=true")
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=30) as f:
                j = json.load(f)["chart"]["result"][0]
            tz = ZoneInfo(j["meta"].get("exchangeTimezoneName", "America/New_York"))
            ds = [datetime.fromtimestamp(t, tz).date() for t in j["timestamp"]]
            q = j["indicators"]["quote"][0]
            c = np.array([np.nan if v is None else v for v in q["close"]], float)
            adj = j["indicators"].get("adjclose")
            a = np.array([np.nan if v is None else v for v in adj[0]["adjclose"]], float) if adj else c.copy()
            keep = np.isfinite(c) & np.isfinite(a)
            ds = [d for d, k in zip(ds, keep) if k]
            # one row per date, the last one
            seen, idx = {}, []
            for n, d in enumerate(ds):
                seen[d] = n
            order = sorted(seen.items())
            ds = [d for d, _ in order]
            idx = [n for _, n in order]
            return ds, c[keep][idx], a[keep][idx]
        except Exception as e:      # noqa: BLE001 - retried, then raised
            last = e
            time.sleep(5 * (i + 1))
    raise RuntimeError(f"Yahoo {symbol}: {last}")


@dataclass
class Daily:
    dates: list[date]
    ret: np.ndarray         # excess return of the day (close to close), futures like
    level: np.ndarray       # front future close, for costs (carried forward)


def load_daily(sym: str, rf: dict[date, float], until: date | None = None) -> Daily:
    ds, _, adj = yahoo_daily(ETF[sym])
    if until is not None:
        cut_at = until
    elif sym == "GC":
        cut_at = ds[int(len(ds) * GOLD_SHARE)]          # dates only
    else:
        cut_at = CUT_US
    keep = [i for i, d in enumerate(ds) if d < cut_at]
    ds, adj = [ds[i] for i in keep], adj[keep]
    fd, fc, _ = yahoo_daily(FUT[sym])
    fmap = {d: v for d, v in zip(fd, fc) if d < cut_at}

    lv, cur = [], np.nan
    for d in ds:
        cur = fmap.get(d, cur)
        lv.append(cur)
    lv = np.array(lv, float)
    first_ok = np.where(np.isfinite(lv))[0]
    lv[: first_ok[0]] = lv[first_ok[0]]           # before the future's data starts, its first close
    r = np.zeros(len(ds))
    last_rf = 0.0
    for i in range(1, len(ds)):
        last_rf = rf.get(ds[i - 1], last_rf)
        gap = (ds[i] - ds[i - 1]).days
        r[i] = adj[i] / adj[i - 1] - 1 - last_rf / 100 * gap / 365
    return Daily(ds, r, lv)


def load_rf() -> dict[date, float]:
    d, c, _ = yahoo_daily("^IRX")
    return dict(zip(d, c))


def month_index(ds: list[date]) -> list[list[int]]:
    """Row numbers of each calendar month's trading days, in order. The first and last month may be part months."""
    out, cur = [], []
    for i, d in enumerate(ds):
        if cur and (d.year, d.month) != (ds[cur[0]].year, ds[cur[0]].month):
            out.append(cur)
            cur = []
        cur.append(i)
    if cur:
        out.append(cur)
    return out[1:-1]                    # whole months only


def cost_share(sym: str, level: float) -> float:
    pv, cost, slip = MICRO[sym]
    return (cost + 2 * slip * pv) / (pv * level)


def hold(dd: Daily, sym: str, entry: int, exit_: int, side: float) -> tuple[float, float]:
    """Gross and net return from the close of row `entry` to the close of row `exit_`."""
    g = side * (np.prod(1 + dd.ret[entry + 1: exit_ + 1]) - 1)
    return float(g), float(g - cost_share(sym, dd.level[entry]))


def score(name: str, dd: Daily, sym: str, legs: list[tuple[int, int, float]]) -> dict:
    trades, nets, gross = [], [], []
    pv = MICRO[sym][0]
    capital = 1.0e4             # P&L below is per unit of contract value; scaled to a fixed capital of 10,000
    for k, (a, b, side) in enumerate(legs):
        if a < 0 or b >= len(dd.dates) or b <= a:
            continue
        g, n = hold(dd, sym, a, b, side)
        trades.append(Trade(dd.dates[b], dd.dates[b].isoformat(), n * capital, idx=k))
        nets.append(n)
        gross.append(g)
    _ = pv
    return {"name": name, "metrics": seven(trades, capital, dd.dates[0], dd.dates[-1]), "net": summary(nets),
            "gross": summary(gross)}


def by_offset(dd: Daily, months, length: int) -> dict:
    """Noise floor for calendar windows: mean return of every `length` day window by its end day relative to T."""
    out = {}
    for end_off in range(-10, 6):
        xs = []
        for m_i, m in enumerate(months):
            T = m[-1]
            b = T + end_off
            a = b - length
            if a >= 0 and b < len(dd.dates):
                xs.append(np.prod(1 + dd.ret[a + 1: b + 1]) - 1)
        out[str(end_off)] = float(np.mean(xs) * 1e4) if xs else None
    return out


def third_friday(y: int, m: int) -> date:
    d = date(y, m, 15)
    return d + timedelta(days=(4 - d.weekday()) % 7)


def run_daily() -> dict:
    rf = load_rf()
    data = {s: load_daily(s, rf) for s in ("ES", "NQ", "GC")}
    print("DAILY " + json.dumps({s: {"first": d.dates[0].isoformat(), "last": d.dates[-1].isoformat(),
                                     "sessions": len(d.dates)} for s, d in data.items()}), flush=True)
    bond_d, _, bond_a = yahoo_daily("IEF")
    bond = {d: v for d, v in zip(bond_d, bond_a) if d < CUT_US}
    es_adj = {}
    sd, _, sa = yahoo_daily("SPY")
    es_adj = {d: v for d, v in zip(sd, sa) if d < CUT_US}
    out: dict = {}

    # H2 month end 60/40
    for sym in ("ES", "NQ"):
        dd = data[sym]
        months = month_index(dd.dates)
        sig = []
        for i, m in enumerate(months):
            if i == 0:
                continue
            prev_T = months[i - 1][-1]
            T = m[-1]
            e = T - 4
            d0, d1 = dd.dates[prev_T], dd.dates[e]
            if d0 not in bond or d1 not in bond or d0 not in es_adj or d1 not in es_adj:
                continue
            rs, rb = es_adj[d1] / es_adj[d0] - 1, bond[d1] / bond[d0] - 1
            w = 0.6 * (1 + rs) / (0.6 * (1 + rs) + 0.4 * (1 + rb))
            sig.append((e, T, w - 0.6))
        all_legs = [(e, T, -1.0 if s > 0 else 1.0) for e, T, s in sig if s != 0]
        big, past = [], []
        for e, T, s in sig:
            if len(past) >= 24 and abs(s) >= np.median(past) and s != 0:
                big.append((e, T, -1.0 if s > 0 else 1.0))
            past.append(abs(s))
        out[f"H2 {sym} month end rebalancing, every month"] = score("", dd, sym, all_legs)
        out[f"H2 {sym} month end rebalancing, bigger half of signals"] = score("", dd, sym, big)
        over = [hold(dd, sym, e, T, 1.0)[0] for e, T, s in sig if s > 0]
        under = [hold(dd, sym, e, T, 1.0)[0] for e, T, s in sig if s < 0]
        cells = {}
        for e, T, s_ in sig:
            m0 = [m for m in months if m[-1] == T][0]
            stock_mtd = np.prod(1 + dd.ret[months[months.index(m0) - 1][-1] + 1: e + 1]) - 1
            key = ("stocks_up_mtd" if stock_mtd > 0 else "stocks_down_mtd") + ("_overweight" if s_ > 0 else "_underweight")
            cells.setdefault(key, []).append(hold(dd, sym, e, T, 1.0)[0])
        out[f"H2 {sym} check"] = {"by_stock_move_and_signal": {k: summary(v) for k, v in sorted(cells.items())},
                                  "overweight_months": summary(over), "underweight_months": summary(under),
                                  "over_minus_under_bps": float((np.mean(over) - np.mean(under)) * 1e4) if over and under else None,
                                  "months_with_signal": len(sig), "first": dd.dates[sig[0][0]].isoformat() if sig else None}

    # H3 turn of month
    for sym in ("ES", "NQ", "GC"):
        dd = data[sym]
        months = month_index(dd.dates)
        a_legs, b_legs, c_legs = [], [], []
        for i, m in enumerate(months):
            T = m[-1]
            a_legs.append((T - 1, T + 3, 1.0))
            lag = settle_lag(dd.dates[T])
            e = T - (lag + 1)
            b_legs.append((e, T - 1, 1.0))
            if e - 5 >= 0 and np.prod(1 + dd.ret[e - 4: e + 1]) - 1 < 0:
                c_legs.append((e, T - 1, 1.0))
        out[f"H3 {sym} turn of month, close T-1 to close T+3"] = score("", dd, sym, a_legs)
        out[f"H3 {sym} turn of month, reversal days after last settling sale"] = score("", dd, sym, b_legs)
        if sym != "GC":
            out[f"H3 {sym} turn of month, reversal days, only after a falling week"] = score("", dd, sym, c_legs)
            fixed = [(T - 4, T - 1, 1.0) for T in (m[-1] for m in months) if dd.dates[T] >= date(2017, 9, 5)]
            aware = [(T - (settle_lag(dd.dates[T]) + 1), T - 1, 1.0) for T in (m[-1] for m in months)
                     if dd.dates[T] >= date(2017, 9, 5)]
            out[f"H3 {sym} check"] = {
                "since_2017_09_fixed_T-4_entry": summary([hold(dd, sym, a, b, s)[0] for a, b, s in fixed]),
                "since_2017_09_settlement_aware_entry": summary([hold(dd, sym, a, b, s)[0] for a, b, s in aware]),
                "after_publication_2008_on_window_a": summary([hold(dd, sym, a, b, s)[0] for a, b, s in a_legs
                                                               if dd.dates[a] >= date(2008, 3, 1) and b < len(dd.dates)]),
                "four_day_windows_by_end_day_vs_T_bps": by_offset(dd, months, 4),
                "all_days_mean_bps": float(dd.ret[1:].mean() * 1e4)}

    # H4 trend rules
    for sym in ("ES", "NQ", "GC"):
        dd = data[sym]
        months = month_index(dd.dates)
        ends = [m[-1] for m in months]
        for L in (1, 3, 12):
            legs = []
            for i in range(L, len(ends) - 1):
                past = np.prod(1 + dd.ret[ends[i - L] + 1: ends[i] + 1]) - 1
                legs.append((ends[i], ends[i + 1], 1.0 if past > 0 else -1.0))
            out[f"H4 {sym} trend rule, {L} month lookback"] = score("", dd, sym, legs)
        out[f"H4 {sym} check"] = {"always_long_month": summary([hold(dd, sym, ends[i], ends[i + 1], 1.0)[0]
                                                                for i in range(12, len(ends) - 1)])}

    # H5 option expiry week
    for sym in ("ES", "NQ"):
        dd = data[sym]
        pos = {d: i for i, d in enumerate(dd.dates)}
        legs, fourth = [], []
        y, m = dd.dates[0].year, dd.dates[0].month
        while date(y, m, 1) <= dd.dates[-1]:
            f3 = third_friday(y, m)
            for target, bucket in ((f3, legs), (f3 + timedelta(days=7), fourth)):
                d = target
                while d not in pos and d > target - timedelta(days=4):
                    d -= timedelta(days=1)
                p = [d0 for d0 in (target - timedelta(days=7 + k) for k in range(0, 4)) if d0 in pos]
                if d in pos and p:
                    bucket.append((pos[p[0]], pos[d], 1.0))
            m += 1
            if m == 13:
                y, m = y + 1, 1
        out[f"H5 {sym} option expiry week"] = score("", dd, sym, legs)
        week = []
        for i in range(5, len(dd.dates)):
            if dd.dates[i].weekday() == 4:
                week.append(np.prod(1 + dd.ret[i - 4: i + 1]) - 1)
        out[f"H5 {sym} check"] = {"expiry_weeks_gross": out[f"H5 {sym} option expiry week"]["gross"],
                                  "fourth_friday_weeks": summary([hold(dd, sym, a, b, s)[0] for a, b, s in fourth]),
                                  "all_friday_weeks": summary(week)}
    for v in out.values():
        v.pop("name", None)
    return out


def run_intraday() -> dict:
    from .lake import Lake
    lake = Lake.from_env()
    out = {}
    for sym in ("ES", "NQ"):
        end = CUT_US.isoformat()
        raw = lake.read_bars("cme", f"{sym}_RAW", "1m", "2021-12-01", end, hours="09:30-16:00 America/New_York")
        joined = lake.read_bars("cme", sym, "1m", "2021-12-01", end, hours="09:30-16:00 America/New_York")
        days = days_from_tables(raw, joined)
        rows = close_hedging_rows(days)
        out[sym] = h1(rows, sym)
        print(f"H1 {sym}: " + json.dumps(_clean(out[sym])), flush=True)
    return out


def _clean(x):
    if isinstance(x, float):
        return x if math.isfinite(x) else None
    if isinstance(x, dict):
        return {str(k): _clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_clean(v) for v in x]
    if isinstance(x, (np.floating,)):
        return _clean(float(x))
    if isinstance(x, (np.integer,)):
        return int(x)
    return x


# ------------------------------------------------------------------ held back exam (Anji's yes, 26 Dec 2026)
EXAM_END = date(2026, 12, 24)        # first day not read: the desk's stored data ends 2026-12-23
EXAM_VERSIONS = ("H2 ES month end rebalancing, every month", "H2 ES month end rebalancing, bigger half of signals",
                 "H3 ES turn of month, reversal days, only after a falling week")
# Fixed before the exam run: a version HELD if, on trades entered on or after CUT_US, its mean net return per trade
# is above zero and its profit factor is above 1. It is PROVEN only if also the one sided p of the mean net return
# is below 0.05 / 3. Same rules and costs as the built on run; the median for the bigger half uses all earlier months.


def run_exam() -> dict:
    rf = load_rf()
    dd = load_daily("ES", rf, until=EXAM_END)
    bd, _, ba = yahoo_daily("IEF")
    sd_, _, sa = yahoo_daily("SPY")
    bond = {d: v for d, v in zip(bd, ba) if d < EXAM_END}
    eq = {d: v for d, v in zip(sd_, sa) if d < EXAM_END}
    months = month_index(dd.dates)
    sig = []
    for i, m in enumerate(months):
        if i == 0:
            continue
        prev_T, T = months[i - 1][-1], m[-1]
        e = T - 4
        d0, d1 = dd.dates[prev_T], dd.dates[e]
        if d0 not in bond or d1 not in bond or d0 not in eq or d1 not in eq:
            continue
        rs, rb = eq[d1] / eq[d0] - 1, bond[d1] / bond[d0] - 1
        w = 0.6 * (1 + rs) / (0.6 * (1 + rs) + 0.4 * (1 + rb))
        sig.append((e, T, w - 0.6))
    every = [(e, T, -1.0 if s > 0 else 1.0) for e, T, s in sig if s != 0]
    big, past = [], []
    for e, T, s in sig:
        if len(past) >= 24 and abs(s) >= np.median(past) and s != 0:
            big.append((e, T, -1.0 if s > 0 else 1.0))
        past.append(abs(s))
    fall = []
    for m in months:
        T = m[-1]
        e = T - (settle_lag(dd.dates[T]) + 1)
        if e - 5 >= 0 and np.prod(1 + dd.ret[e - 4: e + 1]) - 1 < 0:
            fall.append((e, T - 1, 1.0))
    out = {}
    for name, legs in zip(EXAM_VERSIONS, (every, big, fall)):
        built = [x for x in legs if dd.dates[x[0]] < CUT_US]
        held = [x for x in legs if dd.dates[x[0]] >= CUT_US and x[1] < len(dd.dates)]
        sub = Daily(dd.dates, dd.ret, dd.level)
        b = score("", sub, "ES", built)
        h = score("", sub, "ES", held)
        nets = [hold(dd, "ES", a, c, s)[1] for a, c, s in held]
        m_, t_ = nw_t(nets) if len(nets) >= 3 else (float("nan"), float("nan"))
        one = float(0.5 * math.erfc(t_ / math.sqrt(2))) if math.isfinite(t_) else None
        pf = h["metrics"]["profit_factor"]
        held_ok = bool(nets and float(np.mean(nets)) > 0 and pf is not None and pf > 1)
        out[name] = {"built_on": b, "held_back": h,
                     "held_back_window": {"first_entry": dd.dates[held[0][0]].isoformat() if held else None,
                                          "last_exit": dd.dates[held[-1][1]].isoformat() if held else None},
                     "sides": [("long" if s > 0 else "short") for _, _, s in held],
                     "one_sided_p": one, "held": held_ok,
                     "proven": bool(held_ok and one is not None and one < 0.05 / 3)}
        print(f"EXAM {name}: " + json.dumps(_clean(out[name])), flush=True)
    return out


def main(argv: list[str]) -> None:
    part = argv[2] if len(argv) > 2 else "all"
    result = {"tries": TRIES, "cut_us": CUT_US.isoformat()}
    if part == "exam":
        result["exam"] = run_exam()
    if part in ("all", "intraday"):
        result["H1"] = run_intraday()
    if part in ("all", "daily"):
        d = run_daily()
        for k, v in d.items():
            print(f"DAILYRESULT {k}: " + json.dumps(_clean(v)), flush=True)
        result["daily"] = d
    with open(argv[1], "w") as fh:
        json.dump(_clean(result), fh, allow_nan=False)


if __name__ == "__main__":
    main(sys.argv)
