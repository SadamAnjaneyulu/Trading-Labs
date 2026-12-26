"""Bars plus rules backtester with fixed strategy templates and parameter grids.

Execution rules, the same for every template (stated here so results can be read without the code):

* A template marks entries as "enter at the open of bar j", using only bars before j (plus bar j's
  open for the gap template, which trades the session open itself). No look ahead.
* One position at a time. Entries that arrive while a position is open are ignored.
* Market fills (entry, stop, signal exit, session end exit, data end exit) pay `slippage_points`
  against the trade.
* Targets are limit orders, with no slippage. One fills only when a bar trades past the target price:
  a bar that only touches it may leave the order in the queue. It fills at the target, or at the bar's
  open when the bar opens beyond it.
* A bar that opens beyond the stop fills the stop at that open (gap through the stop).
* Stops and targets are checked from the entry bar itself, because the entry is at that bar's open.
* When one bar touches both stop and target the order inside the bar is unknown. `intrabar` decides:
  stop_first (conservative), target_first (optimistic) or skip (drop the trade and count it).
* Signal exits happen at the open of the bar after the signal bar's close.
* With intraday = true every position is closed at the close of the last bar of its session.
* P&L per trade = (exit - entry) x side x point_value x contracts - cost_per_contract x contracts,
  where cost_per_contract is the round trip commission and fees per contract.
  fee_pct, when set, is also charged on the value of each fill (crypto exchanges charge this way).
"""
from __future__ import annotations

import itertools
import math
import re
from bisect import bisect_right
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np

from .market import market_fit, session_closes
from .metrics import compute_metrics, expected_max_sharpe, probabilistic_sharpe
from .trades import Trade

MAX_COMBOS = 500
MAX_WORK = 150_000_000          # combos x bars
MAX_TRADES_RETURNED = 5000
PAST_TARGET = 1e-9              # as a share of the price: closer than this to a target is a touch, not a fill

TEMPLATES: dict[str, dict] = {
    "opening_range_breakout": {
        "doc": "First close beyond the high or low of the session's first range_bars bars; enter next bar open. One trade per session. "
               "Optional: gap_filter with_gap trades only the side of the session's opening gap against the previous close (a gap up looks for "
               "the long break only, no gap no trade); entry_window_bars counts only a break closing within that many bars after the range (0: any time).",
        "params": {"range_bars": int, "direction": str},
        "optional": {"gap_filter": (str, "none"), "entry_window_bars": (int, 0)},
    },
    "gap": {
        "doc": "Session open vs previous session close. Gap of at least gap_pct percent: follow (trade with the gap) or fade (against it), entered at the session's first bar open. One trade per session.",
        "params": {"gap_pct": float, "mode": str, "direction": str},
    },
    "ma_cross": {
        "doc": "Simple moving averages of close. Fast crossing above slow is long, below is short; enter next bar open. The opposite cross exits. Averages run continuously across sessions.",
        "params": {"fast": int, "slow": int, "direction": str},
    },
    "rsi_reversion": {
        "doc": "Wilder RSI of close. Cross below lower is long, cross above upper is short; enter next bar open. Exit when RSI crosses back through exit_level.",
        "params": {"period": int, "lower": float, "upper": float, "exit_level": float, "direction": str},
    },
    "band_fade": {
        "doc": "Bands of mult standard deviations around the simple average of the last length closed bars. A resting order at the band: short when price trades above the upper band, long below the lower, filled at the band (at the open if the bar opens past it). "
               "stop_type points or pct is measured from the band; target_type mid is that average. Both levels are fixed at entry.",
        "params": {"length": int, "mult": float, "direction": str},
    },
    "time_slot": {
        "doc": "Enter at the open of the bar starting at entry_time (local time in tz), leave after hold_bars bars or at the session end. One trade per session.",
        "params": {"entry_time": str, "tz": str, "hold_bars": int, "direction": str},
    },
}
COMMON = {"stop_type": str, "stop_value": float, "target_type": str, "target_value": float, "intraday": bool}
STOP_TYPES = {"none", "points", "pct", "range"}
TARGET_TYPES = {"none", "points", "pct", "r"}
DIRECTIONS = {"long", "short", "both"}
GAP_FILTERS = {"none", "with_gap"}


class BacktestError(ValueError):
    pass


@dataclass(frozen=True)
class Execution:
    point_value: float
    contracts: float
    cost_per_contract: float
    slippage_points: float
    intrabar: str               # stop_first | target_first | skip
    capital: float
    days_per_year: int = 252
    fee_pct: float = 0.0        # exchange fee in percent of the value traded, charged on entry and on exit

    def to_dict(self) -> dict:
        """As reported with a result. A fee that was not set is left out, so reruns of older results still match."""
        d = dict(self.__dict__)
        if not d["fee_pct"]:
            del d["fee_pct"]
        return d


@dataclass
class Bars:
    ts: np.ndarray        # int64 microseconds since epoch, UTC, bar open time
    session: np.ndarray   # int32 session index, non decreasing
    session_date: list    # datetime.date per session index
    o: np.ndarray
    h: np.ndarray
    l: np.ndarray
    c: np.ndarray

    @property
    def n(self) -> int:
        return len(self.c)

    @classmethod
    def from_table(cls, t) -> "Bars":
        if t.num_rows == 0:
            raise BacktestError("No bars for that market, symbol, timeframe and date range.")
        ts = t["ts"].cast("int64").to_numpy()
        days = t["session_date"].to_pylist()
        uniq, sess = [], np.empty(len(days), dtype=np.int32)
        for i, d in enumerate(days):
            if not uniq or uniq[-1] != d:
                uniq.append(d)
            sess[i] = len(uniq) - 1
        f = lambda k: np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=np.float64)
        return cls(ts, sess, uniq, f("open"), f("high"), f("low"), f("close"))

    def session_bounds(self) -> tuple[np.ndarray, np.ndarray]:
        first = np.r_[0, np.flatnonzero(np.diff(self.session)) + 1]
        last = np.r_[first[1:] - 1, self.n - 1]
        return first, last


# ------------------------------------------------------------------ parameters
def expand_grid(template: str, params: dict, max_combos: int = MAX_COMBOS) -> list[dict]:
    if template not in TEMPLATES:
        raise BacktestError(f"Unknown template {template}. Use one of: {', '.join(TEMPLATES)}")
    optional = TEMPLATES[template].get("optional", {})
    # Optional settings join a combination only when given, so older requests and their results stay the same.
    spec = {**TEMPLATES[template]["params"], **COMMON, **{k: t for k, (t, _) in optional.items() if k in params}}
    unknown = set(params) - set(spec) - set(optional)
    if unknown:
        raise BacktestError(f"Unknown parameters for {template}: {', '.join(sorted(unknown))}")
    missing = set(spec) - set(params)
    if missing:
        raise BacktestError(f"Missing parameters for {template}: {', '.join(sorted(missing))}")
    keys = list(spec)
    values = []
    for k in keys:
        v = params[k]
        vs = v if isinstance(v, list) else [v]
        if not vs:
            raise BacktestError(f"{k} has an empty list")
        values.append([_cast(k, spec[k], x) for x in vs])
    n = math.prod(len(v) for v in values)
    if n > max_combos:
        raise BacktestError(f"{n} combinations; the limit per run is {max_combos}. Split the grid.")
    combos = [dict(zip(keys, vs)) for vs in itertools.product(*values)]
    for p in combos:
        _check(template, p)
    return combos


def _cast(k, typ, x):
    if typ is bool:
        if isinstance(x, bool):
            return x
        raise BacktestError(f"{k} must be true or false")
    if typ is str:
        if not isinstance(x, str):
            raise BacktestError(f"{k} must be text")
        return x
    if isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x):
        raise BacktestError(f"{k} must be a number")
    if typ is int:
        if int(x) != x:
            raise BacktestError(f"{k} must be a whole number")
        return int(x)
    return float(x)


def _check(template: str, p: dict) -> None:
    if p["direction"] not in DIRECTIONS:
        raise BacktestError("direction must be long, short or both")
    if p["stop_type"] not in STOP_TYPES:
        raise BacktestError(f"stop_type must be one of {', '.join(sorted(STOP_TYPES))}")
    if p["target_type"] not in (TARGET_TYPES | {"mid"} if template == "band_fade" else TARGET_TYPES):
        raise BacktestError(f"target_type must be one of {', '.join(sorted(TARGET_TYPES))}")
    if p["stop_type"] == "range" and template != "opening_range_breakout":
        raise BacktestError("stop_type range only works with opening_range_breakout")
    if p["target_type"] == "r" and p["stop_type"] == "none":
        raise BacktestError("target_type r needs a stop")
    if p["stop_type"] in ("points", "pct") and not p["stop_value"] > 0:
        raise BacktestError("stop_value must be above 0")
    if p["target_type"] not in ("none", "mid") and not p["target_value"] > 0:
        raise BacktestError("target_value must be above 0")
    if template == "opening_range_breakout" and not 1 <= p["range_bars"] <= 500:
        raise BacktestError("range_bars must be 1 to 500")
    if template == "opening_range_breakout" and p.get("gap_filter", "none") not in GAP_FILTERS:
        raise BacktestError("gap_filter must be none or with_gap")
    if template == "opening_range_breakout" and not 0 <= p.get("entry_window_bars", 0) <= 5000:
        raise BacktestError("entry_window_bars must be 0 to 5000")
    if template == "gap":
        if p["mode"] not in ("follow", "fade"):
            raise BacktestError("mode must be follow or fade")
        if not p["gap_pct"] >= 0:
            raise BacktestError("gap_pct must be 0 or more")
    if template == "band_fade" and not (2 <= p["length"] <= 5000 and p["mult"] > 0):
        raise BacktestError("band_fade needs length 2 to 5000 and mult above 0")
    if template == "ma_cross" and not (1 <= p["fast"] < p["slow"] <= 5000):
        raise BacktestError("need 1 <= fast < slow <= 5000")
    if template == "time_slot":
        _clock(p["entry_time"])
        _zone(p["tz"])
        if p["direction"] == "both":
            raise BacktestError("time_slot needs direction long or short")
        if not 1 <= p["hold_bars"] <= 5000:
            raise BacktestError("hold_bars must be 1 to 5000")
        if not p["intraday"]:
            raise BacktestError("time_slot trades are closed by the session end: intraday must be true")
    if template == "rsi_reversion":
        if not 2 <= p["period"] <= 500:
            raise BacktestError("period must be 2 to 500")
        if not 0 < p["lower"] < p["exit_level"] < p["upper"] < 100:
            raise BacktestError("need 0 < lower < exit_level < upper < 100")


def _clock(text: str) -> int:
    m = re.fullmatch(r"([01]?\d|2[0-3]):([0-5]\d)", text)
    if not m:
        raise BacktestError("entry_time must be a clock time such as 15:10")
    return int(m[1]) * 60 + int(m[2])


def _zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        raise BacktestError(f"Unknown time zone {name}") from None


def _local_minutes(ts: np.ndarray, tz: str) -> np.ndarray:
    """Minute of the local day of each bar's open. Offsets and clock changes fall on quarter hours, so read once per one."""
    zone = _zone(tz)
    quarters, at = np.unique(ts // 900_000_000, return_inverse=True)
    off = np.array([int(datetime.fromtimestamp(q * 900, zone).utcoffset().total_seconds()) // 60 for q in quarters.tolist()], dtype=np.int64)
    return (ts // 60_000_000 + off[at]) % 1440


# ------------------------------------------------------------------ signals
def _allow(side: int, direction: str) -> bool:
    return direction == "both" or (direction == "long" and side > 0) or (direction == "short" and side < 0)


def signals(template: str, p: dict, b: Bars, first: np.ndarray, last: np.ndarray, cache: dict | None = None):
    """entry[j] in {-1, 0, 1}: enter at open of bar j. exit[j]: +1 closes shorts, -1 closes longs at open of j.
    stop_level[j]: template stop price for an entry at j (NaN when none)."""
    n = b.n
    entry = np.zeros(n, dtype=np.int8)
    exit_ = np.zeros(n, dtype=np.int8)
    stop_level = np.full(n, np.nan)
    d = p["direction"]
    cache = {} if cache is None else cache

    def ind(name, w, fn):
        if (name, w) not in cache:          # indicators are shared by every combination with the same window
            cache[(name, w)] = fn(b.c, w)
        return cache[(name, w)]

    if template == "opening_range_breakout":
        k = p["range_bars"]
        with_gap, window = p.get("gap_filter", "none") == "with_gap", p.get("entry_window_bars", 0)
        for s, (a, z) in enumerate(zip(first, last)):
            if z - a + 1 <= k:
                continue
            ok_up, ok_dn = _allow(1, d), _allow(-1, d)
            if with_gap:
                # The opening gap against the previous session's close sets the one side looked for. No earlier session, or no gap: no trade.
                if s == 0 or b.c[last[s - 1]] <= 0 or b.o[a] == b.c[last[s - 1]]:
                    continue
                up_gap = b.o[a] > b.c[last[s - 1]]
                ok_up, ok_dn = ok_up and up_gap, ok_dn and not up_gap
            rh, rl = b.h[a:a + k].max(), b.l[a:a + k].min()
            cl = b.c[a + k:z]               # breakout bar must leave room for an entry bar in the session
            if window:
                cl = cl[:window]
            up = np.flatnonzero(cl > rh) if ok_up else np.array([], dtype=int)
            dn = np.flatnonzero(cl < rl) if ok_dn else np.array([], dtype=int)
            iu = up[0] if len(up) else None
            idn = dn[0] if len(dn) else None
            if iu is None and idn is None:
                continue
            if idn is None or (iu is not None and iu < idn):
                j, side, sl = a + k + iu + 1, 1, rl
            else:
                j, side, sl = a + k + idn + 1, -1, rh
            entry[j] = side
            stop_level[j] = sl

    elif template == "band_fade":
        _, upper, lower = _bands(b, p["length"], p["mult"], cache)
        above, below = b.h > upper, b.l < lower          # beyond the level: a touch alone may not fill a resting order
        for j in np.flatnonzero(above ^ below):          # a bar through both bands has no known order, so no trade
            side = -1 if above[j] else 1
            if not _allow(side, d) or (p["intraday"] and j == last[b.session[j]]):
                continue
            placed, stop = _band_order(p, side, upper[j] if side < 0 else lower[j], b.o[j])
            if not placed:
                continue
            entry[j] = side
            if stop is not None:
                stop_level[j] = stop

    elif template == "time_slot":
        side = 1 if d == "long" else -1
        if "clock" not in cache:
            cache["clock"] = {}
        if p["tz"] not in cache["clock"]:
            cache["clock"][p["tz"]] = _local_minutes(b.ts, p["tz"])
        at = _clock(p["entry_time"])
        for a, z in zip(first, last):
            hit = np.flatnonzero(cache["clock"][p["tz"]][a:z + 1] == at)
            if not len(hit):                # no bar starts then on this day, so no trade
                continue
            j = a + hit[0]
            entry[j] = side
            if j + p["hold_bars"] <= z:     # otherwise the session end closes it
                exit_[j + p["hold_bars"]] = -side

    elif template == "gap":
        thr = p["gap_pct"]
        for s in range(1, len(first)):
            prev_close, a = b.c[last[s - 1]], first[s]
            if prev_close <= 0:
                continue
            g = (b.o[a] / prev_close - 1) * 100
            if g == 0 or abs(g) < thr:
                continue
            side = int(np.sign(g)) * (1 if p["mode"] == "follow" else -1)
            if _allow(side, d):
                entry[a] = side

    elif template == "ma_cross":
        fast, slow = ind("sma", p["fast"], _sma), ind("sma", p["slow"], _sma)
        diff = fast - slow
        # The running sum leaves rounding noise, so two equal averages would otherwise cross back and forth.
        diff[np.abs(diff) <= 1e-9 * np.abs(slow)] = 0.0
        prev, cur = diff[:-1], diff[1:]
        ok = ~np.isnan(prev) & ~np.isnan(cur)
        up = np.flatnonzero(ok & (prev <= 0) & (cur > 0)) + 1      # signal bar index
        dn = np.flatnonzero(ok & (prev >= 0) & (cur < 0)) + 1
        _mark(entry, exit_, up, 1, d, b, p["intraday"])
        _mark(entry, exit_, dn, -1, d, b, p["intraday"])

    elif template == "rsi_reversion":
        r = ind("rsi", p["period"], _rsi)
        prev, cur = r[:-1], r[1:]
        ok = ~np.isnan(prev) & ~np.isnan(cur)
        lo, hi, ex = p["lower"], p["upper"], p["exit_level"]
        longs = np.flatnonzero(ok & (prev >= lo) & (cur < lo)) + 1
        shorts = np.flatnonzero(ok & (prev <= hi) & (cur > hi)) + 1
        close_l = np.flatnonzero(ok & (prev < ex) & (cur >= ex)) + 1
        close_s = np.flatnonzero(ok & (prev > ex) & (cur <= ex)) + 1
        for i in longs:
            if i + 1 < n and _allow(1, d) and (not p["intraday"] or b.session[i + 1] == b.session[i]):
                entry[i + 1] = 1
        for i in shorts:
            if i + 1 < n and _allow(-1, d) and (not p["intraday"] or b.session[i + 1] == b.session[i]):
                entry[i + 1] = -1
        for i in close_l:
            if i + 1 < n:
                exit_[i + 1] = -1
        for i in close_s:
            if i + 1 < n:
                exit_[i + 1] = 1 if exit_[i + 1] == 0 else exit_[i + 1]
    return entry, exit_, stop_level


def _bands(b: Bars, length: int, mult: float, cache: dict):
    """Average and bands for each bar, from the `length` bars before it only."""
    if ("band", length, mult) not in cache:
        mid, upper, lower = (np.full(b.n, np.nan) for _ in range(3))
        if b.n > length:
            w = np.lib.stride_tricks.sliding_window_view(b.c, length)[:-1]
            mid[length:] = w.mean(axis=1)
            sd = w.std(axis=1)
            sd[sd <= 1e-9 * np.abs(mid[length:])] = np.nan       # flat bars have no band
            upper[length:], lower[length:] = mid[length:] + mult * sd, mid[length:] - mult * sd
        cache[("band", length, mult)] = mid, upper, lower
    return cache[("band", length, mult)]


def _band_stop(p, side, band):
    """A stop measured from the band that was touched, not from the fill."""
    if p["stop_type"] == "points":
        return band - side * p["stop_value"]
    if p["stop_type"] == "pct":
        return band * (1 - side * p["stop_value"] / 100)
    return None


def _band_order(p, side, band, open_):
    """(whether the resting order is left in for a bar that opens at open_, its stop)."""
    stop = _band_stop(p, side, band)
    return stop is None or not (open_ - stop) * side <= 0, stop      # opened past the stop: the order is not left in


def _mark(entry, exit_, idx, side, d, b, intraday):
    n = len(entry)
    for i in idx:
        j = i + 1
        if j >= n:
            continue
        exit_[j] = side            # a cross up closes shorts, a cross down closes longs
        if _allow(side, d) and (not intraday or b.session[j] == b.session[i]):
            entry[j] = side


def _sma(x: np.ndarray, w: int) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if w <= len(x):
        cs = np.cumsum(np.r_[0.0, x])
        out[w - 1:] = (cs[w:] - cs[:-w]) / w
    return out


def _rsi(x: np.ndarray, period: int) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if len(x) <= period:
        return out
    d = np.diff(x)
    gain, loss = np.clip(d, 0, None), np.clip(-d, 0, None)
    ag, al = gain[:period].mean(), loss[:period].mean()
    for i in range(period, len(x)):
        if i > period:
            ag = (ag * (period - 1) + gain[i - 1]) / period
            al = (al * (period - 1) + loss[i - 1]) / period
        out[i] = 100.0 if al == 0 else 100 - 100 / (1 + ag / al)
    return out


# ------------------------------------------------------------------ simulation
def _levels(p, side, entry_px, tmpl_stop):
    st = p["stop_type"]
    if st == "points":
        stop = entry_px - side * p["stop_value"]
    elif st == "pct":
        stop = entry_px * (1 - side * p["stop_value"] / 100)
    elif st == "range":
        stop = tmpl_stop
    else:
        stop = None
    tt = p["target_type"]
    if tt == "points":
        tgt = entry_px + side * p["target_value"]
    elif tt == "pct":
        tgt = entry_px * (1 + side * p["target_value"] / 100)
    elif tt == "r":
        risk = abs(entry_px - stop) if stop is not None else 0
        tgt = entry_px + side * p["target_value"] * risk if risk > 0 else None
    else:
        tgt = None
    # A stop already on the wrong side of the entry (gap past an opening range) is hit at once by the rules below.
    return stop, tgt


def _band_levels(p, side, fill, band_stop, mid):
    """Stop and target of a band_fade fill: the stop is set from the band, not from the fill."""
    stop = None if math.isnan(band_stop) else float(band_stop)
    if p["target_type"] == "mid":
        return stop, float(mid)
    if p["target_type"] == "r":
        return stop, fill + side * p["target_value"] * abs(fill - stop)
    return stop, _levels(p, side, fill, band_stop)[1]


def simulate(template: str, p: dict, b: Bars, ex: Execution, first, last, cache: dict | None = None, *,
             sig: tuple | None = None, hold_bars: int | None = None):
    """sig: precomputed (entry, exit, stop_level) arrays in place of the template's signals (used by ML models).
    hold_bars: close every trade at the open of entry bar + hold_bars (reason "time") unless a stop, target,
    signal or session end comes first."""
    entry, exit_, stop_level = sig if sig is not None else signals(template, p, b, first, last, cache)
    entries = np.flatnonzero(entry)
    exits_close_long = np.flatnonzero(exit_ == -1)
    exits_close_short = np.flatnonzero(exit_ == 1)
    last_of_session = last[b.session]
    slip, n = ex.slippage_points, b.n
    mult = ex.point_value * ex.contracts
    trades, reasons, ambiguous = [], {}, 0
    bands = _bands(b, p["length"], p["mult"], {} if cache is None else cache) if template == "band_fade" else None

    pos = 0          # index into entries
    j_min = 0
    while pos < len(entries):
        j = entries[pos]
        pos += 1
        if j < j_min:
            continue
        side = int(entry[j])
        fill = b.o[j]
        if bands is not None:                              # a resting order at the band, or the open if already past it
            mid, upper, lower = bands
            fill = max(b.o[j], upper[j]) if side < 0 else min(b.o[j], lower[j])
        inside = fill != b.o[j]                            # filled during the bar, not at its open
        px_in = fill + side * slip
        if bands is None:
            stop, tgt = _levels(p, side, fill, stop_level[j])
        else:
            stop, tgt = _band_levels(p, side, fill, stop_level[j], bands[0][j])
        sig_list = exits_close_long if side > 0 else exits_close_short
        k_sig = sig_list[bisect_right(sig_list, j)] if bisect_right(sig_list, j) < len(sig_list) else n
        timed = hold_bars is not None and j + hold_bars < k_sig
        if timed:
            k_sig = j + hold_bars
        k_end = last_of_session[j] if p["intraday"] else n - 1
        w_end = min(k_sig - 1, k_end)          # bars whose range is checked for stop and target
        hi, lo, op = b.h[j:w_end + 1], b.l[j:w_end + 1], b.o[j:w_end + 1]
        # The price a bar has to go beyond for the limit order to fill.
        past = None if tgt is None else tgt + side * abs(tgt) * PAST_TARGET
        if side > 0:
            s_hit = lo <= stop if stop is not None else np.zeros(len(lo), bool)
            t_hit = hi > past if tgt is not None else np.zeros(len(hi), bool)
        else:
            s_hit = hi >= stop if stop is not None else np.zeros(len(hi), bool)
            t_hit = lo < past if tgt is not None else np.zeros(len(lo), bool)
        if inside and tgt is not None and len(t_hit):
            # The bar may have been at the target before the order filled. Only its close is surely after the fill.
            t_hit = t_hit.copy()
            t_hit[0] = side * (b.c[j] - past) > 0
        any_hit = np.flatnonzero(s_hit | t_hit)

        skip = False
        if len(any_hit):
            i = int(any_hit[0])
            k = j + i
            o_k = op[i]
            beyond_stop = stop is not None and (o_k <= stop if side > 0 else o_k >= stop)
            beyond_tgt = tgt is not None and (o_k > past if side > 0 else o_k < past)
            if beyond_stop:                       # opened through the stop (also covers the entry bar)
                px_out, why = o_k - side * slip, "stop"
            elif beyond_tgt and i > 0:            # opened through the target after entry
                px_out, why = o_k, "target"
            elif s_hit[i] and t_hit[i]:
                ambiguous += 1
                if ex.intrabar == "skip":
                    skip = True
                    px_out, why = math.nan, "ambiguous"
                elif ex.intrabar == "target_first":
                    px_out, why = tgt, "target"
                else:
                    px_out, why = stop - side * slip, "stop"
            elif s_hit[i]:
                px_out, why = stop - side * slip, "stop"
            else:
                px_out, why = tgt, "target"
            next_j = k + 1
            mae_hi, mae_lo = b.h[j:k + 1].copy(), b.l[j:k + 1].copy()
            # The trade is closed inside this bar, so what the bar did beyond the fill is not the trade's excursion.
            if beyond_stop or (why == "target" and beyond_tgt and i > 0):
                mae_hi[-1] = mae_lo[-1] = o_k
            elif why == "stop":
                if side > 0:
                    mae_lo[-1] = stop
                else:
                    mae_hi[-1] = stop
            elif why == "target":
                if side > 0:
                    mae_hi[-1] = tgt
                else:
                    mae_lo[-1] = tgt
        elif k_sig <= k_end:
            k = k_sig
            px_out, why = b.o[k] - side * slip, ("time" if timed else "signal")
            next_j = k                             # a reversal may enter at this same open
            mae_hi, mae_lo = b.h[j:k + 1].copy(), b.l[j:k + 1].copy()
            mae_hi[-1] = mae_lo[-1] = b.o[k]       # the exit bar was only there for its open (copying beats np.r_)
        else:
            k = k_end
            px_out, why = b.c[k] - side * slip, ("session_end" if p["intraday"] else "data_end")
            next_j = k + 1
            mae_hi, mae_lo = b.h[j:k + 1], b.l[j:k + 1]

        if inside:                                         # what the entry bar did before the fill is not the trade's
            mae_hi, mae_lo = mae_hi.copy(), mae_lo.copy()
            if side > 0:
                mae_hi[0] = max(fill, b.c[j]) if k > j else fill
            else:
                mae_lo[0] = min(fill, b.c[j]) if k > j else fill
        j_min = next_j
        reasons[why] = reasons.get(why, 0) + 1
        if skip:
            continue
        pnl = (px_out - px_in) * side * mult - ex.cost_per_contract * ex.contracts
        pnl -= (abs(px_in) + abs(px_out)) * mult * ex.fee_pct / 100
        if side > 0:
            mae = (mae_lo.min() - px_in) * mult
            mfe = (mae_hi.max() - px_in) * mult
        else:
            mae = (px_in - mae_hi.max()) * mult
            mfe = (px_in - mae_lo.min()) * mult
        mae, mfe = min(mae, pnl, 0.0), max(mfe, pnl, 0.0)
        t_exit = datetime.fromtimestamp(b.ts[k] / 1e6, tz=timezone.utc)
        trades.append((Trade(day=b.session_date[b.session[k]], ts=t_exit.isoformat(), pnl=float(pnl),
                             secs=t_exit.hour * 3600 + t_exit.minute * 60 + t_exit.second, idx=len(trades),
                             mae=float(mae), mfe=float(mfe)),
                       {"entry_ts": datetime.fromtimestamp(b.ts[j] / 1e6, tz=timezone.utc).isoformat(),
                        "exit_ts": t_exit.isoformat(), "session": b.session_date[b.session[k]].isoformat(),
                        "side": "long" if side > 0 else "short",
                        "entry": round(float(px_in), 6), "exit": round(float(px_out), 6), "reason": why,
                        "pnl": round(float(pnl), 2), "mae": round(float(mae), 2), "mfe": round(float(mfe), 2)}))
    return trades, reasons, ambiguous


def head_bars(b: Bars, sessions: int) -> Bars:
    """The bars of the first `sessions` sessions."""
    n = int(np.searchsorted(b.session, sessions))
    return Bars(b.ts[:n], b.session[:n], b.session_date[:sessions], b.o[:n], b.h[:n], b.l[:n], b.c[:n])


def simulate_split(template: str, p: dict, b: Bars, ex: Execution, is_end, caches: tuple[dict, dict], *,
                   sig: tuple | None = None, hold_bars: int | None = None):
    """One version's trades for an in and out of sample split, and its ambiguous bar count.

    A position held across is_end would otherwise put its whole result, gains and losses the in sample window saw,
    into the out of sample one. It is closed at the cutoff price for the in sample, and only what came after counts
    out of sample. caches: one for the indicators of every bar and one for those up to is_end.
    """
    first, last = b.session_bounds()
    full, _, ambiguous = simulate(template, p, b, ex, first, last, caches[0], sig=sig, hold_bars=hold_bars)
    sessions = sum(d <= is_end for d in b.session_date)
    if p["intraday"] or not 0 < sessions < len(b.session_date):
        return [t for t, _ in full], ambiguous
    dev = head_bars(b, sessions)
    first_dev, last_dev = dev.session_bounds()
    cut = None if sig is None else tuple(a[:dev.n] for a in sig)
    inside, _, _ = simulate(template, p, dev, ex, first_dev, last_dev, caches[1], sig=cut, hold_bars=hold_bars)
    counted = {d["entry_ts"]: t.pnl for t, d in inside if d["reason"] == "data_end"}
    after = [replace(t, pnl=t.pnl - counted.get(d["entry_ts"], 0.0)) for t, d in full if t.day > is_end]
    return [replace(t, idx=i) for i, t in enumerate([t for t, _ in inside] + after)], ambiguous


SEVEN = ("total_trades", "win_rate", "profit_factor", "sharpe", "return_pct", "max_drawdown_pct", "trades_per_day")

#: The least spread of annual Sharpe across tries that any deflated Sharpe assumes. Neighbouring versions of one rule
#: have nearly the same Sharpe, so their own spread says little about how far luck reaches over everything tried.
MIN_TRIAL_SD = 0.5


def grid_deflated_sharpe(rows: list[dict], scored: list, days_per_year: int) -> None:
    """compute_metrics sees one version at a time and assumes a spread. A grid that spreads wider than that sets a
    higher best Sharpe for pure noise, so each row is deflated again with the grid's own spread."""
    sharpes = np.array([m.sharpe for m in scored if m is not None and math.isfinite(m.sharpe)])
    if len(sharpes) < 2 or sharpes.std(ddof=1) <= MIN_TRIAL_SD:
        return
    star = expected_max_sharpe(len(rows), float(sharpes.std(ddof=1)) / math.sqrt(days_per_year))
    for row, m in zip(rows, scored):
        if m is not None and math.isfinite(m.sharpe):
            v = probabilistic_sharpe(m.sharpe / math.sqrt(days_per_year), star, m.days, m.skew, m.kurtosis)
            row["metrics"]["dsr"] = None if math.isnan(v) else v


def run_backtest(template: str, params: dict, b: Bars, ex: Execution) -> dict:
    if ex.intrabar not in ("stop_first", "target_first", "skip"):
        raise BacktestError("intrabar must be stop_first, target_first or skip")
    combos = expand_grid(template, params)
    if len(combos) * b.n > MAX_WORK:
        raise BacktestError(f"{len(combos)} combinations x {b.n:,} bars is too much for one run. Narrow the dates or the grid.")
    first, last = b.session_bounds()
    rows, scored, single_trades, cache = [], [], None, {}
    days, closes = session_closes(b)
    for p in combos:
        tr, reasons, ambiguous = simulate(template, p, b, ex, first, last, cache)
        m = compute_metrics([t for t, _ in tr], ex.capital, ex.days_per_year, len(combos),
                            window=(b.session_date[0], b.session_date[-1])) if tr else None
        md = m.to_dict() if m else None
        scored.append(m)
        rows.append({
            "params": p,
            "metrics": {k: (md[k] if md else (0 if k == "total_trades" else None)) for k in SEVEN} | (
                {"profit_factor_infinite": md["profit_factor_infinite"], "net_pnl": md["net_pnl"], "dsr": md["dsr"]}
                if md else {"net_pnl": 0.0}),
            "exit_reasons": reasons,
            "ambiguous_bars": ambiguous,
            "market": market_fit([t for t, _ in tr], days, closes, ex.capital, ex.days_per_year),
        })
        if len(combos) == 1:
            single_trades = [d for _, d in tr[:MAX_TRADES_RETURNED]]
    grid_deflated_sharpe(rows, scored, ex.days_per_year)
    return {
        "template": template,
        "combinations": len(combos),
        "bars": b.n,
        "sessions": len(b.session_date),
        "first_session": b.session_date[0].isoformat(),
        "last_session": b.session_date[-1].isoformat(),
        "execution": ex.to_dict(),
        "rows": rows,
        "trades": single_trades,
    }
