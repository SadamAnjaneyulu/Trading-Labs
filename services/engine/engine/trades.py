"""Trade list parsing and daily P&L series construction."""
from __future__ import annotations

import csv
import io
import math
import re
from dataclasses import dataclass, field
from datetime import date
from typing import Iterable

import numpy as np

_DATE = re.compile(r"^\s*(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})")
MIN_YEAR, MAX_YEAR = 1970, 2100   # anything outside is a typo, and huge spans would be expensive
MAX_SPAN_DAYS = 366 * 60
_TIME = re.compile(r"[ T](\d{1,2}):(\d{2})(?::(\d{2}))?")


@dataclass(frozen=True)
class Trade:
    day: date
    ts: str
    pnl: float
    secs: int = 0   # seconds after midnight, 0 when the timestamp has no time
    idx: int = 0    # line order in the source, keeps file order for ties


@dataclass
class ParseReport:
    trades: list[Trade]
    rejected_lines: int = 0
    delimiter: str = ","
    rejected_examples: list[str] = field(default_factory=list)


def _detect_delimiter(text: str) -> str:
    sample = [l for l in text.splitlines() if l.strip()][:50]
    for d in ("\t", ";"):
        if sum(d in l for l in sample) >= max(1, len(sample) // 2):
            return d
    return ","


def _to_float(raw: str, delimiter: str) -> float:
    s = raw.strip().strip('"').strip("'").replace(" ", "").replace("$", "")
    if delimiter != "," and "," in s and "." not in s:
        s = s.replace(",", ".")          # decimal comma in a ; or tab separated file
    else:
        s = s.replace(",", "")           # thousands separator inside a quoted value
    v = float(s)
    if not math.isfinite(v):
        raise ValueError("non finite")
    return v


def parse_trades_report(text: str) -> ParseReport:
    """Parse `date,pnl` rows. The delimiter is detected (tab, semicolon or comma) and quotes are honoured.

    Lines whose first field is not a valid calendar date, or whose second field is not a number, are
    skipped and counted (a header line is one such line). Trades are sorted by (date, time, file order).
    """
    text = text or ""
    delim = _detect_delimiter(text)
    rep = ParseReport(trades=[], delimiter=delim)
    for i, row in enumerate(csv.reader(io.StringIO(text), delimiter=delim)):
        if not row or not any(c.strip() for c in row):
            continue
        if len(row) < 2:
            rep.rejected_lines += 1
            continue
        ts = row[0].strip().strip('"')
        m = _DATE.match(ts)
        try:
            if not m:
                raise ValueError("no date")
            d = date(int(m[1]), int(m[2]), int(m[3]))
            if not (MIN_YEAR <= d.year <= MAX_YEAR):
                raise ValueError("year out of range")
            pnl = _to_float(row[1], delim)
        except ValueError:
            rep.rejected_lines += 1
            if len(rep.rejected_examples) < 3:
                rep.rejected_examples.append(delim.join(row)[:80])
            continue
        tm = _TIME.search(ts)
        secs = int(tm[1]) * 3600 + int(tm[2]) * 60 + int(tm[3] or 0) if tm else 0
        rep.trades.append(Trade(d, ts, pnl, secs, i))
    rep.trades.sort(key=lambda t: (t.day, t.secs, t.idx))
    return rep


def parse_trades(text: str) -> list[Trade]:
    return parse_trades_report(text).trades


def daily_map(trades: Iterable[Trade], mult: float = 1.0) -> dict[date, float]:
    m: dict[date, float] = {}
    for t in trades:
        m[t.day] = m.get(t.day, 0.0) + t.pnl * mult
    return m


def daily_series_with_mask(maps: list[dict[date, float]], start: date, end: date,
                           skip_weekends: bool = True) -> tuple[np.ndarray, np.ndarray]:
    """Daily P&L summed across maps for every day in [start, end], plus a mask of days that had trades.

    Days with no trades are kept as 0 (flat days still count for Sharpe and for drawing evaluation days).
    Weekend days are dropped unless a trade happened on them, or kept when skip_weekends is False.
    """
    n = (end - start).days + 1
    if n <= 0:
        return np.zeros(0), np.zeros(0, dtype=bool)
    if n > MAX_SPAN_DAYS:
        raise ValueError("date range is longer than 60 years")
    s0 = start.toordinal()
    vals = np.zeros(n)
    traded = np.zeros(n, dtype=bool)
    for m in maps:
        if not m:
            continue
        off = np.fromiter((d.toordinal() - s0 for d in m), dtype=np.int64, count=len(m))
        pnl = np.fromiter(m.values(), dtype=float, count=len(m))
        keep = (off >= 0) & (off < n)
        np.add.at(vals, off[keep], pnl[keep])
        traded[off[keep]] = True
    if skip_weekends:
        weekday = (np.arange(n) + start.weekday()) % 7          # 0 = Monday
        mask = (weekday < 5) | traded
        return vals[mask], traded[mask]
    return vals, traded


def daily_series(maps: list[dict[date, float]], start: date, end: date, skip_weekends: bool = True) -> np.ndarray:
    return daily_series_with_mask(maps, start, end, skip_weekends)[0]


def date_range(trades: list[Trade]) -> tuple[date, date]:
    return min(t.day for t in trades), max(t.day for t in trades)
