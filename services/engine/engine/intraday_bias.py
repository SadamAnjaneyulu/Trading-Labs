"""Does the time of day move the price? Tests every 5 minute slot of the UTC day for a repeatable bias.

    python -m engine.intraday_bias BTC-USD 2026-12-21

The plan is fixed here, before any result is seen:

  study year     365 UTC days ending on the given day. Every test is made on this year.
  earlier years  the 3 years before it. Read only to check what the study year found, never to choose.

  slot       288   mean return of each 5 minute slot
  up rate    288   how often each slot closes up
  hold      1440   enter at each slot, hold 15, 30, 60, 120 or 240 minutes
  weekday    168   each hour of each weekday
  follow      26   sign of the last 5 minutes against the next 5 (all day and by hour), and the same slot yesterday against today

Returns run from open to open. Each test asks if a time differs from the average time, so the year's trend is taken out.
Luck is measured by giving whole days (weeks for `weekday`) random signs 10,000 times and keeping the largest |t| of the
family each time. This keeps each slot's own volatility and the links between overlapping tests. A test passes when its
family-wide p is under 1% (5 families, 5% overall). It is confirmed when the earlier years agree in sign with a one sided
p under 5% divided by the number of passes. Costs are compared afterwards and do not decide a pass.
"""
from __future__ import annotations

import json
import math
import sys
from datetime import date, datetime, timedelta, timezone

import numpy as np

SLOTS = 288
HOLDS = (3, 6, 12, 24, 48)              # in 5 minute bars
DRAWS = 10_000
PASS = 0.01
DAYS, EARLIER = 365, 1096
FEWEST = 20                             # a time seen on fewer days (or weeks) than this is not tested


def grid(ts_us: np.ndarray, opens: np.ndarray, first: date, days: int) -> np.ndarray:
    """Opens on a complete 5 minute grid with one extra day at the end; a missing bar is NaN."""
    t0 = int(datetime(first.year, first.month, first.day, tzinfo=timezone.utc).timestamp() * 1e6)
    at = (np.asarray(ts_us, "int64") - t0) // 300_000_000
    out = np.full((days + 1) * SLOTS, np.nan)
    ok = (at >= 0) & (at < len(out))
    out[at[ok]] = np.asarray(opens, float)[ok]
    return out


def forward(o: np.ndarray, k: int, days: int) -> np.ndarray:
    """Return in bps from each slot's open to the open k bars later, days x 288."""
    n = days * SLOTS
    return ((o[k:n + k] / o[:n] - 1) * 1e4).reshape(days, SLOTS)


def tstat(x: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    n = np.sum(~np.isnan(x), axis=0)
    m = np.nanmean(x, axis=0)
    se = np.nanstd(x, axis=0, ddof=1) / np.sqrt(n)
    return m, se, m / se


def luck(x: np.ndarray, draws: int, seed: int) -> np.ndarray:
    """Largest |t| in the family for each random draw of row signs."""
    rng = np.random.default_rng(seed)
    n = np.sum(~np.isnan(x), axis=0)
    z = np.nan_to_num(x)
    sq = (z * z).sum(axis=0) / n
    out = []
    for i in range(0, draws, 500):
        s = rng.integers(0, 2, (min(500, draws - i), len(x))) * 2.0 - 1
        m = s @ z / n
        out.append(np.abs(m / np.sqrt((sq - m * m) / (n - 1))).max(axis=1, initial=0, where=n > 1))
    return np.concatenate(out)


def clock(slot: int) -> str:
    return f"{slot % SLOTS // 12:02d}:{slot % 12 * 5:02d}"


def families(o: np.ndarray, first: date, days: int) -> dict[str, tuple[list[str], np.ndarray, np.ndarray]]:
    """name -> labels, raw values, values less the average time. Rows are days or weeks, the unit that is flipped."""
    r = forward(o, 1, days)
    out = {"slot": ([clock(s) for s in range(SLOTS)], r, r - np.nanmean(r))}
    up = np.where(np.isnan(r), np.nan, (r > 0) + 0.5 * (r == 0)) * 100
    out["up rate"] = ([clock(s) for s in range(SLOTS)], up, up - np.nanmean(up))
    held = [forward(o, k, days) for k in HOLDS]
    out["hold"] = ([f"{clock(s)} for {k * 5}m" for k in HOLDS for s in range(SLOTS)], np.hstack(held),
                   np.hstack([h - np.nanmean(h) for h in held]))
    hour = forward(o, 12, days)[:, ::12]
    lead = first.weekday()
    rows = -(-(lead + days) // 7)
    week = np.full((rows * 7, 24), np.nan)
    week[lead:lead + days] = hour
    week = week.reshape(rows, 168)
    names = [f"{d} {h:02d}:00" for d in ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun") for h in range(24)]
    out["weekday"] = (names, week, week - np.nanmean(hour))
    flat = r.ravel()
    last = np.concatenate([[np.nan], flat[:-1]]).reshape(days, SLOTS)
    follow = np.sign(last) * r
    day_ago = np.vstack([np.full(SLOTS, np.nan), r[:-1]])
    seasonal = np.sign(day_ago) * r
    keep = ~np.isnan(seasonal).all(axis=1)
    same = np.full(days, np.nan)
    same[keep] = np.nanmean(seasonal[keep], axis=1)
    f = np.column_stack([np.nanmean(follow, axis=1), np.nanmean(follow.reshape(days, 24, 12), axis=2), same])
    out["follow"] = (["last 5m, all day"] + [f"last 5m, {h:02d}:00" for h in range(24)] + ["same slot yesterday"], f, f)
    return out


def corr(a: np.ndarray, b: np.ndarray, rank: bool = False) -> float:
    if rank:
        a, b = a.argsort().argsort(), b.argsort().argsort()
    return float(np.corrcoef(a, b)[0, 1])


def study(o: np.ndarray, first: date, old: np.ndarray, old_first: date, draws: int = DRAWS) -> dict:
    days, old_days = len(o) // SLOTS - 1, len(old) // SLOTS - 1
    now, before = families(o, first, days), families(old, old_first, old_days)
    res, passed = {}, []
    for i, (name, (labels, raw, x)) in enumerate(now.items()):
        x = np.where(np.sum(~np.isnan(x), axis=0) < FEWEST, np.nan, x)
        if np.isnan(x).all():
            raise ValueError(f"too little history for the {name} tests")
        m, se, t = tstat(x)
        null = luck(x, draws, 100 + i)
        p = (1 + (null[None, :] >= np.abs(t)[:, None]).sum(axis=1)) / (1 + draws)
        p[np.isnan(t)] = 1.0             # not tested, so it cannot pass
        half = len(x) // 2
        bm, _, bt = tstat(before[name][2])
        need = float(np.quantile(null, 1 - PASS))
        res[name] = {
            "tests": int((~np.isnan(t)).sum()), "t_needed_1pct": need, "t_needed_5pct": float(np.quantile(null, 0.95)),
            "typical_luckiest_t": float(np.median(null)), "best_t": float(np.nanmax(np.abs(t))), "best_p": float(p.min()),
            "over_2": int((np.abs(t) > 1.96).sum()),
            "median_size_we_would_catch": float(np.nanmedian((need + 0.84) * se)),
            "sign_agrees_with_earlier": float(np.mean(np.sign(m) == np.sign(bm))),
            "corr_with_earlier": corr(m, bm), "rank_corr_with_earlier": corr(m, bm, True),
            "rows": [{"at": labels[j], "raw": float(np.nanmean(raw[:, j])), "diff": float(m[j]), "se": float(se[j]),
                      "t": float(t[j]), "p": float(p[j]), "h1": float(np.nanmean(x[:half, j])),
                      "h2": float(np.nanmean(x[half:, j])), "earlier": float(bm[j]), "earlier_t": float(bt[j])}
                     for j in range(len(t))]}
        passed += [(name, r) for r in res[name]["rows"] if r["p"] < PASS]
    for _, r in passed:
        one_sided = 0.5 * math.erfc(math.copysign(1, r["t"]) * r["earlier_t"] / math.sqrt(2))
        r["confirmed"] = one_sided < 0.05 / len(passed)
    size = [np.nanmean(np.abs(f["slot"][1]), axis=0) for f in (now, before)]
    return {"days": days, "earlier_days": old_days, "tests": sum(f["tests"] for f in res.values()), "families": res,
            "passed": [{"family": n, **r} for n, r in passed],
            "move_size": {"now": size[0].tolist(), "earlier": size[1].tolist(), "rank_corr": corr(*size, True)},
            "mean_abs_5m": float(np.nanmean(np.abs(now["slot"][1])))}


def _five(lake, symbol: str, a: date, b: date):
    """5 minute bars on the UTC clock (00:00, 00:05, ...) from the stored minutes, read a year at a time. A slot whose
    first minute had no trade still opens on the clock, at its first traded minute's open."""
    import pyarrow as pa
    parts, at = [], a
    while at < b:
        nxt = min(date(at.year + 1, 1, 1), b)
        m = lake.read_bars("coinbase", symbol, "1m", f"{at}T00:00:00+00:00", f"{nxt}T00:00:00+00:00")
        con = lake._con()
        con.register("m", m)
        parts.append(con.execute("""
            SELECT time_bucket(INTERVAL 5 MINUTE, ts) AS ts, arg_min(open, ts) AS open, max(high) AS high,
                   min(low) AS low, arg_max(close, ts) AS close
            FROM m GROUP BY 1 ORDER BY 1""").to_arrow_table())
        at = nxt
    return pa.concat_tables(parts)


def main(symbol: str, last: str) -> None:
    from .lake import Lake
    lake = Lake.from_env()
    end = date.fromisoformat(last) + timedelta(days=1)
    first, old_first = end - timedelta(days=DAYS), end - timedelta(days=DAYS + EARLIER)

    def load(a: date, b: date, tf: str = "5m"):
        # Coinbase spot bars stored by coinbase.py. 5 minute bars are built from the stored minutes.
        lo, hi = f"{a}T00:00:00+00:00", f"{b}T00:00:00+00:00"
        t = lake.read_bars("coinbase", symbol, "1m", lo, hi) if tf == "1m" else _five(lake, symbol, a, b)
        return t["ts"].cast("int64").to_numpy(), t["open"].to_numpy(), t["close"].to_numpy()

    ts, op, cl = load(old_first, end + timedelta(days=1))       # windows that start late on the last day end on the next
    o, old = grid(ts, op, first, DAYS), grid(ts, op, old_first, EARLIER)
    one_ts, one_op, _ = load(end - timedelta(days=30), end, "1m")
    want = dict(zip(ts.tolist(), op.tolist()))
    same = [want.get(a) == b for a, b in zip(one_ts.tolist(), one_op.tolist()) if a % 300_000_000 == 0]
    out = study(o, first, old, old_first)
    n, m = DAYS * SLOTS, EARLIER * SLOTS
    out |= {"symbol": symbol, "first": str(first), "last": last, "earlier_first": str(old_first),
            "bars_missing": int(np.isnan(o[:n]).sum()), "earlier_bars_missing": int(np.isnan(old[:m]).sum()),
            "opens_equal_1m": f"{sum(same)} of {len(same)}", "price_first": float(o[0]), "price_last": float(o[n]),
            "earlier_price_first": float(old[0])}
    print("RESULT " + json.dumps(out, separators=(",", ":"), default=float))


if __name__ == "__main__":
    main(*sys.argv[1:3])
