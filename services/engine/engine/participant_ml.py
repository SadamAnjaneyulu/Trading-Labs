"""Four classic ML models on every field of NSE's participant files: does yesterday's positioning call today?

Written 26 December 2026 after the owner asked for 3 to 4 ML models side by side on all the participant fields, scored
on accuracy, precision, recall, F1 and the like. Every rule is fixed here before any day is scored.

Inputs   every long and short pair in the participant open interest and volume files, for FII, DII, Pro and
         Client (index futures, stock futures, index calls and puts, stock calls and puts, totals; whatever pairs
         the stored table has, matched by name). From the open interest file: each pair's net share
         (long - short) / (long + short) and its change since the previous session. From the volume file: each
         pair's net share of the day's trading, and the participant's share of all trading in that pair. Shares,
         not counts, so lot size changes do not move them. Only files of day t and earlier. No prices.
Targets  for NIFTY and BANKNIFTY, asked on the evening of day t (NSE publishes the files after the close):
           close to close   does day t+1 close above day t's close? (the same near future, the nearest expiry on or
                            after day t+1, for both prices)
           open to close    does day t+1 close above its own open? (the one that can be traded on these files)
         A tie is left out. Neighbours are at most 5 calendar days apart.
Models   logistic regression (ridge 10 on standardised inputs, as participant_study.py)
         random forest (100 trees, depth 4, 20 rows a leaf, square root of the inputs at each split, bootstrap
         rows, 32 quantile bins, seed 7)
         gradient boosted trees (ml.py's BoostedTrees: 100 trees, depth 2, rate 0.05, 20 rows a leaf)
         k nearest neighbours (k 50 on standardised inputs, chance = (ups + 1) / (k + 2))
         No tuning. 4 models, 2 targets, 2 indices: 16 tries.
Fitting  walk forward: the first 750 usable rows only teach; a fit every 20 rows on every earlier row whose answer
         was known that evening.
Rivals   always up; the previous session's direction (yesterday up, say up); the past share of ups (for log loss).
Scores   on the scored days, a chance above one half calls up: accuracy, precision, recall and F1 for up, the same
         for down, ROC AUC, log loss, Brier; Z score of accuracy against always up, (acc - p) / sqrt(p (1 - p) / n),
         with p the share of ups.
Luck     the chance that the forecasts, moved to other days in blocks of 20 (2,000 times), reach the AUC seen.
         Holm's correction over the 16 tries plus 119 earlier tries on these files (nse_ml_study 4, nse_ml_retry 3,
         participant_study 109, its hints 3).
Pass     AUC above 0.5 in both halves of the scored days, accuracy above both always up and previous direction,
         and the corrected chance under 5%.
Trade    open to close only, information: buy at the open when the chance is above one half, else sell, out at the
         close, 0.053% a round trip. The seven figures, and always buy.
Days     dev only: 26 Dec 2014 to 14 Nov 2024, read before (reused). 18 Nov 2024 to 9 Jul 2025 is never read.
         Newer days are read only for a try that passes, as participant_study.py does.

Prints counts, rates and scores only. Run: python -m engine.participant_ml OUTPUT.json
"""
from __future__ import annotations

import io
import json
import math
import sys

import numpy as np
import pyarrow.parquet as pq

from .forecasting.evaluation import clean, holm
from .lake import Lake
from .ml import BoostedTrees
from .participant_study import (COST, DEV, FAR, NEW, NEW_WARM, REFIT, TRAIN, WHO, _check_span, _key, load_futures,
                                logistic_fit, logistic_predict, trades)

INDICES = ("NIFTY", "BANKNIFTY")
TARGETS = ("close to close", "open to close")
MODELS = ("logistic regression", "random forest", "boosted trees", "nearest neighbours")
EARLIER_TRIES, PASS, SHUFFLES, BLOCK = 119, 0.05, 2000, 20
FOREST = dict(trees=100, depth=4, leaf=20, bins=32, seed=7)
BOOST = dict(trees=100, depth=2, learning_rate=0.05, min_leaf=20)
K = 50
META = {"session_date", "report", "client_type", "published"}


# ------------------------------------------------------------------ data
def load_people(lake: Lake, spans) -> tuple[dict, list]:
    """{report: {day: {who: row}}} with every stored column, and the long and short pairs found by name."""
    raw = lake.store.get("nse/participant/data.parquet")
    if raw is None:
        raise SystemExit("nse/participant/data.parquet is not stored")
    table = pq.ParquetFile(io.BytesIO(raw))
    names = [n for n in table.schema_arrow.names if n not in META]
    pairs = sorted((n, n.replace("long", "short")) for n in names if "long" in n and n.replace("long", "short") in names)
    out = {"oi": {}, "volume": {}}
    for a, b in spans:
        _check_span(a, b)
        t = pq.read_table(io.BytesIO(raw), columns=["session_date", "report", "client_type"] + names,
                          filters=[("session_date", ">=", a), ("session_date", "<=", b)])
        for r in t.to_pylist():
            if r["report"] in out:
                out[r["report"]].setdefault(r["session_date"], {})[r["client_type"]] = r
    return out, pairs


def _num(row, key):
    v = (row or {}).get(key)
    return float(v) if v is not None else math.nan


def features(dates: list, people: dict, pairs: list, empty_is_zero: bool = False) -> tuple[np.ndarray, list]:
    """`empty_is_zero` (participant_combo.py's repair only): a participant holding nothing in a pair has a net share
    of 0, not a missing one."""
    oi, vol = people["oi"], people["volume"]
    cols, names = [], []
    near = np.array([False] + [(dates[i] - dates[i - 1]).days <= FAR for i in range(1, len(dates))])
    with np.errstate(divide="ignore", invalid="ignore"):
        for who in WHO:
            for lo, sh in pairs:
                label = lo.replace("_long", "").replace("long", "")
                L = np.array([_num(oi.get(d, {}).get(who), lo) for d in dates])
                S = np.array([_num(oi.get(d, {}).get(who), sh) for d in dates])
                net = np.where(L + S > 0, (L - S) / (L + S), 0.0 if empty_is_zero else np.nan)
                net = np.where(np.isfinite(L) & np.isfinite(S), net, np.nan)
                chg = np.r_[np.nan, net[1:] - net[:-1]]
                cols += [net, np.where(near, chg, np.nan)]
                names += [f"{who} oi net {label}", f"{who} oi net change {label}"]
                vL = np.array([_num(vol.get(d, {}).get(who), lo) for d in dates])
                vS = np.array([_num(vol.get(d, {}).get(who), sh) for d in dates])
                tL = np.array([_num(vol.get(d, {}).get("TOTAL"), lo) for d in dates])
                tS = np.array([_num(vol.get(d, {}).get("TOTAL"), sh) for d in dates])
                vnet = np.where(vL + vS > 0, (vL - vS) / (vL + vS), 0.0 if empty_is_zero else np.nan)
                cols += [np.where(np.isfinite(vL) & np.isfinite(vS), vnet, np.nan),
                         np.where(tL + tS > 0, (vL + vS) / (tL + tS), np.nan)]
                names += [f"{who} volume net {label}", f"{who} volume share {label}"]
    X = np.column_stack(cols)
    keep = np.isfinite(X).mean(axis=0) >= 0.9          # a field missing on over 10% of days is dropped (counted)
    return X[:, keep], [n for n, k in zip(names, keep) if k]


def targets(dates: list, bars: dict) -> dict:
    n = len(dates)
    out = {k: np.full(n, np.nan) for k in TARGETS + ("move", "open", "previous")}
    for t in range(n):
        if t + 1 >= n or (dates[t + 1] - dates[t]).days > FAR:
            continue
        k1, ok = _key(bars, dates[t + 1])
        nb = bars.get(dates[t + 1], {}).get(k1) if ok else None
        if not nb:
            continue
        o, _, _, c = nb
        out["move"][t], out["open"][t] = c - o, o
        if c != o:
            out["open to close"][t] = float(c > o)
        before = bars.get(dates[t], {}).get(k1)
        if before and c != before[3]:
            out["close to close"][t] = float(c > before[3])
        if t > 0 and (dates[t] - dates[t - 1]).days <= FAR:      # day t's own direction, known that evening
            kt, okt = _key(bars, dates[t])
            now, prev = bars.get(dates[t], {}).get(kt), bars.get(dates[t - 1], {}).get(kt)
            if okt and now and prev and now[3] != prev[3]:
                out["previous"][t] = float(now[3] > prev[3])
            if okt and now and now[3] != now[0]:
                out.setdefault("previous open to close", np.full(n, np.nan))[t] = float(now[3] > now[0])
    out.setdefault("previous open to close", np.full(n, np.nan))
    return out


# ------------------------------------------------------------------ models
def _bin(X: np.ndarray, edges: list) -> np.ndarray:
    return np.column_stack([np.searchsorted(e, X[:, j], side="right") for j, e in enumerate(edges)]).astype(np.int64)


def forest_fit(X: np.ndarray, y: np.ndarray, trees=100, depth=4, leaf=20, bins=32, seed=7):
    rng = np.random.default_rng(seed)
    n, f = X.shape
    edges = [np.unique(np.quantile(X[:, j], np.linspace(0, 1, bins + 1)[1:-1])) for j in range(f)]
    Xb = _bin(X, edges)
    B = bins + 1
    m = max(1, int(round(math.sqrt(f))))
    out = []
    for _ in range(trees):
        rows = rng.integers(0, n, n)
        xb, yy = Xb[rows], y[rows]
        node = np.zeros(n, dtype=np.int64)
        splits = {}                                   # node id: (feature, bin): go right when bin > threshold
        for d in range(depth):
            for nid in np.unique(node):
                here = node == nid
                cnt = here.sum()
                if cnt < 2 * leaf:
                    continue
                ups_all = yy[here].sum()
                best = (0.0, None)
                parent = ups_all * (cnt - ups_all) / cnt
                for j in rng.choice(f, m, replace=False):
                    c = np.bincount(xb[here, j], minlength=B).cumsum()
                    u = np.bincount(xb[here, j], weights=yy[here], minlength=B).cumsum()
                    left_n, left_u = c[:-1], u[:-1]
                    right_n, right_u = cnt - left_n, ups_all - left_u
                    ok = (left_n >= leaf) & (right_n >= leaf)
                    if not ok.any():
                        continue
                    with np.errstate(divide="ignore", invalid="ignore"):
                        g = parent - left_u * (left_n - left_u) / left_n - right_u * (right_n - right_u) / right_n
                    g = np.where(ok, g, -np.inf)
                    k = int(np.argmax(g))
                    if g[k] > best[0]:
                        best = (float(g[k]), (int(j), k))
                if best[1] is None:
                    continue
                j, k = best[1]
                splits[int(nid)] = (j, k)
                go = here & (xb[:, j] > k)
                node[go] = node[go] * 2 + 2
                node[here & ~go] = node[here & ~go] * 2 + 1
        leaves = {int(v): (yy[node == v].sum() + 1) / ((node == v).sum() + 2) for v in np.unique(node)}
        out.append((splits, leaves))
    return edges, out


def forest_predict(model, X: np.ndarray) -> np.ndarray:
    edges, trees = model
    Xb = _bin(X, edges)
    total = np.zeros(len(X))
    for splits, leaves in trees:
        node = np.zeros(len(X), dtype=np.int64)
        for _ in range(64):
            moving = np.array([int(v) in splits for v in node])
            if not moving.any():
                break
            for v in np.unique(node[moving]):
                j, k = splits[int(v)]
                at = node == v
                go = at & (Xb[:, j] > k)
                node[go] = v * 2 + 2
                node[at & ~go] = v * 2 + 1
        total += np.array([leaves.get(int(v), 0.5) for v in node])
    return total / len(trees)


def knn_predict(X: np.ndarray, y: np.ndarray, new: np.ndarray, k: int = K) -> np.ndarray:
    mu, sd = X.mean(axis=0), X.std(axis=0)
    sd = np.where(sd > 0, sd, 1.0)
    A, Bn = (X - mu) / sd, (new - mu) / sd
    d = (Bn ** 2).sum(1)[:, None] - 2 * Bn @ A.T + (A ** 2).sum(1)[None, :]
    nearest = np.argpartition(d, min(k, len(y) - 1), axis=1)[:, :k]
    return (y[nearest].sum(1) + 1) / (k + 2)


def fit_predict(model: str, X, y, new):
    if model == "logistic regression":
        return logistic_predict(logistic_fit(X, y), new)
    if model == "random forest":
        return forest_predict(forest_fit(X, y, **FOREST), new)
    if model == "boosted trees":
        return np.clip(BoostedTrees(X, y, **BOOST).predict(new), 0.01, 0.99)
    if model == "nearest neighbours":
        return knn_predict(X, y, new)
    raise ValueError(model)


def walk(X, y, model, first=TRAIN):
    """Rows are in date order and one session apart in answer time: a block from row a learns rows before a."""
    out = np.full(len(y), np.nan)
    for a in range(first, len(y), REFIT):
        rows = slice(a, min(a + REFIT, len(y)))
        out[rows] = fit_predict(model, X[:a], y[:a], X[rows])
    return out


# ------------------------------------------------------------------ scores
def auc(p: np.ndarray, y: np.ndarray) -> float:
    pos, neg = y > 0.5, y < 0.5
    if not pos.any() or not neg.any():
        return math.nan
    ranks = np.empty(len(p))
    order = np.argsort(p, kind="mergesort")
    ranks[order] = np.arange(1, len(p) + 1)
    for v in np.unique(p):                            # ties share their average rank
        m = p == v
        if m.sum() > 1:
            ranks[m] = ranks[m].mean()
    return float((ranks[pos].sum() - pos.sum() * (pos.sum() + 1) / 2) / (pos.sum() * neg.sum()))


def classes(call: np.ndarray, y: np.ndarray) -> dict:
    out = {"accuracy": float((call == y).mean())}
    for name, side in (("up", 1.0), ("down", 0.0)):
        tp = float(((call == side) & (y == side)).sum())
        said, real = float((call == side).sum()), float((y == side).sum())
        prec = tp / said if said else math.nan
        rec = tp / real if real else math.nan
        f1 = 2 * prec * rec / (prec + rec) if said and real and prec + rec > 0 else math.nan
        out |= {f"precision {name}": prec, f"recall {name}": rec, f"F1 {name}": f1}
    return out


def block_chance(p: np.ndarray, y: np.ndarray, seen: float, shuffles: int = SHUFFLES, seed: int = 0) -> float:
    rng = np.random.default_rng(seed)
    n = len(p)
    blocks = [np.arange(a, min(a + BLOCK, n)) for a in range(0, n, BLOCK)]
    hits = 0
    for _ in range(shuffles):
        order = np.concatenate([blocks[i] for i in rng.permutation(len(blocks))])
        hits += auc(p[order], y) >= seen - 1e-12
    return (1 + hits) / (1 + shuffles)


def score(p, y, prev, move, open_, dates, idx) -> dict:
    call = (p > 0.5).astype(float)
    n, half = len(y), len(y) // 2
    up = float(y.mean())
    out = {"days": n, "from": dates[idx[0]].isoformat(), "to": dates[idx[-1]].isoformat(), "share up": up,
           **classes(call, y), "calls up": float(call.mean()), "AUC": auc(p, y),
           "AUC first half": auc(p[:half], y[:half]), "AUC second half": auc(p[half:], y[half:]),
           "log loss": float(-np.mean(y * np.log(np.clip(p, 1e-6, 1)) + (1 - y) * np.log(np.clip(1 - p, 1e-6, 1)))),
           "brier": float(np.mean((p - y) ** 2))}
    out["Z score vs always up"] = (out["accuracy"] - up) / math.sqrt(up * (1 - up) / n)
    out["always up"] = classes(np.ones(n), y)
    ok = np.isfinite(prev)
    out["previous direction"] = classes(prev[ok], y[ok]) | {"days": int(ok.sum())}
    out["accuracy, own days of previous direction"] = float((call[ok] == y[ok]).mean())
    out["chance"] = block_chance(p, y, out["AUC"], SHUFFLES)
    if move is not None:
        side = np.where(call > 0, 1.0, -1.0)
        out["trade"] = trades(side * move - COST * open_, open_, n) | {"buys": int(call.sum())}
        out["always buy"] = trades(move - COST * open_, open_, n)
    out["beats"] = bool(out["AUC first half"] > 0.5 and out["AUC second half"] > 0.5
                        and out["accuracy"] > out["always up"]["accuracy"]
                        and out["accuracy, own days of previous direction"] > out["previous direction"]["accuracy"])
    return out


def run(dates, X, T, scored, first=None, only=None) -> dict:
    res = {}
    for name, t in T.items():
        for target in TARGETS:
            y = t[target]
            prev = t["previous"] if target == "close to close" else t["previous open to close"]
            keep = np.isfinite(y) & np.isfinite(X).all(axis=1)
            idx = np.flatnonzero(keep)
            start = TRAIN if first is None else int(np.searchsorted(idx, first))
            for model in MODELS:
                key = f"{name} | {target} | {model}"
                if only is not None and key not in only:
                    continue
                if len(idx) <= start + REFIT:
                    res[key] = {"usable": int(len(idx)), "note": "too few rows", "beats": False, "chance": 1.0}
                    continue
                p = walk(X[idx], y[idx], model, start)
                s = (np.arange(len(idx)) >= start) & scored[idx] & np.isfinite(p)
                trade = target == "open to close"
                res[key] = {"usable": int(len(idx))} | score(
                    p[s], y[idx][s], prev[idx][s], t["move"][idx][s] if trade else None,
                    t["open"][idx][s] if trade else None, dates, idx[s])
    return res


def mark(res: dict, earlier: int) -> None:
    keys = list(res)
    adj = holm([res[k].get("chance", 1.0) for k in keys] + [1.0] * earlier)
    for k, a in zip(keys, adj):
        res[k]["chance after correction"] = a
        res[k]["passes"] = bool(res[k].get("beats") and a < PASS)


def build(lake: Lake, spans):
    people, pairs = load_people(lake, spans)
    dates = sorted(d for d, rows in people["oi"].items() if all(w in rows for w in WHO))
    X, names = features(dates, people, pairs)
    T = {s: targets(dates, load_futures(lake, s, spans)) for s in INDICES}
    return dates, X, names, T, pairs


def study(lake: Lake) -> dict:
    dates, X, names, T, pairs = build(lake, (DEV,))
    out = {"days": len(dates), "first": dates[0].isoformat(), "last": dates[-1].isoformat(),
           "pairs found": [p[0] for p in pairs], "inputs": len(names), "input names": names}
    dev = run(dates, X, T, np.ones(len(dates), bool))
    mark(dev, EARLIER_TRIES)
    out |= {"tries": len(dev), "earlier tries counted": EARLIER_TRIES, "dev": dev,
            "dev passes": [k for k, r in dev.items() if r["passes"]]}
    if out["dev passes"]:
        dates, X, names2, T, _ = build(lake, (DEV, NEW))
        if names2 == names:
            d = np.array(dates)
            first = int(np.searchsorted(d, NEW[0])) + NEW_WARM
            new = run(dates, X, T, d >= dates[min(first, len(dates) - 1)], first, set(out["dev passes"]))
            mark(new, 0)
            out |= {"new": new, "new passes": [k for k, r in new.items() if r["passes"]]}
        else:
            out["new"] = "inputs differ on newer days; not scored"
    return out


def main(argv: list[str]) -> None:
    result = clean(study(Lake.from_env()))
    with open(argv[0], "w") as f:
        json.dump(result, f, indent=1)
    print(json.dumps({k: v for k, v in result.items() if k not in ("dev", "new")}, indent=1))
    for stage in ("dev", "new"):
        part = result.get(stage)
        if not isinstance(part, dict):
            continue
        for k, r in part.items():
            print(stage, "|", k, "|", json.dumps({x: y for x, y in r.items()}, separators=(",", ":")))


if __name__ == "__main__":
    main(sys.argv[1:])
