"""Volatility skew: what a put below the market costs against the call as far out above it.

One definition, used by the live note, the day table and any test of skew:

    skew = (25 delta put IV - 25 delta call IV) / at the money IV

Delta is the Black 76 forward delta. An IV between two strikes is read on a straight line, in delta for the
25 delta points and in strike for the money. Nothing is extrapolated: a wing that stops short of 25 delta gives
no figure.

For readings that must compare across days, the three IVs are first brought to 7 days to expiry, on a straight
line in total variance between the expiries either side.
"""
from __future__ import annotations

import math
from bisect import bisect_left
from datetime import date, datetime, time, timedelta

import numpy as np

from .options import IST, SECONDS_PER_YEAR, OptionsError, implied_forward, implied_vol, smile

DAYS = 7
STALE = 5                      # minutes: the oldest trade a reading may use
MIN_PAIRS = 2                  # strikes with both a call and a put, for a forward
OPEN = 9 * 60 + 15
TIMES = [9 * 60 + 20, 9 * 60 + 30, *range(9 * 60 + 45, 15 * 60 + 30 + 1, 15)]
LATE = 15 * 60 + 45            # index options trade to 15:45 from 7 December 2026


def at_days(smiles: list[tuple[float, dict]], days: float = DAYS) -> dict | None:
    """The three IVs at `days` to expiry from (T in years, smile) pairs. Between two expiries, a straight line in
    total variance. A single expiry further out than `days` stands as it is; nearer ones alone do not, because
    skew close to expiry is not comparable with skew a week out."""
    t = days / 365.0
    ordered = sorted(smiles, key=lambda pair: pair[0])
    near = [p for p in ordered if p[0] < t - 1e-9]
    far = [p for p in ordered if p[0] >= t - 1e-9]
    if not far:
        return None
    T2, b = far[0]
    if not near:
        used, out = [T2], {k: b[k] for k in ("atm", "put", "call")}
    else:
        T1, a = near[-1]
        share = (t - T1) / (T2 - T1)
        out = {k: math.sqrt(((1 - share) * a[k] ** 2 * T1 + share * b[k] ** 2 * T2) / t) for k in ("atm", "put", "call")}
        used = [T1, T2]
    return out | {"skew": (out["put"] - out["call"]) / out["atm"], "days": [x * 365.0 for x in used]}


def chain_smile(K: np.ndarray, call_px: np.ndarray, put_px: np.ndarray, T: float, r: float) -> dict | None:
    """Skew of one expiry from call and put prices at the same strikes (NaN where there is none)."""
    try:
        F, pairs = implied_forward(K, call_px, put_px, T, r)
    except OptionsError:
        return None
    if pairs < MIN_PAIRS or not (math.isfinite(F) and F > 0):
        return None
    is_call = K >= F
    return smile(F, K, implied_vol(np.where(is_call, call_px, put_px), F, K, T, r, is_call), T)


# ---------------------------------------------------------------- readings through one day
def _last(bars: list, minute: int, stale: int | None = STALE, field: int = 1) -> float:
    """The newest value of a bar that had closed by `minute`, no older than `stale` minutes. Bars are
    (start minute, close, open interest) in time order."""
    for i in range(bisect_left(bars, minute, key=lambda bar: bar[0]) - 1, -1, -1):
        bar = bars[i]
        if stale is not None and bar[0] < minute - stale:
            break
        if len(bar) > field and bar[field] is not None:
            return float(bar[field])
    return math.nan


def _clock(minute: int) -> str:
    return f"{minute // 60:02d}:{minute % 60:02d}"


def _number(v: float | None) -> float | None:
    return float(v) if v is not None and math.isfinite(v) else None


def readings(day: str, rate: float, spot: list, future: list, expiries: list[dict]) -> dict:
    """One day read at fixed clock times. `spot` and `future` are (start minute, close) bars; `expiries` hold
    {"expiry": "YYYY-MM-DD", "contracts": [{"strike", "right", "bars": [(minute, close, oi)]}]} nearest first.

    A reading at 9:20 uses the bars of 9:15 to 9:19. Open interest change is since the 9:20 reading, summed over
    the contracts of the nearest expiry given that have a figure at both times.
    """
    on = date.fromisoformat(day)
    spot, future = sorted(spot), sorted(future)
    chains = []
    for item in expiries:
        by: dict[float, dict] = {}
        for c in item["contracts"]:
            by.setdefault(float(c["strike"]), {})[c["right"]] = sorted(c["bars"], key=lambda b: b[0])
        if by:
            end = datetime.combine(date.fromisoformat(item["expiry"]), time(15, 30), IST)
            chains.append((end, np.array(sorted(by)), by))
    chains.sort(key=lambda c: c[0])

    late = any(b[0] >= 15 * 60 + 40 for _, _, by in chains for side in by.values() for bars in side.values() for b in bars)
    rows = []
    for m in TIMES + ([LATE] if late else []):
        now = datetime.combine(on, time(0), IST) + timedelta(minutes=m)
        smiles = []
        for end, K, by in chains:
            T = (end - now).total_seconds() / SECONDS_PER_YEAR
            if T <= 0:
                continue
            px = {right: np.array([_last(by[k].get(right, []), m) for k in K]) for right in "CP"}
            found = chain_smile(K, px["C"], px["P"], T, rate)
            if found:
                smiles.append((T, found))
        level = at_days(smiles) or {}
        s, f = _last(spot, m), _last(future, m)
        row = {"time": _clock(m), "spot": _number(s), "premium": _number(f - s),
               **{k: _number(level.get(k)) for k in ("atm", "put", "call", "skew")},
               "days": [round(d, 2) for d in level.get("days", [])]}
        for right, name in (("C", "call_oi"), ("P", "put_oi")):
            total, count = 0.0, 0
            if chains:
                for side in chains[0][2].values():
                    bars = side.get(right, [])
                    then, latest = _last(bars, TIMES[0], None, 2), _last(bars, m, None, 2)
                    if math.isfinite(then) and math.isfinite(latest):
                        total, count = total + latest - then, count + 1
            row[name], row[name + "_contracts"] = (total if count else None), count
        rows.append(row)
    return {"day": day, "rows": rows}
