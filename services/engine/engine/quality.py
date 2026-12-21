"""Checks on downloaded minute bars. They flag and never fill or change a bar.

Per session date a report can hold:
  missing_minutes  minutes of 09:15 to 15:30 IST without a bar (a quiet stock can lack some for good reason)
  no_minute_bars   Dhan's daily bars have the day, the minute bars do not
  off_session      bars outside 09:15 to 15:30 (special sessions such as Muhurat trading show up here)
  jump_pct         the day opened 20% or more away from the last close: often a split or bonus
  daily_mismatch   the day's minute high, low or volume disagree with Dhan's daily bar
  duplicates       the same minute sent twice (the last one was kept)
  bad_bars         bars left out because their prices were impossible
The close is not compared: NSE's official close is an average of the last half hour, not the last trade.
"""
from __future__ import annotations

from datetime import date, timedelta, timezone

import pyarrow as pa

IST = timezone(timedelta(hours=5, minutes=30))
OPEN, CLOSE = 9 * 60 + 15, 15 * 60 + 30            # minutes after midnight IST
JUMP = 0.20
PRICE_TOLERANCE, VOLUME_TOLERANCE = 0.001, 0.05    # 0.1% and 5%
COUNTS = ("missing_minutes", "no_minute_bars", "off_session", "duplicates", "bad_bars", "no_price")


def _off(a: float, b: float, tolerance: float) -> bool:
    return abs(a - b) > tolerance * max(abs(b), 1e-9)


def check(table: pa.Table, start: date, end: date, *, duplicates: dict, bad: dict, minutes: bool = True,
          daily: dict | None = None, volume: bool = True, last_close: tuple[str, float] | None = None,
          close=lambda day: CLOSE):
    """({date: flags}, (last date, last close)). `table` holds good bars without repeats, sorted by ts.

    daily maps a date to Dhan's daily (high, low, volume). minutes=False checks only what options can be checked for.
    close gives the minute after midnight IST at which the market closed on a date.
    """
    days: dict[str, dict] = {}
    by_day: dict[date, list] = {}
    columns = [table[c].to_pylist() for c in ("session_date", "ts", "open", "high", "low", "close", "volume")]
    for row in zip(*columns):
        by_day.setdefault(row[0], []).append(row)
    previous = last_close[1] if last_close and last_close[0] < str(start) else None
    last = last_close
    for day in sorted(by_day):
        rows, flags = by_day[day], {}
        end_of_day = close(day)
        inside = set()
        off = 0
        for r in rows:
            t = r[1].astimezone(IST)
            m = t.hour * 60 + t.minute
            if OPEN <= m < end_of_day:
                inside.add(m)
            else:
                off += 1
        if off:
            flags["off_session"] = off
        if minutes:
            if len(inside) < end_of_day - OPEN:
                flags["missing_minutes"] = end_of_day - OPEN - len(inside)
            if previous and abs(rows[0][2] / previous - 1) >= JUMP:
                flags["jump_pct"] = round((rows[0][2] / previous - 1) * 100, 1)
            previous = rows[-1][5]
            last = (str(day), previous)
            if daily and day in daily:
                high, low, vol = daily[day]
                wrong = []
                if _off(max(r[3] for r in rows), high, PRICE_TOLERANCE):
                    wrong.append("high")
                if _off(min(r[4] for r in rows), low, PRICE_TOLERANCE):
                    wrong.append("low")
                if volume and _off(sum(r[6] for r in rows), vol, VOLUME_TOLERANCE):
                    wrong.append("volume")
                if wrong:
                    flags["daily_mismatch"] = wrong
        if flags:
            days[str(day)] = flags
    if minutes and daily:
        for day in daily:
            if start <= day <= end and day not in by_day:
                days.setdefault(str(day), {})["no_minute_bars"] = 1
    for counts, name in ((duplicates, "duplicates"), (bad, "bad_bars")):
        for day, n in counts.items():
            days.setdefault(str(day), {})[name] = n
    return days, last


def totals(days: dict) -> dict:
    out = {name: sum(d.get(name, 0) for d in days.values()) for name in COUNTS}
    out["jumps"] = sum("jump_pct" in d for d in days.values())
    out["daily_mismatch"] = sum("daily_mismatch" in d for d in days.values())
    return {k: v for k, v in out.items() if v}
