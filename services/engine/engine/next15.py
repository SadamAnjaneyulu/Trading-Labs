"""The next 15 minutes, live: the chance Nifty ends higher, and how far it can move.

Both were tested on earlier days before being shown. The chance is next15_study.py's fit on price alone. The size
is desk15_study.py's Price fit. Futures flow, basis, open interest, Bank Nifty and VIX changes added nothing
beyond luck there, so they are not used. Range against directional failed, so it is not said.

As on the 09:15 card, everything fitted or counted uses only days before `frozen_before`. Later days and today
supply inputs alone.
"""
from __future__ import annotations

import hashlib
import math
from datetime import date, datetime, timezone

import numpy as np
from fastapi import HTTPException

from . import day_study as ds
from . import desk15_study as desk
from . import next15_study as nx
from . import update_study as us
from .api import app
from .lake import LakeError
from .morning import IntradayIn, _prepare, _stored, previous_weekday, today_slots

FIRST = "The first reading of the next 15 minutes comes at 09:30."


def today_bars(minutes: list[tuple[int, float, float, float, float]]) -> np.ndarray:
    """Today's finished 5 minute bars as rows of open, high, low and close, built as day_study.to_days does."""
    minutes = sorted(m for m in minutes if 0 <= m[0] < 375)
    if minutes and minutes[0][0] == 0 and minutes[-1][0] + 1 < 5 * nx.TIMES[0]:
        raise ValueError(FIRST)
    open_, closes = today_slots(minutes)                  # checks the start and the gaps
    if len(closes) < nx.TIMES[0]:
        raise ValueError(FIRST)
    slots: dict[int, list] = {}
    for m in minutes:
        slots.setdefault(m[0] // 5, []).append(m)
    rows, price = np.empty((4, len(closes))), open_
    for j in range(len(closes)):
        have = slots.get(j)
        if have:
            rows[:, j] = have[0][1], max(m[2] for m in have), min(m[3] for m in have), have[-1][4]
            price = have[-1][4]
        else:
            rows[:, j] = price
    return rows


def _with_today(d: ds.Days, today: date, rows: np.ndarray) -> ds.Days:
    """The stored days and today. Bars not yet printed sit flat at the last price; nothing reads them."""
    flat = np.full((4, ds.BARS_A_DAY), rows[3, -1])
    flat[:, :rows.shape[1]] = rows
    joined = (np.vstack([x, flat[i]]) for i, x in enumerate((d.o, d.h, d.l, d.c)))
    return ds.Days(d.dates + [today], *joined, np.r_[d.bars, ds.BARS_A_DAY], d.filled)


_FITS: dict[bytes, dict] = {}


def _key(t: dict, size: dict, k: int) -> bytes:
    """A digest of everything _fit reads, so corrected or backfilled history is fitted again."""
    seen = hashlib.blake2b()
    for x in (t["X"], t["y"]["up"], t["base"]["up"], size["X"], size["v"]):
        seen.update(repr(x[:k].shape).encode() + x[:k].tobytes())
    return seen.digest()


def _fit(t: dict, size: dict, k: int) -> dict:
    """What the first k days (those that may be fitted and counted) teach."""
    X, y, base = t["X"][:k], t["y"]["up"][:k], t["base"]["up"][:k]
    use = np.isfinite(X).all(axis=2) & np.isfinite(y)
    walked = nx.walk(X, y)                                 # what would have been said on each day at the time
    if not (np.isfinite(walked) & np.isfinite(base)).any():
        raise ValueError("Too few earlier days to say how often this has been right.")
    v, inputs = size["v"][:k], size["X"][:k]
    logs = np.log(v)
    fitted = np.isfinite(inputs).all(axis=2) & np.isfinite(logs)
    return {"up": nx.fit(X[use], y[use]), "record": nx.score(walked, y, base),
            "line": desk.fit_line(inputs[fitted], logs[fitted]), "raw": desk.walk_line(inputs, logs)}


def reading(d: ds.Days, vix_by_day: dict[date, float], today: date, minutes: list, frozen_before: date) -> dict:
    rows = today_bars(minutes)
    bars, open_, price = rows.shape[1], float(rows[0, 0]), float(rows[3, -1])
    p = _prepare(d, vix_by_day, today, open_, frozen_before)
    d, k = p["d"], p["k"]
    every = _with_today(d, today, rows)
    s = ds.shape(every)
    morning = {"model": p["var"], "vix": p["implied"],
               "gap": np.r_[np.nan, np.log(s["open"][1:] / s["close"][:-1])]}
    known = np.r_[p["frozen"], False]
    t = nx.table(every, vix_by_day, morning=morning, known_days=known)
    size = desk.size_inputs(every, morning, known_days=known)
    i = nx.TIMES.index(bars)
    mine, inputs = t["X"][-1, i], size["X"][-1, i]
    if not (np.isfinite(mine).all() and np.isfinite(inputs).all()):
        raise ValueError("Some inputs for today are missing from the stored data.")

    key = _key(t, size, k)
    if key not in _FITS:
        fit = _fit(t, size, k)
        _FITS.clear()
        _FITS[key] = fit
    fit = _FITS[key]

    chance = float(nx.chance(fit["up"], mine[None])[0])
    base = float(t["base"]["up"][-1, i])
    beta, spread = fit["line"]
    v, raw = size["v"][:k, i], fit["raw"][:, i]
    said = us.rescale(np.r_[raw, math.exp(inputs @ beta + spread / 2)], np.r_[v, np.nan])
    ahead = size["ahead"][:k, i]
    z = ahead / np.sqrt(said[:-1])
    scale = ds.past_scale(np.r_[z, np.nan])                # how large moves had been against what was said
    sd = scale * np.sqrt(said)
    past, today_sd = sd[:-1], float(sd[-1])
    counted = np.isfinite(past) & np.isfinite(ahead)
    if not (np.isfinite(today_sd) and counted.any() and np.isfinite(base)):
        raise ValueError("Too few earlier days to say how far the next 15 minutes can go.")
    of = int(counted.sum())
    record = fit["record"]
    return {
        "date": today.isoformat(), "as_at": us.clock(bars), "until": us.clock(bars + nx.AHEAD),
        "final": bars >= nx.TIMES[-1], "price": price,
        "data_to": p["last"].isoformat(), "stale": p["last"] < previous_weekday(today),
        "fitted_to": d.dates[k - 1].isoformat(), "counted_from": d.dates[int(np.flatnonzero(counted)[0])].isoformat(),
        "up": {"chance": chance, "usually": base, "days": record["days"],
               "high": record["highest_tenth"], "low": record["lowest_tenth"]},
        "sd": float(math.expm1(today_sd)), "sd_points": float(price * math.expm1(today_sd)),
        "against_usual": float(math.sqrt(said[-1] / size["usual"][-1, i])),
        "ranges": [{"sd": n, "low": float(price * math.exp(-n * today_sd)), "high": float(price * math.exp(n * today_sd)),
                    "inside": int((np.abs(ahead[counted]) <= n * past[counted]).sum()), "of": of} for n in ds.LEVELS],
    }


@app.post("/markets/next15")
def markets_next15(body: IntradayIn):
    try:
        opening = datetime.combine(body.today, datetime.min.time(), timezone.utc).timestamp() + ds.OPEN_UTC
        minutes = [(int((b.at / 1000 - opening) // 60), b.open, b.high, b.low, b.close) for b in body.bars]
        days, vix = _stored(body.today)
        return reading(days, vix, body.today, minutes, body.frozen_before)
    except (ValueError, OverflowError, LakeError) as err:
        raise HTTPException(422, str(err))
