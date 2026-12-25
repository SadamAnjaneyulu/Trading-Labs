"""Can a model that reads what FII, Pro, Client and the Nifty F&O market did today say anything about the next
session? The rules below were approved by the owner and written down before any model saw a day.
Rules page: https://claude.ai/artifact/X99x9CnP2Y5XHVhJvL4ixb

Predicts   direction: does the near Nifty future close above or below its open next session?
           size: how wide is the next session (high less low, over the open)?
Trade      NSE publishes the files after the close, so the call is made that evening: buy or sell the near future
           at the next open and exit at that day's close. No stop, no target, one trade a session.
Cost       0.053% of the price per round trip (13 points at 24,500), the same in every year.
Data       NSE participant open interest (all index contracts together) and the daily index F&O file,
           29 Dec 2014 to 13 Nov 2024. Nothing later is taken out of any file.
Inputs     the 15 in FEATURES. "Net share" is (long - short) / (long + short).
Models     a ridge line (penalty 10) and boosted trees (50 trees, depth 2, rate 0.05, 20 rows a leaf), as in
           ml_study.py. No tuning. Two models on two questions: 4 tries.
Learning   the first 750 usable sessions only teach; then 63 are predicted, everything earlier is learned again,
           and so on. One session is left out between the two.
Pass       direction, all four: money after cost; more than always buying at the same cost; money after cost in both
           halves of the forecast days; under a 5% chance of luck (calls shuffled in blocks of 10) after 4 tries.
           size: a smaller error than a plain model of the last day's, 5 day and 22 day ranges, under 5% after 4 tries.
Dropped    a session with a missing input or no next session is left out and counted. Over 20%: no model is run.

Choices the rules page did not spell out, fixed here before the run:
  - "near future" is the nearest expiry on or after the day in question; option inputs use the nearest expiry after it.
  - size is fitted and scored on the log of the range; the plain model is the same ridge line on the logs of the
    last range and the mean of the last 5 and 22.
  - "after 4 tries" means the chance times four.
  - open interest changes are shares of the previous session's interest; the price for the walls is the future's close.
  - two sessions more than 5 calendar days apart are not treated as neighbours.

Run: python -m engine.nse_ml_study OUTPUT.json    (prints totals only; this repository and its logs are public)
"""
from __future__ import annotations

import io
import json
import math
import sys
from datetime import date

import numpy as np
import pyarrow.parquet as pq

from .lake import Lake
from .ml_study import chance, ridge, trades, trees

FIRST, LAST = date(2014, 12, 29), date(2024, 11, 13)
COST = 0.00053
TRAIN, STEP, TRIES, LUCK = 750, 63, 4, 0.05
MOST_DROPPED, FAR_APART = 0.2, 5
SHUFFLES = 10_000
WHO = ("FII", "PRO", "CLIENT")
FEATURES = ("fii futures change", "pro futures change", "client futures change", "fii futures share",
            "fii calls change", "fii puts change", "client calls change", "client puts change",
            "futures oi change signed", "puts less calls oi change", "call wall distance", "put wall distance",
            "return today", "return 5 sessions", "range today")
MODELS = {"line": ridge, "trees": trees}
FO = ["session_date", "instrument", "symbol", "expiry", "option_type", "strike", "open", "high", "low", "close",
      "open_interest"]


# ------------------------------------------------------------------ reading
def _table(lake: Lake, key: str, columns: list[str], filters: list) -> list[dict]:
    data = lake.store.get(key)
    if data is None:
        raise SystemExit(f"{key} is not stored")
    return pq.read_table(io.BytesIO(data), columns=columns, filters=filters).to_pylist()


def load(lake: Lake, first: date = FIRST, last: date = LAST) -> tuple[dict, dict]:
    """(participants by day, Nifty F&O by day). Rows after `last` are filtered out as the files are read."""
    if last > LAST:
        raise SystemExit(f"days after {LAST} are locked")
    span = [("session_date", ">=", first), ("session_date", "<=", last)]
    people: dict[date, dict[str, dict]] = {}
    cols = ["session_date", "client_type", "future_index_long", "future_index_short", "option_index_call_long",
            "option_index_call_short", "option_index_put_long", "option_index_put_short"]
    for r in _table(lake, "nse/participant/data.parquet", cols, span + [("report", "=", "oi")]):
        people.setdefault(r["session_date"], {})[r["client_type"]] = r
    days: dict[date, dict] = {}
    for year in range(first.year, last.year + 1):
        for r in _table(lake, f"nse/fo_index/year={year}/data.parquet", FO, span + [("symbol", "=", "NIFTY")]):
            d = days.setdefault(r["session_date"], {"futures": {}, "options": {}})
            oi = r["open_interest"] or 0.0
            if r["instrument"] == "future":
                d["futures"][r["expiry"]] = (r["open"], r["high"], r["low"], r["close"], oi)
            elif r["option_type"] in ("CE", "PE"):
                d["options"].setdefault(r["expiry"], {})[(r["option_type"], r["strike"])] = oi
    return people, days


# ------------------------------------------------------------------ one day's numbers
def near(day: date, fo: dict) -> tuple[date, tuple] | None:
    """The nearest future on or after `day` with a full set of prices."""
    for expiry in sorted(e for e in fo["futures"] if e >= day):
        bar = fo["futures"][expiry]
        if all(v is not None and v > 0 for v in bar[:4]):
            return expiry, bar
    return None


def share(row: dict, long: str, short: str) -> float:
    a, b = row.get(long), row.get(short)
    return (a - b) / (a + b) if a is not None and b is not None and a + b > 0 else math.nan


def positions(now: dict, before: dict) -> dict:
    """Who added and who cut, from two neighbouring days of participant open interest."""
    out = {}
    for who in WHO:
        a, b = now.get(who), before.get(who)
        if a is None or b is None:
            continue
        name = who.lower()
        level = share(a, "future_index_long", "future_index_short")
        out[f"{name} futures change"] = level - share(b, "future_index_long", "future_index_short")
        if who == "FII":
            out["fii futures share"] = level
        if who != "PRO":
            for kind, word in (("call", "calls"), ("put", "puts")):
                pair = f"option_index_{kind}_long", f"option_index_{kind}_short"
                out[f"{name} {word} change"] = share(a, *pair) - share(b, *pair)
    return out


def market(day: date, fo: dict, before: dict) -> dict:
    """What the Nifty future and its nearest option expiry did, from this day's file and the one before."""
    found = near(day, fo)
    if found is None:
        return {}
    expiry, (open_, high, low, close, _) = found
    out = {"range today": math.log((high - low) / open_) if high > low else math.nan}
    old = before["futures"].get(expiry)
    today = close / old[3] - 1 if old and old[3] else math.nan
    out["return today"] = today
    live = [e for e in fo["futures"] if e >= day and e in before["futures"]]
    then = sum(before["futures"][e][4] for e in live)
    if then > 0 and math.isfinite(today):
        out["futures oi change signed"] = (sum(fo["futures"][e][4] for e in live) / then - 1) * float(np.sign(today))
    ahead = sorted(e for e in fo["options"] if e > day)
    if ahead:
        chain, previous = fo["options"][ahead[0]], before["options"].get(ahead[0], {})
        total = sum(previous.values())
        if total > 0:
            moved = {right: sum(v for (r, _), v in chain.items() if r == right)
                     - sum(v for (r, _), v in previous.items() if r == right) for right in ("CE", "PE")}
            out["puts less calls oi change"] = (moved["PE"] - moved["CE"]) / total
        for right, name, sign in (("CE", "call wall distance", 1), ("PE", "put wall distance", -1)):
            beyond = [(v, -abs(k - close), k) for (r, k), v in chain.items() if r == right and sign * (k - close) > 0 and v > 0]
            out[name] = sign * (max(beyond)[2] / close - 1) if beyond else math.nan
    return out


# ------------------------------------------------------------------ the table of days
def table(people: dict, days: dict) -> tuple[list[dict], dict]:
    """A row for each session with every input and a next session: its inputs and what that next session did."""
    dates = sorted(set(people) | set(days))
    empty = {"futures": {}, "options": {}}
    neighbour = lambda a, b: (b - a).days <= FAR_APART
    returns, ranges, rows = [], [], []
    left = {"eligible": 0, "dropped": 0, "missing": {name: 0 for name in FEATURES} | {"next session": 0, "plain": 0}}
    for i, day in enumerate(dates):
        prior = i > 0 and neighbour(dates[i - 1], day)
        fo = days.get(day, empty)
        values = dict.fromkeys(FEATURES, math.nan)
        if prior:
            values |= positions(people.get(day, {}), people.get(dates[i - 1], {}))
            values |= market(day, fo, days.get(dates[i - 1], empty))
        returns.append(values["return today"])
        found = near(day, fo)
        ranges.append((found[1][1] - found[1][2]) / found[1][0] if found else math.nan)
        if i < 22:                                  # the plain model needs 22 ranges behind it
            continue
        back = returns[-5:]
        values["return 5 sessions"] = math.prod(1 + r for r in back) - 1 if all(map(math.isfinite, back)) else math.nan
        x = [values[name] for name in FEATURES]
        plain = [ranges[-1], float(np.mean(ranges[-5:])), float(np.mean(ranges[-22:]))]
        left["eligible"] += 1
        after = dates[i + 1] if i + 1 < len(dates) and neighbour(day, dates[i + 1]) else None
        ahead = near(after, days[after]) if after in days else None
        gone = [name for name, v in zip(FEATURES, x) if not math.isfinite(v)]
        if ahead is None or not ahead[1][1] > ahead[1][2]:
            gone.append("next session")
        if not all(math.isfinite(v) and v > 0 for v in plain):
            gone.append("plain")
        if gone:
            left["dropped"] += 1
            for name in gone:
                left["missing"][name] += 1
            continue
        open_, high, low, close, _ = ahead[1]
        rows.append({"date": day, "x": x, "plain": [math.log(v) for v in plain], "open": open_,
                     "move": close - open_, "size": math.log((high - low) / open_)})
    left["share dropped"] = left["dropped"] / left["eligible"] if left["eligible"] else 1.0
    return rows, left


# ------------------------------------------------------------------ learning and scoring
def walk(X: np.ndarray, y: np.ndarray, model, train: int = TRAIN, step: int = STEP) -> np.ndarray:
    """Forecasts from row `train` on, each block from the rows before it less the last one."""
    out = np.full(len(y), np.nan)
    for start in range(train, len(y), step):
        out[start:start + step] = model(X[:start - 1], y[:start - 1], X[start:start + step])
    return out


def learn(rows: list[dict], train: int = TRAIN, step: int = STEP, shuffles: int = SHUFFLES) -> dict:
    """The four tries."""
    if len(rows) <= train + step:
        raise SystemExit(f"only {len(rows)} usable sessions")
    X = np.array([r["x"] for r in rows], dtype=float)
    P = np.array([r["plain"] for r in rows], dtype=float)
    move, open_, size = (np.array([r[k] for r in rows], dtype=float) for k in ("move", "open", "size"))
    test = np.arange(len(rows)) >= train
    n, half = int(test.sum()), int(test.sum()) // 2
    gained, cost = move[test] / open_[test], COST * open_[test]
    buy = trades(move[test] - cost, open_[test], n)
    plain = walk(P, size, ridge, train, step)[test]
    error = float(np.mean((plain - size[test]) ** 2))
    out = {"usable": len(rows), "forecast": n, "from": rows[train]["date"].isoformat(),
           "to": rows[-1]["date"].isoformat(), "up_share": float((move[test] > 0).mean()),
           "always_buy": buy, "plain_size_error": error}
    up = np.sign(move / open_)
    for name, model in MODELS.items():
        call = np.where(walk(X, up, model, train, step)[test] >= 0, 1.0, -1.0)
        net = call * move[test] - cost
        found = trades(net, open_[test], n)
        halves = [float((net[:half] / open_[test][:half]).sum()), float((net[half:] / open_[test][half:]).sum())]
        luck = chance(lambda o: float((call[o] * gained).sum()), n, shuffles)
        found |= {"buys": int((call > 0).sum()), "right": float((call == up[test]).mean()), "halves": halves,
                  "luck": luck, "luck_after_tries": min(1.0, TRIES * luck),
                  "passes": bool(found["return"] > 0 and found["return"] > buy["return"] and min(halves) > 0
                                 and TRIES * luck < LUCK)}
        out[f"direction {name}"] = found
        guess = walk(X, size, model, train, step)[test]
        extra = guess - plain
        own = float(np.mean((guess - size[test]) ** 2))
        luck = chance(lambda o: -float(np.mean((plain + extra[o] - size[test]) ** 2)), n, shuffles)
        out[f"size {name}"] = {"of_plain_error": own / error, "luck": luck, "luck_after_tries": min(1.0, TRIES * luck),
                               "passes": bool(own < error and TRIES * luck < LUCK)}
    return out


def study(lake: Lake, **settings) -> dict:
    people, days = load(lake)
    rows, left = table(people, days)
    result = {"sessions": len(set(people) | set(days)), "usable": len(rows), "left_out": left}
    if left["share dropped"] > MOST_DROPPED:
        raise SystemExit("more than 20% of days dropped, no model run: " + json.dumps(result))
    return result | {"tries": learn(rows, **settings)}


def main(argv: list[str]) -> None:
    result = study(Lake.from_env())
    with open(argv[0], "w") as f:
        json.dump(result, f, indent=1)
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main(sys.argv[1:])
