"""Filter the bulk bias test's winners (engine.bias_sweep) for setting sensitivity and curve fitting.

A winner is a row with Sharpe above 1 after costs. Its checks, each measured on the same days and weekday:
Strikes   one step nearer and one step farther (India). There is no step beyond ATM or 3 strikes out.
Length    the next shorter and next longer of 5, 15, 30 and 60 minutes, from the same start.
Start     1 and 5 minutes earlier and later, same length. A start outside the session is not a check.
Halves    the winner itself on the first and on the second half of the symbol's sessions.
It survives a rule only if every check clears that rule's bar. "money": return above 0. "sharpe": Sharpe above 1.
A check that cannot be measured is not passed.

Reported beside the filter, removing nothing:
Luck      each column's days centred to average zero and resampled within each half; how many rows would survive
          the same filter with no edge anywhere.
Past      rows picked (Sharpe above 1) on every earlier year, and what they did in the next year, against all rows.
Run: python -m engine.bias_filter OUTPUT_DIR
"""
from __future__ import annotations

import json
import os
import sys

import numpy as np
import pandas as pd

from . import bias_sweep as bias
from . import window_study as ws
from .lake import Lake
from .option_orb import SESSION_MINUTES
from .trade_metrics import metrics

SHIFTS = (-5, -1, 1, 5)
CHECKS = ("strike nearer", "strike farther", "length shorter", "length longer",
          "start -5", "start -1", "start +1", "start +5")
RULES = ("money", "sharpe")
DRAWS, SEED = 200, 11
TRAIN_AT_LEAST = 100          # sessions before a year can be tested on the past
DAY = {v: v[:3] for v in bias.VIEWS}


def checked_windows(a: int, length: int, minutes: int) -> list[tuple[int, int] | None]:
    """The length and start neighbours of one window, in the order of CHECKS[2:]; None where there is none."""
    i = bias.STEPS.index(length)
    out = [(bias.STEPS[i - 1], a) if i > 0 else None,
           (bias.STEPS[i + 1], a) if i + 1 < len(bias.STEPS) else None]
    out += [(length, a + d) for d in SHIFTS]
    return [w if w is not None and w[1] >= 0 and w[1] + w[0] <= minutes else None for w in out]


def needed(minutes: int) -> list[tuple[int, int]]:
    base = bias.windows(minutes)
    return sorted(set(base) | {w for length, a in base for w in checked_windows(a, length, minutes) if w})


def neighbours(cells: list[tuple], minutes: int, opens: int) -> tuple[np.ndarray, np.ndarray]:
    """base: the indices of the swept cells. near[base cell, check]: cell index, -1 for none."""
    key = [(strategy, length, ws.minute_of(window[:5]) - opens) for _, strategy, length, window in cells]
    at = {k: i for i, k in enumerate(key)}
    names = {bias.name_of(k, legs): (k, legs) for k, legs in bias.STRATEGIES}
    swept = set(bias.windows(minutes))
    base = [i for i, (_, length, a) in enumerate(key) if (length, a) in swept]
    near = np.full((len(base), len(CHECKS)), -1)
    for row, i in enumerate(base):
        strategy, length, a = key[i]
        if strategy in names:
            k, legs = names[strategy]
            for col, other in enumerate((k - 1, k + 1)):
                if other in bias.OTM:
                    near[row, col] = at[bias.name_of(other, legs), length, a]
        for col, w in enumerate(checked_windows(a, length, minutes), start=2):
            if w:
                near[row, col] = at[strategy, w[0], w[1]]
    return np.array(base), near


def weighted(x: np.ndarray, w: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """x[day, column], w[draw, day] counts of each day. Returns (mean, yearly Sharpe), each [draw, column]."""
    n = w.sum(1, keepdims=True)
    mean = (w @ x) / n
    var = (w @ (x * x) - n * mean * mean) / (n - 1)
    with np.errstate(invalid="ignore", divide="ignore"):
        sharpe = np.where(var > 1e-12, mean / np.sqrt(var) * np.sqrt(252), np.nan)
    return mean, sharpe


def survive(whole: tuple, first: tuple, second: tuple, rows: np.ndarray, near: np.ndarray, live: np.ndarray) -> dict:
    """whole, first, second: (mean, Sharpe), each [draw, column]. rows: the column of each row. near[row, check]:
    column or -1. live[column]: it has at least one trade, without which it cannot pass."""
    out = {"winner": (whole[1][:, rows] > bias.BAR) & live[rows]}
    for rule in RULES:
        part, bar = (0, 0.0) if rule == "money" else (1, bias.BAR)
        ok = {name: (v[part] > bar) & live for name, v in (("whole", whole), ("first", first), ("second", second))}
        passed = np.where(near[None] >= 0, ok["whole"][:, np.maximum(near, 0)], True)
        halves = np.stack([ok["first"][:, rows], ok["second"][:, rows]], axis=2)
        out[rule] = out["winner"] & passed.all(2) & halves.all(2)
    return out


def analyse(part: dict, minutes: int, opens: int, draws: int = DRAWS, chunk: int = 4000) -> tuple[pd.DataFrame, dict]:
    sessions = part["sessions"]
    cells, n_cells = part["cells"], len(part["cells"])
    base, near = neighbours(cells, minutes, opens)
    with np.errstate(invalid="ignore"):
        ret = (part["net"] / part["base"] * 100).astype(np.float32)
    masks = bias.view_masks(sessions)
    days, mid = len(sessions), len(sessions) // 2
    # Column = view * n_cells + cell.
    have = np.concatenate([np.isfinite(ret) & m[:, None] for m in masks], axis=1)
    x = np.concatenate([np.where(m[:, None], np.nan_to_num(ret), 0.0).astype(np.float32) for m in masks], axis=1)
    live = have.any(0)
    rows = np.concatenate([base + v * n_cells for v in range(len(masks))])
    wide = np.concatenate([np.where(near >= 0, near + v * n_cells, -1) for v in range(len(masks))])
    used = np.union1d(rows, wide[wide >= 0])
    rows, wide = np.searchsorted(used, rows), np.where(wide >= 0, np.searchsorted(used, np.maximum(wide, 0)), -1)
    x, live = x[:, used], live[used]

    split = [np.arange(days) < mid, np.arange(days) >= mid]
    one = [np.ones((1, days))] + [s[None].astype(float) for s in split]
    whole, first, second = (weighted(x, w) for w in one)
    real = survive(whole, first, second, rows, wide, live)

    # Luck: the same filter on the same days with every column's average taken out.
    rng = np.random.default_rng(SEED)
    w1 = np.stack([np.bincount(rng.integers(0, mid, mid), minlength=days) for _ in range(draws)]).astype(np.float32)
    w2 = np.stack([np.bincount(rng.integers(mid, days, days - mid), minlength=days)
                   for _ in range(draws)]).astype(np.float32)
    counts = {rule: np.zeros(draws) for rule in ("winner",) + RULES}
    for i in range(0, len(rows), chunk):
        r, n = rows[i:i + chunk], wide[i:i + chunk]
        cols = np.union1d(r, n[n >= 0])
        c = x[:, cols] - x[:, cols].mean(0)
        r = np.searchsorted(cols, r)
        n = np.where(n >= 0, np.searchsorted(cols, np.maximum(n, 0)), -1)
        null = survive(weighted(c, w1 + w2), weighted(c, w1), weighted(c, w2), r, n, live[cols])
        for rule in counts:
            counts[rule] += null[rule].sum(1)

    # The table of winners, with what each check gave.
    head = [(*cells[cell], view) for view in bias.VIEWS for cell in base]
    win = np.flatnonzero(real["winner"][0])
    ret_of = lambda v: (v[0][0] * days)                 # sum of % returns, for a whole-range column
    records = []
    for i in win:
        symbol, strategy, length, window, view = head[i]
        rec = {"symbol": symbol, "strategy": strategy, "minutes": length, "window": window, "day": view,
               "trades": int((np.isfinite(ret[:, base[i % len(base)]]) & masks[i // len(base)]).sum()),
               "sharpe": float(whole[1][0, rows[i]]), "return": float(ret_of(whole)[rows[i]]),
               "sharpe first half": float(first[1][0, rows[i]]), "sharpe second half": float(second[1][0, rows[i]]),
               "money first half": bool(first[0][0, rows[i]] > 0), "money second half": bool(second[0][0, rows[i]] > 0)}
        for k, name in enumerate(CHECKS):
            col = wide[i, k]
            rec[f"{name} sharpe"] = None if col < 0 else float(whole[1][0, col])
            rec[f"{name} return"] = None if col < 0 else float(ret_of(whole)[col])
        rec["survives money"] = bool(real["money"][0, i])
        rec["survives sharpe"] = bool(real["sharpe"][0, i])
        records.append(rec)
    # A sample of winners and their neighbours again, through the desk's own function.
    pick = np.random.default_rng(SEED).choice(win, min(30, len(win)), replace=False)
    cols = sorted({int(c) for i in pick for c in (rows[i], *wide[i]) if c >= 0 and live[c]})
    differ = 0
    for c in cols:
        view, cell = divmod(int(used[c]), n_cells)
        on = np.isfinite(part["net"][:, cell]) & masks[view]
        own = metrics(pd.DataFrame({"day": np.array(sessions)[on], "pnl_points": part["net"][on, cell].astype(float),
                                    "base": part["base"][on, cell].astype(float)}), sessions)["sharpe"]
        got = whole[1][0, c]
        differ += not (np.isnan(got) if own is None else abs(got - own) < 1e-3)

    found = {"metric_checks": len(cols), "metric_differences": int(differ), "winners": int(len(win)),
             "survivors": {rule: int(real[rule][0].sum()) for rule in RULES},
             "luck": {rule: {"typical": float(np.median(c)), "95th": float(np.percentile(c, 95))}
                      for rule, c in counts.items()},
             "past": past(ret, base, sessions, masks)}
    return pd.DataFrame(records), found


def past(ret: np.ndarray, base: np.ndarray, sessions: list, masks: list) -> list[dict]:
    """Pick on every earlier year, look at the next one."""
    year = np.array([d.year for d in sessions])
    r = ret[:, base]
    table = np.concatenate([np.where(m[:, None], r, np.nan) for m in masks], axis=1)
    out = []
    for y in sorted(set(year)):
        train, test = year < y, year == y
        if train.sum() < TRAIN_AT_LEAST:
            continue
        before, after = bias.grid_metrics(table[train]), bias.grid_metrics(table[test])
        picked = before["sharpe"] > bias.BAR
        money, good = after["return"] > 0, after["sharpe"] > bias.BAR
        out.append({"year": int(y), "picked": int(picked.sum()), "picked_made_money": int(money[picked].sum()),
                    "picked_sharpe_above_1": int(good[picked].sum()),
                    "picked_median_sharpe": None if not picked.any() else round(float(np.nanmedian(after["sharpe"][picked])), 2),
                    "all_rows": int(len(picked)), "all_made_money": int(money.sum()),
                    "all_sharpe_above_1": int(good.sum())})
    return out


def lines(table: pd.DataFrame) -> str:
    """One short line a winner for the log: no price rows."""
    out = ["f|symbol|strategy|min|window|day|sharpe|money|sharpe1|failed_money|h1|h2"]
    for d in table.to_dict("records"):
        failed = [str(k) for k, name in enumerate(CHECKS)
                  if d[f"{name} return"] is not None and not pd.isna(d[f"{name} return"]) and not d[f"{name} return"] > 0]
        failed += ["h1"] * (not d["money first half"]) + ["h2"] * (not d["money second half"])
        out.append(f"f|{d['symbol']}|{d['strategy']}|{d['minutes']}|{d['window']}|{DAY[d['day']]}|{d['sharpe']:.2f}|"
                   f"{int(d['survives money'])}|{int(d['survives sharpe'])}|{','.join(failed)}|"
                   f"{d['sharpe first half']:.2f}|{d['sharpe second half']:.2f}")
    return "\n".join(out)


def main(out_dir: str) -> None:
    lake = Lake.from_env()
    os.makedirs(out_dir, exist_ok=True)
    tables, found = [], {}
    for symbol in (*bias.INDIA, *bias.US):
        if symbol in bias.INDIA:
            minutes, opens = SESSION_MINUTES, 9 * 60 + 15
            part = bias.india(lake, symbol, wins=needed(minutes))
        else:
            minutes, opens = ws.US_CLOSE - ws.US_OPEN, ws.US_OPEN
            part = bias.us(lake, symbol, wins=needed(minutes))
        table, f = analyse(part, minutes, opens)
        tables.append(table)
        found[symbol] = part["coverage"] | f
        print(f"{symbol} done: {json.dumps(found[symbol])}", flush=True)
    table = pd.concat(tables, ignore_index=True)
    table.to_csv(os.path.join(out_dir, "bias_filtered.csv"), index=False, float_format="%.4f")
    with open(os.path.join(out_dir, "bias_filter_summary.json"), "w") as f:
        json.dump(found, f, indent=1)
    for symbol, v in found.items():
        print(f"SUMMARY {symbol}: {json.dumps(v)}")
    print(lines(table))


if __name__ == "__main__":
    main(sys.argv[1])
