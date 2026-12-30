"""Every buy minute against every sell minute of the overnight trade (docs/OVERNIGHT.md).

Asked on 30 December 2026, after the 15:20 to 09:20 result was known. Same days, strikes, expiries, futures, fills,
costs and size as overnight_study; only the two times move:

    buy    15:00, 15:01, ... 15:29 (30 minutes)
    sell   09:15, 09:16, ... 10:15 next trading day (61 minutes)

30 x 61 = 1,830 time pairs, each for options and futures, each at two slippage levels. Picking the best of them is a
search on days already seen, so two extra checks sit beside the table: the pair picked on 2020 to 2023 and how it did
in 2024 to 2026, and the best Sharpe of the whole grid when each night's move is given a random sign (no edge, same
costs). Prints summaries only.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np

from .lake import Lake
from .metrics import compute_metrics
from .option_orb import EPOCH
from .overnight_study import EXPIRY_DAYS, NEAR_MONTH_DAYS, Rule, futures_night, load_data, options_night
from .put_window_study import SEVEN, _open_at, minute_of
from .trades import Trade

BUY = tuple(range(minute_of("15:00"), minute_of("15:29") + 1))       # minutes after 09:15
SELL = tuple(range(minute_of("09:15"), minute_of("10:15") + 1))
PICK_UNTIL = date(2023, 12, 31)
SHUFFLES = 500


def clock(minute: int) -> str:
    h, m = divmod(9 * 60 + 15 + minute, 60)
    return f"{h:02d}:{m:02d}"


def _fills(leg, minutes) -> np.ndarray:
    """The fill at each minute (open, up to 2 minutes late), NaN where there is none."""
    out = np.full(len(minutes), np.nan)
    if leg is not None:
        for i, m in enumerate(minutes):
            got = _open_at(leg, m)
            if got:
                out[i] = got[0]
    return out


@dataclass
class Grid:
    days: list                  # the buy day of each night
    sessions: list
    gross: dict                 # instrument -> (nights, buy, sell) points before costs, NaN where not filled
    net: dict                   # (instrument, times) -> the same after slippage and charges


def build(rule: Rule, index: list, futures: dict, expiries: list, load_expiry) -> Grid:
    first, last = date.fromisoformat(rule.start), date.fromisoformat(rule.end)
    spot = {d.n: d for d in index}
    calendar = sorted(n for n in set(spot).union(*futures.values())
                      if first <= EPOCH + timedelta(days=n) <= last)
    monthly = sorted(futures)
    shape = (max(len(calendar) - 1, 0), len(BUY), len(SELL))
    gross = {k: np.full(shape, np.nan) for k in ("options", "futures")}
    net = {(k, t): np.full(shape, np.nan) for k in ("options", "futures") for t in (1, 2)}
    held: dict = {}
    days = []
    for row, (n, after) in enumerate(zip(calendar, calendar[1:])):
        today, then = EPOCH + timedelta(days=n), EPOCH + timedelta(days=after)
        days.append(today)
        future = next((x for x in monthly if x >= then), None)
        if future and (future - then).days <= NEAR_MONTH_DAYS:
            a, b = futures[future].get(n), futures[future].get(after)
            buy = _fills((a.minute, a.o) if a else None, BUY)[:, None]
            sell = _fills((b.minute, b.o) if b else None, SELL)[None, :]
            gross["futures"][row] = sell - buy
            for t in (1, 2):
                net["futures", t][row] = futures_night((buy, sell), t * rule.future_slippage, rule.units)["net"]
        d = spot.get(n)
        expiry = next((x for x in expiries if x > then), None)
        if d is None or expiry is None or (expiry - then).days > EXPIRY_DAYS:
            continue
        if expiry not in held:
            held = {expiry: load_expiry(expiry)}
        entry_chain, exit_chain = held[expiry].get(n, {}), held[expiry].get(after, {})
        at = _fills((d.minute, d.o), BUY)
        strikes = np.floor(at / rule.strike_step + 0.5) * rule.strike_step
        for k in np.unique(strikes[np.isfinite(strikes)]):
            use = np.flatnonzero(strikes == k)
            times = [BUY[i] for i in use]
            call, put = [(_fills(entry_chain.get((float(k), r)), times)[:, None],
                          _fills(exit_chain.get((float(k), r)), SELL)[None, :]) for r in ("C", "P")]
            for t in (1, 2):
                x = options_night(call, put, t * rule.option_slippage, rule.units)
                net["options", t][row, use] = x["net"]
            gross["options"][row, use] = (call[1] - call[0]) + (put[0] - put[1])
    sessions = [EPOCH + timedelta(days=n) for n in calendar]
    return Grid(days, sessions, gross, net)


def seven(rule: Rule, grid: Grid, cube: np.ndarray, i: int, j: int, first: date, last: date) -> dict | None:
    """The seven numbers of one time pair over one span of days."""
    values = cube[:, i, j]
    trades = [Trade(d, d.isoformat(), values[r] * rule.units, idx=r) for r, d in enumerate(grid.days)
              if first <= d <= last and np.isfinite(values[r])]
    own = [s for s in grid.sessions if first <= s <= last]
    if not trades:
        return None
    m = compute_metrics(trades, rule.capital, 252, window=(own[0], own[-1])).to_dict()
    return {k: m[k] for k in SEVEN}


def sharpes(values: np.ndarray, length: int) -> np.ndarray:
    """Annual Sharpe of every column: one trade a day at most, `length` days in all, the rest zero.
    Capital cancels out of the ratio. NaN marks a night with no trade."""
    x = np.nan_to_num(values)
    mean = x.sum(axis=0) / length
    var = ((x * x).sum(axis=0) - length * mean ** 2) / (length - 1)
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(var > 0, mean / np.sqrt(var) * np.sqrt(252), np.nan)


def luck(grid: Grid, instrument: str, times: int, seed: int = 1) -> dict:
    """The best Sharpe of the whole grid if the nights had no direction: each night's move before costs gets a random
    sign, the same for every time pair, and the costs stay."""
    n = len(grid.days)
    gross = grid.gross[instrument].reshape(n, -1)
    cost = gross - grid.net[instrument, times].reshape(n, -1)
    length = int(np.busday_count(grid.sessions[0], grid.sessions[-1] + timedelta(days=1)))
    real = float(np.nanmax(sharpes(gross - cost, length)))
    rng = np.random.default_rng(seed)
    best = np.array([np.nanmax(sharpes(rng.choice((-1.0, 1.0), size=(n, 1)) * gross - cost, length))
                     for _ in range(SHUFFLES)])
    return {"best": real, "median": float(np.median(best)), "p95": float(np.quantile(best, 0.95)),
            "share_at_least": float((best >= real).mean())}


def _cells(m: dict | None) -> str:
    if not m:
        return ",".join(["-"] * len(SEVEN))
    return ",".join("-" if m[k] is None else (str(m[k]) if k == "total_trades" else f"{m[k]:.2f}") for k in SEVEN)


def report(rule: Rule, grid: Grid) -> None:
    first, last = grid.sessions[0], grid.sessions[-1]
    early, late = (first, PICK_UNTIL), (PICK_UNTIL + timedelta(days=1), last)
    print(f"Days read: {first} to {last}, {len(grid.days)} nights, {len(BUY)} buy x {len(SELL)} sell = "
          f"{len(BUY) * len(SELL)} time pairs", flush=True)
    head = ",".join(SEVEN)
    print(f"CSV,instrument,slippage,buy,sell,{head},sharpe_2020_23,sharpe_2024_26,points_before_costs", flush=True)
    for instrument in ("options", "futures"):
        for times in (1, 2):
            slip = times * (rule.option_slippage if instrument == "options" else rule.future_slippage)
            cube = grid.net[instrument, times]
            table = {}
            for i, b in enumerate(BUY):
                for j, s in enumerate(SELL):
                    m, a, z = (seven(rule, grid, cube, i, j, *span) for span in ((first, last), early, late))
                    table[i, j] = (m, a, z)
                    g = grid.gross[instrument][:, i, j]
                    points = f"{np.nanmean(g):.2f}" if np.isfinite(g).any() else "-"
                    print(f"CSV,{instrument},{slip:g},{clock(b)},{clock(s)},{_cells(m)},"
                          f"{a['sharpe'] if a and a['sharpe'] is not None else float('nan'):.2f},"
                          f"{z['sharpe'] if z and z['sharpe'] is not None else float('nan'):.2f},{points}")
            ranked = [k for k in table if table[k][0] and table[k][0]["sharpe"] is not None]
            if not ranked:
                continue
            best = max(ranked, key=lambda k: table[k][0]["sharpe"])
            picked = max((k for k in ranked if table[k][1] and table[k][1]["sharpe"] is not None),
                         key=lambda k: table[k][1]["sharpe"], default=None)
            tag = f"{instrument} {slip:g}"
            positive = sum(1 for k in ranked if table[k][0]["sharpe"] > 0)
            print(f"SUM,{tag},pairs above zero Sharpe,{positive},of,{len(ranked)}")
            for label, k in (("best on all years", best), ("picked on 2020-23", picked)):
                if k is None:
                    continue
                at = f"buy {clock(BUY[k[0]])} sell {clock(SELL[k[1]])}"
                print(f"SUM,{tag},{label},{at},all,{_cells(table[k][0])}")
                print(f"SUM,{tag},{label},{at},2020-23,{_cells(table[k][1])}")
                print(f"SUM,{tag},{label},{at},2024-26,{_cells(table[k][2])}")
                for y in range(first.year, last.year + 1):
                    m = seven(rule, grid, cube, *k, max(first, date(y, 1, 1)), min(last, date(y, 12, 31)))
                    print(f"SUM,{tag},{label},{at},{y},{_cells(m)}")
            x = luck(grid, instrument, times)
            print(f"SUM,{tag},luck test,best real Sharpe,{x['best']:.2f},no edge best median,{x['median']:.2f},"
                  f"95th,{x['p95']:.2f},share of no edge runs at least as good,{x['share_at_least']:.3f}", flush=True)


def main() -> None:
    rule = Rule()
    report(rule, build(rule, *load_data(Lake.from_env(), rule)))


if __name__ == "__main__":
    main()
