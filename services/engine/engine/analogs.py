"""What followed on past days that looked like the one being asked about.

At a 15 minute check of the session, find the earlier Nifty days whose opening gap (and move since) fell in the same
range at the same time of day, and count what price did next, beside what it did on every day at that time.

This counts what happened. It is not a tested edge: many different questions can be asked, and some answers will
differ from a usual day by luck alone.

Rules   - Days come from the 9:15 card's own read (morning._stored): complete NSE sessions in 5 minute bars.
        - The gap is measured from the previous session's last price. A day whose previous session is missing its
          end, or lies more than 6 calendar days back, is left out.
        - Days inside the held back window are neither matched nor counted.
        - Every move after a check is measured from the price at the check.
"""
from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Literal

import numpy as np
import pyarrow as pa
from fastapi import HTTPException
from pydantic import Field

from . import day_study as ds
from .api import Strict, app
from .funded import wilson
from .lake import LakeError

MARKS = 25                  # 09:15, 09:30 ... 15:15 can be asked; 15:30 is the close
SLOTS = 3                   # 5 minute bars in one mark
USUAL_DAYS = 20
FEW = 30                    # fewer matched days than this and no comparison is made
MAX_BREAK_DAYS = 6
LAST_BAR = 15 * 3600 + 25 * 60 - (5 * 3600 + 30 * 60)      # a session ends properly at 15:25 IST or later (UTC seconds)
# Half widths of the range around today's value, in each unit. The page shows the range used and lets it be changed.
WIDTH = {"pct": {"gap": 0.05, "since_open": 0.15, "from_prev": 0.15, "last15": 0.05},
         "usual": {"gap": 0.06, "since_open": 0.17, "from_prev": 0.17, "last15": 0.06}}

Unit = Literal["pct", "points", "usual"]
Match = Literal["since_open", "last15", "from_prev"]


def clock(mark: int) -> str:
    m = 9 * 60 + 15 + 15 * mark
    return f"{m // 60:02d}:{m % 60:02d}"


def previous_closes(bars: pa.Table) -> dict[date, float]:
    """Each session's previous close, only where the session before it is stored to its end and is recent."""
    days = bars["session_date"].to_pylist()
    second = np.asarray(bars["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
    close = np.asarray(bars["close"].to_numpy(zero_copy_only=False), dtype=float)
    ends = [i for i in range(len(days)) if i + 1 == len(days) or days[i + 1] != days[i]]
    out = {}
    for a, b in zip(ends[:-1], ends[1:]):
        day = days[b]
        if second[a] % 86400 >= LAST_BAR and (day - days[a]).days <= MAX_BREAK_DAYS and close[a] > 0:
            out[day] = float(close[a])
    return out


class Table:
    """Every usable past day: its prices at each mark, its highs and lows, its previous close and usual range."""

    def __init__(self, d: ds.Days, prev: dict[date, float], held_from: date, held_to: date):
        n = d.n
        last = d.bars - 1
        close = d.c[np.arange(n), last]
        price = np.empty((n, MARKS + 1))
        price[:, 0] = d.o[:, 0]
        for k in range(1, MARKS + 1):
            price[:, k] = d.c[np.arange(n), np.minimum(SLOTS * k - 1, last)]
        price[:, MARKS] = close
        share = (np.nanmax(d.h, axis=1) - np.nanmin(d.l, axis=1)) / close * 100 if n else np.zeros(0)
        usual = np.array([np.median(share[i - USUAL_DAYS:i]) if i >= USUAL_DAYS else np.nan for i in range(n)])
        self.usual_now = float(np.median(share[-USUAL_DAYS:])) if n >= USUAL_DAYS else float("nan")
        self.last_close = float(close[-1]) if n else float("nan")
        keep = np.array([x in prev and not held_from <= x <= held_to for x in d.dates], dtype=bool)
        keep &= np.isfinite(usual)
        self.dates = [x for x, ok in zip(d.dates, keep) if ok]
        self.prev = np.array([prev[x] for x in self.dates])
        self.price, self.usual, self.close = price[keep], usual[keep], close[keep]
        self.high, self.low = d.h[keep], d.l[keep]

    @property
    def n(self) -> int:
        return len(self.dates)

    def values(self, mark: int, unit: str, match: str) -> tuple[np.ndarray, np.ndarray | None]:
        """(gap, move) of every day in the unit asked for. The move is None where the match does not use one."""
        def scaled(points: np.ndarray, base: np.ndarray) -> np.ndarray:
            if unit == "points":
                return points
            pct = points / base * 100
            return pct / self.usual if unit == "usual" else pct

        opened = self.price[:, 0]
        gap = scaled(opened - self.prev, self.prev)
        if mark == 0:
            return gap, None
        now = self.price[:, mark]
        if match == "since_open":
            return gap, scaled(now - opened, opened)
        if match == "from_prev":
            return gap, scaled(now - self.prev, self.prev)
        return gap, scaled(now - self.price[:, mark - 1], self.price[:, mark - 1])


def _spread(x: np.ndarray) -> dict:
    if not len(x):
        return {"median": None, "p10": None, "p25": None, "p75": None, "p90": None}
    q = np.quantile(x, [0.1, 0.25, 0.5, 0.75, 0.9])
    return dict(zip(("p10", "p25", "median", "p75", "p90"), (float(v) for v in q)))


def _share(x: np.ndarray) -> float | None:
    return float((x > 0).mean()) if len(x) else None


def _horizon(key: str, label: str, t: Table, mark: int, end: int, hit: np.ndarray) -> dict:
    now = t.price[:, mark]
    move = (t.price[:, end] / now - 1) * 100
    mine, every = move[hit], move
    n, up = int(hit.sum()), int((mine > 0).sum())
    base = _share(every)
    low, high = wilson(up / n, n) if n else (0.0, 1.0)
    verdict = "too_few" if n < FEW else "usual" if low <= base <= high else "more_up" if up / n > base else "more_down"
    middle = t.dates[t.n // 2] if t.n else None
    halves = []
    for part in (np.array([x < middle for x in t.dates], dtype=bool), np.array([x >= middle for x in t.dates], dtype=bool)):
        rows = np.flatnonzero(part)
        if not len(rows):
            continue
        chosen = move[hit & part]
        halves.append({"first": t.dates[rows[0]].isoformat(), "last": t.dates[rows[-1]].isoformat(),
                       "n": int(len(chosen)), "up": int((chosen > 0).sum()), "base_up": _share(move[part])})
    return {"key": key, "label": label, "until": clock(end), "n": n, "up": up, "down": int((mine < 0).sum()),
            "interval": [float(low), float(high)] if n else None, "base_up": base, "base_n": t.n, "verdict": verdict,
            **_spread(mine), "base": _spread(every), "halves": halves}


def study(t: Table, mark: int, unit: str, match: str, gap: float, move: float, prev_close: float | None,
          gap_band: tuple[float, float] | None = None, move_band: tuple[float, float] | None = None) -> dict:
    """`gap` and `move` are today's, in points. `move` is since the open, since yesterday's close or over the last
    15 minutes, as `match` says. A band, if given, replaces the range around today's value and is in `unit`."""
    if not 0 <= mark < MARKS:
        raise ValueError("Checks run every 15 minutes from 09:15 to 15:15.")
    if not t.n:
        raise ValueError("No past days are left to compare with.")
    prev = prev_close or t.last_close
    opened = prev + gap
    price = prev + move if match == "from_prev" and mark else opened + (move if mark else 0.0)
    if opened <= 0 or price <= 0:
        raise ValueError("That move takes the price to zero or below.")

    def today(points: float, base: float) -> float:
        if unit == "points":
            return points
        pct = points / base * 100
        return pct / t.usual_now if unit == "usual" else pct

    def around(value: float, part: str) -> tuple[float, float]:
        if unit == "points":                  # the percent width, at today's level of the index
            half = round(prev * WIDTH["pct"][part] / 100)
        else:
            half = WIDTH[unit][part]
        return value - half, value + half

    gap_now = today(gap, prev)
    move_now = today(move, prev if match == "from_prev" else opened) if mark else None
    gaps, moves = t.values(mark, unit, match)
    uses_gap = match != "last15" or mark == 0
    used_gap = tuple(sorted(gap_band or around(gap_now, "gap"))) if uses_gap else None
    used_move = tuple(sorted(move_band or around(move_now, match))) if mark else None
    hit = np.ones(t.n, dtype=bool)
    # A whisker of room, so a day exactly on the edge of a range is not lost to rounding.
    for values, band in ((gaps, used_gap), (moves, used_move)):
        if band:
            hit &= (values >= band[0] - 1e-9) & (values <= band[1] + 1e-9)

    horizons = [_horizon("next15", "Next 15 minutes", t, mark, mark + 1, hit)]
    if mark + 4 < MARKS:
        horizons.append(_horizon("hour", "Next hour", t, mark, mark + 4, hit))
    horizons.append(_horizon("close", "To the close", t, mark, MARKS, hit))

    now = t.price[:, mark]
    # The price at the check is included, so a short day with no bar left still has a high and a low.
    high = np.nanmax(np.column_stack((now, t.high[:, SLOTS * mark:])), axis=1)
    low = np.nanmin(np.column_stack((now, t.low[:, SLOTS * mark:])), axis=1)
    rise, fall = (high / now - 1) * 100, (low / now - 1) * 100
    touched = (low <= t.prev) & (high >= t.prev)

    ahead = (t.price[:, mark:] / now[:, None] - 1) * 100
    some = hit.any()
    q = np.quantile(ahead[hit], [0.25, 0.5, 0.75], axis=0) if some else np.zeros((3, ahead.shape[1]))
    path = {"times": [clock(k) for k in range(mark, MARKS + 1)],
            "p25": q[0].tolist() if some else [], "median": q[1].tolist() if some else [], "p75": q[2].tolist() if some else [],
            "base": np.median(ahead, axis=0).tolist()}

    gap_pct = (t.price[:, 0] / t.prev - 1) * 100
    since = (now / t.price[:, 0] - 1) * 100
    rest = (t.close / now - 1) * 100
    recent = [{"date": t.dates[i].isoformat(), "gap": float(gap_pct[i]), "since_open": float(since[i]), "rest": float(rest[i])}
              for i in np.flatnonzero(hit)[::-1][:10]]

    return {
        "mark": mark, "time": clock(mark), "unit": unit, "match": match,
        "prev_close": prev, "price": price, "usual_range_pct": t.usual_now,
        "today": {"gap": gap_now, "move": move_now},
        "used": {"gap": list(used_gap) if used_gap else None, "move": list(used_move) if used_move else None},
        "history": {"first": t.dates[0].isoformat(), "last": t.dates[-1].isoformat(), "days": t.n},
        "n": int(hit.sum()), "few": FEW,
        "horizons": horizons,
        "reach": {"up": _spread(rise[hit])["median"], "down": _spread(fall[hit])["median"],
                  "base_up": float(np.median(rise)), "base_down": float(np.median(fall))},
        "yesterday": {"n": int(hit.sum()), "touched": int(touched[hit].sum()), "base": float(touched.mean())},
        "path": path,
        "recent": recent,
    }


BOTH = ("pct", "points")


def answer(t: Table, mark: int, unit: str, match: str, gap: float, move: float, prev_close: float | None,
           gap_band: tuple[float, float] | None = None, move_band: tuple[float, float] | None = None) -> dict:
    """The study in the unit asked for, with the same case matched by percent and by points side by side. Ranges
    typed over belong to the unit asked for; the other unit keeps its usual ones."""
    main = study(t, mark, unit, match, gap, move, prev_close, gap_band, move_band)
    both = []
    for u in BOTH:
        r = main if u == unit else study(t, mark, u, match, gap, move, prev_close)
        both.append({"unit": u, "used": r["used"], "n": r["n"], "horizons": [
            {k: h[k] for k in ("key", "n", "up", "base_up", "verdict")} for h in r["horizons"]]})
    return main | {"both": both}


# ------------------------------------------------------------------ the endpoint
Band = tuple[float, float]


class SimilarIn(Strict):
    today: date
    held_from: date
    held_to: date
    mark: int = Field(ge=0, lt=MARKS)
    unit: Unit = "pct"
    match: Match = "since_open"
    gap: float = Field(ge=-100_000, le=100_000)
    move: float = Field(default=0.0, ge=-100_000, le=100_000)
    prev_close: float | None = Field(default=None, gt=0, le=1_000_000)
    gap_band: Band | None = None
    move_band: Band | None = None


@app.post("/markets/similar")
def markets_similar(body: SimilarIn):
    from . import morning                     # its cached read of Nifty's stored days is shared
    try:
        days, _ = morning._stored(body.today)
        bars = morning._BARS.get(body.today)  # one look: another request may replace it at any time
        if bars is None:
            end = datetime.combine(body.today, datetime.min.time(), timezone.utc)
            bars = morning.Lake.from_env().read_bars("nse", "NIFTY", "1m", datetime.fromisoformat(ds.START).isoformat(),
                                                     end.isoformat(), hours=ds.HOURS)
        table = Table(days, previous_closes(bars), body.held_from, body.held_to)
        return answer(table, body.mark, body.unit, body.match, body.gap, body.move, body.prev_close,
                      body.gap_band, body.move_band) | {"stored_to": days.dates[-1].isoformat()}
    except (ValueError, OverflowError, LakeError) as err:
        raise HTTPException(422, str(err))
