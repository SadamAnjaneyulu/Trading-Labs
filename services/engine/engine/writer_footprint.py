"""Does what option writers hold in Nifty and Bank Nifty say anything the move size forecast cannot: the direction
to expiry, where expiry settles, which side breaks? Three questions asked of the same expiry cycles. The rules below
were committed before any run read an outcome. A change after a result has been seen is a new try, and is counted.

Data      NSE's daily index F&O files in the lake (nse/fo_index), NIFTY and BANKNIFTY. Nothing on or after 18 Nov
          2024 is read. Sensex options trade on BSE and are not stored. One row per contract per day, so nothing here
          is intraday.
Cycles    As option_selling.py: weekly (every option expiry once weeklies exist: Bank Nifty from 2016, Nifty from
          2019) and monthly (every futures expiry). Measured at the close of the first session after the previous
          expiry, scored at the expiry day's closing level S (put call parity on the expiring options' last trades,
          where both traded; this matched the same expiry's future within 1 basis point, run 51834141628). Four series: index x cycle. No two cycles of a series overlap.
At entry  From that day's chain of the traded expiry, closes and open interest only:
          F    forward, K + C - P at the strike where call and put are nearest (both traded).
          M    move size: F x sqrt(point in time HAR holding forecast), as in option_selling.py.
          skew put implied vol at the traded put nearest F - M less call implied vol at the traded call nearest
               F + M, over the at the money implied vol (Black, no discounting, from closes).
          pcr  log of put open interest over call open interest, strikes within F +/- 2M.
          dpcr log of (put OI added that day + 1) over (call OI added that day + 1), same strikes, floored at zero.
          walls  call wall: the strike at or above F with the most call OI; put wall: the strike at or below F with
               the most put OI. Max pain: the listed strike where option holders would be paid least at expiry.
Return    r = log(S / F) / (M / F): the move to expiry in forecast moves, so size is taken out and only side is left.

1 Direction to expiry. Tries: skew, pcr, dpcr, and all three together, on each series (16).
          Walk forward: for each cycle, fit a line of r on the predictors' z scores (z from earlier cycles only),
          no intercept, on every earlier cycle whose expiry is before this entry (at least 60). Call up if the fit
          says above zero, down if below. Trade: the future from entry to expiry in that direction, cost 0.053% a
          round trip (as nse_ml_study.py). Chance: bootstrap of the mean of call x r (10,000).
          Pass: Holm chance < 5%; hit rate above the share of up cycles; return above always long; return above
          zero in both halves of the called cycles.
2 Where expiry settles. Tries on each series: walls hold, pull to max pain (8).
          walls hold: share of expiries settling between the two walls, less what the options priced for it
          (each wall's own implied vol, Black), against the same measure for mirror strikes (call side at F plus the
          put wall's distance, put side at F less the call wall's distance, nearest listed). Chance: bootstrap of the
          mean paired difference (10,000). Pass: Holm chance < 5% and the excess above zero in both halves.
          pull to max pain: mean of sign(max pain - F) x r. Trade: the future toward max pain, same cost.
          Pass: as direction.
3 Which side breaks, among cycles that settle beyond a wall. Tries on each series (4).
          Rival: a fitted logistic line on the log of the distance ratio, log((call wall - F) / (F - put wall)).
          Candidate: the same plus the log of call wall OI over put wall OI. Both walk forward on earlier breaks
          (at least 40). Chance: bootstrap of the mean log loss gain over the rival (10,000).
          Pass: Holm chance < 5%, gain above zero in both halves.
Fix       The first run (51833511700) read S from the expiring options' settle prices. Those are not intrinsic values
          in these files (off by 2% to 3% against the futures), so every result in it is void. Found because the
          index ended above its forward in only 30% of cycles. No rule was changed; the same 28 tries run again.
Count     All 28 tries are corrected together (Holm). Earlier tries on these files (nse_ml_study.py, 4) are named
          beside the result; none of them were option chain features at expiry.
Metrics   Where a trade exists: total trades, win rate, profit factor, Sharpe (scaled by cycles a year), return
          (sum of trade returns, %), max drawdown (% points), trades a day.

Run: python -m engine.writer_footprint OUTPUT.json   (prints totals only; this repository is public)
"""
from __future__ import annotations

import json
import math
import sys
from datetime import date

import numpy as np

from . import option_selling as os_
from .lake import Lake
from .nextday import har_forecast

COST = 0.00053
MIN_FIT, MIN_BREAKS = 60, 40
DRAWS = 10_000
LUCK = 0.05
PRIOR_TRIES = 4
PREDICTORS = ("skew", "pcr", "dpcr")
SETS = {"skew": ("skew",), "pcr": ("pcr",), "dpcr": ("dpcr",), "all three": PREDICTORS}


# ------------------------------------------------------------------ pricing
def _N(x: float) -> float:
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def black(F: float, K: float, sd: float, call: bool) -> float:
    if sd <= 0:
        return max(F - K, 0.0) if call else max(K - F, 0.0)
    d1 = (math.log(F / K) + sd * sd / 2) / sd
    c = F * _N(d1) - K * _N(d1 - sd)
    return c if call else c - (F - K)


def implied_sd(price: float, F: float, K: float, call: bool) -> float | None:
    """Total standard deviation (vol x sqrt of time) that Black needs for this price; None if out of reach."""
    intrinsic = max(F - K, 0.0) if call else max(K - F, 0.0)
    if not price > intrinsic:
        return None
    lo, hi = 1e-5, 2.0
    if black(F, K, hi, call) < price:
        return None
    for _ in range(80):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if black(F, K, mid, call) < price else (lo, mid)
    return (lo + hi) / 2


def above(F: float, K: float, sd: float) -> float:
    """Chance under Black that the expiry price ends above K."""
    return _N((math.log(F / K) - sd * sd / 2) / sd)


# ------------------------------------------------------------------ one cycle's numbers
def nearest_listed(chain: dict, target: float) -> float:
    return min(chain, key=lambda k: (abs(k - target), k))


def features(chain: dict, F: float, M: float) -> dict | None:
    def leg(k, r):
        return chain.get(k, {}).get(r)

    atm = nearest_listed(chain, F)
    pc, cc = os_.pick(chain, "P", F - M, below=F), os_.pick(chain, "C", F + M, above=F)
    a_c, a_p = leg(atm, "C"), leg(atm, "P")
    if pc is None or cc is None or a_c is None or a_p is None:
        return None
    sd_p, sd_c = implied_sd(pc[1], F, pc[0], False), implied_sd(cc[1], F, cc[0], True)
    sd_a = implied_sd(a_c[0] if atm >= F else a_p[0], F, atm, atm >= F)
    if not (sd_p and sd_c and sd_a):
        return None
    near = [k for k in chain if abs(k - F) <= 2 * M]
    oi = lambda r, ks, i: sum(max(chain[k][r][i], 0.0) for k in ks if r in chain[k] and np.isfinite(chain[k][r][i]))
    put_oi, call_oi = oi("P", near, 3), oi("C", near, 3)
    if not (put_oi > 0 and call_oi > 0):
        return None
    put_add, call_add = oi("P", near, 4), oi("C", near, 4)
    ups = [k for k in chain if k >= F and "C" in chain[k] and np.isfinite(chain[k]["C"][3])]
    downs = [k for k in chain if k <= F and "P" in chain[k] and np.isfinite(chain[k]["P"][3])]
    if not ups or not downs:
        return None
    cw = max(ups, key=lambda k: (chain[k]["C"][3], -k))
    pw = max(downs, key=lambda k: (chain[k]["P"][3], k))
    if not (chain[cw]["C"][3] > 0 and chain[pw]["P"][3] > 0) or cw <= pw:
        return None
    ks = sorted(chain)
    pay = lambda s: sum(max(s - k, 0) * max(chain[k].get("C", (0, 0, 0, 0))[3], 0) +
                        max(k - s, 0) * max(chain[k].get("P", (0, 0, 0, 0))[3], 0) for k in ks
                        if np.isfinite(chain[k].get("C", (0, 0, 0, 0))[3]) and np.isfinite(chain[k].get("P", (0, 0, 0, 0))[3]))
    max_pain = min(ks, key=pay)
    walls = {}
    for name, kc, kp in (("walls", cw, pw), ("mirror", nearest_listed(chain, F + (F - pw)), nearest_listed(chain, F - (cw - F)))):
        call, put = leg(kc, "C"), leg(kp, "P")
        sc = implied_sd(call[0], F, kc, True) if call and call[0] > 0 and kc > F else None
        sp = implied_sd(put[0], F, kp, False) if put and put[0] > 0 and kp < F else None
        walls[name] = (kc, kp, (1 - above(F, kc, sc) - (1 - above(F, kp, sp))) if sc and sp else None)
    return {"skew": (sd_p - sd_c) / sd_a, "pcr": math.log(put_oi / call_oi),
            "dpcr": math.log((max(put_add, 0) + 1) / (max(call_add, 0) + 1)),
            "call_wall": cw, "put_wall": pw, "call_wall_oi": chain[cw]["C"][3], "put_wall_oi": chain[pw]["P"][3],
            "max_pain": max_pain, "walls": walls}


def build(book: os_.Book) -> dict:
    sessions, var = os_.day_variances(book)
    har = har_forecast(var)
    pos = {d: i for i, d in enumerate(sessions)}
    out = {}
    for kind, cyc in os_.cycles(book, sessions).items():
        rows, dropped = [], {"not usable": 0, "no features": 0}
        for entry, expiry in cyc:
            if expiry not in pos:
                dropped["not usable"] += 1
                continue
            i, j = pos[entry], pos[expiry]
            past = slice(i - os_.FIXED_PAST + 1, i + 1)
            if i < os_.FIXED_PAST or not np.isfinite(har[i + 1]) or np.isfinite(har[past]).sum() < os_.FIXED_PAST // 2:
                dropped["not usable"] += 1
                continue
            known = np.isfinite(har[past])
            fc = (j - i) * float(har[i + 1]) * float(var[past][known].mean() / har[past][known].mean())
            chain = book.chain(entry, expiry)
            fw = os_.forward(chain) if chain else None
            S = os_.final_price(book.chain(expiry, expiry))
            if fw is None or S is None:
                dropped["not usable"] += 1
                continue
            F, M = fw[0], fw[0] * math.sqrt(fc)
            f = features(chain, F, M)
            if f is None:
                dropped["no features"] += 1
                continue
            rows.append(f | {"entry": entry, "expiry": expiry, "F": F, "M": M, "S": S,
                             "r": math.log(S / F) / (M / F), "ret": math.log(S / F)})
        out[kind] = {"rows": rows, "dropped": dropped, "cycles": len(cyc)}
    return out


# ------------------------------------------------------------------ scoring
def boot_chance(x: np.ndarray, rng) -> float:
    if len(x) < 2:
        return 1.0
    means = x[rng.integers(0, len(x), (DRAWS, len(x)))].mean(axis=1)
    return float((means <= 0).mean())


def trade_metrics(rows: list[dict], calls: np.ndarray, start: int) -> dict:
    """The seven numbers for trading the future in the called direction, entry close to expiry."""
    ret = np.array([r["ret"] for r in rows[start:]])
    c = calls[start:]
    r = np.where(c != 0, c * ret - COST, 0.0)
    taken = c != 0
    t = r[taken]
    if not len(t):
        return {"total_trades": 0}
    span = (rows[-1]["expiry"] - rows[start]["entry"]) / 365.25
    path = np.r_[0.0, np.cumsum(r)]
    lost = -t[t < 0].sum()
    sd = r.std()
    days = (rows[-1]["expiry"] - rows[start]["entry"] + 1) * 5 / 7
    return {"total_trades": int(len(t)), "win_rate": float((t > 0).mean() * 100),
            "profit_factor": float(t[t > 0].sum() / lost) if lost > 0 else None,
            "sharpe": float(r.mean() / sd * math.sqrt(len(r) / span)) if sd > 0 and span > 0 else None,
            "return_pct": float(path[-1] * 100),
            "max_drawdown_pct": float((np.maximum.accumulate(path) - path).max() * 100),
            "trades_per_day": float(len(t) / days) if days else None}


def walk_calls(rows: list[dict], names: tuple) -> tuple[np.ndarray, int]:
    """+1 / -1 for each cycle from a line fitted on earlier cycles only; 0 before there are enough."""
    X = np.array([[r[n] for n in names] for r in rows], dtype=float)
    y = np.array([r["r"] for r in rows])
    calls, start = np.zeros(len(rows)), None
    for t in range(len(rows)):
        done = np.array([rows[s]["expiry"] < rows[t]["entry"] for s in range(t)], dtype=bool)
        if done.sum() < MIN_FIT:
            continue
        mu, sd = X[:t][done].mean(axis=0), X[:t][done].std(axis=0)
        sd[sd == 0] = 1.0
        Z = (X[:t][done] - mu) / sd
        beta = np.linalg.lstsq(Z, y[:t][done], rcond=None)[0]
        calls[t] = float(np.sign(((X[t] - mu) / sd) @ beta))
        start = t if start is None else start
    return calls, (len(rows) if start is None else start)


def judge_direction(rows: list[dict], calls: np.ndarray, start: int, rng) -> dict:
    r = np.array([x["r"] for x in rows[start:]])
    c = calls[start:]
    gain = c * r
    half = len(gain) // 2
    ret = np.array([x["ret"] for x in rows[start:]])
    called = c != 0
    long_return = float((ret - COST).sum() * 100)
    m = trade_metrics(rows, calls, start)
    return {"cycles_scored": int(len(r)), "hit_rate": float(((c * r) > 0)[called].mean() * 100) if called.any() else None,
            "up_share": float((r > 0).mean() * 100) if len(r) else None,
            "chance": boot_chance(gain, rng), "always_long_return_pct": long_return, "metrics": m,
            "halves_pct": [float((np.where(c != 0, c * ret - COST, 0)[a]).sum() * 100)
                           for a in (slice(0, half), slice(half, None))]}


def logistic(X: np.ndarray, y: np.ndarray, steps: int = 30, ridge: float = 1e-3) -> np.ndarray:
    w = np.zeros(X.shape[1])
    for _ in range(steps):
        p = 1 / (1 + np.exp(-(X @ w)))
        g = X.T @ (p - y) + ridge * w
        H = (X * (p * (1 - p))[:, None]).T @ X + ridge * np.eye(X.shape[1])
        w -= np.linalg.solve(H, g)
    return w


def breaks(rows: list[dict], rng) -> dict:
    hit = [r for r in rows if r["S"] > r["call_wall"] or r["S"] < r["put_wall"]]
    if len(hit) <= MIN_BREAKS:
        return {"breaks": len(hit), "scored": 0, "chance": 1.0, "halves": [None, None]}
    up = np.array([float(r["S"] > r["call_wall"]) for r in hit])
    dist = np.array([math.log((r["call_wall"] - r["F"]) / (r["F"] - r["put_wall"])) for r in hit])
    oi = np.array([math.log(r["call_wall_oi"] / r["put_wall_oi"]) for r in hit])
    gains, nearer = [], []
    for t in range(len(hit)):
        done = np.array([hit[s]["expiry"] < hit[t]["entry"] for s in range(t)], dtype=bool)
        if done.sum() < MIN_BREAKS:
            continue
        A = np.c_[np.ones(t), dist[:t]][done]
        B = np.c_[np.ones(t), dist[:t], oi[:t]][done]
        wa, wb = logistic(A, up[:t][done]), logistic(B, up[:t][done])
        pa = 1 / (1 + math.exp(-(np.r_[1, dist[t]] @ wa)))
        pb = 1 / (1 + math.exp(-(np.r_[1, dist[t], oi[t]] @ wb)))
        loss = lambda p: -(up[t] * math.log(max(p, 1e-9)) + (1 - up[t]) * math.log(max(1 - p, 1e-9)))
        gains.append(loss(pa) - loss(pb))
        nearer.append(float((dist[t] < 0) == bool(up[t])) if dist[t] != 0 else 0.5)
    g = np.array(gains)
    half = len(g) // 2
    return {"breaks": len(hit), "up_breaks": int(up.sum()), "scored": len(g),
            "nearer_wall_breaks_pct": float(np.mean(nearer) * 100) if nearer else None,
            "mean_log_loss_gain": float(g.mean()) if len(g) else None, "chance": boot_chance(g, rng),
            "halves": [float(g[:half].mean()), float(g[half:].mean())] if len(g) > 1 else [None, None]}


def settle_tests(rows: list[dict], rng) -> dict:
    pairs = [(float(r["call_wall"] >= r["S"] >= r["put_wall"]) - r["walls"]["walls"][2],
              float(r["walls"]["mirror"][0] >= r["S"] >= r["walls"]["mirror"][1]) - r["walls"]["mirror"][2])
             for r in rows if r["walls"]["walls"][2] is not None and r["walls"]["mirror"][2] is not None]
    d = np.array([a - b for a, b in pairs])
    half = len(d) // 2
    inside = [float(r["call_wall"] >= r["S"] >= r["put_wall"]) for r in rows]
    priced = [r["walls"]["walls"][2] for r in rows if r["walls"]["walls"][2] is not None]
    walls = {"cycles": len(d), "inside_walls_pct": float(np.mean(inside) * 100) if inside else None,
             "priced_inside_pct": float(np.mean(priced) * 100) if priced else None,
             "excess_over_mirror_pct": float(d.mean() * 100) if len(d) else None, "chance": boot_chance(d, rng),
             "halves_pct": [float(d[:half].mean() * 100), float(d[half:].mean() * 100)] if len(d) > 1 else [None, None]}
    calls = np.array([float(np.sign(r["max_pain"] - r["F"])) for r in rows])
    pull = judge_direction(rows, calls, 0, rng)
    return {"walls hold": walls, "pull to max pain": pull}


def holm(ps: list[float]) -> list[float]:
    return os_.holm(ps)


def run(lake: Lake) -> dict:
    rng = np.random.default_rng(11)
    tries, out = [], {"series": {}}
    for s in os_.SYMBOLS:
        book = os_.load(lake, s)
        built = build(book)
        print(f"{s}: {len(book.fut)} sessions read", flush=True)
        for kind in os_.CYCLES:
            rows = built[kind]["rows"]
            key = f"{s} {kind}"
            part = {"cycles": built[kind]["cycles"], "usable": len(rows), "dropped": built[kind]["dropped"],
                    "first_expiry": str(date.fromordinal(719163 + rows[0]["expiry"])) if rows else None,
                    "last_expiry": str(date.fromordinal(719163 + rows[-1]["expiry"])) if rows else None,
                    "direction": {}}
            for name, cols in SETS.items():
                calls, start = walk_calls(rows, cols)
                res = judge_direction(rows, calls, start, rng) if start < len(rows) else {"cycles_scored": 0, "chance": 1.0}
                part["direction"][name] = res
                tries.append((key, "direction", name, res))
            st = settle_tests(rows, rng)
            part["settle"] = st
            tries.append((key, "settle", "walls hold", st["walls hold"]))
            tries.append((key, "settle", "pull to max pain", st["pull to max pain"]))
            part["breaks"] = breaks(rows, rng)
            tries.append((key, "breaks", "OI adds to distance", part["breaks"]))
            out["series"][key] = part
    for (key, study, name, res), p in zip(tries, holm([t[3]["chance"] for t in tries])):
        res["holm_chance"] = p
        if study == "direction" or name == "pull to max pain":
            m, h = res.get("metrics", {}), res.get("halves_pct", [None, None])
            res["passes"] = bool(p < LUCK and res.get("hit_rate") is not None and res["hit_rate"] > res["up_share"]
                                 and (m.get("return_pct") or -1e9) > res["always_long_return_pct"]
                                 and all(x is not None and x > 0 for x in h))
        elif name == "walls hold":
            res["passes"] = bool(p < LUCK and all(x is not None and x > 0 for x in res["halves_pct"]))
        else:
            res["passes"] = bool(p < LUCK and all(x is not None and x > 0 for x in res["halves"]))
    out["tries"] = len(tries)
    out["prior_tries_on_these_files"] = PRIOR_TRIES
    out["passing"] = [f"{k} {st}: {n}" for k, st, n, r in tries if r["passes"]]
    return out


if __name__ == "__main__":
    result = os_._clean(run(Lake.from_env()))
    print(json.dumps(result), flush=True)
    with open(sys.argv[1], "w") as fh:
        json.dump(result, fh, allow_nan=False)
