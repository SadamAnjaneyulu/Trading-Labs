"""Fixed 15 minute ranges for today's Nifty, Bank Nifty and Sensex. blocks15.py does the work.

Each block that has started gets its ranges from what had printed when it started, so they are the same every time
they are asked for. What has happened since is reported beside them and changes nothing.

Each index has one saved model: it is fitted on that index's own days before FITTED_BEFORE and never refitted on later
ones, so what runs live is what was tested (docs/BLOCKS15.md). Later days are inputs alone. An earlier
`frozen_before` (the user's held back date) still wins. Changing the date is a new model and needs a new test.
"""
from __future__ import annotations

import hashlib
import math
from datetime import date, datetime, timezone
from time import monotonic

import numpy as np

from . import blocks15 as bk
from . import day_study as ds
from . import morning
from . import next15_markets as m
from . import update_study as us
from .lake import Lake

SYMBOLS = {"NIFTY": "nse", "BANKNIFTY": "nse", "SENSEX": "bse"}
FITTED_BEFORE = date(2024, 11, 18)
COUNT = len(bk.starts(m.MARKETS["NIFTY"]))


def today_rows(minutes: list[tuple[int, float, float, float, float]]) -> tuple[np.ndarray, list]:
    """Today's finished 5 minute bars as rows of open, high, low and close, and the minutes themselves, sorted."""
    minutes = sorted(x for x in minutes if 0 <= x[0] < ds.BARS_A_DAY * 5)
    if not minutes or minutes[0][0] != 0:
        raise ValueError("Today's bars do not start at 09:15.")
    done = (minutes[-1][0] + 1) // 5
    slots: dict[int, list] = {}
    for x in minutes:
        slots.setdefault(x[0] // 5, []).append(x)
    if done - sum(j in slots for j in range(done)) > max(1, done // 15):
        raise ValueError("Today's bars have gaps, so the ranges cannot be worked out.")
    rows, price = np.empty((4, done)), minutes[0][1]
    for j in range(done):
        have = slots.get(j)
        if have:
            rows[:, j] = have[0][1], max(x[2] for x in have), min(x[3] for x in have), have[-1][4]
            price = have[-1][4]
        else:
            rows[:, j] = price
    return rows, minutes


def to_grid(d: ds.Days, today: date, open_: float, rows: np.ndarray) -> m.Grid:
    """The stored days and today. Bars not yet printed sit flat at the last price; no range reads them."""
    flat = np.full((4, ds.BARS_A_DAY), rows[3, -1] if rows.shape[1] else open_)
    flat[:, :rows.shape[1]] = rows
    o, h, l, c = (np.vstack([x, flat[i]]) for i, x in enumerate((d.o, d.h, d.l, d.c)))
    bars = np.r_[d.bars, ds.BARS_A_DAY]
    last = np.r_[np.nan, d.c[np.arange(d.n), d.bars - 1]]
    blank = np.full(d.n + 1, np.nan)
    return m.Grid(d.dates + [today], o, h, l, c, np.zeros_like(o), bars, last, blank, blank, blank, blank)


def _work(g: m.Grid, vix_by_day: dict, known: np.ndarray, spec: m.Spec) -> dict:
    x = bk.inputs(spec, g, vix_by_day)
    said = bk.line_said(x, known)     # closer than the stochastic volatility filter on all six markets (BLOCKS15.md)
    held = bk.ranges(x, said, known)
    use = known[:, None] & np.isfinite(x["ahead"])
    first = use & (np.arange(COUNT) == 0)[None, :]
    record, opening = ({kind: {str(int(100 * p)): bk.score(x, held[kind][p], at) for p in bk.LEVELS}
                        for kind in bk.KINDS} for at in (use, first))
    days = np.flatnonzero((use & np.isfinite(held["stays"][bk.LEVELS[-1]])).any(axis=1))
    return {"price": x["price"][-1], "half": {kind: {p: held[kind][p][-1] for p in bk.LEVELS} for kind in bk.KINDS},
            "record": record, "opening": opening, "counted_from": g.dates[days[0]] if len(days) else None}


_WORK: dict[bytes, dict] = {}


def reading(d: ds.Days, vix_by_day: dict[date, float], today: date, minutes: list, frozen_before: date,
            symbol: str = "NIFTY") -> dict:
    spec = m.MARKETS[symbol]
    rows, minutes = today_rows(minutes)
    d = morning._until(d, today)
    if not d.n:
        raise ValueError(f"No {symbol} sessions are stored before today.")
    last = d.dates[-1]
    if (today - last).days > morning.OLDEST_DAYS:
        raise ValueError(f"The stored {symbol} data ends on {last}. Download newer data first.")
    if last not in vix_by_day:
        raise ValueError(f"India VIX is not stored for {last}. Download it first.")
    open_ = float(minutes[0][1])
    done = rows.shape[1]
    issued = min(done // bk.BLOCK + 1, COUNT)                # blocks that have started with what they need
    # Only what the newest block had when it started goes in, so nothing printed since can move a range.
    g = to_grid(d, today, open_, rows[:, :bk.BLOCK * (issued - 1)])
    fit_before = min(frozen_before, today, FITTED_BEFORE)
    known = np.array([x < fit_before for x in g.dates])

    seen = hashlib.blake2b(f"{symbol} {today} {fit_before} {issued}".encode())
    for a in (g.o, g.h, g.l, g.c, np.array(sorted((x.toordinal(), v) for x, v in vix_by_day.items()))):
        seen.update(np.ascontiguousarray(a, dtype="float64").tobytes())
    key = seen.digest()
    work = _WORK.get(key)
    if work is None:
        work = _work(g, vix_by_day, known, spec)
        while len(_WORK) >= 6:
            _WORK.pop(next(iter(_WORK)))
        _WORK[key] = work

    blocks = []
    for b in range(issued):
        k = bk.BLOCK * b
        price = float(work["price"][b])
        ranges = {}
        for kind in bk.KINDS:
            ranges[kind] = {}
            for level in bk.LEVELS:
                half = float(work["half"][kind][level][b])
                if not math.isfinite(half):
                    raise ValueError("Too few earlier days to say how far the next 15 minutes can go.")
                ranges[kind][str(int(100 * level))] = {
                    "low": price * math.exp(-half), "high": price * math.exp(half), "points": price * math.expm1(half)}
        inside = [x for x in minutes if 5 * k <= x[0] < 5 * (k + bk.BLOCK)]
        blocks.append({
            "from": us.clock(k), "to": us.clock(k + bk.BLOCK), "price": price, "ranges": ranges,
            "done": done >= k + bk.BLOCK,
            "seen": {"high": max(x[2] for x in inside), "low": min(x[3] for x in inside), "close": inside[-1][4]}
            if inside else None,
        })
    return {
        "symbol": symbol, "date": today.isoformat(), "as_at": us.clock(done), "price": float(minutes[-1][4]),
        "data_to": last.isoformat(), "stale": last < morning.previous_weekday(today),
        "fitted_to": g.dates[int(np.flatnonzero(known)[-1])].isoformat(),
        "counted_from": work["counted_from"].isoformat() if work["counted_from"] else None,
        "blocks": blocks, "record": work["record"], "opening": work["opening"], "final": done >= ds.BARS_A_DAY,
    }


_BARS: dict[tuple[date, str], tuple[float, object]] = {}


def read(today: date, symbol: str, recent) -> tuple[ds.Days, dict]:
    """The stored days of one index and India VIX, with any recent sessions the store lacks. `recent.nifty` carries
    the sessions of the index asked for."""
    if symbol == "NIFTY":
        days, vix, _ = morning._read(today, recent)
        return days, vix
    _, vix = morning._stored(today)
    held = _BARS.get((today, symbol))
    for key in [k for k in _BARS if k[0] != today]:
        del _BARS[key]
    if held and monotonic() - held[0] < morning.KEEP_SECONDS:
        bars = held[1]
    else:
        start = datetime.fromisoformat(ds.START)
        end = datetime.combine(today, datetime.min.time(), timezone.utc)
        bars = Lake.from_env().read_bars(SYMBOLS[symbol], symbol, "1m", start.isoformat(), end.isoformat(),
                                         hours=ds.HOURS)
        if not bars.num_rows:
            raise ValueError(f"No {symbol} bars are stored.")
        _BARS[today, symbol] = monotonic(), bars           # one series an index, so three charts do not reload
    days = ds.to_days(bars)
    if recent is None:
        return days, vix
    days, vix, _ = morning.joined(days, vix, bars, recent.nifty, recent.vix, today)
    return days, vix
