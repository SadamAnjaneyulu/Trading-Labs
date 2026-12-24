"""Trading sessions and bar building, matching how the data the backtest used was built.

One minute bars come from the platform. Bars outside the session hours are dropped, and bigger bars are
bucketed from the session's first bar, the same way `engine.lake.resample_bars` does it.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

MINUTE = 60_000_000
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def to_us(t: datetime) -> int:
    return (t - EPOCH) // timedelta(microseconds=1)


def clock(text: str) -> time:
    h, m = text.split(":")
    return time(int(h), int(m))


@dataclass(frozen=True)
class Session:
    """open and close are local times in tz; close is not included. open later than close means the session
    starts the previous evening (CME Globex) and takes the date it closes on."""
    tz: str
    open: time
    close: time

    def date_of(self, ts: int) -> date | None:
        """Trading date of a bar that opens at ts, or None when it is outside the session."""
        local = (EPOCH + timedelta(microseconds=ts)).astimezone(ZoneInfo(self.tz))
        t, d = local.time(), local.date()
        if self.open < self.close:
            return d if self.open <= t < self.close else None
        if t >= self.open:
            return d + timedelta(days=1)
        return d if t < self.close else None

    def open_us(self, day: date) -> int:
        start = day if self.open < self.close else day - timedelta(days=1)
        return to_us(datetime.combine(start, self.open, ZoneInfo(self.tz)))

    def at_us(self, day: date, local: time) -> int:
        """A local time of day inside the session dated `day`."""
        d = day - timedelta(days=1) if self.open >= self.close and local >= self.open else day
        return to_us(datetime.combine(d, local, ZoneInfo(self.tz)))

    def close_us(self, day: date) -> int:
        return to_us(datetime.combine(day, self.close, ZoneInfo(self.tz)))


@dataclass
class Bar:
    ts: int
    day: date
    o: float
    h: float
    l: float
    c: float


@dataclass(frozen=True)
class NewBar:
    ts: int             # first one minute bar of the new bar
    open: float
    day: date
    bars_after: int     # bars the session still has scheduled after this one
    end_us: int         # when this bar ends


class BarBuilder:
    """Feed closed one minute bars with `add`, then `opened` when the next minute starts."""

    def __init__(self, session: Session, minutes: int):
        self.session, self.minutes = session, minutes
        self.bars: list[Bar] = []               # closed bars of the strategy's size
        self._forming: Bar | None = None
        self._anchor: dict[date, int] = {}      # first minute of each session
        self._bucket = -1
        self._last_minute = -1

    def _bucket_of(self, day: date, ts: int) -> int:
        return (ts - self._anchor[day]) // (self.minutes * MINUTE)

    def add(self, ts: int, o: float, h: float, l: float, c: float) -> None:
        day = self.session.date_of(ts)
        if day is None or ts <= self._last_minute:      # outside hours, or already seen (history resent)
            return
        self._last_minute = ts
        self._anchor.setdefault(day, ts)
        k, f = self._bucket_of(day, ts), self._forming
        if f is not None and (f.day != day or k != self._bucket):
            self.bars.append(f)
            f = None
        if f is None:
            self._forming, self._bucket = Bar(ts, day, o, h, l, c), k
        else:
            f.h, f.l, f.c = max(f.h, h), min(f.l, l), c

    def opened(self, ts: int, price: float) -> NewBar | None:
        """A minute has just started at ts. Returns the new strategy bar if this minute begins one."""
        day = self.session.date_of(ts)
        if day is None or ts <= self._last_minute:
            return None
        self._anchor.setdefault(day, ts)
        k = self._bucket_of(day, ts)
        if self._forming is not None:
            if self._forming.day == day and self._bucket == k:
                return None
            self.bars.append(self._forming)
            self._forming = None
        size = self.minutes * MINUTE
        close = self.session.close_us(day)
        total = -(-(close - self._anchor[day]) // size)
        end = min(self._anchor[day] + (k + 1) * size, close)
        return NewBar(ts, price, day, max(total - 1 - k, 0), end)

    def starts_at_open(self, day: date) -> bool:
        """False when today's history begins late, so the opening range or gap would be wrong."""
        return day in self._anchor and self._anchor[day] < self.session.open_us(day) + self.minutes * MINUTE
