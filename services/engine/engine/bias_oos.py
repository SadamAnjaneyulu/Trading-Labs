"""Trading by sessions to expiry, and the bulk bias test's picks on the days held back from choosing them.

Choosing  on the earlier days only: NIFTY, BANKNIFTY and SENSEX to 17 November 2024, ES and NQ to 25 June 2025.
          Weekday sets are engine.bias_days'. Expiry sets are the same 31 sets and checks, with a day's group being
          how many sessions are left to the expiry it trades: 0 (expiry day), 1, 2, 3, or 4 and more. India only.
Frozen    every row that passed all checks on those days. Its rules are not touched again.
New days  everything after the choosing days, to 24 December 2026. For each frozen row: its seven numbers. For each
          market: how many made money and had a Sharpe above 1, against the same count for all rows and all
          winners, and White's Reality Check over its frozen rows, weekday and expiry together.
Run: python -m engine.bias_oos OUTPUT_DIR
"""
from __future__ import annotations

import json
import os
import sys
from datetime import date

import numpy as np
import pandas as pd

from . import bias_days as days_
from . import bias_filter as flt
from . import bias_sweep as bias
from . import window_study as ws
from .lake import Lake
from .option_orb import SESSION_MINUTES
from .trade_metrics import metrics

END = date(2026, 12, 24)
LEFT = ("0d", "1d", "2d", "3d", "4d+")
LEFT_NAMES = ["All days" if s.all() else "+".join(n for n, on in zip(LEFT, s[:5]) if on) for s in days_.SETS]
DRAWS, SEED = 1000, 7


def cut(part: dict, keep: np.ndarray) -> dict:
    """The part on the kept sessions only."""
    out = part | {"sessions": [d for d, k in zip(part["sessions"], keep) if k]}
    for key in ("net", "gross", "base", "to_expiry"):
        if key in part:
            out[key] = part[key][keep]
    return out


def groups(part: dict) -> dict[str, tuple[np.ndarray, list[str]]]:
    out = {"weekday": (days_.weekdays(part["sessions"]), days_.NAMES)}
    if "to_expiry" in part:
        out["expiry"] = (np.minimum(part["to_expiry"], 4), LEFT_NAMES)
    return out


def coverage(part: dict) -> dict:
    have = np.isfinite(part["net"])
    return {"sessions": len(part["sessions"]), "first_day": str(part["sessions"][0]),
            "last_day": str(part["sessions"][-1]), "days_with_no_trade": int((~have.any(1)).sum()),
            "trades_priced_pct": round(float(have.mean() * 100), 2)}


def luck_bar(x: np.ndarray, draws: int = DRAWS, seed: int = SEED) -> float | None:
    """x[day, row]. The 95th percentile, over resampled days, of the best Sharpe any row shows with its average
    taken out."""
    if not x.shape[1]:
        return None
    days = len(x)
    rng = np.random.default_rng(seed)
    w = np.stack([np.bincount(rng.integers(0, days, days), minlength=days) for _ in range(draws)]).astype(float)
    c = x - x.mean(0)
    mean = (w @ c) / days
    var = (w @ (c * c) - days * mean * mean) / (days - 1)
    with np.errstate(invalid="ignore", divide="ignore"):
        s = np.where(var > 1e-12, mean / np.sqrt(var) * np.sqrt(252), -np.inf)
    return float(np.percentile(s.max(1), 95))


def tally(mask: np.ndarray, new: dict) -> dict:
    """mask[set, setup]: the rows counted, on the new days."""
    base = new["base"]
    traded = new["trades"][:, base] > 0
    money = (new["total"][:, base] > 0) & traded
    with np.errstate(invalid="ignore"):
        good = (new["sharpe"][:, base] > bias.BAR) & traded
    s = new["sharpe"][:, base][mask & traded]
    s = s[np.isfinite(s)]
    return {"rows": int(mask.sum()), "traded": int((mask & traded).sum()), "made_money": int((mask & money).sum()),
            "sharpe_above_1": int((mask & good).sum()),
            "median_sharpe": None if not len(s) else round(float(np.median(s)), 2)}


def test_market(part: dict, choose: np.ndarray, minutes: int, opens: int, draws: int = DRAWS) -> tuple[pd.DataFrame, dict]:
    """choose[session]: a day rows may be picked on. Every other day is a new day."""
    old, new = cut(part, choose), cut(part, ~choose)
    symbol = part["symbol"]
    found = {"choosing": coverage(old), "new": coverage(new)}
    frames, matrix = [], []
    for kind, (group, names) in groups(old).items():
        _, chose = days_.analyse(old, minutes, opens, draws, group=group, names=names)
        then = days_.screen(old, minutes, opens, group)
        new_group = groups(new)[kind][0]
        now = days_.screen(new, minutes, opens, new_group)
        found[kind] = {"choosing": chose,
                       "new_all_rows": tally(then["trades"][:, then["base"]] > 0, now),
                       "new_winners": tally(then["winner"], now),
                       "new_passed": tally(then["checked"], now)}
        k, j = np.nonzero(then["checked"])
        cell = then["base"][j]
        inside = days_.SETS[k][:, new_group].T                                          # [day, row]
        stats = bias.grid_metrics(np.where(inside, new["net"][:, cell] / new["base"][:, cell] * 100, np.nan))
        matrix.append(np.where(inside, now["x"][:, cell], 0.0))
        frames.append(pd.DataFrame({
            "symbol": symbol, "kind": kind, "strategy": [part["cells"][c][1] for c in cell],
            "minutes": [part["cells"][c][2] for c in cell], "window": [part["cells"][c][3] for c in cell],
            "days": [names[s] for s in k], "cell": cell, "set": k,
            "old_sharpe": then["sharpe"][k, cell], "old_trades": then["trades"][k, cell]} | stats))
    table = pd.concat(frames, ignore_index=True)
    bar = luck_bar(np.hstack(matrix), draws)
    with np.errstate(invalid="ignore"):
        table["beats_luck"] = False if bar is None else (table["sharpe"] > bar).to_numpy()

    # A sample of frozen rows on the new days, again through the desk's own function.
    pick = np.random.default_rng(SEED).choice(len(table), min(60, len(table)), replace=False)
    differ = 0
    for i in pick:
        r = table.iloc[i]
        group = groups(new)[r["kind"]][0]
        on = days_.SETS[r["set"]][group] & np.isfinite(new["net"][:, r["cell"]])
        own = metrics(pd.DataFrame({"day": np.array(new["sessions"])[on], "base": new["base"][on, r["cell"]].astype(float),
                                    "pnl_points": new["net"][on, r["cell"]].astype(float)}), new["sessions"])
        same = own["total_trades"] == r["trades"] and (
            pd.isna(r["sharpe"]) if own["sharpe"] is None else abs(own["sharpe"] - r["sharpe"]) < 1e-3)
        differ += not same
    found |= {"frozen": len(table), "luck_bar_new": bar, "beat_luck_new": int(table["beats_luck"].sum()),
              "metric_checks": int(len(pick)), "metric_differences": int(differ)}
    return table.drop(columns=["cell", "set"]), found


def lines(table: pd.DataFrame) -> str:
    """One short line a frozen row, for the log: no price rows."""
    num = lambda v: "" if pd.isna(v) else f"{v:.2f}"
    out = ["o|symbol|kind|strategy|min|window|days|old_sharpe|old_trades|trades|win|pf|sharpe|return|max_dd|per_day|beats"]
    for d in table.to_dict("records"):
        out.append(f"o|{d['symbol']}|{d['kind'][0]}|{d['strategy']}|{d['minutes']}|{d['window']}|{d['days']}|"
                   f"{num(d['old_sharpe'])}|{d['old_trades']:.0f}|{d['trades']:.0f}|{num(d['win'])}|{num(d['pf'])}|"
                   f"{num(d['sharpe'])}|{num(d['return'])}|{num(d['max_dd'])}|{num(d['trades_per_day'])}|"
                   f"{int(d['beats_luck'])}")
    return "\n".join(out)


def main(out_dir: str) -> None:
    lake = Lake.from_env()
    os.makedirs(out_dir, exist_ok=True)
    tables, found = [], {}
    for symbol in (*bias.INDIA, *bias.US):
        if symbol in bias.INDIA:
            minutes, opens, end = SESSION_MINUTES, 9 * 60 + 15, bias.INDIA_END
            part = bias.india(lake, symbol, end=END, wins=flt.needed(minutes))
        else:
            minutes, opens, end = ws.US_CLOSE - ws.US_OPEN, ws.US_OPEN, bias.US_END
            part = bias.us(lake, symbol, end=END, wins=flt.needed(minutes))
        table, f = test_market(part, np.array([d <= end for d in part["sessions"]]), minutes, opens)
        if "coverage" in part:
            f["second_pricing"] = [part["coverage"].get("second_pricing_checked"),
                                   part["coverage"].get("second_pricing_differences")]
        tables.append(table)
        found[symbol] = f
        print(f"{symbol} done: {f['frozen']} frozen rows, {f['beat_luck_new']} beat luck on the new days", flush=True)
    table = pd.concat(tables, ignore_index=True)
    table.to_csv(os.path.join(out_dir, "bias_oos.csv"), index=False, float_format="%.4f")
    with open(os.path.join(out_dir, "bias_oos_summary.json"), "w") as f:
        json.dump(found, f, indent=1)
    for symbol, v in found.items():
        print(f"SUMMARY {symbol}: {json.dumps(v)}")
    print(lines(table))


if __name__ == "__main__":
    main(sys.argv[1])
