"""Bar by bar signals for live running: what to do at the open of the bar that has just started.

This file holds no trading rules of its own. It calls the backtest's `signals` on the closed bars plus a
placeholder for the rest of today's session, so a rule changed in the backtest changes live running too.
tests/test_live.py replays history one bar at a time and requires the backtest's exact trades.

Differences from the backtest that no live system can remove (show them to the user, do not hide them):

* Fills are the platform's. The backtest assumes `slippage_points`, fills a target only when price trades past
  it, and picks an order inside a bar when both stop and target are touched.
* band_fade: the backtest drops a bar that trades through both bands. Live has both orders resting and takes
  whichever fills first.
* band_fade: the backtest counts a target on the fill bar only when that bar closes beyond it. A live target
  order can fill earlier in the same bar.
* The session end exit has to be sent just before the close, not at the closing price itself.

The caller's job (the connector):
* pass closed bars only, with at least `warmup_bars` of history and today's session from its first bar;
* apply `close_long` / `close_short` first, then send `entries` only when flat;
* after a fill, rest `entry.bracket(p, fill_price)` at the platform. If price is already through the stop, exit
  at market;
* cancel unfilled resting orders when the bar ends, and place nothing more in a bar that closed a position;
* flatten at the close of the bar marked `last_bar`, and earlier if the funded firm's cut off comes first.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date

import numpy as np

from .backtest import (BacktestError, Bars, _allow, _band_levels, _band_order, _bands, _check, _levels, signals)

MINUTE = 60_000_000


class LiveError(BacktestError):
    pass


@dataclass(frozen=True)
class Entry:
    side: int                           # +1 buy, -1 sell
    limit: float | None = None          # None: market order now. Otherwise a resting limit for this bar only.
    template_stop: float = float("nan") # the opening range side, or the stop measured from the band
    band_mid: float | None = None       # set for band_fade orders

    def bracket(self, p: dict, fill: float) -> tuple[float | None, float | None]:
        """(stop, target) to rest once filled at `fill`."""
        if self.band_mid is None:
            stop, tgt = _levels(p, self.side, fill, self.template_stop)
        else:
            stop, tgt = _band_levels(p, self.side, fill, self.template_stop, self.band_mid)
        return (None if stop is None else float(stop)), (None if tgt is None else float(tgt))


@dataclass(frozen=True)
class Intent:
    close_long: bool                            # close a long at market now
    close_short: bool
    entries: tuple[Entry, ...]                  # send only when flat
    last_bar: bool                              # flatten at the close of this bar
    band: tuple[float, float] | None = None     # (upper, lower) for band_fade, to show on screen


def warmup_bars(template: str, p: dict) -> int:
    """Closed bars needed before today's session so that indicators match the backtest's."""
    if template == "ma_cross":
        return max(p["fast"], p["slow"]) + 1
    if template == "band_fade":
        return p["length"]
    if template == "rsi_reversion":
        return 30 * p["period"] + 1     # Wilder RSI remembers its start; after 30 periods the difference is ~1e-13
    if template == "gap":
        return 1                        # the previous session's close
    return 0


def decide(template: str, p: dict, history: Bars, *, next_ts: int, next_open: float, session_date: date,
           bars_after: int) -> Intent:
    """history: every closed bar. next_ts, next_open: the bar that has just opened (UTC microseconds and first
    price). session_date: its trading date. bars_after: how many more bars the session is scheduled to have."""
    _check(template, p)
    if not p["intraday"]:
        raise LiveError("Live running needs intraday = true: funded accounts must be flat by the close.")
    j = history.n
    if j and next_ts <= int(history.ts[-1]):
        raise LiveError("The new bar must start after the last closed bar.")
    if bars_after < 0:
        raise LiveError("The session is over.")

    today = bool(history.session_date) and history.session_date[-1] == session_date
    days = list(history.session_date) if today else [*history.session_date, session_date]
    extra = bars_after + 1
    blank = np.full(extra, np.nan)
    opens = blank.copy()
    opens[0] = next_open
    b = Bars(np.r_[history.ts, next_ts + MINUTE * np.arange(extra, dtype=np.int64)],
             np.r_[history.session, np.full(extra, len(days) - 1, dtype=np.int32)].astype(np.int32), days,
             np.r_[history.o, opens], np.r_[history.h, blank], np.r_[history.l, blank], np.r_[history.c, blank])
    last_bar = bars_after == 0

    if template == "band_fade":         # its orders rest before the bar trades, so they cannot come from signals()
        mid, upper, lower = _bands(b, p["length"], p["mult"], {})
        band = (float(upper[j]), float(lower[j]))
        entries = []
        for side, level in ((-1, band[0]), (1, band[1])):
            if last_bar or np.isnan(level) or not _allow(side, p["direction"]):
                continue
            placed, stop = _band_order(p, side, level, next_open)
            if placed:
                entries.append(Entry(side, float(level), float("nan") if stop is None else float(stop), float(mid[j])))
        return Intent(False, False, tuple(entries), last_bar, band)

    first, last = b.session_bounds()
    entry, exit_, stop_level = signals(template, p, b, first, last)
    side = int(entry[j])
    entries = (Entry(side, template_stop=float(stop_level[j])),) if side else ()
    return Intent(close_long=exit_[j] == -1, close_short=exit_[j] == 1, entries=entries, last_bar=last_bar)
