"""Sell Nifty's at the money call and put at the start of every 15 minutes and buy back at its end.

25 windows, 09:15 to 15:30, each its own trade with its own strike: the nearest 50 to Nifty as the window opens.
Nearest weekly expiry (an expiry day uses its own). Fills are the open of the entry and exit minute, up to 2
minutes late; the last window buys back at the last trade of 15:29. One lot a leg, no stop, no target.
Every window is reported for the call and put together, the call alone and the put alone, after costs
(Zerodha's charges and slippage_points against you on every order) and before them.

The same file read is priced a second time by window_check.py, which shares no pricing code with this one.
Run: python -m engine.window_sweep OUTPUT_DIR
"""
from __future__ import annotations

import csv
import io
import json
import os
import sys
from dataclasses import asdict, dataclass
from datetime import date, timedelta

import numpy as np
import pyarrow.parquet as pq

from . import window_check
from .lake import Lake
from .metrics import compute_metrics
from .option_orb import EPOCH, HOURS, SESSION_MINUTES, charges, index_days
from .put_window_study import SEVEN, _open_at, _price_out, option_chain
from .trades import Trade

STEP = 15
WINDOWS = [(at, at + STEP) for at in range(0, SESSION_MINUTES, STEP)]
LEGS = {"Call and put": ("C", "P"), "Call": ("C",), "Put": ("P",)}


def clock(minute: int) -> str:
    return f"{(555 + minute) // 60:02d}:{(555 + minute) % 60:02d}"


@dataclass(frozen=True)
class Sweep:
    start: str = "2020-01-01"
    end: str = "2024-12-31"
    strike_step: float = 50.0
    slippage_points: float = 1.0
    units: float = 65.0
    capital: float = 200_000.0


def by_expiry(cfg: Sweep, days, expiries: list[date]) -> tuple[list[date], dict, list]:
    """The sessions in range, the days each expiry prices, and the days no stored expiry prices."""
    sessions, groups, missing = [], {}, []
    for d in days:
        today = EPOCH + timedelta(days=d.n)
        if not date.fromisoformat(cfg.start) <= today <= date.fromisoformat(cfg.end):
            continue
        sessions.append(today)
        expiry = next((e for e in expiries if e >= today), None)
        if expiry is None or (expiry - today).days > 7:
            missing.append(today.isoformat())
            continue
        groups.setdefault(expiry, []).append(d)
    return sessions, groups, missing


def price(cfg: Sweep, days, table) -> list[dict]:
    """Every leg of every window of these days, priced from one expiry's bars."""
    chain, rows = option_chain(table), []
    for d in days:
        today = (EPOCH + timedelta(days=d.n)).isoformat()
        for enter, leave in WINDOWS:
            at = int(np.searchsorted(d.minute, enter))
            if at >= len(d.minute) or d.minute[at] != enter:
                continue
            strike = float(np.floor(float(d.o[at]) / cfg.strike_step + 0.5) * cfg.strike_step)
            for right in ("C", "P"):
                leg = chain.get(d.n, {}).get((strike, right))
                sold = _open_at(leg, enter) if leg is not None else None
                bought = _price_out(leg, leave) if leg is not None else None
                if sold is None or bought is None:
                    continue
                sell = max(sold[0] - cfg.slippage_points, 0.0)
                buy = bought[0] + cfg.slippage_points
                gross = sold[0] - bought[0]
                rows.append({"day": today, "window": clock(enter), "leg": right, "strike": strike,
                             "sold": sold[0], "bought": bought[0], "gross": gross,
                             "net": sell - buy - charges(buy, sell, cfg.units)})
    return rows


def summarise(cfg: Sweep, rows: list[dict], sessions: list[date]) -> list[dict]:
    """The seven numbers of each window and leg choice, after costs and before them."""
    cell: dict = {}
    for x in rows:
        cell.setdefault((x["window"], x["leg"]), {})[x["day"]] = (x["gross"], x["net"])
    out = []
    for name, rights in LEGS.items():
        for enter, leave in WINDOWS:
            legs = [cell.get((clock(enter), r), {}) for r in rights]
            days = sorted(set.intersection(*(set(leg) for leg in legs))) if legs else []
            if not days:
                continue
            for i, basis in ((1, "after costs"), (0, "before costs")):
                points = [sum(leg[day][i] for leg in legs) for day in days]
                m = compute_metrics([Trade(date.fromisoformat(day), day, p * cfg.units, idx=n)
                                     for n, (day, p) in enumerate(zip(days, points))],
                                    cfg.capital, 252, window=(sessions[0], sessions[-1])).to_dict()
                out.append({"legs": name, "window": f"{clock(enter)}-{clock(leave)}", "basis": basis,
                            **{k: m[k] for k in SEVEN}, "points_a_trade": float(np.mean(points))})
    return out


def text(summary: list[dict]) -> str:
    """One comma separated line a window: what the notebook prints."""
    lines = ["RESULTS legs,window,basis," + ",".join(SEVEN) + ",points_a_trade"]
    for r in summary:
        values = ["" if r[k] is None else f"{r[k]:.2f}" for k in (*SEVEN[1:], "points_a_trade")]
        lines.append(",".join([r["legs"], r["window"], r["basis"], str(r["total_trades"]), *values]))
    return "\n".join(lines)


def run(cfg: Sweep, days, expiries: list[date], load_table, index) -> dict:
    """load_table(expiry) gives that expiry's bars. index is the Nifty 1m bars as a table (ts, open)."""
    sessions, groups, missing = by_expiry(cfg, days, expiries)
    rows, check = [], window_check.Check(index)
    for expiry in sorted(groups):
        table = load_table(expiry)
        rows += price(cfg, groups[expiry], table)
        check.add(table, [(EPOCH + timedelta(days=d.n)) for d in groups[expiry]])
    return {"config": asdict(cfg), "sessions": len(sessions), "days_without_expiry": missing, "rows": rows,
            "summary": summarise(cfg, rows, sessions) if rows else [],
            "agreement": check.compare(rows), "site_method": check.site_method()}


def main(out_dir: str) -> None:
    cfg, lake = Sweep(), Lake.from_env()
    bars = lake.read_bars("nse", "NIFTY", "1m", cfg.start, f"{cfg.end}T23:59:00+00:00", hours=HOURS)
    under = "options/market=nse/underlying=NIFTY/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(k[len(prefix):].split("/")[0]) for k, _ in lake.store.list(under)
                      if k.startswith(prefix))

    def load(e: date):
        raw = lake.store.get(f"{prefix}{e.isoformat()}/data.parquet")
        return pq.read_table(io.BytesIO(raw), columns=["ts", "strike", "right", "open", "high", "close"])

    r = run(cfg, index_days(bars), expiries, load, bars)
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "window_sweep.json"), "w") as f:
        json.dump({k: v for k, v in r.items() if k != "rows"}, f)
    with open(os.path.join(out_dir, "window_sweep_trades.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(r["rows"][0]))
        w.writeheader()
        w.writerows(r["rows"])
    print(f"Sessions {r['sessions']}, leg trades {len(r['rows'])}, days without an expiry {r['days_without_expiry']}")
    print(f"CHECK by separate code: {r['agreement']}")
    print(text(r["summary"]))
    print("SITE legs,window,trades,win_rate,profit_factor,sharpe")
    for line in r["site_method"]:
        print(line)


if __name__ == "__main__":
    main(sys.argv[1])
