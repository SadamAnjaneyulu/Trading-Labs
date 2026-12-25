"""The next 15 minutes as fixed blocks: how far price can move, at a chosen chance.

The day is cut into 15 minute blocks from the open. A block's ranges are worked out from what had printed when it
started, are centred on the price then, and never move.

Size      "line": next15_markets.py's line on recent sizes, the usual day, India VIX or volume, and the time.
          "sv": a stochastic volatility filter, the textbook alternative: log variance of each 5 minute bar is its
          usual shape plus an AR(1) state, followed by a Kalman filter. "usual": the usual size at that time.
          The first block has no bars yet, so "line" and "sv" share a line on its usual size, the usual day, VIX and
          the gap there.
Range     No bell curve is assumed. How large past moves were against what was said (the last WINDOW known days of
          that block) gives the multiple that held 70, 80 and 90% of them. Two kinds: "ends", where price is when the
          block ends, and "stays", where it goes at any time inside the block.

`known` marks the days that may be fitted and counted. Other days are inputs only.
"""
from __future__ import annotations

import numpy as np

from . import day_study as ds
from . import next15_markets as m

BLOCK = m.AHEAD                             # 5 minute bars
LEVELS = (0.70, 0.80, 0.90)
KINDS = ("ends", "stays")
WINDOW = 250
SMALL = 1e-9                                # added to a bar's variance before its log, so a flat bar stays finite


def starts(spec: m.Spec) -> list[int]:
    return list(range(0, spec.slots - BLOCK + 1, BLOCK))


def inputs(spec: m.Spec, g: m.Grid, vix_by_day: dict | None = None) -> dict:
    """Days x blocks: the price at each block's start, what then happened, and what was known."""
    t = m.table(spec, g, None, vix_by_day)
    blocks, full = starts(spec), g.full
    price = m.prices(g)
    park = np.log(g.h / g.l) ** 2 / (4 * np.log(2))
    shape = (g.n, len(blocks))
    v, ahead, up, down, usual = (np.full(shape, np.nan) for _ in range(5))
    for b, k in enumerate(blocks):
        now, end = price[:, k], price[:, k + BLOCK]
        v[:, b] = np.where(full, np.maximum(park[:, k:k + BLOCK].sum(axis=1), m.TINY), np.nan)
        ahead[:, b] = np.where(full, np.log(end / now), np.nan)
        up[:, b] = np.where(full, np.log(np.maximum(g.h[:, k:k + BLOCK].max(axis=1), now) / now), np.nan)
        down[:, b] = np.where(full, np.log(now / np.minimum(g.l[:, k:k + BLOCK].min(axis=1), now)), np.nan)
        known = np.isfinite(v[:, b])
        usual[:, b] = np.maximum(ds.past_share_of_mean(np.where(known, v[:, b], 0), known), m.TINY)

    # The first block: what is known at the open.
    ks = list(m.times(spec))
    day_var = t["Z"][:, 0, 6]                                        # log of the usual day
    extra = [t["Z"][:, 0, 9]] if spec.vix else []
    gap = np.abs(np.log(g.o[:, 0] / g.prev_close)) / np.sqrt(np.exp(day_var))
    first = np.column_stack([np.ones(g.n), np.log(usual[:, 0]), day_var, np.nan_to_num(gap), *extra])
    first[~full] = np.nan
    return {"Z": t["Z"], "first": first, "v": v, "ahead": ahead, "up": up, "down": down, "usual": usual,
            "price": price[:, blocks], "park": park, "day_var": day_var, "recent": t["recent"],
            "column": [ks.index(k) if k else None for k in blocks], "blocks": blocks}


# ------------------------------------------------------------------ what was said
def _first(x: dict, v: np.ndarray) -> np.ndarray:
    return m.per_time(m.walk_log_line(x["first"][:, None, :], v[:, :1]), v[:, :1])[:, 0]


def line_said(x: dict, known: np.ndarray, all_v: np.ndarray) -> np.ndarray:
    """Days x blocks. all_v: the size at every time of m.table, for the one fit over all of them."""
    fit_v = np.where(known[:, None], all_v, np.nan)
    every = m.per_time(m.walk_log_line(x["Z"], fit_v), fit_v)
    out = np.column_stack([every[:, i] if i is not None else np.full(len(every), np.nan) for i in x["column"]])
    out[:, 0] = _first(x, np.where(known[:, None], x["v"], np.nan))
    return out


def sv_said(x: dict, known: np.ndarray) -> np.ndarray:
    """The filter's variance for each block, then scaled like the line. Its three numbers come from known days before,
    by their autocovariances, and are redone every ds.REFIT days."""
    park, day_var = x["park"], x["day_var"]
    n, S = park.shape
    y = np.log(park + SMALL) - day_var[:, None]                      # against the usual day
    have = np.isfinite(y)
    shape = np.column_stack([ds.past_share_of_mean(np.where(have[:, j], y[:, j], 0), have[:, j]) for j in range(S)])
    dev = y - shape                                                  # against the usual shape of a day
    good = known & np.isfinite(dev).all(axis=1)
    d = np.where(good[:, None], np.nan_to_num(dev), 0)
    moments = np.stack([(d[:, lag:] * d[:, :S - lag]).sum(axis=1) for lag in (0, 1, 2)], axis=1)
    counts = good[:, None] * np.array([S, S - 1, S - 2])
    sums = np.vstack([np.zeros(3), np.cumsum(moments, axis=0)[:-1]])
    seen = np.vstack([np.zeros(3), np.cumsum(counts, axis=0)[:-1]])
    days_before = np.r_[0, np.cumsum(good)][:-1]

    phi, var_h, r = (np.full(n, np.nan) for _ in range(3))
    last = None
    for t in range(n):
        if days_before[t] >= ds.FIT_VARIANCE and (last is None or t % ds.REFIT == 0):
            g0, g1, g2 = sums[t] / seen[t]
            p = float(np.clip(g2 / g1 if g1 > 0 else 0.9, 0.5, 0.999))
            h = float(np.clip(g1 / p, 1e-6, 0.95 * g0))
            last = p, h, g0 - h
        if last:
            phi[t], var_h[t], r[t] = last

    q = var_h * (1 - phi ** 2)
    state, spread = np.zeros(n), var_h.copy()
    out = np.full((n, len(x["blocks"])), np.nan)
    for j in range(S):
        if j % BLOCK == 0 and j:
            b = j // BLOCK
            total = 0.0
            for i in range(BLOCK):
                keep = phi ** (2 * i)
                variance = keep * spread + var_h * (1 - keep)
                total = total + np.exp(shape[:, j + i] + day_var + phi ** i * state + variance / 2)
            out[:, b] = total
        gain = spread / (spread + r)
        seen_now = np.nan_to_num(dev[:, j])
        state = phi * (state + gain * (seen_now - state))
        spread = phi ** 2 * (1 - gain) * spread + q
    fit_v = np.where(known[:, None], x["v"], np.nan)
    out = m.per_time(out, fit_v)
    out[:, 0] = _first(x, fit_v)
    return out


def usual_said(x: dict) -> np.ndarray:
    return x["usual"]


# ------------------------------------------------------------------ ranges and how often they held
def moved(x: dict) -> dict:
    return {"ends": np.abs(x["ahead"]), "stays": np.maximum(x["up"], x["down"])}


def ranges(x: dict, said: np.ndarray, known: np.ndarray) -> dict:
    """{kind: {level: days x blocks of half widths, in log price}} from known days before each day."""
    root = np.sqrt(said)
    out = {}
    for kind, size in moved(x).items():
        z = np.where(known[:, None], size / root, np.nan)
        multiple = np.full((len(LEVELS),) + said.shape, np.nan)
        days = np.flatnonzero(known)
        for t in range(len(said)):
            before = days[:np.searchsorted(days, t)][-WINDOW:]
            if len(before) < ds.LEAST:
                continue
            past = z[before]
            enough = np.isfinite(past).sum(axis=0) >= ds.LEAST
            if enough.any():
                multiple[:, t, enough] = np.nanquantile(past[:, enough], LEVELS, axis=0)
        out[kind] = {level: multiple[i] * root for i, level in enumerate(LEVELS)}
    return out


def score(x: dict, half: np.ndarray, use: np.ndarray) -> dict:
    """How often price ended inside and stayed inside those half widths, and the typical half width in points."""
    size = moved(x)
    at = use & np.isfinite(half) & np.isfinite(size["ends"])
    if not at.any():
        return {"blocks": 0}
    return {"blocks": int(at.sum()), "ended_inside": float((size["ends"][at] <= half[at]).mean()),
            "stayed_inside": float((size["stays"][at] <= half[at]).mean()),
            "points": float(np.median((np.exp(half[at]) - 1) * x["price"][at]))}
