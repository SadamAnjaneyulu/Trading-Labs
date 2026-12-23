"""Market conditions a rule can be limited to, and the scoring of every mix of them at once.

A condition is read from days before the trade, from today's open, or from today's first 15 minutes, and a trade
counts only when it was entered after the condition could be known. The rules are intraday, so limiting one to
some days or times drops whole trades and changes no other trade.
"""
from __future__ import annotations

import itertools
from dataclasses import dataclass
from datetime import date

import numpy as np

from .trades import Trade, daily_series

OPENING_MINUTE = 9 * 60 + 15        # Indian market open, minutes after midnight IST
IST_OFFSET = 5 * 60 + 30            # India has no daylight saving
GAP_PCT = 0.25
RANGE_DAYS, VIX_DAYS, SHORT_DAYS = 20, 250, 5

# name -> (states, the earliest entry, in IST minutes, at which it is known)
ANYTIME, AFTER_OPEN, AFTER_15M = 0, OPENING_MINUTE + 1, OPENING_MINUTE + 15
CONDITIONS = {
    "gap": (("up", "down", "flat"), AFTER_OPEN),
    "open_vs_yesterday": (("above", "below", "inside"), AFTER_OPEN),
    "yesterday_range": (("narrow", "wide"), ANYTIME),
    "yesterday_direction": (("up", "down"), ANYTIME),
    "vix": (("low", "mid", "high"), ANYTIME),
    "volatility": (("calm", "volatile"), ANYTIME),
    "other_index": (("stronger", "weaker"), ANYTIME),
    "first_15m": (("up", "down"), AFTER_15M),
}


@dataclass
class Days:
    """One row for each session of a 1 minute series."""
    date: list[date]
    open: np.ndarray
    high: np.ndarray
    low: np.ndarray
    close: np.ndarray
    early: np.ndarray       # last price before 09:30 IST


def days_of(table) -> Days:
    """Daily rows from 1 minute bars already limited to market hours and sorted by time."""
    sd = table["session_date"].to_pylist()
    if not sd:
        return Days([], *(np.zeros(0) for _ in range(5)))
    o, h, l, c = (table[k].to_numpy(zero_copy_only=False).astype(float) for k in ("open", "high", "low", "close"))
    ts = table["ts"].to_numpy(zero_copy_only=False).astype("datetime64[m]").astype(np.int64)
    start = np.r_[0, [i for i in range(1, len(sd)) if sd[i] != sd[i - 1]]].astype(int)
    end = np.r_[start[1:], len(sd)]
    before = ((ts + IST_OFFSET) % 1440) < AFTER_15M
    early = np.array([c[a:b][before[a:b]][-1] if before[a:b].any() else np.nan for a, b in zip(start, end)])
    return Days([sd[i] for i in start], o[start], np.maximum.reduceat(h, start), np.minimum.reduceat(l, start),
                c[end - 1], early)


def states(own: Days, other: Days, vix: Days) -> dict[tuple[str, str], np.ndarray]:
    """For each (condition, state), which of own's sessions are in it. A day with too little history is in none."""
    n = len(own.date)
    out = {(name, s): np.zeros(n, dtype=bool) for name, (ss, _) in CONDITIONS.items() for s in ss}
    rng = (own.high - own.low) / own.close
    vix_dates = np.array([d.toordinal() for d in vix.date])
    other_close = dict(zip(other.date, other.close))
    for i in range(n):
        d = own.date[i]
        if i >= 1:
            gap = (own.open[i] / own.close[i - 1] - 1) * 100
            out[("gap", "up" if gap > GAP_PCT else "down" if gap < -GAP_PCT else "flat")][i] = True
            where = "above" if own.open[i] > own.high[i - 1] else "below" if own.open[i] < own.low[i - 1] else "inside"
            out[("open_vs_yesterday", where)][i] = True
            if own.close[i - 1] != own.open[i - 1]:
                out[("yesterday_direction", "up" if own.close[i - 1] > own.open[i - 1] else "down")][i] = True
        if i >= RANGE_DAYS:
            past = rng[i - RANGE_DAYS:i]
            low, high = np.quantile(past, [1 / 3, 2 / 3])
            if past[-1] <= low:
                out[("yesterday_range", "narrow")][i] = True
            elif past[-1] >= high:
                out[("yesterday_range", "wide")][i] = True
            out[("volatility", "calm" if past[-SHORT_DAYS:].mean() <= past.mean() else "volatile")][i] = True
        j = int(np.searchsorted(vix_dates, d.toordinal()))     # VIX sessions strictly before today
        if j >= VIX_DAYS:
            past = vix.close[j - VIX_DAYS:j]
            low, high = np.quantile(past, [1 / 3, 2 / 3])
            out[("vix", "low" if past[-1] <= low else "high" if past[-1] >= high else "mid")][i] = True
        if i >= 2 and own.date[i - 1] in other_close and own.date[i - 2] in other_close:
            mine = own.close[i - 1] / own.close[i - 2]
            theirs = other_close[own.date[i - 1]] / other_close[own.date[i - 2]]
            if mine != theirs:
                out[("other_index", "stronger" if mine > theirs else "weaker")][i] = True
        if own.early[i] == own.early[i] and own.early[i] != own.open[i]:
            out[("first_15m", "up" if own.early[i] > own.open[i] else "down")][i] = True
    return out


def mixes(at_once: int, names: list[str] | None = None) -> list[tuple[tuple[str, str], ...]]:
    """No condition, then every way to hold up to `at_once` different conditions in one state each."""
    names = list(CONDITIONS) if names is None else names
    out = [()]
    for k in range(1, at_once + 1):
        for group in itertools.combinations(names, k):
            out += list(itertools.product(*[[(g, s) for s in CONDITIONS[g][0]] for g in group]))
    return out


def label(mix) -> str:
    return " and ".join(f"{name} {state}".replace("_", " ") for name, state in mix) or "none"


class Filter:
    """One index's sessions with the mixes worked out, ready to limit or score trades."""

    def __init__(self, dates: list[date], flags: dict[tuple[str, str], np.ndarray], all_mixes: list):
        self.mixes = all_mixes
        self.index = {d: i for i, d in enumerate(dates)}
        self.allow = np.ones((len(dates), len(all_mixes)), dtype=bool)
        self.known = np.zeros(len(all_mixes), dtype=np.int64)
        for f, mix in enumerate(all_mixes):
            for part in mix:
                self.allow[:, f] &= flags[part]
                self.known[f] = max(self.known[f], CONDITIONS[part[0]][1])

    def _where(self, trades: list[tuple[Trade, dict]]) -> tuple[np.ndarray, np.ndarray]:
        day = np.array([self.index[date.fromisoformat(i["session"])] for _, i in trades], dtype=np.int64)
        minute = np.array([(int(i["entry_ts"][11:13]) * 60 + int(i["entry_ts"][14:16]) + IST_OFFSET) % 1440
                           for _, i in trades], dtype=np.int64)
        return day, minute

    def keep(self, trades: list[tuple[Trade, dict]], f: int) -> list[tuple[Trade, dict]]:
        """The trades mix f allows."""
        if not trades:
            return trades
        day, minute = self._where(trades)
        ok = self.allow[day, f] & (minute >= self.known[f])
        return [t for t, yes in zip(trades, ok) if yes]

    def score(self, trades: list[tuple[Trade, dict]], capital: float, window: tuple[date, date],
              days_per_year: int = 252, block: int = 200) -> dict[str, np.ndarray]:
        """The seven results, and days, skew and kurtosis, of the trades under every mix.

        The same numbers metrics.compute_metrics gives for each mix's trades, worked out together.
        """
        size = len(self.mixes)
        names = ("total_trades", "win_rate", "profit_factor", "sharpe", "return_pct", "max_drawdown_pct",
                 "trades_per_day", "skew", "kurtosis")
        out = {k: np.full(size, np.nan) for k in names}
        out["total_trades"][:] = 0
        span = len(daily_series([{}], window[0], window[1], skip_weekends=days_per_year == 252))
        traded_weekends = {t.day for t, _ in trades if t.day.weekday() >= 5} if days_per_year == 252 else set()
        out["days"] = np.full(size, span, dtype=float)
        if not trades:
            return out
        pnl = np.array([t.pnl for t, _ in trades])
        day, minute = self._where(trades)
        start = np.r_[0, np.flatnonzero(np.diff(day)) + 1]      # trades come in time order
        weekend = np.array([self.date_of(day[s]).weekday() >= 5 for s in start]) if traded_weekends else None
        for lo in range(0, size, block):
            cols = slice(lo, min(lo + block, size))
            m = self.allow[day, cols] & (minute[:, None] >= self.known[None, cols])
            p = np.where(m, pnl[:, None], 0.0)
            n = m.sum(0)
            total = p.sum(0)
            gain, loss = np.where(p > 0, p, 0.0).sum(0), np.where(p < 0, p, 0.0).sum(0)
            daily = np.add.reduceat(p, start, axis=0) / capital
            # a weekend session is part of the daily series only if this mix traded on it
            t = out["days"][cols]
            if weekend is not None:
                t = t + np.add.reduceat(m, start, axis=0)[weekend].astype(bool).sum(0)
                out["days"][cols] = t
            mu = daily.sum(0) / t
            spread = daily - mu
            quiet = t - len(start)                              # days of the series with no trade at all
            m2 = ((spread ** 2).sum(0) + quiet * mu ** 2) / t
            m3 = ((spread ** 3).sum(0) - quiet * mu ** 3) / t
            m4 = ((spread ** 4).sum(0) + quiet * mu ** 4) / t
            equity = capital + np.cumsum(p, axis=0)
            peak = np.maximum.accumulate(np.maximum(equity, capital), axis=0)
            with np.errstate(divide="ignore", invalid="ignore"):
                flat = m2 <= 1e-24
                sd = np.sqrt(m2 * t / np.maximum(t - 1, 1))
                out["sharpe"][cols] = np.where(flat, np.nan, mu / sd * np.sqrt(days_per_year))
                out["skew"][cols] = np.where(flat, 0.0, m3 / m2 ** 1.5)
                out["kurtosis"][cols] = np.where(flat, 3.0, m4 / m2 ** 2)
                out["win_rate"][cols] = np.where(m, p > 0, False).sum(0) / n * 100
                out["profit_factor"][cols] = np.where(loss < 0, gain / -loss, np.where(gain > 0, np.inf, np.nan))
            out["total_trades"][cols] = n
            out["return_pct"][cols] = total / capital * 100
            out["max_drawdown_pct"][cols] = ((peak - equity) / peak).max(0) * 100
            out["trades_per_day"][cols] = n / t
        none = out["total_trades"] == 0
        for k in names[1:]:
            out[k][none] = np.nan
        return out

    def date_of(self, i: int) -> date:
        if not hasattr(self, "_dates"):
            self._dates = list(self.index)
        return self._dates[i]
