"""Do scheduled news releases move these markets? Rules approved by the user on 27 December 2026, fixed before the
first run on prices.

Releases   US CPI, jobs, PPI, GDP (08:30 New York), Fed decision (14:00), weekly oil stocks (10:30), RBI policy (India
           time). Days and times: news_releases.csv (news_dates.py), saved before the run.
Markets    NQ, ES (as traded, all hours), BTC (Binance perpetual), Nifty, Bank Nifty, Sensex. US releases are tested on
           NQ, ES, BTC as they land and on the Indian indices at the next open; RBI on the Indian indices.
Days       older: NQ, ES 28 Dec 2021 to 14 Nov 2024; Nifty, Bank Nifty, BTC from 2020; Sensex from 2023; all to
           14 Nov 2024. newer: 10 Jul 2025 on (NQ, ES to 23 Dec 2026). Nothing between is read.
Q1 size    high to low over 15 and 60 minutes from the release (India after a US release: size of the opening gap),
           divided by the median of the same window over the 20 sessions before. 60 tries.
Q2 follow  first reaction = direction of the first 5 minutes (India after a US release: of the gap). Entry at the next
           minute's open (India: 09:16). Exits: minute 60, and the close (NQ, ES 16:00 New York; BTC 4 hours after the
           release; India 15:30; after a gap 10:15 and 15:30). 78 tries, carry on or fade.
Compare    days of the same weekday, same clock window, with no release inside the window (20,000 draws of one such day
           a release). Where that weekday's window holds the weekly oil release (Wednesday 10:30 New York; India's
           Thursday open), the other weekdays are used instead (the user's choice).
Costs      NQ, ES 5.14 dollars a round trip plus 0.5 point a fill; India 0.0594% plus 1 point a fill; BTC 0.10%.
Pass       older: chance of luck at or below 5% after Holm over all 138 tries (Q2 also has to make money after costs).
           Only those are opened on newer days, once, and must pass again (Holm over those opened; same side for Q2).

Fixed here, not spelled out in the approved text: Q1 is judged on the median of the releases' ratios, one sided; Q2 on
the mean return before costs, two sided. A window needs 90% of its minutes. Comparison days and the 20 sessions are
full trading days (NQ, ES: 90% of 09:30 to 16:00; India: 90% of 09:15 to 15:30; BTC: every day). Sharpe uses every day
of the period (252 a year, BTC 365); return is the sum of one unit trades, not compounded.

Prints counts and rates only, never price rows. Run: python -m engine.news_study older OUT.json
                                                    python -m engine.news_study newer OUT.json OLDER.json
"""
from __future__ import annotations

import csv
import json
import math
import sys
from bisect import bisect_left
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pyarrow as pa

from .lake import Lake

NY, IST = ZoneInfo("America/New_York"), ZoneInfo("Asia/Kolkata")
US_KINDS = ("cpi", "jobs", "ppi", "gdp", "fed", "oil")
US_MARKETS, INDIA = ("NQ", "ES", "BTC"), ("NIFTY", "BANKNIFTY", "SENSEX")
TRIES, LEVEL, DRAWS, BEFORE, ENOUGH = 138, 0.05, 20_000, 20, 0.9
OIL_DAY, OIL_AT, LATE_OIL_END = 2, (10, 30), (12, 0)       # Wednesday; a holiday release is some time before noon
MISSING_INDIA = (date(2025, 10, 10),)                      # no bars stored, so no gap can be taken across it
DATA = {"older": ("2020-01-01", "2024-11-15"), "newer": ("2025-07-10", "2026-12-27")}      # end is not included
FIRST = {"older": {"NQ": "2021-12-28", "ES": "2021-12-28", "SENSEX": "2023-01-01"}, "newer": {}}
CME_END = "2026-12-24"
RELEASES = Path(__file__).with_name("news_releases.csv")


# ------------------------------------------------------------------ releases
@dataclass(frozen=True)
class Release:
    kind: str
    day: date                  # its own local date
    at: int | None             # UTC seconds; None when the time is not known

    @property
    def zone(self) -> ZoneInfo:
        return IST if self.kind == "rbi" else NY


def stamp(day: date, hour: int, minute: int, zone: ZoneInfo) -> int:
    return int(datetime(day.year, day.month, day.day, hour, minute, tzinfo=zone).timestamp())


def releases(path: Path = RELEASES) -> list[Release]:
    out = []
    with open(path, newline="") as f:
        for row in csv.DictReader(f):
            day, zone = date.fromisoformat(row["date"]), IST if row["kind"] == "rbi" else NY
            at = stamp(day, *map(int, row["time"].split(":")), zone) if row["time"] else None
            out.append(Release(row["kind"], day, at))
    return out


class Calendar:
    """Is any release inside a stretch of time?"""

    def __init__(self, items: list[Release]):
        self.at = np.array(sorted(r.at for r in items if r.at is not None), np.int64)
        late = [(stamp(r.day, *OIL_AT, r.zone), stamp(r.day, *LATE_OIL_END, r.zone)) for r in items if r.at is None]
        self.late = np.array(sorted(late), np.int64).reshape(-1, 2)

    def busy(self, start: int, end: int) -> bool:
        i = np.searchsorted(self.at, start)
        if i < len(self.at) and self.at[i] < end:
            return True
        return bool(np.any((self.late[:, 0] < end) & (self.late[:, 1] >= start)))


# ------------------------------------------------------------------ bars
@dataclass
class Bars:
    name: str
    t: np.ndarray              # UTC second each 1 minute bar opens, ascending
    o: np.ndarray
    h: np.ndarray
    l: np.ndarray
    c: np.ndarray
    days: list                 # full trading days, local dates

    @property
    def india(self) -> bool:
        return self.name in INDIA

    @property
    def zone(self) -> ZoneInfo:
        return IST if self.india else NY

    def span(self, start: int, end: int) -> tuple[int, int]:
        return int(np.searchsorted(self.t, start)), int(np.searchsorted(self.t, end))

    def filled(self, start: int, end: int) -> tuple[int, int] | None:
        i, z = self.span(start, end)
        return (i, z) if z - i >= math.ceil(ENOUGH * (end - start) / 60 - 1e-9) else None

    def cost(self, entry: float) -> float:
        """A round trip with slippage, as a share of the entry price."""
        if self.name in ("NQ", "ES"):
            return (5.14 / (20 if self.name == "NQ" else 50) + 2 * 0.5) / entry
        return 0.0010 if self.name == "BTC" else 0.000594 + 2 * 1.0 / entry


def make(name: str, t, o, h, l, c) -> Bars:
    bars = Bars(name, np.asarray(t, np.int64), *(np.asarray(x, float) for x in (o, h, l, c)), [])
    if not len(bars.t):
        return bars
    zone = bars.zone
    first, last = (datetime.fromtimestamp(int(x), zone).date() for x in (bars.t[0], bars.t[-1]))
    d = first
    while d <= last:
        if name == "BTC":
            span = (stamp(d, 0, 0, zone), stamp(d + timedelta(days=1), 0, 0, zone))
        elif name in INDIA:
            span = (stamp(d, 9, 15, zone), stamp(d, 15, 30, zone))
        else:
            span = (stamp(d, 9, 30, zone), stamp(d, 16, 0, zone))
        if bars.filled(*span):
            bars.days.append(d)
        d += timedelta(days=1)
    return bars


def load(lake: Lake, name: str, period: str) -> Bars:
    start, end = DATA[period]
    start = FIRST[period].get(name, start)
    if name in ("NQ", "ES"):
        t = lake.read_bars("cme", f"{name}_RAW", "1m", start, CME_END if period == "newer" else end)
    elif name == "BTC":
        from . import binance
        t = binance.read_bars("binance-perp", "BTCUSDT", "1m", f"{start}T00:00:00+00:00", f"{end}T00:00:00+00:00")
    else:
        t = lake.read_bars("bse" if name == "SENSEX" else "nse", name, "1m", start, end, hours="09:15-15:30 Asia/Kolkata")
    second = t["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False)
    values = (t[k].to_numpy(zero_copy_only=False) for k in ("open", "high", "low", "close"))
    return make(name, second, *values)


# ------------------------------------------------------------------ what happened in a window
@dataclass(frozen=True)
class Seen:
    start: int                 # the stretch that must be free of releases on a comparison day
    end: int
    value: float               # Q1: size. Q2: return before costs in the first reaction's direction
    cost: float = 0.0


def size(b: Bars, day: date, clock: tuple[int, int], minutes: int) -> Seen | None:
    start = stamp(day, *clock, b.zone)
    end = start + minutes * 60
    at = b.filled(start, end)
    if at is None:
        return None
    i, z = at
    return Seen(start, end, float((b.h[i:z].max() - b.l[i:z].min()) / b.o[i]))


def close_of(b: Bars, day: date, clock: tuple[int, int], exit_: str) -> int:
    start = stamp(day, *clock, b.zone)
    if exit_ == "60":
        return start + 3600
    if b.name == "BTC":
        return start + 4 * 3600
    return stamp(day, 15, 30, IST) if b.india else stamp(day, 16, 0, NY)


def follow(b: Bars, day: date, clock: tuple[int, int], exit_: str) -> Seen | None:
    """The first 5 minutes' direction, entered at minute 5's open. None if a bar is missing or there was no move."""
    start, end = stamp(day, *clock, b.zone), close_of(b, day, clock, exit_)
    entry_at = start + 300
    if end <= entry_at or b.filled(start, end) is None:
        return None
    i, z = b.span(start, end)
    k = int(np.searchsorted(b.t, entry_at))
    if k <= i or k >= z or b.t[k] != entry_at or b.t[z - 1] < end - 300:
        return None
    side = np.sign(b.c[k - 1] - b.o[i])
    if not side:
        return None
    entry = float(b.o[k])
    return Seen(start, end, float(side * (b.c[z - 1] - entry) / entry), b.cost(entry))


def opening(b: Bars, day: date) -> tuple[int, int, int, int] | None:
    """(previous close bar, today's first bar, previous session's end second, today's open second) for an Indian day."""
    start = stamp(day, 9, 15, IST)
    k = int(np.searchsorted(b.t, start))
    if k == 0 or k >= len(b.t) or b.t[k] != start:
        return None
    before = datetime.fromtimestamp(int(b.t[k - 1]), IST)
    if (before.hour, before.minute) < (15, 25) or (day - before.date()).days > 5:
        return None
    if any(before.date() < x < day for x in MISSING_INDIA):
        return None
    return k - 1, k, int(b.t[k - 1]) + 60, start


def gap(b: Bars, day: date) -> Seen | None:
    at = opening(b, day)
    if at is None:
        return None
    j, k, closed, opened = at
    return Seen(closed, opened, float(abs(b.o[k] / b.c[j] - 1)))


def gap_follow(b: Bars, day: date, exit_: str) -> Seen | None:
    """The gap's direction, entered at 09:16, out at 10:15 or 15:30."""
    at = opening(b, day)
    if at is None:
        return None
    j, k, closed, opened = at
    end = stamp(day, 10, 15, IST) if exit_ == "1015" else stamp(day, 15, 30, IST)
    if b.filled(opened, end) is None:
        return None
    z = int(np.searchsorted(b.t, end))
    enter = int(np.searchsorted(b.t, opened + 60))
    side = np.sign(b.o[k] - b.c[j])
    if not side or enter >= z or b.t[enter] != opened + 60 or b.t[z - 1] < end - 300:
        return None
    entry = float(b.o[enter])
    return Seen(closed, end, float(side * (b.c[z - 1] - entry) / entry), b.cost(entry))


# ------------------------------------------------------------------ the tries
def tries() -> list[tuple[str, str, str]]:
    """(release, market, what)"""
    out = [(k, m, f"size{n}") for k in US_KINDS for m in US_MARKETS for n in (15, 60)]
    out += [(k, m, f"follow_{x}") for k in US_KINDS for m in US_MARKETS for x in ("60", "close")]
    out += [(k, m, "gap") for k in US_KINDS for m in INDIA]
    out += [(k, m, f"gapfollow_{x}") for k in US_KINDS for m in INDIA for x in ("1015", "close")]
    out += [("rbi", m, f"size{n}") for m in INDIA for n in (15, 60)]
    out += [("rbi", m, f"follow_{x}") for m in INDIA for x in ("60", "close")]
    return out


def measure(b: Bars, what: str, clock: tuple[int, int] | None):
    """day -> Seen or None, for this kind of window."""
    cache: dict = {}
    if what.startswith("size"):
        f = lambda d: size(b, d, clock, int(what[4:]))
    elif what == "gap":
        f = lambda d: gap(b, d)
    elif what.startswith("gapfollow"):
        f = lambda d: gap_follow(b, d, what.split("_")[1])
    else:
        f = lambda d: follow(b, d, clock, what.split("_")[1])

    def seen(d: date):
        if d not in cache:
            cache[d] = f(d)
        return cache[d]
    return seen


def event_day(b: Bars, r: Release, what: str) -> date | None:
    """The market day this release is judged on. After a US release, India's is the first open after it."""
    if not what.startswith("gap"):
        return r.day
    d = r.day
    for _ in range(7):
        start = stamp(d, 9, 15, IST)
        if r.at is not None and start > r.at:
            k = int(np.searchsorted(b.t, start))
            if k < len(b.t) and b.t[k] == start:
                return d
        d += timedelta(days=1)
    return None


def oil_inside(b: Bars, what: str, day: date, seen: Seen) -> bool:
    """Does this weekday's window always hold the weekly oil release?"""
    if what.startswith("gap"):
        return day.weekday() == OIL_DAY + 1
    oil = stamp(day, *OIL_AT, NY)
    return not b.india and day.weekday() == OIL_DAY and seen.start <= oil < seen.end


def usual(b: Bars, seen, day: date) -> float | None:
    """The median size of the same window over the 20 full days before."""
    stop = bisect_left(b.days, day)
    values = []
    for d in reversed(b.days[:stop]):
        s = seen(d)
        if s is not None:
            values.append(s.value)
            if len(values) == BEFORE:
                middle = float(np.median(values))
                return middle if middle > 0 else None
    return None


def draws(pools: list[np.ndarray], how, seed: int = 7) -> np.ndarray:
    """`how` (median or mean) of one random comparison day per release, DRAWS times."""
    rng = np.random.default_rng(seed)
    out = []
    for first in range(0, DRAWS, 2000):
        k = min(2000, DRAWS - first)
        out.append(how(np.stack([p[rng.integers(0, len(p), k)] for p in pools], axis=1), axis=1))
    return np.concatenate(out)


def cases(b: Bars, items: list[Release], calendar: Calendar, kind: str, what: str) -> dict:
    """The releases that can be measured, each with its comparison days."""
    events, pools, days, costs, skipped = [], [], [], [], {"no time": 0, "no bars or no move": 0, "no 20 days before": 0,
                                                          "no comparison day": 0}
    sizes = what.startswith("size") or what == "gap"
    weekdays: dict = {}
    for d in b.days:
        weekdays.setdefault(d.weekday(), []).append(d)
    memo: dict = {}
    for r in (r for r in items if r.kind == kind):
        if r.at is None:
            if b.days and b.days[0] <= r.day <= b.days[-1]:
                skipped["no time"] += 1
            continue
        day = event_day(b, r, what)
        if day is None or not b.days or not b.days[0] <= day <= b.days[-1]:
            continue
        at = datetime.fromtimestamp(r.at, r.zone)
        clock = None if what.startswith("gap") else (at.hour, at.minute)
        key = clock
        if key not in memo:
            memo[key] = (measure(b, what, clock), {})
        seen, scaled = memo[key]

        def value(d: date):
            if d not in scaled:
                s = seen(d)
                if s is None:
                    scaled[d] = None
                elif sizes:
                    base = usual(b, seen, d)
                    scaled[d] = None if base is None else s.value / base
                else:
                    scaled[d] = s.value
            return scaled[d]

        here = seen(day)
        if here is None:
            skipped["no bars or no move"] += 1
            continue
        if value(day) is None:
            skipped["no 20 days before"] += 1
            continue
        other = oil_inside(b, what, day, here)
        wanted = [w for w in range(5) if (w != day.weekday()) == other]
        pool = [value(d) for w in wanted for d in weekdays.get(w, ())
                if (s := seen(d)) is not None and not calendar.busy(s.start, s.end)]
        pool = np.array([v for v in pool if v is not None])
        if not len(pool):
            skipped["no comparison day"] += 1
            continue
        events.append(value(day))
        pools.append(pool)
        days.append(day)
        costs.append(here.cost)
    return {"events": np.array(events), "pools": pools, "days": days, "costs": np.array(costs),
            "skipped": {k: v for k, v in skipped.items() if v}}


def trade_report(net: np.ndarray, days: list, all_days: list, a_year: int) -> dict:
    daily = dict.fromkeys(all_days, 0.0)
    for d, r in zip(days, net):
        daily[d] = daily.get(d, 0.0) + float(r)
    x = np.array([daily[d] for d in sorted(daily)])
    curve = np.r_[0, np.cumsum(x)]
    wins, losses = net[net > 0].sum(), -net[net < 0].sum()
    return {"Total Trades": int(len(net)), "Win Rate %": round(float((net > 0).mean() * 100), 1),
            "Profit Factor": round(float(wins / losses), 2) if losses > 0 else None,
            "Sharpe Ratio": round(float(x.mean() / x.std() * math.sqrt(a_year)), 2) if x.std() > 0 else 0.0,
            "Return %": round(float(net.sum() * 100), 2),
            "Max Drawdown %": round(float((np.maximum.accumulate(curve) - curve).max() * 100), 2),
            "Trades per Day": round(len(net) / max(len(x), 1), 3)}


def run_try(b: Bars, items: list[Release], calendar: Calendar, kind: str, what: str, side: int | None = None) -> dict:
    """One try. `side` (Q2, newer days): the side found on older days, which the money has to be made on again."""
    got = cases(b, items, calendar, kind, what)
    events, pools = got["events"], got["pools"]
    out = {"release": kind, "market": b.name, "what": what, "cases": int(len(events)), "skipped": got["skipped"]}
    if not len(events):
        return out | {"p": 1.0, "money": False}
    if what.startswith("size") or what == "gap":
        seen = float(np.median(events))
        null = draws(pools, np.median)
        p = (int((null >= seen).sum()) + 1) / (len(null) + 1)
        return out | {"p": p, "money": True, "times usual": round(seen, 2), "ordinary days": round(float(np.median(null)), 2)}
    seen = float(events.mean())
    null = draws(pools, np.mean)
    above, below = int((null >= seen).sum()), int((null <= seen).sum())
    p = min(1.0, 2 * (min(above, below) + 1) / (len(null) + 1))
    found = 1 if seen >= float(null.mean()) else -1
    used = found if side is None else side
    net = used * events - got["costs"]
    report = trade_report(net, got["days"], b.days, 365 if b.name == "BTC" else 252)
    return out | {"p": p, "money": bool(net.sum() > 0 and used == found), "side": used,
                  "trade": "carry on" if used > 0 else "fade",
                  "before costs %": round(seen * 100, 4), "ordinary days %": round(float(null.mean()) * 100, 4)} | report


def holm(ps: list[float], count: int) -> list[float]:
    out, worst = [1.0] * len(ps), 0.0
    for rank, i in enumerate(np.argsort(ps, kind="stable")):
        worst = max(worst, min(1.0, ps[i] * (count - rank)))
        out[int(i)] = worst
    return out


def judge(results: list[dict], count: int) -> list[dict]:
    for r, p in zip(results, holm([r["p"] for r in results], count)):
        r["p corrected"] = p
        r["passed"] = bool(p <= LEVEL and r["money"])
    return results


def run(bars_of, items: list[Release], older: dict | None = None) -> list[dict]:
    """Older days: all 138 tries. Given the older results, newer days: only what passed there."""
    calendar = Calendar(items)
    wanted = tries()
    if len(wanted) != TRIES:
        raise RuntimeError(f"{len(wanted)} tries, not {TRIES}")
    sides = {}
    if older is not None:
        passed = [r for r in older["tries"] if r["passed"]]
        sides = {(r["release"], r["market"], r["what"]): r.get("side") for r in passed}
        wanted = [w for w in wanted if w in sides]
    loaded: dict = {}
    results = []
    for kind, market, what in wanted:
        if market not in loaded:
            loaded[market] = bars_of(market)
        results.append(run_try(loaded[market], items, calendar, kind, what, sides.get((kind, market, what))))
    return judge(results, TRIES if older is None else len(wanted))


def main(argv: list[str]) -> None:
    period, out = argv[0], Path(argv[1])
    older = None
    if period == "newer":
        if out.exists():
            raise SystemExit("The newer days have already been opened once. Not running again.")
        older = json.loads(Path(argv[2]).read_text())
        if older["period"] != "older" or len(older["tries"]) != TRIES:
            raise SystemExit("The third argument has to be the older days' result file.")
    elif period != "older":
        raise SystemExit("older or newer")
    lake = Lake.from_env()

    def bars_of(market: str) -> Bars:
        b = load(lake, market, period)
        span = f"{b.days[0]} to {b.days[-1]}" if b.days else "none"
        print(f"{market}: {len(b.days)} full days, {span}", flush=True)
        return b

    results = run(bars_of, releases(), older)
    out.write_text(json.dumps({"period": period, "run at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                               "tries": results}, indent=1) + "\n")
    print(f"{sum(r['passed'] for r in results)} of {len(results)} tries passed")
    for r in results:
        line = {k: v for k, v in r.items() if k not in ("release", "market", "what")}
        print(f"{r['release']:5} {r['market']:9} {r['what']:15} {json.dumps(line)}")


if __name__ == "__main__":
    main(sys.argv[1:])
