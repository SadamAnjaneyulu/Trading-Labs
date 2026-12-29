"""Every combination of weekdays for every setup of the bulk bias test, and what of it is more than luck.

Day sets  all 31 sets of the five weekdays. A row is one setup traded only on the days of one set. Sharpe is over
          every session, a day not traded as 0, so sets are compared as the yearly result of trading only them.
          A special Saturday or Sunday session belongs only to the set of all five days, "All days".
Winner    Sharpe above 1 after costs.
Checks    engine.bias_filter's "every check makes money", on the same day set: the neighbouring strikes, window
          lengths and start times, and the winner on each half of the sessions.
Luck      White's Reality Check: every row's average taken out, the days resampled 1,000 times, and the best Sharpe
          of all rows of the market noted each time. A row beats luck when its Sharpe is above the 95th percentile
          of that best.
Past      for each year, on all earlier years only: a setup's day set is the weekdays that made money; picked when
          that set's Sharpe is above 1. In the year after, the set against all five days. "best" takes the set with
          the highest earlier Sharpe instead.
Run: python -m engine.bias_days OUTPUT_DIR
"""
from __future__ import annotations

import json
import os
import sys

import numpy as np
import pandas as pd

from . import bias_filter as flt
from . import bias_sweep as bias
from . import window_study as ws
from .lake import Lake
from .option_orb import SESSION_MINUTES
from .trade_metrics import metrics

SHORT = ("Mon", "Tue", "Wed", "Thu", "Fri")
# SETS[k - 1] has weekday d if bit d of k. The sixth place is a weekend session, only in the set of all five.
SETS = np.array([[bool(k >> d & 1) for d in range(5)] + [k == 31] for k in range(1, 32)])
NAMES = ["All days" if s.all() else "+".join(n for n, on in zip(SHORT, s[:5]) if on) for s in SETS]
DRAWS, SEED, CHUNK = 1000, 7, 500
TOP = 8                       # rows printed for a market when none beats luck


def sums(x: np.ndarray, weekday: np.ndarray, keep: np.ndarray) -> np.ndarray:
    """Totals of x[day, column] over the kept days: one line a weekday, and a sixth for weekends."""
    return np.stack([x[keep & (weekday == d)].sum(0) for d in range(6)])


def sharpe_of(total: np.ndarray, squares: np.ndarray, days) -> np.ndarray:
    mean = total / days
    var = (squares - days * mean * mean) / (days - 1)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(var > 1e-12, mean / np.sqrt(var) * np.sqrt(252), np.nan)


def by_set(per_day: np.ndarray) -> np.ndarray:
    """[weekday, ...] totals to [day set, ...] totals."""
    return np.tensordot(SETS.astype(float), per_day, axes=1)


def luck_best(x: np.ndarray, weekday: np.ndarray, draws: int = DRAWS, seed: int = SEED,
              chunk: int = CHUNK) -> np.ndarray:
    """For each resample, the best Sharpe of any setup and day set when none has an edge."""
    days = len(x)
    rng = np.random.default_rng(seed)
    w = np.stack([np.bincount(rng.integers(0, days, days), minlength=days) for _ in range(draws)]).astype(float)
    on = [weekday == d for d in range(6)]
    best = np.full(draws, -np.inf)
    for i in range(0, x.shape[1], chunk):
        c = x[:, i:i + chunk]
        real = by_set(sums(c, weekday, np.ones(days, bool))) / days                     # [set, column]
        total = by_set(np.stack([w[:, m] @ c[m] for m in on]))                          # [set, draw, column]
        squares = by_set(np.stack([w[:, m] @ (c[m] * c[m]) for m in on]))
        mean = total / days
        var = (squares - days * mean * mean) / (days - 1)
        with np.errstate(invalid="ignore", divide="ignore"):
            s = np.where(var > 1e-12, (mean - real[:, None, :]) / np.sqrt(var) * np.sqrt(252), -np.inf)
        best = np.maximum(best, s.max(axis=(0, 2)))
    return best


def past(x: np.ndarray, have: np.ndarray, weekday: np.ndarray, year: np.ndarray) -> list[dict]:
    """Choose day sets on earlier years only, then look at the next year."""
    out = []
    every = len(SETS) - 1                                                             # the set of all five days
    cols = np.arange(x.shape[1])
    for y in sorted(set(year)):
        train, test = year < y, year == y
        if train.sum() < flt.TRAIN_AT_LEAST:
            continue
        tr, trq = sums(x, weekday, train), sums(x * x, weekday, train)
        te, teq = sums(x, weekday, test), sums(x * x, weekday, test)
        ntr = by_set(sums(have.astype(float), weekday, train))
        before = np.where(ntr > 0, sharpe_of(by_set(tr), by_set(trq), train.sum()), np.nan)    # [set, column]
        after_total = by_set(te)
        after = sharpe_of(after_total, by_set(teq), test.sum())
        positive = ((tr[:5] > 0) * (1 << np.arange(5))[:, None]).sum(0) - 1             # -1: no day made money
        for rule, chosen in (("positive days", positive),
                             ("best set", np.where(np.isfinite(before).any(0),
                                                   np.nanargmax(np.where(np.isfinite(before), before, -1e9), 0), -1))):
            k = np.maximum(chosen, 0)
            picked = (chosen >= 0) & (before[k, cols] > bias.BAR)
            cut = picked & (k != every)                                               # at least one day left out
            row = {"year": int(y), "rule": rule, "picked": int(picked.sum()), "with_a_day_cut": int(cut.sum())}
            for name, sel in (("set", k), ("all_days", np.full(len(cols), every))):
                s, money = after[sel, cols][cut], after_total[sel, cols][cut] > 0
                row[f"{name}_made_money"] = int(money.sum())
                row[f"{name}_sharpe_above_1"] = int((s > bias.BAR).sum())
                row[f"{name}_median_sharpe"] = None if not np.isfinite(s).any() else round(float(np.nanmedian(s)), 2)
            diff = after[k, cols][cut] - after[every, cols][cut]
            row["set_beat_all_days"] = int((diff > 0).sum())
            out.append(row)
    return out


def weekdays(sessions: list) -> np.ndarray:
    return np.array([min(d.weekday(), 5) for d in sessions])                          # 5: a weekend session


def screen(part: dict, minutes: int, opens: int, group: np.ndarray) -> dict:
    """Each setup on each day set, the winners, and the winners that pass every check. group[session]: the place in
    SETS that session belongs to (its weekday), -1 for none."""
    base, near = flt.neighbours(part["cells"], minutes, opens)
    with np.errstate(invalid="ignore"):
        ret = part["net"] / part["base"] * 100
    have = np.isfinite(ret)
    x = np.where(have, ret, 0.0).astype(float)
    days = len(part["sessions"])
    everything = np.ones(days, bool)

    total = by_set(sums(x, group, everything))                                         # [set, cell]
    sharpe = sharpe_of(total, by_set(sums(x * x, group, everything)), days)
    trades = by_set(sums(have.astype(float), group, everything))
    halves = [by_set(sums(x, group, m)) for m in (np.arange(days) < days // 2, np.arange(days) >= days // 2)]

    with np.errstate(invalid="ignore"):
        winner = (sharpe[:, base] > bias.BAR) & (trades[:, base] > 0)                  # [set, setup]
    money = (total > 0) & (trades > 0)
    passed = np.where(near[None] >= 0, money[:, np.maximum(near, 0)], True).all(2)
    checked = winner & passed & (halves[0][:, base] > 0) & (halves[1][:, base] > 0)
    return {"base": base, "ret": ret, "have": have, "x": x, "total": total, "sharpe": sharpe, "trades": trades,
            "winner": winner, "checked": checked}


def analyse(part: dict, minutes: int, opens: int, draws: int = DRAWS, group: np.ndarray | None = None,
            names: list[str] = NAMES) -> tuple[pd.DataFrame, dict]:
    sessions, cells = part["sessions"], part["cells"]
    weekday = weekdays(sessions) if group is None else group
    year = np.array([d.year for d in sessions])
    s = screen(part, minutes, opens, weekday)
    base, ret, have, x, sharpe, winner, checked = (s[k] for k in
                                                   ("base", "ret", "have", "x", "sharpe", "winner", "checked"))

    bar = float(np.percentile(luck_best(x[:, base], weekday, draws), 95))
    beats = checked & (sharpe[:, base] > bar)

    # Every row that passes the checks, with the desk's seven numbers.
    k, j = np.nonzero(checked)
    table = pd.DataFrame({"symbol": [cells[base[b]][0] for b in j], "strategy": [cells[base[b]][1] for b in j],
                          "minutes": [cells[base[b]][2] for b in j], "window": [cells[base[b]][3] for b in j],
                          "days": [names[s] for s in k]})
    stats = {name: np.empty(len(k)) for name in bias.STATS}
    for i in range(0, len(k), 2000):
        kk, jj = k[i:i + 2000], base[j[i:i + 2000]]
        cols = np.where(SETS[kk][:, weekday].T, ret[:, jj], np.nan)
        for name, v in bias.grid_metrics(cols).items():
            stats[name][i:i + 2000] = v
    table = table.assign(**stats, beats_luck=beats[k, j])

    # A sample again through the desk's own function.
    order = np.argsort(-table["sharpe"].to_numpy())
    sample = np.union1d(order[:40], np.random.default_rng(SEED).choice(len(k), min(60, len(k)), replace=False))
    differ = 0
    for i in sample:
        cell = base[j[i]]
        on = SETS[k[i]][weekday] & have[:, cell]
        own = metrics(pd.DataFrame({"day": np.array(sessions)[on], "pnl_points": part["net"][on, cell].astype(float),
                                    "base": part["base"][on, cell].astype(float)}), sessions)
        differ += not (own["total_trades"] == table["trades"].iat[i]
                       and abs(own["sharpe"] - table["sharpe"].iat[i]) < 1e-3)

    found = {"setups": int(len(base)), "rows_tried": int(winner.size), "winners": int(winner.sum()),
             "passed_checks": int(checked.sum()), "setups_passing": int(checked.any(0).sum()),
             "best_sharpe": None if not len(k) else float(np.nanmax(table["sharpe"])),
             "luck_bar": bar, "beat_luck": int(beats.sum()), "setups_beating_luck": int(beats.any(0).sum()),
             "metric_checks": int(len(sample)), "metric_differences": int(differ),
             "past": past(x[:, base], have[:, base], weekday, year)}
    return table, found


def closest(table: pd.DataFrame, n: int = TOP) -> pd.DataFrame:
    """The highest Sharpe rows, one for a setup."""
    return (table.sort_values("sharpe", ascending=False)
            .drop_duplicates(["symbol", "strategy", "minutes", "window"]).head(n))


def lines(table: pd.DataFrame) -> str:
    out = ["d|symbol|strategy|min|window|days|trades|win|pf|sharpe|return|max_dd|per_day|beats_luck"]
    for symbol, t in table.groupby("symbol", sort=False):
        beat = closest(t[t["beats_luck"]], 40)
        for d in (beat if len(beat) else closest(t)).to_dict("records"):
            out.append(f"d|{symbol}|{d['strategy']}|{d['minutes']}|{d['window']}|{d['days']}|{d['trades']:.0f}|"
                       f"{d['win']:.1f}|{d['pf']:.2f}|{d['sharpe']:.2f}|{d['return']:.2f}|{d['max_dd']:.2f}|"
                       f"{d['trades_per_day']:.2f}|{int(d['beats_luck'])}")
    return "\n".join(out)


def main(out_dir: str) -> None:
    lake = Lake.from_env()
    os.makedirs(out_dir, exist_ok=True)
    tables, found = [], {}
    for symbol in (*bias.INDIA, *bias.US):
        if symbol in bias.INDIA:
            minutes, opens = SESSION_MINUTES, 9 * 60 + 15
            part = bias.india(lake, symbol, wins=flt.needed(minutes))
        else:
            minutes, opens = ws.US_CLOSE - ws.US_OPEN, ws.US_OPEN
            part = bias.us(lake, symbol, wins=flt.needed(minutes))
        table, f = analyse(part, minutes, opens)
        tables.append(table)
        found[symbol] = f
        print(f"{symbol} done: {f['rows_tried']} rows, {f['beat_luck']} beat luck", flush=True)
    table = pd.concat(tables, ignore_index=True)
    table.to_csv(os.path.join(out_dir, "bias_days.csv.gz"), index=False, float_format="%.4f")
    with open(os.path.join(out_dir, "bias_days_summary.json"), "w") as f:
        json.dump(found, f, indent=1)
    for symbol, v in found.items():
        print(f"SUMMARY {symbol}: {json.dumps(v)}")
    print(lines(table))


if __name__ == "__main__":
    main(sys.argv[1])
