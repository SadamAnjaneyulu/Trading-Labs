"""Does Nifty's option skew say anything about what happens next? The ten tries and the pass mark were fixed,
and approved by the user, before any test day was read.

Skew    engine/skew.py: (25 delta put IV - 25 delta call IV) / ATM IV at 7 days, from each contract's last trade in
        the 5 minutes up to the reading. Rate 6.5%.
Level   The share of the previous 60 sessions' 15:15 skews that were below today's (a tie counts half).
Tries   1-3  level at 15:15            -> Nifty 15:15 to 15:15 next session; next session's high less low;
                                          Nifty 15:15 to 15:15 five sessions on
        4-6  skew 15:15 less skew 9:20 -> the same three
        7-8  at 10:00, 10:30 ... 14:30, change in the last 30 minutes -> Nifty over the next 30 minutes; its size
        9-10 9:45 skew less 9:20       -> Nifty 9:45 to 15:15; high less low over that time
Known   Removed from both sides before they are compared: the Nifty move already seen (its signed size, its size
        and its high less low: previous 15:15 to now for tries 1-6, the last 30 minutes for 7-8, since the open for
        9-10) and ATM IV. Daily tries also remove the spread of the last 5 sessions' returns; 7-8 the time of day.
Link    Rank correlation of what is left.
Luck    10,000 shuffles of the skew against the outcome: blocks of 10 days (tries 1-6), whole days (7-10).
        Two sided, then Holm's method over the 10 tries.
Pass    Luck under 5% after Holm and the same sign in both halves of the test days. A pass still has to repeat,
        same sign and under 5%, on the confirm days. A direction result must also be worth more than a futures round
        trip of 13 points, or it is real but not tradeable.
Points  The average outcome when the raw signal is in its top fifth and in its bottom fifth, before anything is
        removed.
Data    A session's expiries are the next two after it (one if the nearest is a week or more out). Strikes within
        7% of the day's range. Writes nothing to the lake. `coverage` counts readings only and looks at no outcome;
        the test is not run if under 80% of sessions have skew at both 9:20 and 15:15.
Run: python -m engine.skew_study coverage|test|confirm FROM TO OUTPUT.json [confirm: tries, e.g. 2,5]
"""
from __future__ import annotations

import io
import json
import sys
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from .lake import Lake
from .reel_study import holm
from .skew import OPEN, readings
from .straddle_study import minute_of_day
from .vol_study import HOURS

EPOCH = date(1970, 1, 1)
RATE = 0.065
HISTORY = 60                    # sessions of 15:15 skew a level is ranked against
BLOCK = 10
SHUFFLES = 10_000
COST = 13.0                     # points, a futures round trip
MINIMUM = 0.8                   # of sessions with skew at 9:20 and 15:15
STRIKES = 0.07
M920, M945, M1515, SHUT = 9 * 60 + 20, 9 * 60 + 45, 15 * 60 + 15, 15 * 60 + 30
SLOTS = list(range(10 * 60, 14 * 60 + 30 + 1, 30))
DIRECTION = {1, 3, 4, 6, 7, 9}
NAMES = {1: "level -> next session", 2: "level -> next session range", 3: "level -> next 5 sessions",
         4: "day's change -> next session", 5: "day's change -> next session range",
         6: "day's change -> next 5 sessions", 7: "30 minute change -> next 30 minutes",
         8: "30 minute change -> size of next 30 minutes", 9: "first 30 minutes' change -> 9:45 to 15:15",
         10: "first 30 minutes' change -> range 9:45 to 15:15"}


# ------------------------------------------------------------------ reading stored days
def _clock(minute: int) -> str:
    return f"{minute // 60:02d}:{minute % 60:02d}"


def price(d: dict, minute: int) -> float:
    """Nifty at `minute`: the close of the last bar that had closed, no more than 5 minutes old."""
    i = np.searchsorted(d["minute"], minute) - 1
    return float(d["close"][i]) if i >= 0 and d["minute"][i] >= minute - 5 else np.nan


def span(d: dict, first: int, last: int) -> float:
    """High less low of the bars that start from `first` up to `last`, which must reach both ends."""
    keep = (d["minute"] >= first) & (d["minute"] < last)
    if not keep.any() or d["minute"][keep][0] > first + 5 or d["minute"][keep][-1] < last - 6:
        return np.nan
    return float(d["high"][keep].max() - d["low"][keep].min())


def contracts(table: tuple, day: int, low: float, high: float) -> list[dict]:
    """One expiry's contracts near the day's range, each as (minute of the day, close, open interest) bars. The
    interest is None unless the table carries it."""
    od, om, strike, call, close, *interest = table
    keep = np.flatnonzero((od == day) & (om >= 0) & (om < 375) & (close > 0)
                          & (strike >= low * (1 - STRIKES)) & (strike <= high * (1 + STRIKES)))
    keep = keep[np.lexsort((om[keep], call[keep], strike[keep]))]
    if not len(keep):
        return []
    edges = np.flatnonzero((np.diff(strike[keep]) != 0) | (np.diff(call[keep].astype(int)) != 0)) + 1
    out = []
    for rows in np.split(keep, edges):
        out.append({"strike": float(strike[rows[0]]), "right": "C" if call[rows[0]] else "P",
                    "bars": [(m, c, None if v != v else v) for m, c, v in zip(
                        (om[rows] + OPEN).tolist(), close[rows].tolist(),
                        interest[0][rows].tolist() if interest else [float("nan")] * len(rows))]})
    return out


def sessions(lake: Lake, first: date, last: date) -> tuple[list[dict], dict]:
    """Every session from `first` to `last` with its index bars and its skew readings (empty when it has none)."""
    under = "options/market=nse/underlying=NIFTY/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(key[len(prefix):].split("/")[0])
                      for key, _ in lake.store.list(under) if key.startswith(prefix))
    start = datetime.combine(first, datetime.min.time(), timezone.utc)
    end = datetime.combine(last + timedelta(days=1), datetime.min.time(), timezone.utc)
    bars = lake.read_bars("nse", "NIFTY", "1m", first.isoformat(), f"{last.isoformat()}T23:59:00+00:00", hours=HOURS)
    day, minute = minute_of_day(bars["ts"])
    high, low, close = (np.asarray(bars[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("high", "low", "close"))
    loaded: dict[date, tuple] = {}
    out, dropped = [], {"no option file": 0, "no skew at any time": 0}
    for d in np.unique(day):
        today = EPOCH + timedelta(days=int(d))
        rows = np.flatnonzero((day == d) & (minute >= 0) & (minute < 375))
        if not len(rows):
            continue
        session = {"date": today.isoformat(), "minute": minute[rows] + OPEN, "high": high[rows], "low": low[rows],
                   "close": close[rows], "skew": {}, "atm": {}}
        out.append(session)
        ahead = [e for e in expiries if e > today][:2]
        if ahead and (ahead[0] - today).days >= 7:
            ahead = ahead[:1]
        if not ahead or (ahead[0] - today).days > 10:
            dropped["no option file"] += 1
            continue
        for expiry in [e for e in loaded if e not in ahead]:
            del loaded[expiry]
        for expiry in ahead:
            if expiry not in loaded:
                data = lake.store.get(f"{prefix}{expiry.isoformat()}/data.parquet")
                # Only the sessions asked for are taken out of the file.
                t = pq.read_table(io.BytesIO(data), columns=["ts", "strike", "right", "close"],
                                  filters=[("ts", ">=", start), ("ts", "<", end)])
                od, om = minute_of_day(t["ts"])
                loaded[expiry] = (od, om, np.asarray(t["strike"].to_numpy(zero_copy_only=False), dtype=float),
                                  np.array([r == "C" for r in t["right"].to_pylist()], dtype=bool),
                                  np.asarray(t["close"].to_numpy(zero_copy_only=False), dtype=float))
        chains = [{"expiry": e.isoformat(), "contracts": contracts(loaded[e], int(d), low[rows].min(), high[rows].max())}
                  for e in ahead]
        read = readings(today.isoformat(), RATE, [], [], chains)["rows"]
        for row in read:
            hour, mins = row["time"].split(":")
            if row["skew"] is not None:
                session["skew"][int(hour) * 60 + int(mins)] = row["skew"]
                session["atm"][int(hour) * 60 + int(mins)] = row["atm"]
        if not session["skew"]:
            dropped["no skew at any time"] += 1
    return out, dropped


def coverage(days: list[dict]) -> dict:
    """How many sessions have each reading the tries need. Looks at no price outcome."""
    times = [M920, 9 * 60 + 30, M945, *SLOTS, 15 * 60, M1515]
    both = sum(M920 in d["skew"] and M1515 in d["skew"] for d in days)
    return {"sessions": len(days), "both_920_and_1515": both, "share": both / len(days) if days else 0.0,
            "with_skew": {_clock(m): sum(m in d["skew"] for d in days) for m in sorted(set(times))},
            "enough": bool(days) and both >= MINIMUM * len(days)}


# ------------------------------------------------------------------ the ten tries
def observations(days: list[dict]) -> dict[int, list[tuple]]:
    """Each try's (session, slot, signal, outcome in points, outcome as a share of Nifty, known things)."""
    n = len(days)
    level_at = [d["skew"].get(M1515, np.nan) for d in days]
    close_at = np.array([price(d, M1515) for d in days])
    with np.errstate(invalid="ignore"):
        daily = np.r_[np.nan, close_at[1:] / close_at[:-1] - 1]
    dates = [date.fromisoformat(d["date"]) for d in days]
    out: dict[int, list[tuple]] = {k: [] for k in NAMES}
    seen: list[float] = []
    for i, d in enumerate(days):
        past = seen[-HISTORY:]
        if np.isfinite(level_at[i]):
            seen.append(level_at[i])
        if len(past) < HISTORY:
            continue
        now = close_at[i]
        skew, atm = d["skew"], d["atm"]
        if i >= 5 and np.isfinite(level_at[i]) and np.isfinite(now):
            back = daily[i - 4:i + 1]
            move = daily[i]
            known = [move, abs(move), span(d, OPEN, M1515) / now, atm[M1515], float(np.std(back))]
            # The next session must be the next one there was: a hole in the stored days is not a next day.
            ahead = [j for j in range(i + 1, min(i + 6, n)) if (dates[j] - dates[j - 1]).days <= 5]
            nxt = ahead[0] if ahead and ahead[0] == i + 1 else None
            later = i + 5 if len(ahead) == 5 else None
            level = (sum(v < level_at[i] for v in past) + 0.5 * sum(v == level_at[i] for v in past)) / HISTORY
            signals = {0: level}
            if M920 in skew:
                signals[1] = level_at[i] - skew[M920]
            targets = [np.nan, np.nan, np.nan]
            if nxt is not None:
                targets[0] = close_at[nxt] - now
                targets[1] = span(days[nxt], OPEN, SHUT)
            if later is not None:
                targets[2] = close_at[later] - now
            for which, x in signals.items():
                for k, y in enumerate(targets):
                    out[1 + 3 * which + k].append((i, 0, x, y, y / now, known))
        for slot, t in enumerate(SLOTS):
            then = price(d, t - 30)
            here = price(d, t)
            if t not in skew or t - 30 not in skew or not (np.isfinite(here) and np.isfinite(then)):
                continue
            move = here / then - 1
            known = [move, abs(move), span(d, t - 30, t) / here, atm[t]]
            y = price(d, t + 30) - here
            x = skew[t] - skew[t - 30]
            out[7].append((i, slot, x, y, y / here, known))
            out[8].append((i, slot, x, abs(y), abs(y) / here, known))
        here = price(d, M945)
        if M945 in skew and M920 in skew and np.isfinite(here):
            start = price(d, OPEN + 1)                       # the close of the 9:15 bar
            move = here / start - 1
            known = [move, abs(move), span(d, OPEN, M945) / here, atm[M945]]
            x = skew[M945] - skew[M920]
            y = price(d, M1515) - here
            out[9].append((i, 0, x, y, y / here, known))
            y = span(d, M945, M1515)
            out[10].append((i, 0, x, y, y / here, known))
    return out


def ranks(values: np.ndarray) -> np.ndarray:
    """Average ranks."""
    order = np.argsort(values, kind="stable")
    _, start, count = np.unique(values[order], return_index=True, return_counts=True)
    out = np.empty(len(values))
    out[order] = np.repeat(start + (count - 1) / 2.0, count)
    return out


def left_over(x: np.ndarray, y: np.ndarray, known: np.ndarray, slots: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The ranks of x and y after what the known things (and the time of day) explain of them is taken out."""
    columns = [np.ones(len(x))] + [ranks(known[:, j]) for j in range(known.shape[1])]
    columns += [(slots == s).astype(float) for s in np.unique(slots)[1:]]
    A = np.column_stack(columns)
    out = []
    for v in (ranks(x), ranks(y)):
        out.append(v - A @ np.linalg.lstsq(A, v, rcond=None)[0])
    return out[0], out[1]


def correlation(a: np.ndarray, b: np.ndarray) -> float:
    ok = np.isfinite(a) & np.isfinite(b)
    if ok.sum() < 3:
        return np.nan
    a, b = a[ok] - a[ok].mean(), b[ok] - b[ok].mean()
    scale = np.sqrt((a @ a) * (b @ b))
    return float(a @ b / scale) if scale > 0 else np.nan


def luck(x: np.ndarray, y: np.ndarray, block: int, shuffles: int, rng: np.random.Generator) -> tuple[float, float]:
    """`x` and `y` are [sessions, slots] with NaN where there is no reading. Sessions of x are moved against y in
    blocks; the share of moves that link them at least as strongly, either way, is the chance of luck."""
    seen = correlation(x.ravel(), y.ravel())
    if not np.isfinite(seen):
        return seen, np.nan
    groups = [np.arange(s, min(s + block, len(x))) for s in range(0, len(x), block)]
    target = y.ravel()
    hits = 0
    for _ in range(shuffles):
        order = np.concatenate([groups[g] for g in rng.permutation(len(groups))])
        other = correlation(x[order].ravel(), target)
        hits += not np.isfinite(other) or abs(other) >= abs(seen) - 1e-12
    return seen, (1 + hits) / (1 + shuffles)


def one_try(number: int, rows: list[tuple], first_day: int, last_day: int, shuffles: int, seed: int) -> dict:
    rows = [r for r in rows if np.isfinite(r[2]) and np.isfinite(r[4]) and np.isfinite(r[5]).all()]
    out = {"try": number, "name": NAMES[number], "readings": len(rows), "link": None, "luck": None,
           "halves": [None, None], "top_fifth_points": None, "bottom_fifth_points": None}
    if len(rows) < 40:
        return out
    day, slot = (np.array([r[i] for r in rows], dtype=int) for i in (0, 1))
    x, points, share = (np.array([r[i] for r in rows], dtype=float) for i in (2, 3, 4))
    known = np.array([r[5] for r in rows], dtype=float)
    rx, ry = left_over(x, share, known, slot)
    grid_x = np.full((last_day - first_day + 1, slot.max() + 1), np.nan)
    grid_y = grid_x.copy()
    grid_x[day - first_day, slot], grid_y[day - first_day, slot] = rx, ry
    block = BLOCK if number <= 6 else 1
    link, p = luck(grid_x, grid_y, block, shuffles, np.random.default_rng(seed + number))
    middle = (first_day + last_day + 1) // 2
    halves = []
    for keep in (day < middle, day >= middle):
        halves.append(correlation(*left_over(x[keep], share[keep], known[keep], slot[keep])) if keep.sum() >= 20 else np.nan)
    order = np.argsort(x, kind="stable")
    fifth = len(x) // 5
    top, bottom = float(points[order[-fifth:]].mean()), float(points[order[:fifth]].mean())
    out |= {"link": None if not np.isfinite(link) else link, "luck": None if not np.isfinite(p) else p,
            "halves": [None if not np.isfinite(h) else h for h in halves],
            "top_fifth_points": top, "bottom_fifth_points": bottom}
    return out


def study(days: list[dict], start: str, only: list[int] | None = None, shuffles: int = SHUFFLES, seed: int = 0) -> list[dict]:
    """The tries on the sessions from `start` on that have enough history before them. With `only`, these tries
    alone and no correction: that is the confirm step, one look at each try that passed."""
    obs = observations(days)
    first = next((i for i, d in enumerate(days) if d["date"] >= start), len(days))
    results = []
    for number in (only or list(NAMES)):
        rows = [r for r in obs[number] if r[0] >= first]
        if rows:
            results.append(one_try(number, rows, min(r[0] for r in rows), max(r[0] for r in rows), shuffles, seed))
        else:
            results.append(one_try(number, [], 0, 0, shuffles, seed))
    adjusted = [r["luck"] if r["luck"] is not None else 1.0 for r in results]
    if not only:
        adjusted = holm(adjusted, len(NAMES))
    for r, p in zip(results, adjusted):
        r["luck_adjusted"] = None if r["luck"] is None else p
        same = (r["link"] is not None and None not in r["halves"]
                and all(np.sign(h) == np.sign(r["link"]) for h in r["halves"]))
        r["passes"] = bool(r["luck"] is not None and p < 0.05 and (only or same))
        if r["try"] in DIRECTION and r["top_fifth_points"] is not None:
            # Trading both fifths, one long and one short, earns half their gap on an average trade.
            r["covers_cost"] = bool(abs(r["top_fifth_points"] - r["bottom_fifth_points"]) / 2 > COST)
    return results


def main(argv: list[str]) -> None:
    what, first, last, path = argv[0], date.fromisoformat(argv[1]), date.fromisoformat(argv[2]), argv[3]
    lake = Lake.from_env()
    if what == "confirm":
        only = [int(v) for v in argv[4].split(",")]
        days, dropped = sessions(lake, first - timedelta(days=150), last)      # history for the level
        result = {"from": first.isoformat(), "to": last.isoformat(), "dropped": dropped,
                  "tries": study(days, first.isoformat(), only)}
    else:
        days, dropped = sessions(lake, first, last)
        found = coverage(days)
        result = {"from": first.isoformat(), "to": last.isoformat(), "dropped": dropped, "coverage": found}
        if what == "test":
            if not found["enough"]:
                raise SystemExit(json.dumps(result))
            result["tries"] = study(days, first.isoformat())
    with open(path, "w") as f:
        json.dump(result, f, indent=1)
    print(json.dumps(result))


if __name__ == "__main__":
    main(sys.argv[1:])
