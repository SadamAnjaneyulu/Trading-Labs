"""Buy or sell over every time window of the day, by weekday: the site's Time windows page. No model is involved.

One trade a window a day: in at the open of the window's first minute, out at the close of its last. No stop, no
target. A window without either bar is left out. Days held back for the final exam are never read.

ES and NQ: 09:30 to 16:00 New York time on the front contract as traded (a roll only happens between sessions),
without New York stock exchange holidays, and without the windows from 13:00 on its half days. Costs are the desk's
(apps/web/src/lib/baseCosts.ts): 5.14 dollars a round trip and 2 ticks (0.5 points) slippage on each fill.

NIFTY, BANKNIFTY and SENSEX: 09:15 to 15:30 India time, with the fixed backtests of engine.agent_backtest. At the
money options (nearest expiry, a new strike every window) carry its costs: 1 point of slippage an order and the
published charges. The index itself cannot be traded, so it carries none.

Return is the sum of each trade's profit as a % of the price at entry (the index level for options), no compounding.
"""
from __future__ import annotations

from datetime import date, timedelta

import pandas as pd

from . import agent_backtest as bt
from .held import first_held
from .trade_metrics import metrics

MARKETS = {"ES": "cme", "NQ": "cme", "NIFTY": "nse", "BANKNIFTY": "nse", "SENSEX": "bse"}
US = {"cme"}
INSTRUMENTS = ("future", "index", "call", "put", "call_put")
US_OPEN, US_CLOSE, HALF_DAY_CLOSE = 9 * 60 + 30, 16 * 60, 13 * 60
IN_OPEN, IN_CLOSE = 9 * 60 + 15, 15 * 60 + 30
US_COSTS = {"ES": (50.0, 5.14, 0.5), "NQ": (20.0, 5.14, 0.5)}   # dollars a point, round trip dollars, slippage a fill
US_CALENDAR_END = date(2026, 12, 31)
# NYSE Group's published calendars for 2022 to 2026 (ir.theice.com), with the closure of 9 January 2025.
CLOSED = {date.fromisoformat(d) for d in (
    "2022-01-17 2022-02-21 2022-04-15 2022-05-30 2022-06-20 2022-07-04 2022-09-05 2022-11-24 2022-12-26 "
    "2023-01-02 2023-01-16 2023-02-20 2023-04-07 2023-05-29 2023-06-19 2023-07-04 2023-09-04 2023-11-23 2023-12-25 "
    "2024-01-01 2024-01-15 2024-02-19 2024-03-29 2024-05-27 2024-06-19 2024-07-04 2024-09-02 2024-11-28 2024-12-25 "
    "2025-01-01 2025-01-09 2025-01-20 2025-02-17 2025-04-18 2025-05-26 2025-06-19 2025-07-04 2025-09-01 2025-11-27 "
    "2025-12-25 "
    "2026-01-01 2026-01-19 2026-02-16 2026-04-03 2026-05-25 2026-06-19 2026-07-03 2026-09-07 2026-11-26 2026-12-25"
).split()}
HALF_DAYS = {date.fromisoformat(d) for d in (
    "2022-11-25 2023-07-03 2023-11-24 2024-07-03 2024-11-29 2024-12-24 2025-07-03 2025-11-28 2025-12-24 "
    "2026-11-27 2026-12-24").split()}
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday")
STATS = (("trades", "total_trades"), ("trades_per_day", "trades_per_day"), ("win", "win_rate"),
         ("pf", "profit_factor"), ("sharpe", "sharpe"), ("return", "return_pct"), ("max_dd", "max_drawdown_pct"))
GROSS_STATS = STATS[2:]


class StudyError(ValueError):
    pass


def clock(minute: int) -> str:
    return f"{minute // 60:02d}:{minute % 60:02d}"


def minute_of(hhmm: str) -> int:
    try:
        h, m = (int(x) for x in hhmm.split(":"))
    except ValueError:
        raise StudyError(f"{hhmm!r} is not a time like 09:30") from None
    if not (0 <= h < 24 and 0 <= m < 60):
        raise StudyError(f"{hhmm!r} is not a time like 09:30")
    return h * 60 + m


def us_cost_points(symbol: str) -> float:
    point_value, round_trip, slippage = US_COSTS[symbol]
    return 2 * slippage + round_trip / point_value


def _us_local(bars: pd.DataFrame) -> pd.DataFrame:
    local = pd.to_datetime(bars["ts"], utc=True).dt.tz_convert("America/New_York")
    return pd.DataFrame({"day": local.dt.date, "min": local.dt.hour * 60 + local.dt.minute,
                         "open": bars["open"].to_numpy(float), "close": bars["close"].to_numpy(float),
                         "weekday": local.dt.day_of_week})


def us_trades(bars: pd.DataFrame, symbol: str, side: str, step: int, first: int, last: int, start: date, end: date):
    """bars: ts (aware), open, close. Returns the sessions used and one row a trade."""
    df = _us_local(bars)
    df = df[(df["min"] >= US_OPEN) & (df["min"] < US_CLOSE) & (df["weekday"] < 5) & (df["day"] >= start)
            & (df["day"] <= end) & ~df["day"].isin(CLOSED)]
    df = df[~(df["day"].isin(HALF_DAYS) & (df["min"] >= HALF_DAY_CLOSE))]
    sessions = sorted(df["day"].unique())
    starts = range(first, last - step + 1, step)
    in_window = (df["min"] - first) % step
    at = df["min"] - in_window
    a = df[(in_window == 0) & at.isin(starts)].assign(at=at)[["day", "at", "open", "weekday"]]
    b = df[(in_window == step - 1) & at.isin(starts)].assign(at=at)[["day", "at", "close"]]
    t = a.merge(b, on=["day", "at"])
    t["window"] = [f"{clock(m)}-{clock(m + step)}" for m in t["at"]]
    t["gross_points"] = (t["close"] - t["open"]) * (1 if side == "buy" else -1)
    t["pnl_points"] = t["gross_points"] - us_cost_points(symbol)
    t["base"] = t["open"]
    return sessions, t


def us_check(bars: pd.DataFrame, rows: list[dict], symbol: str, side: str, step: int, first: int, last: int,
             start: date, end: date) -> int:
    """Count trades, wins and returns a second way, a plain loop over the bars, and return the rows that differ."""
    df = _us_local(bars)
    at = {(d, m): (o, c) for d, m, o, c in zip(df["day"], df["min"], df["open"], df["close"])}
    cells: dict[tuple, list] = {}
    for d in sorted({d for d, _ in at}):
        if not start <= d <= end or d.weekday() > 4 or d in CLOSED:
            continue
        for m in range(first, last - step + 1, step):
            a, b = at.get((d, m)), at.get((d, m + step - 1))
            if a is None or b is None or (d in HALF_DAYS and m + step - 1 >= HALF_DAY_CLOSE):
                continue
            gross = (b[1] - a[0]) * (1 if side == "buy" else -1)
            net = gross - us_cost_points(symbol)
            for name in ("All days", WEEKDAYS[d.weekday()]):
                c = cells.setdefault((name, f"{clock(m)}-{clock(m + step)}"), [0, 0, 0.0, 0.0])
                c[0] += 1
                c[1] += net > 0
                c[2] += net / a[0] * 100
                c[3] += gross / a[0] * 100
    bad = 0
    for r in rows:
        n, wins, net, gross = cells.pop((r["day"], r["window"]), [0, 0, 0.0, 0.0])
        same = r["trades"] == n and (n == 0 or (abs(r["win"] - wins / n * 100) < 1e-6 and abs(r["return"] - net) < 1e-6
                                                and abs(r["gross_return"] - gross) < 1e-6))
        bad += not same
    return bad + len(cells)


def before_held(held: list[dict] | None, market: str, symbol: str, start: date, end: date):
    """(last day that may be read, first held back day when that cuts the range). Raises when all of it is held."""
    names = [symbol, f"{symbol}_RAW"] if market in US else [symbol]
    cuts = [c for c in (first_held(held or [], market, n) for n in names) if c]
    if cuts and end >= (cut := min(cuts)):
        if start >= cut:
            raise StudyError(f"Every day asked for is held back for the final exam (from {cut}).")
        return cut - timedelta(days=1), cut
    return end, None


def us_bars(lake, symbol: str, start: date, end: date) -> pd.DataFrame:
    """The regular hours 1 minute bars of the front contract as traded."""
    return lake.read_bars("cme", f"{symbol}_RAW", "1m", start.isoformat(), (end + timedelta(days=1)).isoformat(),
                          hours="09:30-16:00 America/New_York").select(["ts", "open", "close"]).to_pandas()


def table(sessions: list, trades: pd.DataFrame) -> list[dict]:
    """One row for every window on all days, and one for every window on each weekday."""
    weekday = pd.Series([d.weekday() for d in trades["day"]], index=trades.index)
    days_of = {"All days": sessions} | {w: [d for d in sessions if d.weekday() == i] for i, w in enumerate(WEEKDAYS)}
    rows = []
    for window, part in trades.groupby("window", sort=True):
        for name, days in days_of.items():
            sub = part if name == "All days" else part[weekday.loc[part.index] == WEEKDAYS.index(name)]
            net = metrics(sub[["day", "pnl_points", "base", "gross_points"]], days)
            gross = metrics(sub[["day", "base"]].assign(pnl_points=sub["gross_points"]), days)
            rows.append({"day": name, "window": window}
                        | {k: net[src] for k, src in STATS}
                        | {f"gross_{k}": gross[src] for k, src in GROSS_STATS})
    return rows


def _india(lake, market, symbol, instrument, side, step, first, last, start, end):
    wins = bt.windows(clock(first), clock(last), step)
    if instrument == "index":
        trades, sessions, missing = bt.index_trades(lake, market, symbol, start.isoformat(), end.isoformat(), wins, side)
        return trades, sessions, missing
    rights = {"call": ["C"], "put": ["P"], "call_put": ["C", "P"]}[instrument]
    trades, sessions, missing = bt.option_trades(lake, market, symbol, start.isoformat(), end.isoformat(), wins, rights, side)
    if instrument == "call_put" and not trades.empty:
        legs = trades.groupby(["day", "window"], as_index=False).agg(
            legs=("right", "count"), pnl_points=("pnl_points", "sum"), gross_points=("gross_points", "sum"), base=("base", "first"))
        trades = legs[legs["legs"] == 2]                 # both legs or neither
    return trades, sessions, missing


def run(lake, symbol: str, instrument: str, side: str, step: int, first: str, last: str, start: date, end: date,
        held: list[dict] | None = None) -> dict:
    """The whole study. Raises StudyError with a message for the user."""
    symbol = symbol.upper()
    market = MARKETS.get(symbol)
    if market is None:
        raise StudyError(f"Pick one of {', '.join(MARKETS)}.")
    us = market in US
    if instrument not in INSTRUMENTS or (instrument == "future") != us:
        raise StudyError("ES and NQ are tested as futures; Indian markets as the index or at the money options.")
    if side not in ("buy", "sell"):
        raise StudyError("Side must be buy or sell.")
    a, b = minute_of(first), minute_of(last)
    opens, closes = (US_OPEN, US_CLOSE) if us else (IN_OPEN, IN_CLOSE)
    if not opens <= a < b <= closes:
        raise StudyError(f"Times must be inside {clock(opens)} to {clock(closes)}, the start before the end.")
    if not 1 <= step <= b - a:
        raise StudyError("The window is longer than the time picked.")
    if start > end:
        raise StudyError("The first day is after the last day.")
    if us and end > US_CALENDAR_END:
        raise StudyError(f"The holiday calendar ends on {US_CALENDAR_END}. Pick an earlier last day.")
    end, cut = before_held(held, market, symbol, start, end)
    notes = [f"Days from {cut} are held back for the final exam and were not read."] if cut else []

    if us:
        bars = us_bars(lake, symbol, start, end)
        sessions, trades = us_trades(bars, symbol, side, step, a, b, start, end)
        costs = "Costs: $5.14 a round trip and 2 ticks slippage on each fill."
    else:
        try:
            trades, sessions, missing = _india(lake, market, symbol, instrument, side, step, a, b, start, end)
        except bt.BacktestError as e:
            raise StudyError(str(e)) from None
        costs = ("No costs: the index itself cannot be traded." if instrument == "index" else
                 f"Costs: 1 point slippage on each order and published charges (today's rates, lot of {bt.LOT[symbol]}).")
        if missing:
            notes.append(f"{missing} wanted trades had no bar and were left out.")
    if trades.empty:
        raise StudyError("No trades: there are no bars at those times in that range.")
    rows = table(sessions, trades)
    if us:
        differ = us_check(bars, rows, symbol, side, step, a, b, start, end)
        notes.append("Trades, wins and returns were counted a second way: "
                     + ("no differences." if not differ else f"{differ} rows differ, so do not trust this run."))
    notes.append(f"{len(rows)} window and weekday rows were compared. The best of so many look good partly by luck.")
    what_of = {"future": symbol, "index": f"the {symbol} index", "call": f"the {symbol} at the money call",
               "put": f"the {symbol} at the money put", "call_put": f"the {symbol} at the money call and put together"}
    what = (f"{'Buy' if side == 'buy' else 'Sell'} {what_of[instrument]} at the start of each {step} minute window from "
            f"{clock(a)} to {clock(b)} {'New York' if us else 'India'} time and close at its end. {costs}")
    return {"what": what, "notes": notes, "first_day": str(sessions[0]), "last_day": str(sessions[-1]),
            "sessions": len(sessions), "rows": rows}
