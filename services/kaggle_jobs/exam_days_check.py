"""Do two groups of stocks give two exams, or the same exam twice? Temporary measurement for the final exam plan.

Reads prices of the days ideas are built on only (before 18 November 2024). Four plain rules trade every stock, and
the groups' daily results are compared. Nothing is ranked or picked. Of later days it counts dates, no price.
"""
import itertools
import random
import sys
from concurrent.futures import ProcessPoolExecutor
from datetime import date

import numpy as np

import engine.api  # noqa: F401  (sets up the import order the engine needs)
from engine.backtest import Execution, simulate
from engine.groww_history import INSTRUMENTS_URL
from engine.lake import Lake
from engine.universe import HOURS, _get, clock_bars, stored_stocks

END, SIZE, GROUPS = "2024-11-15", 50, 4
BASE = {"direction": "both", "intraday": True, "stop_type": "none", "stop_value": 0.0, "target_type": "none", "target_value": 0.0}
RULES = {
    "breakout 15m 2R": ("opening_range_breakout", BASE | {"range_bars": 3, "stop_type": "range", "target_type": "r", "target_value": 2.0}),
    "breakout 30m 3R": ("opening_range_breakout", BASE | {"range_bars": 6, "stop_type": "range", "target_type": "r", "target_value": 3.0}),
    "band fade 20, 2": ("band_fade", BASE | {"length": 20, "mult": 2.0, "target_type": "mid"}),
    "gap fade 0.5%": ("gap", BASE | {"gap_pct": 0.5, "mode": "fade"}),
}
EX = Execution(1.0, 1.0, 0.0, 0.0, "stop_first", 1.0, 252, 0.063)


def one(symbol: str):
    try:
        b, _ = clock_bars(Lake.from_env().read_bars("nse", symbol, "1m", end=END, hours=HOURS), 5)
        assert max(b.session_date) < date(2024, 11, 18)
        first, last = b.session_bounds()
        out = {}
        for name, (template, p) in RULES.items():
            day: dict[int, float] = {}
            for t, d in simulate(template, p, b, EX, first, last)[0]:
                day[t.day.toordinal()] = day.get(t.day.toordinal(), 0.0) + t.pnl / abs(d["entry"])
            out[name] = day
        return symbol, [d.toordinal() for d in b.session_date], out
    except Exception as e:
        return symbol, None, f"{type(e).__name__}: {e}"


def main():
    lake = Lake.from_env()
    for market, symbol in (("nse", "NIFTY"), ("nse", "BANKNIFTY"), ("bse", "SENSEX")):
        days = sorted(set(lake.read_bars(market, symbol, "1m", hours=HOURS)["session_date"].to_pylist()))
        span = lambda a, z: sum(a <= d <= z for d in days)
        print(symbol, days[0], days[-1], "| before 18 Nov 2024:", span(days[0], date(2024, 11, 17)), "| 18 Nov 2024 to 9 Jul 2025:", span(date(2024, 11, 18), date(2025, 7, 9)),
              "| 10 Jul 2025 to 31 Mar 2026:", span(date(2025, 7, 10), date(2026, 3, 31)), "| from 1 Apr 2026:", span(date(2026, 4, 1), days[-1]), flush=True)
    stocks = stored_stocks(lake, _get(INSTRUMENTS_URL))
    print(len(stocks), "stocks stored")
    picked = random.Random(7).sample(stocks, 320)
    with ProcessPoolExecutor(4) as pool:
        rows = list(pool.map(one, picked))
    bad = [r for r in rows if r[1] is None]
    print(len(bad), "failed", bad[:3])
    start = date(2021, 1, 1).toordinal()
    good = [r for r in rows if r[1] and r[1][0] <= start]
    print(len(good), "of", len(picked), "have prices from the start of 2021 or earlier")
    calendar = sorted({d for r in good for d in r[1] if d >= start})
    print(len(calendar), "days compared")
    if len(good) < SIZE * 2:
        sys.exit("too few stocks")
    size = min(SIZE, len(good) // GROUPS)
    table = {n: np.array([[r[2][n].get(d, 0.0) for d in calendar] for r in good]) for n in RULES}
    groups = [range(i * size, (i + 1) * size) for i in range(GROUPS)]
    daily = {n: [m[list(g)].mean(axis=0) for g in groups] for n, m in table.items()}
    print("group size", size)
    corr = lambda x, y: float(np.corrcoef(x, y)[0, 1])
    pairs = [(i, j) for i in range(GROUPS) for j in range(GROUPS) if i != j]
    print("correlation of daily results between two different groups of stocks:")
    for a, c in itertools.combinations_with_replacement(RULES, 2):
        v = [corr(daily[a][i], daily[c][j]) for i, j in pairs]
        print(f"  {a} / {c}: {np.mean(v):.2f} (from {min(v):.2f} to {max(v):.2f})")
    print("average correlation between two single stocks, same rule:")
    for n, m in table.items():
        keep = m[m.std(axis=1) > 0]
        k = np.corrcoef(keep)
        print(f"  {n}: {k[np.triu_indices(len(k), 1)].mean():.3f}")


if __name__ == "__main__":
    main()
