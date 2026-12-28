"""Buy ES or NQ at the open of every 5 minute window of the New York session and sell it at the window's end.

78 windows, 09:30 to 16:00 New York time, each its own long trade of one contract, on the front contract as it
traded (ES_RAW, NQ_RAW; a roll only happens between sessions). Entry is the open of the window's first minute, exit
the close of its last. No stop, no target. A window without either bar is left out. Days the New York stock exchange
was closed are left out, and on its half days the windows from 13:00 are too.

Costs are the desk's (apps/web/src/lib/baseCosts.ts): 5.14 dollars commission and fees a round trip and 2 ticks
(0.5 points) slippage on each fill. Every figure is given after costs and before them.
Return is the sum of each trade's profit as a % of its entry price, no compounding.

Run: python -m engine.us_window_study   (prints CSV rows; no price rows)
"""
from __future__ import annotations

from datetime import date

import pandas as pd

from .lake import Lake
from .trade_metrics import metrics

START, END = "2021-12-28", "2024-12-27"           # the first three years stored
STEP, OPEN, CLOSE, HALF_DAY_CLOSE = 5, 9 * 60 + 30, 16 * 60, 13 * 60
COSTS = {"ES": (50.0, 5.14, 0.5), "NQ": (20.0, 5.14, 0.5)}   # dollars a point, round trip dollars, slippage a fill
# NYSE Group's published 2022-2024 calendar (ir.theice.com, 27 Dec 2021).
CLOSED = {date.fromisoformat(d) for d in (
    "2022-01-17 2022-02-21 2022-04-15 2022-05-30 2022-06-20 2022-07-04 2022-09-05 2022-11-24 2022-12-26 "
    "2023-01-02 2023-01-16 2023-02-20 2023-04-07 2023-05-29 2023-06-19 2023-07-04 2023-09-04 2023-11-23 2023-12-25 "
    "2024-01-01 2024-01-15 2024-02-19 2024-03-29 2024-05-27 2024-06-19 2024-07-04 2024-09-02 2024-11-28 2024-12-25"
).split()}
HALF_DAYS = {date.fromisoformat(d) for d in
             "2022-11-25 2023-07-03 2023-11-24 2024-07-03 2024-11-29 2024-12-24".split()}
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday")
STATS = (("trades", "total_trades"), ("trades_per_day", "trades_per_day"), ("win", "win_rate"),
         ("pf", "profit_factor"), ("sharpe", "sharpe"), ("return", "return_pct"), ("max_dd", "max_drawdown_pct"))
GROSS_STATS = STATS[2:]


def clock(minute: int) -> str:
    return f"{minute // 60:02d}:{minute % 60:02d}"


def cost_points(symbol: str) -> float:
    point_value, round_trip, slippage = COSTS[symbol]
    return 2 * slippage + round_trip / point_value


def sessions_and_trades(bars: pd.DataFrame, symbol: str, start: str = START, end: str = END):
    """bars: ts (aware), open, close. Returns the sessions used and one row a trade."""
    local = pd.to_datetime(bars["ts"], utc=True).dt.tz_convert("America/New_York")
    df = pd.DataFrame({"day": local.dt.date, "min": local.dt.hour * 60 + local.dt.minute,
                       "open": bars["open"].to_numpy(float), "close": bars["close"].to_numpy(float),
                       "weekday": local.dt.day_of_week})
    df = df[(df["min"] >= OPEN) & (df["min"] < CLOSE) & (df["weekday"] < 5)
            & (df["day"] >= date.fromisoformat(start)) & (df["day"] <= date.fromisoformat(end))
            & ~df["day"].isin(CLOSED)]
    df = df[~(df["day"].isin(HALF_DAYS) & (df["min"] >= HALF_DAY_CLOSE))]
    sessions = sorted(df["day"].unique())
    start_of = df["min"] - (df["min"] - OPEN) % STEP
    first = df[df["min"] == start_of].assign(at=start_of)[["day", "at", "open", "weekday"]]
    last = df[df["min"] == start_of + STEP - 1].assign(at=start_of)[["day", "at", "close"]]
    t = first.merge(last, on=["day", "at"])
    t["window"] = [f"{clock(a)}-{clock(a + STEP)}" for a in t["at"]]
    t["gross_points"] = t["close"] - t["open"]
    t["pnl_points"] = t["gross_points"] - cost_points(symbol)
    t["base"] = t["open"]
    return sessions, t


def table(sessions: list, trades: pd.DataFrame, symbol: str) -> pd.DataFrame:
    """One row for every window on all days, and one for every window on each weekday."""
    rows = []
    days_of = {"All days": sessions} | {w: [d for d in sessions if d.weekday() == i] for i, w in enumerate(WEEKDAYS)}
    for window, part in trades.groupby("window", sort=True):
        for name, days in days_of.items():
            sub = part if name == "All days" else part[part["weekday"] == WEEKDAYS.index(name)]
            net = metrics(sub[["day", "pnl_points", "base", "gross_points"]], days)
            gross = metrics(sub[["day", "base"]].assign(pnl_points=sub["gross_points"]), days)
            rows.append({"symbol": symbol, "day": name, "window": window}
                        | {k: net[src] for k, src in STATS}
                        | {f"gross_{k}": gross[src] for k, src in GROSS_STATS})
    return pd.DataFrame(rows)


def check(bars: pd.DataFrame, tab: pd.DataFrame, symbol: str, start: str = START, end: str = END) -> int:
    """Count trades, wins and returns a second way, a plain loop over the bars, and return the cells that differ."""
    local = pd.to_datetime(bars["ts"], utc=True).dt.tz_convert("America/New_York")
    at = {(t.date(), t.hour, t.minute): (o, c) for t, o, c in zip(local, bars["open"], bars["close"])}
    days = sorted({k[0] for k in at if date.fromisoformat(start) <= k[0] <= date.fromisoformat(end)
                   and k[0].weekday() < 5 and k[0] not in CLOSED})
    cells: dict[tuple, list] = {}
    for d in days:
        for m in range(OPEN, HALF_DAY_CLOSE if d in HALF_DAYS else CLOSE, STEP):
            a, b = at.get((d, *divmod(m, 60))), at.get((d, *divmod(m + STEP - 1, 60)))
            if a is None or b is None:
                continue
            gross = (b[1] - a[0]) / a[0] * 100
            net = (b[1] - a[0] - cost_points(symbol)) / a[0] * 100
            for name in ("All days", WEEKDAYS[d.weekday()]):
                c = cells.setdefault((name, f"{clock(m)}-{clock(m + STEP)}"), [0, 0, 0.0, 0.0])
                c[0] += 1
                c[1] += net > 0
                c[2] += net
                c[3] += gross
    bad = 0
    for r in tab.to_dict("records"):
        n, wins, net, gross = cells.pop((r["day"], r["window"]), [0, 0, 0.0, 0.0])
        same = r["trades"] == n and (n == 0 or (abs(r["win"] - wins / n * 100) < 1e-6 and abs(r["return"] - net) < 1e-6
                                                and abs(r["gross_return"] - gross) < 1e-6))
        bad += not same
    return bad + len(cells)


def main() -> None:
    lake = Lake.from_env()
    for symbol in ("ES", "NQ"):
        bars = lake.read_bars("cme", f"{symbol}_RAW", "1m", START, "2024-12-28",
                              hours="09:30-16:00 America/New_York").select(["ts", "open", "close"]).to_pandas()
        sessions, trades = sessions_and_trades(bars, symbol)
        tab = table(sessions, trades, symbol)
        full = len(sessions) - len(set(sessions) & HALF_DAYS)
        want = full * 78 + len(set(sessions) & HALF_DAYS) * 42
        print(f"INFO,{symbol},sessions={len(sessions)},first={sessions[0]},last={sessions[-1]},trades={len(trades)},"
              f"windows_without_bars={want - len(trades)},cost_points={cost_points(symbol):.4f}")
        print(f"CHECK,{symbol},cells={len(tab)},differences={check(bars, tab, symbol)}")
        for line in tab.round(3).to_csv(index=False, header=symbol == "ES").splitlines():
            print(f"ROW,{line}", flush=True)


if __name__ == "__main__":
    main()
