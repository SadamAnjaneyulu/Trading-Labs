"""Does Nifty turn at the strikes with the most open interest? Rules fixed before any real day was read.

Levels  For each session, on the nearest expiry: the call strike above, and the put strike below, the 09:20 Nifty
        price holding the most open interest at the previous session's close.
Touch   The first 1 minute bar from 09:20 up to 15:00 that reaches a level.
Turn    Nifty then moves M points back before it moves M points through. A bar that does both is no turn. In the
        touching bar the order of prices is unknown, so it can show a break but never a turn. Neither by the close
        is counted apart and left out of the rate. M = 30 is the test; 20 and 50 are also shown.
Luck    Ordinary strikes at the same distances: each draw hands every level another day's distance from the 09:20
        price (calls among calls, puts among puts) and takes the nearest strike there, never that day's level.
        1,000 draws. A second version also hands over how round the level was (500s, other 100s, other 50s).
        The chance of luck is the share of draws turning at least as often as the real levels.
Read    Only sessions from --from to --to, options included. The first one only supplies closing open interest.

It tests levels, not a trade: no costs. Writes nothing to the lake.
Run: python -m engine.levels_study FROM TO OUTPUT.json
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
from .straddle_study import ENTRY, minute_of_day
from .vol_study import HOURS

EPOCH = date(1970, 1, 1)
LAST_TOUCH = 345            # minutes after 09:15: bars that start before 15:00
CLOSE = 374                 # the 15:29 bar, the last of the day
MOVES = (30, 20, 50)        # the first is the test
DRAWS = 1000
STEP = 50.0
SIDES = {"call": 1, "put": -1}


def pick_levels(strike: np.ndarray, call: np.ndarray, oi: np.ndarray, spot: float) -> dict[str, float]:
    """The strike with most open interest above the price among calls and below it among puts. A tie goes to the
    strike nearer the price. A side with nothing there is left out."""
    out = {}
    for name, sign in SIDES.items():
        rows = np.flatnonzero((call == (sign > 0)) & (sign * (strike - spot) > 0) & (oi > 0))
        if len(rows):
            rows = rows[oi[rows] == oi[rows].max()]
            out[name] = float(strike[rows[np.argmin(np.abs(strike[rows] - spot))]])
    return out


def closing_oi(when: np.ndarray, strike: np.ndarray, call: np.ndarray, oi: np.ndarray):
    """Each contract's last open interest among the bars given."""
    have = np.flatnonzero(oi > 0)
    have = have[np.lexsort((when[have], call[have], strike[have]))]
    if not len(have):
        return strike[have], call[have], oi[have]
    last = have[np.r_[(strike[have][1:] != strike[have][:-1]) | (call[have][1:] != call[have][:-1]), True]]
    return strike[last], call[last], oi[last]


def outcome(high: np.ndarray, low: np.ndarray, minute: np.ndarray, level: float, sign: int, move: float) -> str | None:
    """What happened at a level above the price (sign 1) or below it (sign -1). None if it was never reached."""
    toward, away = (high, low) if sign > 0 else (-low, -high)
    mirrored = sign * level
    reach = np.flatnonzero((minute >= ENTRY) & (minute < LAST_TOUCH) & (toward >= mirrored))
    if not len(reach):
        return None
    at = reach[0]
    through = toward[at:] >= mirrored + move
    back = away[at:] <= mirrored - move
    back[0] = False
    first = np.flatnonzero(through | back)
    if not len(first):
        return "neither"
    i = first[0]
    return "turn" if back[i] and not through[i] else "break"


def roundness(strike: float) -> int:
    return 500 if strike % 500 == 0 else 100 if strike % 100 == 0 else 50


def nearest_other(target: float, spot: float, sign: int, level: float, rounded: int | None) -> float:
    """The strike nearest `target` on the level's side of the price that is not the level. `rounded` limits the
    choice to strikes exactly that round."""
    base = np.floor(target / STEP) * STEP
    for k in range(40):     # rings outward from the target; a ring's strikes are all nearer than the next ring's
        near = [s for s in (base - k * STEP, base + (k + 1) * STEP)
                if sign * (s - spot) > 0 and s != level and (rounded is None or roundness(s) == rounded)]
        if near:
            return float(min(near, key=lambda s: abs(s - target)))
    raise ValueError(f"no strike near {target}")


def rate(found: list[str | None]) -> float:
    decided = sum(x in ("turn", "break") for x in found)
    return found.count("turn") / decided if decided else float("nan")


def study(days: list[dict], draws: int = DRAWS, seed: int = 0) -> dict:
    """`days` holds date, spot, high, low, minute and the levels of each session."""
    seen: dict[tuple, str | None] = {}

    def at(i: int, level: float, sign: int, move: int) -> str | None:
        key = (i, level, sign, move)
        if key not in seen:
            d = days[i]
            seen[key] = outcome(d["high"], d["low"], d["minute"], level, sign, move)
        return seen[key]

    sides = {name: [i for i, d in enumerate(days) if name in d["levels"]] for name in SIDES}
    rng = np.random.default_rng(seed)
    out = {"levels": sum(len(v) for v in sides.values()), "moves": {}}
    drawn: dict[str, list[list[tuple]]] = {"any_strike": [], "equally_round": []}
    for _ in range(draws):
        for version, picks in drawn.items():
            picked = []
            for name, sign in SIDES.items():
                rows = sides[name]
                for i, j in zip(rows, rng.permutation(rows)):
                    spot, level = days[i]["spot"], days[i]["levels"][name]
                    theirs = days[j]["levels"][name]
                    target = spot + (theirs - days[j]["spot"])
                    rounded = roundness(theirs) if version == "equally_round" else None
                    picked.append((i, nearest_other(target, spot, sign, level, rounded), sign))
            picks.append(picked)
    for move in MOVES:
        real = [at(i, days[i]["levels"][name], sign, move) for name, sign in SIDES.items() for i in sides[name]]
        figure = {"touched": sum(x is not None for x in real), "turns": real.count("turn"),
                  "breaks": real.count("break"), "neither": real.count("neither"), "turn_rate": rate(real)}
        for version, picks in drawn.items():
            rates = np.array([rate([at(i, level, sign, move) for i, level, sign in picked]) for picked in picks])
            rates = rates[np.isfinite(rates)]          # a draw with nothing decided says nothing
            if not (np.isfinite(figure["turn_rate"]) and len(rates)):
                figure[version] = None
                continue
            low, high = np.quantile(rates, [0.025, 0.975])
            figure[version] = {"turn_rate": float(rates.mean()), "range_95": [float(low), float(high)],
                               "chance_of_luck": float((1 + np.sum(rates >= figure["turn_rate"])) / (1 + len(rates)))}
        if not np.isfinite(figure["turn_rate"]):
            figure["turn_rate"] = None
        out["moves"][str(move)] = figure
    return out


def _seconds(ts: pa.ChunkedArray) -> np.ndarray:
    return np.asarray(ts.cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))


def sessions(lake: Lake, first: date, last: date) -> tuple[list[dict], dict]:
    under = "options/market=nse/underlying=NIFTY/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(key[len(prefix):].split("/")[0])
                      for key, _ in lake.store.list(under) if key.startswith(prefix))
    end = datetime.combine(last + timedelta(days=1), datetime.min.time(), timezone.utc)
    start = datetime.combine(first, datetime.min.time(), timezone.utc)
    bars = lake.read_bars("nse", "NIFTY", "1m", first.isoformat(), f"{last.isoformat()}T23:59:00+00:00", hours=HOURS)
    day, minute = minute_of_day(bars["ts"])
    open_, high, low = (np.asarray(bars[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("open", "high", "low"))
    traded = np.unique(day)
    dropped = {"no option file for the week": 0, "no Nifty prices": 0, "no closing open interest": 0}
    out, loaded = [], (None, None)
    for before, d in zip(traded[:-1], traded[1:]):
        today = EPOCH + timedelta(days=int(d))
        expiry = next((e for e in expiries if e >= today), None)
        if expiry is None or (expiry - today).days > 7:
            dropped["no option file for the week"] += 1
            continue
        rows = np.flatnonzero((day == d) & (minute >= 0))
        if not (minute[rows] == ENTRY).any() or minute[rows].max() < CLOSE:
            dropped["no Nifty prices"] += 1
            continue
        if loaded[0] != expiry:
            data = lake.store.get(f"{prefix}{expiry.isoformat()}/data.parquet")
            # Only the sessions asked for are taken out of the file.
            t = pq.read_table(io.BytesIO(data), columns=["ts", "strike", "right", "open_interest"],
                              filters=[("ts", ">=", start), ("ts", "<", end)])
            od, om = minute_of_day(t["ts"])
            loaded = (expiry, (od, om, _seconds(t["ts"]),
                               np.asarray(t["strike"].to_numpy(zero_copy_only=False), dtype=float),
                               np.array([r == "C" for r in t["right"].to_pylist()], dtype=bool),
                               np.nan_to_num(np.asarray(t["open_interest"].to_numpy(zero_copy_only=False), dtype=float))))
        od, om, when, strike, call, oi = loaded[1]
        inside = (om >= 0) & (om < 375)
        if ((od > before) & (od < d) & inside).any():       # the index bars lack a whole session
            dropped["no Nifty prices"] += 1
            continue
        prior = (od == before) & inside
        spot = float(open_[rows][minute[rows] == ENTRY][0])
        levels = pick_levels(*closing_oi(when[prior], strike[prior], call[prior], oi[prior]), spot)
        if not levels:
            dropped["no closing open interest"] += 1
            continue
        out.append({"date": today.isoformat(), "spot": spot, "levels": levels, "high": high[rows], "low": low[rows],
                    "minute": minute[rows]})
    return out, dropped


def main(argv: list[str]) -> None:
    first, last, path = date.fromisoformat(argv[0]), date.fromisoformat(argv[1]), argv[2]
    days, dropped = sessions(Lake.from_env(), first, last)
    result = {"sessions": len(days), "from": days[0]["date"], "to": days[-1]["date"], "dropped": dropped} | study(days)
    with open(path, "w") as f:
        json.dump(result, f, indent=1)
    print(json.dumps(result))


if __name__ == "__main__":
    main(sys.argv[1:])
