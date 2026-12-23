"""Expiry eras for NIFTY and SENSEX index derivatives, so "expiry day" means the same thing in every year studied.

An era is a run of expiry dates that share one rule: the weekday of the weekly expiry and the rule for the monthly
one. A rule applies to contracts expiring on or after the era's first date. When the expiry weekday is not a trading
day the contract expires on the trading day before it, which is how the exchanges have handled holidays; here
"trading day" means a session present in the data, so a gap in the data can move an expiry and is reported.

Sources, read 23 Dec 2026:
* NSE and BSE circulars of Jun 2025 as reported by Business Today (18 Jun 2025) and Zerodha's bulletin: from
  1 Sep 2025 NSE index derivatives expire on Tuesday (monthly: last Tuesday) and BSE's on Thursday (monthly: last
  Thursday). Nifty was on Thursday up to 31 Aug 2025.
* BSE revision of Nov 2024 (Zerodha bulletin, 2 Dec 2024): from 1 Jan 2025 Sensex weekly moved from Friday to
  Tuesday, monthly from last Friday to last Tuesday.
* Sensex weekly options were relaunched by BSE in May 2023 with Friday expiry (Business Today). The day, 15 May
  2023, was not checked against the BSE circular itself.
NIFTY is listed from 2020, where the lake's history starts; earlier dates are reported as not covered, not guessed.
Only these two indices are listed. Other series (Bank Nifty, Finnifty, Bankex) changed on other dates.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, timedelta

WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


@dataclass(frozen=True)
class Era:
    name: str
    first: date
    last: date | None      # None: still in force
    weekday: int           # weekly expiry weekday, Monday = 0
    monthly: str           # rule for the monthly contract, in words

    def covers(self, d: date) -> bool:
        return self.first <= d and (self.last is None or d <= self.last)

    def to_dict(self) -> dict:
        return {"name": self.name, "first": self.first.isoformat(), "last": self.last.isoformat() if self.last else None,
                "weekly_expiry": WEEKDAYS[self.weekday], "monthly_expiry": self.monthly}


ERAS: dict[str, tuple[Era, ...]] = {
    "NIFTY": (
        Era("nifty_thursday", date(2020, 1, 1), date(2025, 8, 31), 3, "last Thursday"),
        Era("nifty_tuesday", date(2025, 9, 1), None, 1, "last Tuesday"),
    ),
    "SENSEX": (
        Era("sensex_friday", date(2023, 5, 15), date(2024, 12, 31), 4, "last Friday"),
        Era("sensex_tuesday", date(2025, 1, 1), date(2025, 8, 31), 1, "last Tuesday"),
        Era("sensex_thursday", date(2025, 9, 1), None, 3, "last Thursday"),
    ),
}

# A bare index name or a futures alias; a contract may follow FUT (NIFTY_FUT_2025-01-30). Nothing else may follow,
# so other indices such as NIFTYIT or NIFTYINFRA are not taken for NIFTY 50.
_SUFFIX = r"([ _\-]?(FUT([ _\-]?[0-9][0-9A-Z_\-]*)?|I|1!|SPOT|INDEX))?"
_NIFTY = re.compile(r"NIFTY(50)?" + _SUFFIX)
_SENSEX = re.compile(r"SENSEX" + _SUFFIX)


def index_of(symbol: str) -> str | None:
    """NIFTY or SENSEX for a symbol naming that index or its futures, else None (Bank Nifty and Sensex 50 are not)."""
    s = (symbol or "").strip().upper()
    if _NIFTY.fullmatch(s):
        return "NIFTY"
    if _SENSEX.fullmatch(s):
        return "SENSEX"
    return None


def _eras(index: str) -> tuple[Era, ...]:
    if index not in ERAS:
        raise ValueError(f"No expiry eras for {index}. Listed: {', '.join(ERAS)}.")
    return ERAS[index]


def span_audit(index: str, first: date, last: date, weekday: str | None = None) -> dict:
    """Which expiry eras a date span covers, and whether a weekday standing for "expiry day" keeps its meaning.

    weekday: the day a study uses as expiry day, if it uses a fixed weekday. When the eras in the span expire on
    different weekdays, a fixed weekday means expiry day in some eras and an ordinary day in others: refused.
    """
    eras = _eras(index)
    hit = [e for e in eras if e.first <= last and (e.last is None or e.last >= first)]
    gaps = []
    if first < eras[0].first:
        gaps.append({"first": first.isoformat(), "last": min(last, eras[0].first - timedelta(days=1)).isoformat()})
    for a, b in zip(eras, eras[1:]):
        if a.last and (b.first - a.last).days > 1:
            lo, hi = max(first, a.last + timedelta(days=1)), min(last, b.first - timedelta(days=1))
            if lo <= hi:
                gaps.append({"first": lo.isoformat(), "last": hi.isoformat()})
    days = {e.weekday for e in hit}
    out = {"index": index, "first": first.isoformat(), "last": last.isoformat(), "eras": [e.to_dict() for e in hit],
           "not_covered": gaps, "mixed_weekdays": len(days) > 1}
    status, reason = "pass", "One expiry weekday across the whole span."
    if gaps:
        status, reason = "warn", "Part of the span has no listed expiry rule; expiry days there are unknown."
    if len(days) > 1:
        names = ", ".join(f"{WEEKDAYS[e.weekday]} ({e.first} to {e.last or 'now'})" for e in hit)
        status, reason = "warn", f"The weekly expiry weekday changes inside the span: {names}. Use the expiry dates, not a weekday."
    if weekday is not None:
        w = weekday.strip().lower()
        if w not in WEEKDAYS:
            raise ValueError(f"weekday must be one of {', '.join(WEEKDAYS)}")
        out["weekday"] = w
        if len(days) > 1 or (hit and WEEKDAYS.index(w) not in days):
            status = "refused"
            reason = (f"'{w}' is the expiry day in {sum(e.weekday == WEEKDAYS.index(w) for e in hit)} of {len(hit)} eras in this span, "
                      "so a study that calls it expiry day changes meaning across eras. Split the study by era or use the expiry dates.")
    out |= {"status": status, "reason": reason}
    return out


def _last_in_month(y: int, m: int, wd: int) -> date:
    d = (date(y + (m == 12), m % 12 + 1, 1)) - timedelta(days=1)
    return d - timedelta(days=(d.weekday() - wd) % 7)


def expiry_dates(index: str, sessions: list[date], last: date | None = None) -> dict:
    """Weekly and monthly expiry sessions inside the sessions given, each moved to the session before when its
    weekday is missing from the data. Moved ones are listed: a holiday or a data gap, which the data cannot tell.

    last: the end of the span asked about. An expiry day after the last session but on or before it is still placed
    on the session before (for example a span that ends on a holiday expiry). Left out: the last session."""
    eras = _eras(index)
    have = set(sessions)
    ordered = sorted(have)
    if not ordered:
        return {"weekly": [], "monthly": [], "moved": [], "unplaced": []}

    def place(nominal: date, floor: date) -> date | None:
        d = nominal
        while d > floor:
            if d in have:
                return d
            d -= timedelta(days=1)
        return None

    weekly, monthly, moved, unplaced = [], [], [], []
    for e in eras:
        end = max(last or ordered[-1], ordered[-1])
        lo, hi = max(e.first, ordered[0]), min(e.last or end, end)
        if lo > hi:
            continue
        d = lo + timedelta(days=(e.weekday - lo.weekday()) % 7)
        while d <= hi:
            got = place(d, d - timedelta(days=d.weekday() + 1))       # not before the Monday of that week
            if got is None:
                unplaced.append(d.isoformat())
            else:
                weekly.append(got)
                if got != d:
                    moved.append({"nominal": d.isoformat(), "session": got.isoformat()})
            d += timedelta(days=7)
        y, m = lo.year, lo.month
        while (y, m) <= (hi.year, hi.month):
            n = _last_in_month(y, m, e.weekday)
            if lo <= n <= hi:
                got = place(n, n - timedelta(days=7))
                if got is not None:
                    monthly.append(got)
            y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return {"weekly": sorted(set(weekly)), "monthly": sorted(set(monthly)), "moved": moved, "unplaced": unplaced}


def session_flags(index: str, sessions: list[date]) -> list[dict]:
    """Per session: weekly and monthly expiry flags, the day before an expiry, and the era. For studies that need
    "expiry day" or "the day before expiry" defined from the real dates instead of a weekday."""
    ex = expiry_dates(index, sessions)
    wk, mo = set(ex["weekly"]), set(ex["monthly"])
    ordered = sorted(set(sessions))
    nxt = {a: b for a, b in zip(ordered, ordered[1:])}
    eras = _eras(index)
    out = []
    for d in ordered:
        era = next((e.name for e in eras if e.covers(d)), None)
        out.append({"session": d.isoformat(), "era": era, "weekly_expiry": d in wk, "monthly_expiry": d in mo,
                    "day_before_expiry": nxt.get(d) in wk})
    return out
