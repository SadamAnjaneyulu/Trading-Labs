"""Can a model that reads 15 numbers at 15:15 say anything about Nifty's next session? The questions, the numbers,
the two models and the pass marks were written down before any model saw a day.

Asked at 15:15:
  direction  is Nifty higher or lower at 15:15 next session?
  size       is the next session's high less low wider or narrower than today's at the money volatility implies?
             Implied high less low = sqrt(8/pi) * ATM IV / sqrt(252). The target is log(range / implied).
Numbers (15), all known at 15:15 (FEATURES, in order):
  price      move since yesterday's 15:15; high less low since 9:15; move over 5 sessions; spread of the last 5
             daily moves (range and spread as logs)
  options    7 day ATM IV (log); its change since 9:20; skew against its last 60 sessions; skew change since 9:20
  positions  call and put open interest change since 9:20 as a share of their 9:20 interest, nearest expiry after
             today; distance to the strike above with the most call interest; to the strike below with the most put
  futures    premium of the front contract over Nifty; open interest change since 9:20 of the front two contracts
             together; that change, signed by today's move
Models       a ridge line (penalty 10 on standardised numbers) and boosted trees (50 trees, depth 2, rate 0.05,
             20 rows a leaf). No tuning. Direction is fitted on +1 / -1.
Learning     First 150 usable sessions, predict the next 20, learn again on everything before, and so on. The last
             session before a block is left out of its training: its outcome was not complete at 15:15.
Pass         direction: the calls, each held 15:15 to 15:15 and charged 13 points, make money and more than always
             buying at the same cost. size: smaller squared error than a ridge line that knows only ATM IV, today's
             range and the 5 session spread. A pass here still has to be proved on days not read by this file.
Luck         Shown beside each result, not part of the pass mark: how often calls shuffled in blocks of 10 days do
             as well.
Dropped      A session with a missing number is left out and counted. The first 60 sessions only build the skew
             history. If more than 20% of the rest are left out, no model is run.
Data         22 Jun 2023 to 13 Nov 2024 only; `load` refuses anything later. Writes nothing to the lake.
Run: python -m engine.ml_study coverage|learn OUTPUT.json
"""
from __future__ import annotations

import io
import json
import math
import sys
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow.parquet as pq

from .lake import Lake
from .skew import OPEN, _last, readings
from .skew_study import COST, HISTORY, M920, M1515, RATE, SHUT, contracts, price, span
from .straddle_study import minute_of_day
from .vol_study import HOURS

EPOCH = date(1970, 1, 1)
FIRST, LAST = date(2023, 6, 22), date(2024, 11, 13)      # the learning days; later ones are not for this file
FEATURES = ("move today", "range today", "move 5 sessions", "spread 5 sessions", "atm iv", "atm iv change",
            "skew level", "skew change", "call oi change", "put oi change", "call wall distance",
            "put wall distance", "futures premium", "futures oi change", "futures oi change signed")
PLAIN = (FEATURES.index("atm iv"), FEATURES.index("range today"), FEATURES.index("spread 5 sessions"))
TRAIN, STEP, BLOCK, SHUFFLES = 150, 20, 10, 10_000
RIDGE, TREES, DEPTH, RATE_TREE, LEAF = 10.0, 50, 2, 0.05, 20
MOST_DROPPED = 0.2
IMPLIED_RANGE = math.sqrt(8 / math.pi) / math.sqrt(252)


# ------------------------------------------------------------------ one session's numbers
def positions(chain: list[dict], spot: float) -> dict:
    """From one expiry's contracts: the change in call and put interest since 9:20 as a share of what there was,
    and how far the strikes with the most interest at 15:15 sit above (calls) and below (puts) the price."""
    out = {}
    for right, name, sign in (("C", "call", 1), ("P", "put", -1)):
        then_total, now_total, wall, most = 0.0, 0.0, math.nan, 0.0
        for c in chain:
            if c["right"] != right:
                continue
            bars = sorted(c["bars"], key=lambda b: b[0])
            then, now = _last(bars, M920, None, 2), _last(bars, M1515, None, 2)
            if math.isfinite(then) and math.isfinite(now):
                then_total, now_total = then_total + then, now_total + now
            if math.isfinite(now) and sign * (c["strike"] - spot) > 0 and now > most:
                wall, most = c["strike"], now
        out[f"{name} oi change"] = (now_total - then_total) / then_total if then_total > 0 else math.nan
        out[f"{name} wall distance"] = sign * (wall / spot - 1)
    return out


def future_numbers(futures: list[list], spot: float) -> dict:
    """`futures` are the live contracts' (minute, close, open interest) bars for the day, nearest first."""
    out = {"futures premium": math.nan, "futures oi change": math.nan}
    if not futures:
        return out
    out["futures premium"] = (_last(futures[0], M1515) - spot) / spot
    then_total, now_total = 0.0, 0.0
    for bars in futures[:2]:
        then, now = _last(bars, M920, None, 2), _last(bars, M1515, None, 2)
        if math.isfinite(then) and math.isfinite(now):
            then_total, now_total = then_total + then, now_total + now
    if then_total > 0:
        out["futures oi change"] = (now_total - then_total) / then_total
    return out


def session(day: date, bars: dict, chains: list[dict], futures: list[list]) -> dict:
    """One day as `load` keeps it: its index bars, the readings and positions taken from its options and futures."""
    out = {"date": day.isoformat(), **bars, "skew": {}, "atm": {}, "numbers": {}}
    spot = price(out, M1515)
    nearest = [{"expiry": c["expiry"], "contracts": c["contracts"]} for c in chains]
    if nearest:
        for row in readings(day.isoformat(), RATE, [], [], nearest)["rows"]:
            hour, mins = row["time"].split(":")
            minute = int(hour) * 60 + int(mins)
            if row["skew"] is not None:
                out["skew"][minute], out["atm"][minute] = row["skew"], row["atm"]
        if math.isfinite(spot):
            out["numbers"] |= positions(nearest[0]["contracts"], spot)
    if math.isfinite(spot):
        out["numbers"] |= future_numbers(futures, spot)
    return out


# ------------------------------------------------------------------ the table of days
def table(days: list[dict]) -> tuple[list[dict], dict]:
    """Rows {date, x, points, up, size} for the sessions with every number and a next session, and what was left
    out. The first sessions only build the skew history and are counted apart."""
    close = [price(d, M1515) for d in days]
    dates = [date.fromisoformat(d["date"]) for d in days]
    move = [math.nan] + [close[i] / close[i - 1] - 1 if (dates[i] - dates[i - 1]).days <= 5 else math.nan
                         for i in range(1, len(days))]
    rows, seen = [], []
    left = {"warm up": 0, "eligible": 0, "dropped": 0, "no next session": 0, "missing": {name: 0 for name in FEATURES}}
    for i, d in enumerate(days):
        past = seen[-HISTORY:]
        level_now = d["skew"].get(M1515, math.nan)
        if math.isfinite(level_now):
            seen.append(level_now)
        if len(past) < HISTORY:
            left["warm up"] += 1
            continue
        next_day = i + 1 if i + 1 < len(days) and (dates[i + 1] - dates[i]).days <= 5 else None
        if next_day is None:
            left["no next session"] += 1
            continue
        left["eligible"] += 1
        spot, atm, skew = close[i], d["atm"].get(M1515, math.nan), d["skew"]
        values = dict.fromkeys(FEATURES, math.nan) | d["numbers"]
        back = move[i - 4:i + 1] if i >= 5 else [math.nan]
        today_range = span(d, OPEN, M1515) / spot
        spread = float(np.std(back)) if len(back) == 5 else math.nan
        values |= {
            "move today": move[i],
            "range today": math.log(today_range) if today_range > 0 else math.nan,
            "move 5 sessions": math.prod(1 + m for m in back) - 1 if len(back) == 5 else math.nan,
            "spread 5 sessions": math.log(spread) if spread > 0 else math.nan,
            "atm iv": math.log(atm) if atm > 0 else math.nan,
            "atm iv change": atm - d["atm"].get(M920, math.nan),
            "skew level": (sum(v < level_now for v in past) + 0.5 * sum(v == level_now for v in past)) / HISTORY
                          if math.isfinite(level_now) else math.nan,
            "skew change": level_now - skew.get(M920, math.nan),
        }
        values["futures oi change signed"] = values["futures oi change"] * float(np.sign(move[i]))
        x = [values[name] for name in FEATURES]
        next_range = span(days[next_day], OPEN, SHUT) / spot
        points = close[next_day] - spot
        missing = [name for name, v in zip(FEATURES, x) if not math.isfinite(v)]
        if missing or not (math.isfinite(points) and math.isfinite(next_range) and next_range > 0):
            left["dropped"] += 1
            for name in missing:
                left["missing"][name] += 1
            continue
        rows.append({"date": d["date"], "x": x, "points": points, "price": spot, "up": float(np.sign(points)),
                     "size": math.log(next_range / (atm * IMPLIED_RANGE))})
    left["share dropped"] = left["dropped"] / left["eligible"] if left["eligible"] else 1.0
    return rows, left


# ------------------------------------------------------------------ the two models
def ridge(X: np.ndarray, y: np.ndarray, new: np.ndarray, penalty: float = RIDGE) -> np.ndarray:
    mean, spread = X.mean(axis=0), X.std(axis=0)
    spread = np.where(spread > 0, spread, 1.0)
    Z = (X - mean) / spread
    weights = np.linalg.solve(Z.T @ Z + penalty * np.eye(Z.shape[1]), Z.T @ (y - y.mean()))
    return y.mean() + ((new - mean) / spread) @ weights


def _split(X: np.ndarray, r: np.ndarray, leaf: int) -> tuple[int, float] | None:
    """The column and threshold that lower the squared error of r most, with `leaf` rows on both sides."""
    n, best, found = len(r), r.sum() ** 2 / len(r) + 1e-12, None
    for j in range(X.shape[1]):
        order = np.argsort(X[:, j], kind="stable")
        v, total = X[order, j], np.cumsum(r[order])
        k = np.arange(leaf, n - leaf + 1)                    # rows on the left
        k = k[v[k - 1] < v[np.minimum(k, n - 1)]] if len(k) else k
        if not len(k):
            continue
        gain = total[k - 1] ** 2 / k + (total[-1] - total[k - 1]) ** 2 / (n - k)
        i = int(np.argmax(gain))
        if gain[i] > best:
            best, found = gain[i], (j, float((v[k[i] - 1] + v[k[i]]) / 2))
    return found


def _tree(X: np.ndarray, r: np.ndarray, new: np.ndarray, depth: int, leaf: int) -> tuple[np.ndarray, np.ndarray]:
    """A tree fitted to r: its values on the training rows and on the new ones."""
    cut = _split(X, r, leaf) if depth and len(r) >= 2 * leaf else None
    if cut is None:
        return np.full(len(X), r.mean()), np.full(len(new), r.mean())
    j, at = cut
    fitted, predicted = np.empty(len(X)), np.empty(len(new))
    for side, other in ((X[:, j] <= at, new[:, j] <= at), (X[:, j] > at, new[:, j] > at)):
        fitted[side], predicted[other] = _tree(X[side], r[side], new[other], depth - 1, leaf)
    return fitted, predicted


def trees(X: np.ndarray, y: np.ndarray, new: np.ndarray) -> np.ndarray:
    fitted, out = np.full(len(y), y.mean()), np.full(len(new), y.mean())
    for _ in range(TREES):
        step, ahead = _tree(X, y - fitted, new, DEPTH, LEAF)
        fitted, out = fitted + RATE_TREE * step, out + RATE_TREE * ahead
    return out


MODELS = {"line": ridge, "trees": trees}


def walk(X: np.ndarray, y: np.ndarray, model) -> np.ndarray:
    """Forecasts for every row from TRAIN on, each block from the rows before it (less the last). NaN before."""
    out = np.full(len(y), np.nan)
    for start in range(TRAIN, len(y), STEP):
        out[start:start + STEP] = model(X[:start - 1], y[:start - 1], X[start:start + STEP])
    return out


# ------------------------------------------------------------------ scoring
def trades(net_points: np.ndarray, prices: np.ndarray, sessions: int) -> dict:
    """The seven backtest figures for one trade a row, returns on the price at entry, no leverage."""
    r = net_points / prices
    wins, losses = r[r > 0].sum(), -r[r < 0].sum()
    curve = np.r_[0.0, np.cumsum(r)]
    return {"trades": len(r), "win_rate": float((r > 0).mean()), "profit_factor": float(wins / losses) if losses > 0 else None,
            "sharpe": float(r.mean() / r.std(ddof=1) * math.sqrt(252)) if len(r) > 1 and r.std() > 0 else None,
            "return": float(r.sum()), "max_drawdown": float((np.maximum.accumulate(curve) - curve).max()),
            "trades_per_session": len(r) / sessions if sessions else None, "points": float(net_points.sum())}


def shuffled(n: int, rng: np.random.Generator) -> np.ndarray:
    blocks = [np.arange(s, min(s + BLOCK, n)) for s in range(0, n, BLOCK)]
    return np.concatenate([blocks[i] for i in rng.permutation(len(blocks))])


def chance(score, n: int, shuffles: int = SHUFFLES, seed: int = 0) -> float:
    """How often the forecasts moved to other days (score(order)) do at least as well as on their own."""
    rng, seen = np.random.default_rng(seed), score(np.arange(n))
    return (1 + sum(score(shuffled(n, rng)) >= seen - 1e-12 for _ in range(shuffles))) / (1 + shuffles)


def learn(rows: list[dict], sessions_between: int | None = None, shuffles: int = SHUFFLES) -> dict:
    """The four tries: two questions, two models."""
    X = np.array([r["x"] for r in rows], dtype=float)
    up, size, points, prices = (np.array([r[k] for r in rows], dtype=float) for k in ("up", "size", "points", "price"))
    test = np.arange(len(rows)) >= TRAIN
    n = int(test.sum())
    if not n:
        raise SystemExit(f"only {len(rows)} usable sessions: {TRAIN} are needed before the first forecast")
    first, last = rows[TRAIN]["date"], rows[-1]["date"]
    out = {"usable": len(rows), "forecast": n, "from": first, "to": last,
           "up_share": float((points[test] > 0).mean())}
    held = sessions_between or n
    buy = trades(points[test] - COST, prices[test], held)
    plain = walk(X[:, PLAIN], size, ridge)[test]
    error = float(np.mean((plain - size[test]) ** 2))
    out["always_buy"] = buy
    out["plain_size_error"] = error
    out["wider_share"] = float((size[test] > 0).mean())
    for name, model in MODELS.items():
        call = np.where(walk(X, up, model)[test] >= 0, 1.0, -1.0)
        found = trades(call * points[test] - COST, prices[test], held)
        found |= {"buys": int((call > 0).sum()), "right": float((call == np.sign(points[test])).mean()),
                  "luck": chance(lambda o: float((call[o] * points[test]).sum()), n, shuffles),
                  "passes": bool(found["points"] > 0 and found["points"] > buy["points"])}
        out[f"direction {name}"] = found
        guess = walk(X, size, model)[test]
        extra = guess - plain
        model_error = float(np.mean((guess - size[test]) ** 2))
        out[f"size {name}"] = {"error": model_error, "of_plain_error": model_error / error,
                               "right": float((np.sign(guess) == np.sign(size[test])).mean()),
                               "plain_right": float((np.sign(plain) == np.sign(size[test])).mean()),
                               "luck": chance(lambda o: -float(np.mean((plain + extra[o] - size[test]) ** 2)), n, shuffles),
                               "passes": bool(model_error < error)}
    return out


# ------------------------------------------------------------------ reading stored days
def _keys(lake: Lake, folder: str, start: str) -> list[date]:
    """The expiry dates named by the entries of `folder` that begin with `start`."""
    prefix = folder + start
    return sorted({date.fromisoformat(key[len(prefix):].split("/")[0])
                   for key, _ in lake.store.list(folder) if key.startswith(prefix)})


def _futures(lake: Lake, first: date, last: date) -> dict[date, dict[int, list]]:
    """Each Nifty futures contract's bars by day: {expiry: {day number: [(minute of the day, close, oi)]}}."""
    out = {}
    for expiry in _keys(lake, "bars/market=nse/", "symbol=NIFTY_FUT_"):
        if not first < expiry <= last + timedelta(days=100):
            continue
        t = lake.read_bars("nse", f"NIFTY_FUT_{expiry.isoformat()}", "1m", first.isoformat(),
                           f"{last.isoformat()}T23:59:00+00:00", hours=HOURS)
        day, minute = minute_of_day(t["ts"])
        close, oi = (np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("close", "open_interest"))
        by: dict[int, list] = {}
        for d, m, c, v in zip(day.tolist(), (minute + OPEN).tolist(), close.tolist(), oi.tolist()):
            by.setdefault(d, []).append((m, c, None if v != v else v))
        out[expiry] = by
    return out


def load(lake: Lake, first: date = FIRST, last: date = LAST) -> list[dict]:
    """Every session from `first` to `last`. Nothing after LAST is taken out of any file."""
    if last > LAST:
        raise SystemExit(f"days after {LAST} are locked")
    under = "options/market=nse/underlying=NIFTY/"
    expiries = _keys(lake, under, "expiry=")
    start = datetime.combine(first, datetime.min.time(), timezone.utc)
    end = datetime.combine(last + timedelta(days=1), datetime.min.time(), timezone.utc)
    bars = lake.read_bars("nse", "NIFTY", "1m", first.isoformat(), f"{last.isoformat()}T23:59:00+00:00", hours=HOURS)
    day, minute = minute_of_day(bars["ts"])
    high, low, close = (np.asarray(bars[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("high", "low", "close"))
    futures = _futures(lake, first, last)
    loaded: dict[date, tuple] = {}
    out = []
    for d in np.unique(day):
        today = EPOCH + timedelta(days=int(d))
        rows = np.flatnonzero((day == d) & (minute >= 0) & (minute < 375))
        if not len(rows):
            continue
        ahead = [e for e in expiries if e > today][:2]
        if ahead and (ahead[0] - today).days >= 7:
            ahead = ahead[:1]
        if ahead and (ahead[0] - today).days > 10:
            ahead = []
        for expiry in [e for e in loaded if e not in ahead]:
            del loaded[expiry]
        for expiry in ahead:
            if expiry not in loaded:
                data = lake.store.get(f"{under}expiry={expiry.isoformat()}/data.parquet")
                t = pq.read_table(io.BytesIO(data), columns=["ts", "strike", "right", "close", "open_interest"],
                                  filters=[("ts", ">=", start), ("ts", "<", end)])
                od, om = minute_of_day(t["ts"])
                loaded[expiry] = (od, om, np.asarray(t["strike"].to_numpy(zero_copy_only=False), dtype=float),
                                  np.array([r == "C" for r in t["right"].to_pylist()], dtype=bool),
                                  np.asarray(t["close"].to_numpy(zero_copy_only=False), dtype=float),
                                  np.asarray(t["open_interest"].to_numpy(zero_copy_only=False), dtype=float))
        chains = [{"expiry": e.isoformat(), "contracts": contracts(loaded[e], int(d), low[rows].min(), high[rows].max())}
                  for e in ahead]
        live = [futures[e][int(d)] for e in sorted(futures) if e > today and int(d) in futures[e]]
        index = {"minute": minute[rows] + OPEN, "high": high[rows], "low": low[rows], "close": close[rows]}
        out.append(session(today, index, chains, live))
    return out


def main(argv: list[str]) -> None:
    what, path = argv[0], argv[1]
    if what not in ("coverage", "learn"):
        raise SystemExit("coverage or learn")
    days = load(Lake.from_env())
    rows, left = table(days)
    result = {"sessions": len(days), "usable": len(rows), "left_out": left}
    if what == "learn":
        if left["share dropped"] > MOST_DROPPED:
            raise SystemExit("more than 20% of days dropped, no model run: " + json.dumps(result))
        held = sum(d["date"] >= rows[TRAIN]["date"] for d in days) - 1 if len(rows) > TRAIN else None
        result["tries"] = learn(rows, held)
    with open(path, "w") as f:
        json.dump(result, f, indent=1)
    print(json.dumps(result))


if __name__ == "__main__":
    main(sys.argv[1:])
