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
    mae: float | None = None  # maximum adverse excursion: worst open P&L during the trade, <= min(0, pnl)
    mfe: float | None = None  # maximum favourable excursion: best open P&L during the trade, >= max(0, pnl)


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


_MAE_NAMES = {"mae", "max_adverse", "max_adverse_excursion", "maxadverse"}
_MFE_NAMES = {"mfe", "max_favorable", "max_favourable", "max_favorable_excursion", "maxfavorable"}


#: One comma with exactly three digits after it: 1,250 is 1250 in one country and 1.25 in another.
_EITHER = re.compile(r"[+-]?[1-9]\d{0,2},\d{3}")


def _clean_number(raw: str) -> str:
    return raw.strip().strip('"').strip("'").replace(" ", "").replace("$", "")


def _comma_style(values: list[str]) -> str | None:
    """What a comma means in a ; or tab separated file, told by the values that can only be read one way."""
    for s in values:
        if "," in s and "." in s:
            return "decimal" if s.rfind(",") > s.rfind(".") else "thousands"
        if s.count(",") > 1 or re.fullmatch(r"[+-]?\d+\.\d+", s):
            return "thousands"
        if "," in s and not _EITHER.fullmatch(s):
            return "decimal"
    return None


def _to_float(raw: str, delimiter: str, comma: str | None = None) -> float:
    s = _clean_number(raw)
    if "," in s and "." in s and s.rfind(",") > s.rfind("."):
        s = s.replace(".", "").replace(",", ".")       # 1.234,50
    elif delimiter != "," and "," in s and "." not in s:
        if comma is None and _EITHER.fullmatch(s):
            raise ValueError("1,250 could be 1250 or 1.25")
        s = s.replace(",", "" if comma == "thousands" else ".")
    else:
        s = s.replace(",", "")                         # thousands separator inside a quoted value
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
    rows = list(csv.reader(io.StringIO(text), delimiter=delim))
    # MAE and MFE come from columns named mae and mfe in a header, or, with no header, from columns 3 and 4
    # only when the file has exactly four columns. Any other extra columns (symbol, notes, fees) are ignored.
    first = next((r for r in rows if r and any(c.strip() for c in r)), None)
    mae_col = mfe_col = None
    if first is not None and not _DATE.match(first[0].strip().strip('"')):
        names = [c.strip().strip('"').lower() for c in first]
        mae_col = next((j for j, n in enumerate(names) if n in _MAE_NAMES), None)
        mfe_col = next((j for j, n in enumerate(names) if n in _MFE_NAMES), None)
    elif first is not None and len(first) == 4:
        mae_col, mfe_col = 2, 3
    cols = [c for c in (1, mae_col, mfe_col) if c is not None]
    comma = _comma_style([_clean_number(r[c]) for r in rows for c in cols if len(r) > c])
    for i, row in enumerate(rows):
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
            pnl = _to_float(row[1], delim, comma)
            mae = _to_float(row[mae_col], delim, comma) if mae_col is not None and len(row) > mae_col and row[mae_col].strip() else None
            mfe = _to_float(row[mfe_col], delim, comma) if mfe_col is not None and len(row) > mfe_col and row[mfe_col].strip() else None
            # An excursion that contradicts the trade's own P&L is a data error, never silently fixed.
            if mae is not None and mae > min(0.0, pnl) + 1e-9:
                raise ValueError("MAE above min(0, pnl)")
            if mfe is not None and mfe < max(0.0, pnl) - 1e-9:
                raise ValueError("MFE below max(0, pnl)")
        except ValueError:
            rep.rejected_lines += 1
            if len(rep.rejected_examples) < 3:
                rep.rejected_examples.append(delim.join(row)[:80])
            continue
        tm = _TIME.search(ts)
        secs = int(tm[1]) * 3600 + int(tm[2]) * 60 + int(tm[3] or 0) if tm else 0
        rep.trades.append(Trade(d, ts, pnl, secs, i, mae, mfe))
    rep.trades.sort(key=lambda t: (t.day, t.secs, t.idx))
    return rep


def parse_trades(text: str) -> list[Trade]:
    return parse_trades_report(text).trades


def has_excursions(trades: list[Trade]) -> bool:
    """True when every trade carries both MAE and MFE (needed for intraday drawdown checks)."""
    return bool(trades) and all(t.mae is not None and t.mfe is not None for t in trades)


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


def trade_days(groups: list[tuple[float, list[Trade]]], start: date, end: date,
               skip_weekends: bool = True) -> tuple[list[list[tuple[float, float, float]]], np.ndarray]:
    """Per day of the same calendar as daily_series_with_mask, the trades of all lists in time order.

    groups = [(contracts, trades)]. Each trade becomes (pnl, mae, mfe) multiplied by its list's contracts.
    Ties in time keep list order, then file order. Every trade must have MAE and MFE.
    """
    by_day: dict[date, list[tuple[int, int, int, float, float, float]]] = {}
    for li, (mult, trades) in enumerate(groups):
        for t in trades:
            if t.mae is None or t.mfe is None:
                raise ValueError("every trade needs MAE and MFE for trade level simulation")
            if start <= t.day <= end:
                by_day.setdefault(t.day, []).append((t.secs, li, t.idx, t.pnl * mult, t.mae * mult, t.mfe * mult))
    out: list[list[tuple[float, float, float]]] = []
    traded: list[bool] = []
    n = (end - start).days + 1
    if n > MAX_SPAN_DAYS:
        raise ValueError("date range is longer than 60 years")
    for i in range(n):
        d = date.fromordinal(start.toordinal() + i)
        rows = by_day.get(d)
        if skip_weekends and d.weekday() >= 5 and not rows:
            continue
        rows = sorted(rows or [])
        out.append([(p, a, f) for _, _, _, p, a, f in rows])
        traded.append(bool(rows))
    return out, np.asarray(traded, dtype=bool)
