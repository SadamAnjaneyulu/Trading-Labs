"""How the intraday behaviour of NIFTY, BANKNIFTY, SENSEX, ES and NQ changed: 2025-26 against 2023-24, month by
month, weekday by weekday, and where the last 60 sessions stand. A description of the past, not a test of any
trading rule.

    python -m engine.market_shift OUTPUT.json

Window    India 09:15 to 15:15 (from 3 August 2026 the index stood still after 15:15 during the closing auction,
          so the same window is used on every day). ES and NQ 09:30 to 16:00 New York, front contract.
Day       range = high minus low in the window; move = window close against window open; gap = that day's open
          against the previous close. All as a percent of the previous close.
er        |move| / sum of |5 minute moves|. 1 is a straight line, near 0 is back and forth.
vr30      sum of squared 30 minute returns / sum of squared 5 minute returns, pooled over the days in a group.
          Above 1: moves carry on (momentum). Below 1: moves come back (mean reversion).
vr5       the same with 5 minute over 1 minute returns. On an index, stale constituent prices push it above 1.
hour      share of days on which the rest of the day went the same way as the first hour.
daily     share of days that went the same way as the day before.
first30   first 30 minutes' range as a share of the window's range.
Luck      weekday p: 5,000 shuffles of the weekday labels; how often some weekday is at least as far from the
          overall figure as this one. Period p: 5,000 shuffles of whole months between the two periods.

The output holds percentages and ratios only. It is printed to a public log: no price is written.
"""
from __future__ import annotations

import base64
import gzip
import json
import sys
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from . import instrument_profile as ip
from .lake import Lake

WINDOW = {"india": (9 * 60 + 15, 15 * 60 + 15), "us": (9 * 60 + 30, 16 * 60)}
MIN_BARS = 300
START = date(2023, 1, 1)
SPLIT = date(2025, 1, 1)
RECENT = 60
SHUFFLES = 5000
MEASURES = ("range", "abs_move", "gap", "er", "first30", "hour", "daily", "vr5", "vr30")


def day_features(m: pd.DataFrame, d: pd.DataFrame, open_minute: int, close_minute: int) -> pd.DataFrame:
    """One row a day from the 1 minute bars in the window. `d` supplies the previous close and the gap."""
    x = m[(m["min"] >= open_minute) & (m["min"] < close_minute) & m["day"].isin(set(d.index))]
    rows = {}
    for day, g in x.groupby("day", sort=True):
        if len(g) < MIN_BARS:
            continue
        g = g.sort_values("min")
        at = g["min"].to_numpy() - open_minute
        o, h, lo, c = (g[k].to_numpy(dtype=float) for k in ("open", "high", "low", "close"))
        start = o[0]

        def squares(size: int) -> tuple[float, float]:
            bucket = at // size
            last = np.r_[bucket[1:] != bucket[:-1], True]
            r = np.diff(np.log(np.r_[start, c[last]]))
            return float(np.sum(r * r)), float(np.sum(np.abs(r)))

        sq1, _ = squares(1)
        sq5, path5 = squares(5)
        sq30, _ = squares(30)
        move = c[-1] / start - 1
        hour = at < 60
        first = c[hour][-1] / start - 1 if hour.any() else 0.0
        rest = c[-1] / c[hour][-1] - 1 if hour.any() else 0.0
        early = at < 30
        span = h.max() - lo.min()
        prev = d.at[day, "prev"]
        rows[day] = {
            "range": span / prev * 100, "move": move * 100, "abs_move": abs(move) * 100,
            "gap": abs(d.at[day, "gap"]),
            "er": abs(np.log(c[-1] / start)) / path5 if path5 > 0 else np.nan,
            "first30": (h[early].max() - lo[early].min()) / span * 100 if early.any() and span > 0 else np.nan,
            "hour": np.nan if first == 0 or rest == 0 else float(np.sign(first) == np.sign(rest)) * 100,
            "sq1": sq1, "sq5": sq5, "sq30": sq30,
        }
    out = pd.DataFrame.from_dict(rows, orient="index").sort_index()
    same = np.sign(out["move"]) == np.sign(out["move"].shift(1))
    out["daily"] = np.where((out["move"] == 0) | (out["move"].shift(1).fillna(0) == 0), np.nan, same.astype(float) * 100)
    return out


def figure(x: pd.DataFrame, name: str) -> float:
    if name == "vr5":
        return x["sq5"].sum() / x["sq1"].sum()
    if name == "vr30":
        return x["sq30"].sum() / x["sq5"].sum()
    return x[name].mean()


def summary(x: pd.DataFrame) -> dict:
    out = {"days": int(len(x))}
    if not len(x):
        return out
    for name in MEASURES:
        out[name] = ip._r(figure(x, name), 3)
    out["med_range"] = ip._r(x["range"].median(), 3)
    return out


def _parts(x: pd.DataFrame, name: str) -> tuple[np.ndarray, np.ndarray]:
    """Numerator and denominator a day, so that any group's figure is sum(numerator) / sum(denominator)."""
    if name == "vr5":
        return x["sq5"].to_numpy(), x["sq1"].to_numpy()
    if name == "vr30":
        return x["sq30"].to_numpy(), x["sq5"].to_numpy()
    v = x[name].to_numpy(dtype=float)
    have = ~np.isnan(v)
    return np.where(have, v, 0.0), have.astype(float)


def weekday_luck(x: pd.DataFrame, name: str, shuffles: int = SHUFFLES, seed: int = ip.SEED) -> dict:
    day = np.array([v.weekday() for v in x.index])
    num, den = _parts(x[day < 5], name)
    day = day[day < 5]
    names, codes = np.unique(day, return_inverse=True)

    def gap(c):
        return np.abs(np.bincount(c, num, len(names)) / np.bincount(c, den, len(names)) - num.sum() / den.sum())

    with np.errstate(divide="ignore", invalid="ignore"):
        real = gap(codes)
        rng = np.random.default_rng(seed)
        best = np.array([np.max(gap(rng.permutation(codes))) for _ in range(shuffles)])
    # A weekday with nothing to count has no p: never let it read as a tiny one.
    return {ip.WEEKDAYS[int(n)]: None if np.isnan(real[i]) else ip._r((1 + (best >= real[i] - 1e-12).sum()) / (1 + shuffles))
            for i, n in enumerate(names)}


def period_luck(x: pd.DataFrame, name: str, split: date = SPLIT, shuffles: int = SHUFFLES, seed: int = ip.SEED) -> float | None:
    """p for the change between the periods, moving whole months because neighbouring days are alike."""
    num, den = _parts(x, name)
    month = [(v.year, v.month) for v in x.index]
    keys = sorted(set(month))
    at = {k: i for i, k in enumerate(keys)}
    code = np.array([at[k] for k in month])
    n, d = np.bincount(code, num, len(keys)), np.bincount(code, den, len(keys))
    late = np.array([date(y, m, 1) >= split for y, m in keys])
    if not late.any() or late.all():
        return None

    def gap(mask):
        return abs(n[mask].sum() / d[mask].sum() - n[~mask].sum() / d[~mask].sum())

    with np.errstate(divide="ignore", invalid="ignore"):
        real = gap(late)
        if np.isnan(real):
            return None
        rng = np.random.default_rng(seed)
        hits = sum(gap(rng.permutation(late)) >= real - 1e-12 for _ in range(shuffles))
    return ip._r((1 + hits) / (1 + shuffles))


def recent(x: pd.DataFrame, n: int = RECENT) -> dict:
    """The last n sessions, and where each figure sits among every run of n sessions since the start."""
    out = {"sessions": n, "first": str(x.index[-n]), "last": str(x.index[-1])}
    for name in MEASURES:
        num, den = _parts(x, name)
        a, b = np.convolve(num, np.ones(n), "valid"), np.convolve(den, np.ones(n), "valid")
        runs = a / b
        out[name] = {"now": ip._r(runs[-1]), "percentile": ip._r((runs <= runs[-1] + 1e-12).mean() * 100, 0)}
    return out


def forecastable(x: pd.DataFrame) -> dict:
    """What yesterday and the last 20 days say about today: rank correlation of size, and of direction."""
    t = pd.DataFrame({"range": x["range"], "r1": x["range"].shift(1), "r20": x["range"].rolling(20).mean().shift(1),
                      "move": x["move"], "m1": x["move"].shift(1), "m20": x["move"].rolling(20).mean().shift(1)})
    out = {}
    for name, g in (("before", t[[v < SPLIT for v in t.index]]), ("after", t[[v >= SPLIT for v in t.index]])):
        g = g.dropna()
        rank = g.rank()
        out[name] = {"days": int(len(g)), "range_vs_yesterday": ip._r(rank["range"].corr(rank["r1"])),
                     "range_vs_last_20": ip._r(rank["range"].corr(rank["r20"])),
                     "direction_vs_yesterday": ip._r(rank["move"].corr(rank["m1"])),
                     "direction_vs_last_20": ip._r(rank["move"].corr(rank["m20"]))}
    return out


def shift(x: pd.DataFrame, vix: pd.Series | None = None) -> dict:
    before = x[[v < SPLIT for v in x.index]]
    after = x[[v >= SPLIT for v in x.index]]
    out = {"first": str(x.index[0]), "last": str(x.index[-1]),
           "periods": {"2023_24": summary(before), "2025_26": summary(after)},
           "period_luck": {n: period_luck(x, n) for n in MEASURES},
           "years": {str(y): summary(g) for y, g in x.groupby([v.year for v in x.index])},
           "months": {}, "weekdays": {}, "recent": recent(x), "forecastable": forecastable(x)}
    for (y, m), g in x.groupby([[v.year for v in x.index], [v.month for v in x.index]]):
        s = summary(g)
        if vix is not None:
            s["vix"] = ip._r(vix.reindex(g.index).mean(), 2)
        out["months"][f"{y}-{m:02d}"] = s
    for name, g in (("2025_26", after), ("2025", x[[v.year == 2025 for v in x.index]]),
                    ("2026", x[[v.year == 2026 for v in x.index]]), ("2023_24", before)):
        day = np.array([v.weekday() for v in g.index])
        out["weekdays"][name] = {ip.WEEKDAYS[i]: summary(g[day == i]) for i in range(5) if (day == i).any()}
    out["weekday_luck"] = {n: weekday_luck(after, n) for n in MEASURES}
    return out


def run(lake: Lake, log=print) -> dict:
    out: dict = {"instruments": {}}
    vix_bars = ip.minutes(lake, "nse", "INDIAVIX", "Asia/Kolkata", ip.INDIA_HOURS)
    vix = vix_bars.groupby("day")["close"].last()
    for symbol, market in ip.INDIA.items():
        log(f"{symbol}: reading", flush=True)
        m = ip.minutes(lake, market, symbol, "Asia/Kolkata", ip.INDIA_HOURS)
        d, _ = ip.india_days(m)
        d = d[d.index >= START]
        p = shift(day_features(m, d, *WINDOW["india"]), vix)
        # What the option market charged, 2025-26: the at the money straddle sold 09:20, bought back 15:25.
        later = d[d.index >= SPLIT]
        try:
            s = ip.straddle(lake, market, symbol, later, ip.option_expiries(lake, market, symbol))
            p["straddle_2025_26"] = {k: s[k] for k in ("by_weekday", "by_sessions_left", "priced_days", "legs_missing", "note") if k in s}
        except Exception as e:                # keep the rest of the study; the report says this part failed
            p["straddle_2025_26"] = {"note": f"failed: {type(e).__name__}"}
        out["instruments"][symbol] = p
        del m
    for symbol in ip.US:
        log(f"{symbol}: reading", flush=True)
        raw = ip.minutes(lake, "cme", f"{symbol}_RAW", "America/New_York", None)
        adj = ip.minutes(lake, "cme", symbol, "America/New_York", None)
        rth = lambda t: t[(t["min"] >= WINDOW["us"][0]) & (t["min"] < WINDOW["us"][1])]
        d, _ = ip.us_days(rth(raw), rth(adj))
        d = d[d.index >= START]
        out["instruments"][symbol] = shift(day_features(rth(raw), d, *WINDOW["us"]))
        del raw, adj
    return out


def main() -> int:
    result = run(Lake.from_env())
    text = json.dumps(result, separators=(",", ":"))
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(text)
    packed = base64.b64encode(gzip.compress(text.encode())).decode()
    print("=== PROFILE BEGIN ===")
    for i in range(0, len(packed), 4000):
        print(packed[i:i + 4000])
    print("=== PROFILE END ===", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
