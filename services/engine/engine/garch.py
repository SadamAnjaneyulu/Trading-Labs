"""One instrument's daily volatility as GARCH(1,1) sees it: the forecast for the next session, the path it has
taken, how big the moves inside each session were, and how the forecast did on days it had not seen.
It forecasts the size of a move, never its direction."""
from __future__ import annotations

import math
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np
from fastapi import HTTPException
from pydantic import Field

from .api import Strict, app
from .lake import ON_DEMAND
from .nextday import har_forecast
from .options import MIN_GARCH_RETURNS, fit_garch, garch_variances
from .outlook import HOURS, Sessions, _known, load
from .recent import MOST, Bars

BAND = 2.0            # the band drawn, in standard deviations
LOSS = 1.645          # a loss this many standard deviations deep is a 1 in 20 day on a bell curve
REFIT = 20            # sessions between two fits in the past check
SLOTS = {375: 25, 390: 30}      # session minutes to slot minutes, so every slot has the same length


def variances(x: np.ndarray, fit: dict, first: float) -> np.ndarray:
    """The variance given to each day before it was seen, and one extra for the next day."""
    h = [first]
    for v in (x * x).tolist():
        h.append(fit["omega"] + fit["alpha"] * v + fit["beta"] * h[-1])
    return np.array(h)


def past_check(r: np.ndarray, days_per_year: int) -> dict | None:
    """Refits every 20 sessions on earlier days only, then counts how the next ones landed against GARCH and
    against one constant volatility measured on the same earlier days."""
    n = len(r)
    if n - MIN_GARCH_RETURNS < REFIT:
        return None
    out = Counter()
    start = None
    for t in range(MIN_GARCH_RETURNS, n, REFIT):
        past, ahead = r[:t], r[t:t + REFIT]
        fit = fit_garch(np.exp(np.r_[0, np.cumsum(past)]), days_per_year, start)
        start = (fit["omega"] * 1e4, fit["alpha"], fit["beta"])
        mu, flat = past.mean(), past.std()
        x = ahead - mu
        sigma = np.sqrt(variances(x, fit, fit["next_var"])[:-1])
        out["garch_outside"] += int((np.abs(x) > BAND * sigma).sum())
        out["flat_outside"] += int((np.abs(x) > BAND * flat).sum())
        out["garch_loss"] += int((x < -LOSS * sigma).sum())
        out["flat_loss"] += int((x < -LOSS * flat).sum())
    return {"days": n - MIN_GARCH_RETURNS, **{k: out[k] for k in ("garch_outside", "flat_outside", "garch_loss", "flat_loss")}}


def slot_moves(s: Sessions, step: int, zone: ZoneInfo | timezone) -> dict:
    """The move in each equal part of each session, in percent. A part with no bars is left empty.
    The gap from the last close to the open is not in any part."""
    offsets = []
    for d, rows in zip(s.dates, s.rows):
        y, m, dd = map(int, d.split("-"))
        midnight = datetime(y, m, dd, tzinfo=zone).timestamp()
        offsets.append((s.ts[rows] / 1e6 - midnight) / 60)
    opening = Counter(float(o[0]) for o in offsets).most_common(1)[0][0]
    length = Counter(float(o[-1]) for o in offsets).most_common(1)[0][0] + step - opening
    size = SLOTS.get(int(length), 60)
    count = max(1, math.ceil(length / size))
    moves = []
    for o, rows in zip(offsets, s.rows):
        at = np.floor((o - opening) / size).astype(int)
        line: list[float | None] = [None] * count
        last = float(s.o5[rows[0]])
        for k in range(count):
            here = rows[at == k]
            if len(here):
                close = float(s.c5[here[-1]])
                line[k] = round(100 * math.log(close / last), 4)
                last = close
        moves.append(line)
    clock = lambda m: f"{int(m) // 60 % 24:02d}:{int(m) % 60:02d}"
    return {"minutes": size, "moves": moves,
            "from": [clock(opening + k * size) for k in range(count)],
            "to": [clock(min(opening + (k + 1) * size, opening + length)) for k in range(count)]}


SCALE_DAYS = 250      # days used to turn HAR's measured variance into a close to close one


def har_next(s: Sessions, r: np.ndarray) -> float | None:
    """The next session's usual move, in percent, from HAR (nextday.har_forecast) on each day's measured variance:
    5 minute moves from the open plus the overnight gap. Scaled to a close to close move by the ratio of squared
    daily moves to measured variance over the last 250 days. None until HAR has enough days."""
    rv = []
    for k, rows in enumerate(s.rows):
        prices = np.log(np.r_[float(s.o5[rows[0]]), s.c5[rows].astype(float)])
        gap = math.log(float(s.o5[rows[0]]) / float(s.C[k - 1])) if k else 0.0
        rv.append(float(np.sum(np.diff(prices) ** 2)) + gap * gap)
    rv = np.maximum(np.array(rv), 1e-12)
    h = har_forecast(rv)[-1]
    if not np.isfinite(h):
        return None
    days = min(SCALE_DAYS, len(r))
    scale = float(np.sum(r[-days:] ** 2) / np.sum(rv[-days:]))
    return 100 * math.sqrt(h * scale)


def garch_view(s: Sessions, step: int, crypto: bool, zone: ZoneInfo | timezone, ahead: int = 60) -> dict:
    r = np.diff(np.log(s.C))
    if len(r) < MIN_GARCH_RETURNS:
        raise ValueError(f"GARCH needs at least {MIN_GARCH_RETURNS + 1} complete past days and found {s.n}.")
    year = 365 if crypto else 252
    fit = fit_garch(s.C, year)
    x = r - fit["mu"]
    h = variances(x, fit, float(x.var()))
    slots = slot_moves(s, step, zone)
    slots["moves"] = slots["moves"][1:]          # the first session has no daily return
    inside = np.array([[np.nan if v is None else v for v in row] for row in slots["moves"]], dtype=float)
    # What one part of the day usually carries of the whole day's variance, so the daily forecast can be
    # drawn at the size of one part. The rest is the overnight gap and moves that undo each other.
    share = math.sqrt(float(np.nanmean(inside ** 2)) / float(np.mean((100 * x) ** 2)))
    p = fit["persistence"]
    pct = lambda v: [round(float(k), 4) for k in v]
    return {
        "first": s.dates[1], "last": s.dates[-1], "close": float(s.C[-1]), "year": year,
        "dates": s.dates[1:], "returns": pct(100 * r), "sigma": pct(100 * np.sqrt(h[:-1])),
        "mean": 100 * fit["mu"], "flat": 100 * float(x.std()), "next": 100 * math.sqrt(h[-1]),
        "slots": slots, "slot_share": share,
        "fit": {"omega": fit["omega"] * 1e4, "alpha": fit["alpha"], "beta": fit["beta"], "persistence": p,
                "long_run": 100 * math.sqrt(fit["omega"] / (1 - p)), "half_life": math.log(0.5) / math.log(p) if p > 0 else 0.0},
        "ahead": pct(100 * np.sqrt(garch_variances(fit, ahead))),
        "band": BAND, "loss": LOSS, "checked": past_check(r, year), "har": har_next(s, r),
    }


class GarchIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64, pattern=r"^[A-Z0-9._-]+$")
    before: date
    ahead: int = Field(60, ge=5, le=120)
    recent: Bars | None = Field(None, max_length=MOST)      # finished sessions the store may lack, see recent.py


@app.post("/markets/garch")
def markets_garch(body: GarchIn):
    try:
        _known(body.market)
        s, step = load(body.market, body.symbol, body.before, body.recent)
        crypto = body.market in ON_DEMAND
        zone = timezone.utc if crypto else timezone(timedelta(minutes=330)) if body.market in HOURS else ZoneInfo("America/New_York")
        return garch_view(s, step, crypto, zone, body.ahead)
    except (ValueError, OverflowError) as err:
        raise HTTPException(422, str(err))
