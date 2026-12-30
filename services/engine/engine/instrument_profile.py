"""How NIFTY, BANKNIFTY, SENSEX, ES and NQ have behaved: by year, weekday, month, week, time of day, expiry and
release day. A description of the past, not a test of any trading rule, so it has no pass mark.

    python -m engine.instrument_profile OUTPUT.json

Data      The lake's 1 minute bars. India: spot index, 09:15 to 15:30. ES and NQ: front contract, regular hours
          09:30 to 16:00 New York and the whole Globex session. Days end at END, so nothing after the last day any
          earlier study read is opened.
Day       gap = open against the previous close, move = open to close, change = close against the previous close,
          range = high minus low, all as a percent of the previous close. A day after a hole in the data has no
          gap or change. India's close is the last minute's price, not the exchange's official closing price.
US rolls  Changes and gaps come from the back adjusted series divided by the price as traded, so a contract roll
          adds no jump.
Luck      For weekday and calendar month averages, p is the share of 5,000 shuffles of the labels in which the
          furthest group was at least as far from the overall average as this group (one family per instrument).
Options   At the money call plus put of the nearest expiry, sold at 09:20 and bought back at 15:25, no costs
          (engine.agent_backtest, which also prices the site's Time windows page). It measures decay, not profit.

The output holds summaries only. It is printed to a public log: no price is written.
"""
from __future__ import annotations

import base64
import bisect
import csv
import gzip
import json
import math
import sys
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

from . import agent_backtest as bt
from .lake import Lake

END = {"nse": date(2026, 12, 24), "bse": date(2026, 12, 24), "cme": date(2026, 12, 23)}
INDIA = {"NIFTY": "nse", "BANKNIFTY": "nse", "SENSEX": "bse"}
US = ("ES", "NQ")
INDIA_HOURS = "09:15-15:30 Asia/Kolkata"
MIN_BARS = {"india": 300, "us": 300}        # of 375 and 390 regular minutes
HOLES = {"india": {date(2025, 10, 10)}}     # index bars Groww never returned
WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri")
SHUFFLES = 5000
SEED = 20261229
STRADDLE = ("09:20", "15:25")


def _r(x, n=3):
    if x is None:
        return None
    x = float(x)
    return None if math.isnan(x) or math.isinf(x) else round(x, n)


# ------------------------------------------------------------ bars to days
def minutes(lake: Lake, market: str, symbol: str, tz: str, hours: str | None) -> pd.DataFrame:
    """1 minute bars with local time and session date, up to END."""
    parts = []
    for year in lake.years(market, symbol, "1m"):
        t = lake.read_bars(market, symbol, "1m", hours=hours, year=year)
        if t.num_rows:
            parts.append(t.select(["ts", "session_date", "open", "high", "low", "close"]).to_pandas())
    if not parts:
        raise SystemExit(f"No {market} {symbol} 1m bars in the lake.")
    df = pd.concat(parts, ignore_index=True)
    df["day"] = pd.to_datetime(df["session_date"]).dt.date
    df = df[df["day"] <= END[market]]
    local = df["ts"].dt.tz_convert(tz)
    df["min"] = local.dt.hour * 60 + local.dt.minute
    return df.sort_values("ts", ignore_index=True)


def daily(df: pd.DataFrame, min_bars: int) -> tuple[pd.DataFrame, int]:
    g = df.groupby("day", sort=True)
    d = g.agg(open=("open", "first"), high=("high", "max"), low=("low", "min"), close=("close", "last"), bars=("open", "size"))
    short = int((d["bars"] < min_bars).sum())
    return d[d["bars"] >= min_bars].drop(columns="bars"), short


def add_measures(d: pd.DataFrame, prev_close: pd.Series, gap_pts: pd.Series, change_pts: pd.Series,
                 holes: set) -> pd.DataFrame:
    d = d.copy()
    d["prev"] = prev_close
    d["gap"] = gap_pts / prev_close * 100
    d["change"] = change_pts / prev_close * 100
    d["move"] = (d["close"] - d["open"]) / prev_close * 100
    d["range"] = (d["high"] - d["low"]) / prev_close * 100
    d["range_pts"] = d["high"] - d["low"]
    order = list(d.index)
    after_hole = {next((x for x in order if x > h), None) for h in holes}
    d.loc[d.index.isin(after_hole), ["gap", "change"]] = np.nan
    return d.dropna(subset=["prev"])


def india_days(df: pd.DataFrame) -> tuple[pd.DataFrame, int]:
    d, short = daily(df, MIN_BARS["india"])
    prev = d["close"].shift(1)
    return add_measures(d, prev, d["open"] - prev, d["close"] - prev, HOLES["india"]), short


def us_days(raw: pd.DataFrame, adj: pd.DataFrame, min_bars: int = MIN_BARS["us"]) -> tuple[pd.DataFrame, int]:
    """Days of a futures series. `raw` gives levels and ranges; `adj` gives changes across sessions."""
    d, short = daily(raw, min_bars)
    a, _ = daily(adj, min_bars)
    a = a.reindex(d.index)
    prev = d["close"].shift(1)
    return add_measures(d, prev, a["open"] - a["close"].shift(1), a["close"] - a["close"].shift(1), set()), short


# ------------------------------------------------------------ summaries
def stats(d: pd.DataFrame) -> dict:
    c, rng = d["change"].dropna(), d["range"]
    return {"days": int(len(d)),
            "avg_change": _r(c.mean()), "up_share": _r((c > 0).mean() * 100, 1),
            "avg_move": _r(d["move"].mean()), "avg_abs_move": _r(d["move"].abs().mean()),
            "avg_abs_change": _r(c.abs().mean()), "avg_abs_gap": _r(d["gap"].abs().mean()),
            "avg_range": _r(rng.mean()), "med_range": _r(rng.median()), "p90_range": _r(rng.quantile(0.9)),
            "avg_range_pts": _r(d["range_pts"].mean(), 1),
            "over_1pct": _r((c.abs() > 1).mean() * 100, 1), "over_2pct": _r((c.abs() > 2).mean() * 100, 1)}


def percentiles(x: pd.Series, n=2) -> dict:
    x = x.dropna()
    return {f"p{p}": _r(x.quantile(p / 100), n) for p in (50, 75, 90, 95, 99)} | {"max": _r(x.max(), n), "n": int(len(x))}


def yearly(d: pd.DataFrame) -> dict:
    out = {}
    for y, g in d.groupby([x.year for x in d.index]):
        growth = (1 + g["change"].fillna(0) / 100).cumprod()
        peak = np.maximum.accumulate(np.concatenate([[1.0], growth.values]))[1:]
        out[str(y)] = stats(g) | {"year_return": _r((growth.iloc[-1] - 1) * 100, 1),
                                  "max_drawdown": _r(((growth.values / peak) - 1).min() * 100, 1),
                                  "volatility": _r(g["change"].std() * math.sqrt(252), 1),
                                  "first": str(g.index[0]), "last": str(g.index[-1])}
    return out


def luck(values: np.ndarray, labels: np.ndarray, shuffles: int = SHUFFLES, seed: int = SEED) -> dict:
    """p per label: how often shuffled labels throw up any group at least this far from the overall average."""
    keep = ~np.isnan(values)
    values, labels = values[keep], labels[keep]
    names, codes = np.unique(labels, return_inverse=True)
    counts = np.bincount(codes, minlength=len(names))
    real = np.abs(np.bincount(codes, weights=values, minlength=len(names)) / counts - values.mean())
    rng = np.random.default_rng(seed)
    best = np.empty(shuffles)
    for i in range(shuffles):
        sums = np.bincount(rng.permutation(codes), weights=values, minlength=len(names))
        best[i] = np.abs(sums / counts - values.mean()).max()
    return {str(n): _r((1 + (best >= real[i] - 1e-12).sum()) / (1 + shuffles)) for i, n in enumerate(names)}


def weekdays(d: pd.DataFrame) -> dict:
    d = d[[x.weekday() < 5 for x in d.index]]
    day = np.array([x.weekday() for x in d.index])
    year = np.array([x.year for x in d.index])
    out = {"all": {WEEKDAYS[i]: stats(d[day == i]) for i in range(5) if (day == i).any()}, "by_year": {}}
    for y in sorted(set(year)):
        out["by_year"][str(y)] = {WEEKDAYS[i]: stats(d[(day == i) & (year == y)])
                                  for i in range(5) if ((day == i) & (year == y)).any()}
    for col in ("change", "range"):
        p = luck(d[col].values.astype(float), day)
        out[f"luck_{col}"] = {WEEKDAYS[int(k)]: v for k, v in p.items()}
    return out


def monthly(d: pd.DataFrame) -> dict:
    """Return of every calendar month, and each calendar month across the years."""
    growth: dict[tuple, float] = {}
    for x, c in zip(d.index, d["change"].fillna(0)):
        growth[x.year, x.month] = growth.get((x.year, x.month), 1.0) * (1 + c / 100)
    matrix: dict[str, dict] = {}
    for (y, m), g in growth.items():
        matrix.setdefault(str(y), {})[m] = _r((g - 1) * 100, 1)
    month = np.array([x.month for x in d.index])
    sessions: dict[tuple, int] = {}
    for x in d.index:
        sessions[x.year, x.month] = sessions.get((x.year, x.month), 0) + 1
    keys = sorted(k for k in growth if sessions[k] >= 12)
    values = np.array([(growth[k] - 1) * 100 for k in keys])
    by_month = {}
    for m in range(1, 13):
        v = np.array([(growth[k] - 1) * 100 for k in keys if k[1] == m])
        if len(v):
            by_month[m] = stats(d[month == m]) | {"months": int(len(v)), "avg_month_return": _r(v.mean(), 2),
                                                  "med_month_return": _r(np.median(v), 2), "months_up": int((v > 0).sum()),
                                                  "best": _r(v.max(), 1), "worst": _r(v.min(), 1)}
    p = luck(values, np.array([k[1] for k in keys]))
    for m, s in by_month.items():
        s["luck"] = p.get(str(m))
    return {"matrix": matrix, "by_month": by_month}


def weeks(d: pd.DataFrame) -> dict:
    iso = [tuple(x.isocalendar())[:2] for x in d.index]
    g = d.groupby(pd.Series(iso, index=d.index))
    w = pd.DataFrame({"prev": g["prev"].first(), "high": g["high"].max(), "low": g["low"].min(),
                      "change": g["change"].apply(lambda c: ((1 + c.fillna(0) / 100).prod() - 1) * 100),
                      "year": [k[0] for k in g.groups]})
    w["range"] = (w["high"] - w["low"]) / w["prev"] * 100
    w["range_pts"] = w["high"] - w["low"]
    def one(x):
        return {"weeks": int(len(x)), "avg_range": _r(x["range"].mean()), "med_range": _r(x["range"].median()),
                "p90_range": _r(x["range"].quantile(0.9)), "avg_abs_change": _r(x["change"].abs().mean()),
                "avg_range_pts": _r(x["range_pts"].mean(), 1), "up_share": _r((x["change"] > 0).mean() * 100, 1)}
    return {"all_range_pct": percentiles(w["range"]), "all_abs_change_pct": percentiles(w["change"].abs()),
            "by_year": {str(y): one(x) for y, x in w.groupby("year")}}


def sizes(d: pd.DataFrame) -> dict:
    """How far a day goes: over everything, and over the last 252 days."""
    out = {}
    for name, x in (("all", d), ("last_year", d.iloc[-252:])):
        out[name] = {"range_pct": percentiles(x["range"]), "abs_change_pct": percentiles(x["change"].abs()),
                     "range_pts": percentiles(x["range_pts"], 1), "abs_gap_pct": percentiles(x["gap"].abs()),
                     "first": str(x.index[0]), "last": str(x.index[-1])}
    return out


def intraday(m: pd.DataFrame, d: pd.DataFrame, open_minute: int, close_minute: int, tz_label: str) -> dict:
    """Half hour buckets from the open: how big each is, and how often the day's high or low is made in it."""
    m = m[m["day"].isin(set(d.index))].copy()
    m["bucket"] = (m["min"] - open_minute) // 30
    g = m.groupby(["day", "bucket"])
    b = g.agg(open=("open", "first"), high=("high", "max"), low=("low", "min"), close=("close", "last")).reset_index()
    b["prev"] = b["day"].map(d["prev"])
    b["range"] = (b["high"] - b["low"]) / b["prev"] * 100
    b["abs_move"] = (b["close"] - b["open"]).abs() / b["prev"] * 100
    b["year"] = [x.year for x in b["day"]]
    hi = m.loc[m.groupby("day")["high"].idxmax(), ["day", "bucket", "min"]]
    lo = m.loc[m.groupby("day")["low"].idxmin(), ["day", "bucket", "min"]]

    def block(bars, days):
        h, l = hi[hi["day"].isin(days)], lo[lo["day"].isin(days)]
        out = {}
        for k, x in bars.groupby("bucket"):
            start = open_minute + int(k) * 30
            out[f"{start // 60:02d}:{start % 60:02d}"] = {
                "avg_range": _r(x["range"].mean()), "avg_abs_move": _r(x["abs_move"].mean()),
                "high_here": _r((h["bucket"] == k).mean() * 100, 1), "low_here": _r((l["bucket"] == k).mean() * 100, 1)}
        return out

    def edges(days):
        h, l = hi[hi["day"].isin(days)]["min"].values, lo[lo["day"].isin(days)]["min"].values
        return {"high_or_low_first_30m": _r(((h < open_minute + 30) | (l < open_minute + 30)).mean() * 100, 1),
                "high_or_low_last_30m": _r(((h >= close_minute - 30) | (l >= close_minute - 30)).mean() * 100, 1)}

    days = set(d.index)
    return {"clock": tz_label, "all": block(b, days), "edges_all": edges(days),
            "by_year": {str(y): block(x, set(x["day"])) for y, x in b.groupby("year")},
            "edges_by_year": {str(y): edges(set(x["day"])) for y, x in b.groupby("year")}}


def behaviour(d: pd.DataFrame) -> dict:
    """What followed what: wide and narrow days, gaps."""
    rank = d["range"].rolling(60, min_periods=60).rank(pct=True)
    was = rank.shift(1)
    tom = d["range"]
    usual = d["range"].rolling(60, min_periods=60).median().shift(1)
    cluster = {}
    for name, mask in (("after_narrow_day", was <= 1 / 3), ("after_middle_day", (was > 1 / 3) & (was <= 2 / 3)),
                       ("after_wide_day", was > 2 / 3)):
        cluster[name] = {"days": int(mask.sum()), "avg_range": _r(tom[mask].mean()),
                         "wider_than_usual_share": _r((tom[mask] > usual[mask]).mean() * 100, 1)}
    gaps = {}
    for name, lo, hi in (("under_0.25", 0, 0.25), ("0.25_to_0.5", 0.25, 0.5), ("0.5_to_1", 0.5, 1.0), ("over_1", 1.0, 1e9)):
        size = d["gap"].abs()
        x = d[(size >= lo) & (size < hi)]
        if not len(x):
            continue
        before = x["open"] - x["gap"] * x["prev"] / 100      # the previous close, in the contract traded today
        filled = np.where(x["gap"] > 0, x["low"] <= before + 1e-9, x["high"] >= before - 1e-9)
        with_gap = np.sign(x["gap"]) * x["move"]
        gaps[name] = {"days": int(len(x)), "filled_same_day_share": _r(filled.mean() * 100, 1),
                      "closed_in_gap_direction_share": _r((with_gap > 0).mean() * 100, 1), "avg_range": _r(x["range"].mean())}
    return {"range_clustering": cluster, "gaps": gaps}


def biggest(d: pd.DataFrame, n: int = 10) -> list[dict]:
    x = d.dropna(subset=["change"])
    top = x.loc[x["change"].abs().sort_values(ascending=False).index[:n]]
    return [{"date": str(x), "change": _r(r["change"], 2), "gap": _r(r["gap"], 2), "range": _r(r["range"], 2)}
            for x, r in top.iterrows()]


# ------------------------------------------------------------ release days, VIX, links between markets
def releases() -> dict[str, list[date]]:
    out: dict[str, list[date]] = {}
    with open(Path(__file__).with_name("news_releases.csv")) as fh:
        for row in csv.DictReader(fh):
            out.setdefault(row["kind"], []).append(date.fromisoformat(row["date"]))
    return out


def events(d: pd.DataFrame, india: bool) -> dict:
    """Release days against all other days. A US release comes after India has closed, so it counts for India on
    the next session; RBI counts on its own day."""
    order = sorted(d.index)
    used: set = set()
    hit: dict[str, set] = {}
    for kind, days in releases().items():
        later = india and kind != "rbi"
        mapped = set()
        for day in days:
            if day < order[0] - timedelta(days=4) or day > order[-1]:
                continue
            nxt = next((x for x in order if (x > day if later else x >= day)), None)
            if nxt is not None and (nxt - day).days <= 5:
                mapped.add(nxt)
        hit[kind] = mapped
        if kind != "oil":
            used |= mapped
    out = {"no_release": stats(d[~d.index.isin(used)])}
    for kind, days in hit.items():
        if days:
            out[kind] = stats(d[d.index.isin(days)])
    return out


def vix_buckets(d: pd.DataFrame, vix: pd.Series) -> dict:
    prev = vix.reindex(d.index).shift(1)
    out = {}
    for name, lo, hi in (("under_12", 0, 12), ("12_to_15", 12, 15), ("15_to_20", 15, 20), ("20_to_25", 20, 25), ("over_25", 25, 1e9)):
        x = d[(prev >= lo) & (prev < hi)]
        if len(x):
            # one day's expected move as the option market priced it, from the previous VIX close
            expected = prev.reindex(x.index) / math.sqrt(252)
            out[name] = stats(x) | {"vix_one_day_pct": _r(expected.mean()),
                                    "moved_more_than_vix_share": _r((x["change"].abs() > expected).mean() * 100, 1)}
    return out


def links(all_days: dict[str, pd.DataFrame]) -> dict:
    change = pd.DataFrame({s: d["change"] for s, d in all_days.items()}).sort_index()
    out = {"same_day_correlation": {}, "us_day_to_next_india_day": {}}
    for a, b in (("NIFTY", "BANKNIFTY"), ("NIFTY", "SENSEX"), ("BANKNIFTY", "SENSEX"), ("ES", "NQ")):
        if a in change and b in change:
            both = change[[a, b]].dropna()
            out["same_day_correlation"][f"{a}_{b}"] = {
                "all": _r(both[a].corr(both[b])), "days": int(len(both)),
                "by_year": {str(y): _r(x[a].corr(x[b])) for y, x in both.groupby([v.year for v in both.index])}}
    if "ES" in all_days:
        es = all_days["ES"]["change"].dropna()
        for s in ("NIFTY", "BANKNIFTY", "SENSEX"):
            if s not in all_days:
                continue
            d = all_days[s]
            prior = []
            for x in d.index:
                before = es.index[es.index < x]
                prior.append(es[before[-1]] if len(before) and (x - before[-1]).days <= 4 else np.nan)
            t = pd.DataFrame({"us": prior, "gap": d["gap"].values, "move": d["move"].values}, index=d.index).dropna()
            buckets = {}
            for name, mask in (("us_down_over_1", t["us"] <= -1), ("us_down", (t["us"] > -1) & (t["us"] < 0)),
                               ("us_up", (t["us"] >= 0) & (t["us"] < 1)), ("us_up_over_1", t["us"] >= 1)):
                x = t[mask]
                buckets[name] = {"days": int(len(x)), "avg_gap": _r(x["gap"].mean()), "avg_move_after_open": _r(x["move"].mean()),
                                 "gap_same_side_share": _r((np.sign(x["gap"]) == np.sign(x["us"])).mean() * 100, 1),
                                 "move_same_side_share": _r((np.sign(x["move"]) == np.sign(x["us"])).mean() * 100, 1)}
            out["us_day_to_next_india_day"][s] = {"gap_correlation": _r(t["us"].corr(t["gap"])),
                                                 "move_correlation": _r(t["us"].corr(t["move"])),
                                                 "days": int(len(t)), "buckets": buckets}
    return out


# ------------------------------------------------------------ expiry
def option_expiries(lake: Lake, market: str, symbol: str) -> list[date]:
    under = f"options/market={market}/underlying={symbol}/"
    prefix = under + "expiry="
    return sorted({date.fromisoformat(k[len(prefix):].split("/")[0]) for k, _ in lake.store.list(under) if k.startswith(prefix)})


def sessions_to_expiry(days: list[date], expiries: list[date]) -> dict[date, int]:
    """0 on an expiry day, 1 the session before, and so on. Days after the last listed expiry are left out. An expiry
    day with no bars (a hole in the data) still counts as a session."""
    exp, out = sorted(expiries), {}
    for i, d in enumerate(days):
        n = bisect.bisect_left(exp, d)
        if n == len(exp):
            continue
        e = exp[n]
        j = bisect.bisect_right(days, e)
        out[d] = j - i - 1 + (0 if days[j - 1] == e else 1)
    return out


def expiry_india(d: pd.DataFrame, expiries: list[date]) -> dict:
    if not expiries:
        return {"note": "no option expiries stored"}
    d = d[(d.index >= expiries[0] - timedelta(days=6)) & (d.index <= expiries[-1])]
    left = sessions_to_expiry(list(d.index), expiries)
    k = pd.Series([left.get(x) for x in d.index], index=d.index)

    def one(x):
        return stats(x) | {"close_near_open_share": _r((x["move"].abs() < 0.25).mean() * 100, 1)}

    groups = {("expiry_day" if i == 0 else f"{i}_sessions_before"): one(d[k == i]) for i in range(5) if (k == i).any()}
    if (k >= 5).any():
        groups["5_or_more_before"] = one(d[k >= 5])
    return {"first_expiry": str(expiries[0]), "expiries": len(expiries), "by_sessions_left": groups,
            "expiry_day_by_year": {str(y): one(x) for y, x in d[k == 0].groupby([v.year for v in d[k == 0].index])},
            "other_days_by_year": {str(y): one(x) for y, x in d[k != 0].groupby([v.year for v in d[k != 0].index])}}


def straddle(lake: Lake, market: str, symbol: str, d: pd.DataFrame, expiries: list[date]) -> dict:
    if not expiries:
        return {"note": "no option prices stored"}
    left = sessions_to_expiry(list(d.index), expiries)
    window = [(bt.ist_minute(STRADDLE[0]), bt.ist_minute(STRADDLE[1]))]
    start, end = max(d.index[0], expiries[0] - timedelta(days=6)), d.index[-1]
    parts, missing = [], 0
    for year in range(start.year, end.year + 1):
        a, b = max(start, date(year, 1, 1)), min(end, date(year, 12, 31))
        rows, _, miss = bt.option_trades(lake, market, symbol, a, b, window, ("C", "P"), "sell", cost_points=0.0)
        missing += miss
        if len(rows):
            parts.append(rows)
    if not parts:
        return {"note": "no straddle could be priced"}
    t = pd.concat(parts).groupby("day").filter(lambda g: len(g) == 2)
    g = t.groupby("day")
    s = pd.DataFrame({"premium": g["entry"].sum(), "out": g["exit"].sum(), "index": g["index_at_entry"].first(),
                      "kept": g["gross_points"].sum()})
    s["premium_pct"] = s["premium"] / s["index"] * 100
    s["decay_pct"] = s["kept"] / s["premium"] * 100
    s["left"] = [left.get(x) for x in s.index]
    s["range"] = d["range"].reindex(s.index)

    def one(x):
        return {"days": int(len(x)), "premium_pct_of_index": _r(x["premium_pct"].mean()),
                "avg_premium_points": _r(x["premium"].mean(), 1),
                "avg_decay_of_premium_pct": _r(x["decay_pct"].mean(), 1), "median_decay_pct": _r(x["decay_pct"].median(), 1),
                "worst_day_pct_of_premium": _r(x["decay_pct"].min(), 1),
                "days_seller_kept_something_share": _r((x["kept"] > 0).mean() * 100, 1),
                "avg_day_range_pct": _r(x["range"].mean())}

    groups = {("expiry_day" if i == 0 else f"{i}_sessions_before"): one(s[s["left"] == i]) for i in range(5) if (s["left"] == i).any()}
    if (s["left"] >= 5).any():
        groups["5_or_more_before"] = one(s[s["left"] >= 5])
    year = pd.Series([x.year for x in s.index], index=s.index)
    return {"window_ist": "-".join(STRADDLE), "priced_days": int(len(s)), "legs_missing": int(missing),
            "by_sessions_left": groups,
            "expiry_day_by_year": {str(y): one(x) for y, x in s[s["left"] == 0].groupby(year[s["left"] == 0])},
            "by_weekday": {WEEKDAYS[i]: one(x) for i, x in s.groupby([v.weekday() for v in s.index]) if i < 5}}


def third_friday(year: int, month: int) -> date:
    first = date(year, month, 1)
    return first + timedelta(days=(4 - first.weekday()) % 7 + 14)


def expiry_us(d: pd.DataFrame) -> dict:
    """Monthly option expiry is the third Friday (the Thursday before when the exchange is shut); in March, June,
    September and December the futures expire too."""
    days = set(d.index)
    monthly_days, quarterly = set(), set()
    for y in sorted({x.year for x in d.index}):
        for mth in range(1, 13):
            f = third_friday(y, mth)
            if f not in days:
                f -= timedelta(days=1)
            if f in days:
                (quarterly if mth % 3 == 0 else monthly_days).add(f)
    fri = {x for x in days if x.weekday() == 4} - monthly_days - quarterly
    week = {tuple(x.isocalendar())[:2] for x in monthly_days | quarterly}
    in_week = {x for x in days if tuple(x.isocalendar())[:2] in week}
    return {"quarterly_expiry_friday": stats(d[d.index.isin(quarterly)]), "monthly_expiry_friday": stats(d[d.index.isin(monthly_days)]),
            "other_fridays": stats(d[d.index.isin(fri)]), "all_days": stats(d),
            "expiry_week": stats(d[d.index.isin(in_week)]), "other_weeks": stats(d[~d.index.isin(in_week)])}


# ------------------------------------------------------------ run
def profile(d: pd.DataFrame, m: pd.DataFrame, short: int, open_minute: int, close_minute: int, clock: str, india: bool) -> dict:
    return {"first": str(d.index[0]), "last": str(d.index[-1]), "days": int(len(d)), "short_days_left_out": short,
            "overall": stats(d), "years": yearly(d), "weekdays": weekdays(d), "months": monthly(d), "weeks": weeks(d),
            "sizes": sizes(d), "intraday": intraday(m, d, open_minute, close_minute, clock), "behaviour": behaviour(d),
            "releases": events(d, india), "biggest_days": biggest(d)}


def run(lake: Lake, log=print) -> dict:
    out: dict = {"instruments": {}}
    all_days: dict[str, pd.DataFrame] = {}
    vix_bars = minutes(lake, "nse", "INDIAVIX", "Asia/Kolkata", INDIA_HOURS)
    vix = vix_bars.groupby("day")["close"].last()
    for symbol, market in INDIA.items():
        log(f"{symbol}: reading", flush=True)
        m = minutes(lake, market, symbol, "Asia/Kolkata", INDIA_HOURS)
        d, short = india_days(m)
        all_days[symbol] = d
        p = profile(d, m, short, 9 * 60 + 15, 15 * 60 + 30, "India", True)
        p["vix"] = vix_buckets(d, vix)
        exps = option_expiries(lake, market, symbol)
        p["expiry"] = expiry_india(d, exps)
        try:
            p["straddle"] = straddle(lake, market, symbol, d, exps)
        except Exception as e:                # keep the rest of the study; the report says this part failed
            p["straddle"] = {"note": f"failed: {type(e).__name__}"}
        out["instruments"][symbol] = p
        del m
    for symbol in US:
        log(f"{symbol}: reading", flush=True)
        raw = minutes(lake, "cme", f"{symbol}_RAW", "America/New_York", None)
        adj = minutes(lake, "cme", symbol, "America/New_York", None)
        rth = lambda x: x[(x["min"] >= 9 * 60 + 30) & (x["min"] < 16 * 60)]
        d, short = us_days(rth(raw), rth(adj))
        all_days[symbol] = d
        p = profile(d, rth(raw), short, 9 * 60 + 30, 16 * 60, "New York", False)
        p["expiry"] = expiry_us(d)
        whole, _ = us_days(raw, adj, min_bars=600)
        p["whole_session"] = {"years": yearly(whole), "sizes": sizes(whole), "weekdays": weekdays(whole)["all"]}
        out["instruments"][symbol] = p
        del raw, adj
    out["links"] = links(all_days)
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
