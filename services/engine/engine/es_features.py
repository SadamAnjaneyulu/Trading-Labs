"""Causal features for the first ES opening-range break in the prior-day third."""

import numpy as np

from .us_execution import candidates
from .us_selective import armed, bars, pack, pos, trailing

ES_COLUMNS = (
    "side",
    "range_regime",
    "gap",
    "prior_location",
    "overnight_location",
    "overnight_range",
    "opening_range",
    "relative_volume",
    "open_momentum",
    "five_minute_momentum",
    "fifteen_minute_momentum",
    "vwap_distance",
    "breakout_distance",
    "session_range",
    "elapsed_time",
)
NQ_COLUMNS = (
    "open_momentum",
    "direction",
    "opening_break",
    "breakout_distance",
    "five_minute_momentum",
    "relative_momentum",
    "opening_range",
)


def _lagged(values, sessions, median=False):
    if len(values) <= sessions:
        return np.full(values.shape, np.nan)
    return trailing(values, sessions, median)


def _opening_range(full):
    _, high, low, _ = bars(full[:4], 15)
    return high[:, 0], low[:, 0]


def _scale(adr, opening_range):
    return np.maximum(np.where(np.isfinite(adr), adr, opening_range), 0.25)


def _finite(matrix):
    return np.nan_to_num(matrix, nan=0.0, posinf=0.0, neginf=0.0)


def features(es, nq, night_only=False):
    """Build one row per ES date from ES and NQ tuples returned by ``load``.

    A nonzero side identifies a signal. The entry is two minutes after the
    signal bar, and the exit index is inclusive. Prices and volume used for
    features stop at the signal bar. The no-signal rows have neutral features.
    """
    days, full, night_high, night_low, prior = es
    nq_days, nq_full, _, _, _ = nq
    open_, high, low, close, volume = full
    opening_high, opening_low = _opening_range(full)
    opening_width = opening_high - opening_low
    day_range = high.max(axis=1) - low.min(axis=1)
    adr = _lagged(day_range, 20)
    average_60 = _lagged(day_range, 60)
    regime = np.divide(
        _lagged(day_range, 5),
        average_60,
        out=np.full(len(days), np.nan),
        where=average_60 > 0,
    )

    open_price = open_[:, 0]
    prior_location = (open_price - prior[2]) / np.maximum(prior[1] - prior[2], 0.25)
    night_width = night_high - night_low
    night_location = (open_price - night_low) / night_width
    probe = close[:, 15:150]
    breaks = (probe > opening_high[:, None]).astype(int) - (
        probe < opening_low[:, None]
    )
    bias = pos(night_location if night_only else prior_location)
    side, offset = armed(breaks * (breaks == bias[:, None]))
    entry = offset + 17
    end = offset + 75
    valid = np.isfinite(regime)
    legacy = np.zeros(len(days), dtype=bool)
    if len(days) > 60:
        valid, rules = candidates(full, night_high, night_low, prior)
        legacy = valid & (
            rules["third_high" if night_only else "prior_high_active"][0] != 0
        )
    overnight = (side != 0) & (pos(night_location) == side)

    x = np.zeros((len(days), len(ES_COLUMNS)))
    rows = np.flatnonzero(side)
    signal_minute = entry[rows] - 2
    direction = side[rows]
    scale = _scale(adr[rows], opening_width[rows])
    price = close[rows, signal_minute]
    momentum = direction * (price - open_price[rows]) / scale
    breakout_level = np.where(direction > 0, opening_high[rows], opening_low[rows])

    traded_volume = volume.cumsum(axis=1)[rows, signal_minute]
    traded_value = (((high + low + close) / 3) * volume).cumsum(axis=1)[
        rows, signal_minute
    ]
    vwap = np.divide(
        traded_value, traded_volume, out=price.copy(), where=traded_volume > 0
    )
    block_volume = pack(volume, 15).sum(axis=2)
    usual_volume = _lagged(block_volume, 20, median=True)
    last_closed_block = (signal_minute + 1) // 15 - 1
    relative_volume = block_volume[rows, last_closed_block] / np.maximum(
        1.0, usual_volume[rows, last_closed_block]
    )
    session_range = (
        np.maximum.accumulate(high, axis=1)[rows, signal_minute]
        - np.minimum.accumulate(low, axis=1)[rows, signal_minute]
    )
    x[rows] = _finite(
        np.column_stack(
            (
                direction,
                regime[rows],
                direction * (open_price[rows] - prior[0, rows]) / scale,
                direction * (prior_location[rows] - 0.5),
                direction * (night_location[rows] - 0.5),
                night_width[rows] / scale,
                opening_width[rows] / scale,
                relative_volume,
                momentum,
                direction * (price - close[rows, signal_minute - 5]) / scale,
                direction * (price - close[rows, signal_minute - 15]) / scale,
                direction * (price - vwap) / scale,
                direction * (price - breakout_level) / scale,
                session_range / scale,
                signal_minute / 390,
            )
        )
    )

    matched = np.zeros(len(days), dtype=bool)
    _, es_rows, nq_rows = np.intersect1d(
        days, nq_days, assume_unique=True, return_indices=True
    )
    matched[es_rows] = True
    has_signal = side[es_rows] != 0
    cross_es, cross_nq = es_rows[has_signal], nq_rows[has_signal]
    xn = np.zeros((len(days), len(NQ_COLUMNS)))
    nq_ok = np.zeros(len(days), dtype=bool)
    nq_break = np.zeros(len(days), dtype=bool)
    if len(cross_es):
        nq_open, nq_high, nq_low, nq_close, _ = nq_full
        nq_opening_high, nq_opening_low = _opening_range(nq_full)
        nq_width = (nq_opening_high - nq_opening_low)[cross_nq]
        nq_adr = _lagged(nq_high.max(axis=1) - nq_low.min(axis=1), 20)[cross_nq]
        nq_scale = _scale(nq_adr, nq_width)
        cross_minute = entry[cross_es] - 2
        cross_direction = side[cross_es]
        nq_price = nq_close[cross_nq, cross_minute]
        nq_momentum = cross_direction * (nq_price - nq_open[cross_nq, 0]) / nq_scale
        nq_level = np.where(
            cross_direction > 0, nq_opening_high[cross_nq], nq_opening_low[cross_nq]
        )
        nq_distance = cross_direction * (nq_price - nq_level) / nq_scale
        nq_ok[cross_es] = nq_momentum > 0
        nq_break[cross_es] = nq_distance > 0
        xn[cross_es] = _finite(
            np.column_stack(
                (
                    nq_momentum,
                    np.sign(nq_momentum),
                    nq_break[cross_es],
                    nq_distance,
                    cross_direction
                    * (nq_price - nq_close[cross_nq, cross_minute - 5])
                    / nq_scale,
                    nq_momentum - momentum[np.searchsorted(rows, cross_es)],
                    nq_width / nq_scale,
                )
            )
        )

    return dict(
        days=days,
        valid=valid,
        side=side,
        entry=entry,
        end=end,
        legacy=legacy,
        overnight=overnight,
        nq_ok=nq_ok,
        nq_break=nq_break,
        x=x,
        xn=xn,
        adr=adr,
        matched=matched,
    )
