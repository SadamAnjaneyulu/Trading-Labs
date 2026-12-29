"""The research chat agent: answers questions about the stored market data by writing and running Python.

Built on Pydantic AI (MIT). The model gets eight tools:

  list_data    which bar series and files are stored, and their dates
  list_files   the files under one folder, such as the option expiries of an underlying
  load_bars    one bar series, raw or as daily bars, saved for the code under a name
  load_file    one stored table (FII and DII positions, F&O and equity bhavcopy, an options expiry)
  load_option_prices  option bars at set times of day over many days, nearest expiry, strikes around the money
  backtest_intraday   one trade a day from one time to another, index or option, fixed tested metrics
  backtest_windows    the same for every window of a day (09:15 to 09:30, 09:30 to 09:45 ...)
  run_python   pandas and numpy code over what was loaded (engine/pysandbox.py)

Only the engine reads the lake. The code runs in a locked child process and sees nothing but the loaded files.
The model keys come with each request from the web app, so the engine keeps none.
"""
from __future__ import annotations

import asyncio
import re
import shutil
import sys
import tempfile
import time
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import io

import pandas as pd
import pyarrow.parquet as pq
from pydantic_ai import Agent, ModelRetry, RunContext

from . import pysandbox, window_study
from .held import first_held
from .lake import Lake, LakeError, TIMEFRAMES

# Rule 11 of the instructions is cut down from ponytail (github.com/DietrichGebert/ponytail), MIT licence,
# Copyright (c) 2026 DietrichGebert.
NAME = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
FILE_PREFIXES = ("nse/participant/", "nse/fo_index/", "nse/equity/", "options/")
MAX_ROWS = 2_500_000
MAX_ROWS_SHOWN = 80          # a longer backtest table is shortened for the model, not for the answer
QUESTION_BUDGET_S = 230
# "The oldest 3 years" counts from the first stored day. A small model tends to count back from today instead.
OLDEST = re.compile(r"\b(oldest|earliest|first)\s+(\d+|one|two|three|four|five)[\s-]*(years?|yrs?|months?)\b", re.I)
NEWEST = re.compile(r"\b(latest|last|recent|newest)\b", re.I)
# A question that asks for each day of the week gets the weekday rows even if the model leaves them out.
BY_DAY = re.compile(r"day[\s-]*(by|wise)|week[\s-]*days?|days? (in|of) (a|the) week", re.I)
MAX_HISTORY_CHARS = 12_000

CATALOG = """Stored data (read it with the tools; times are UTC):
- nse: NIFTY, BANKNIFTY, FINNIFTY, INDIAVIX 1m from 2020; NIFTY sector indices (NIFTYIT, NIFTYPHARMA, ...) and
  NIFTY100, NIFTY500, NIFTYMIDCAP 1m from 2025; about 1,650 NSE stocks 1m from 2020 (symbols as on NSE, with
  & and - written as _ , for example M_M for M&M). NSE trades 03:45 to 10:00 UTC (09:15 to 15:30 India time).
- bse: SENSEX 1m from Sep 2022, BANKEX and BSE100 1m from 2025, index futures per expiry such as
  SENSEX_FUT_2026-12-31.
- cme: ES and NQ continuous front month, 1m and 1s, from Dec 2021. New York regular hours are 09:30 to 16:00
  America/New_York: the 09:30 open is the open of the 09:30 bar and the 16:00 close is the close of the 15:59 bar.
  load_bars with daily=true keeps these regular hours.
  The backtest tools read the contract as traded (ES_RAW, NQ_RAW); use those names for price tests of your own.
- No gold, no crypto, no US stocks in this store.
- Files (load_file): nse/participant/data.parquet (FII, DII, CLIENT, PRO and TOTAL F&O positions by day, report
  'oi' or 'volume'; columns future_index_long/short, option_index_call_long/short, ...);
  nse/fo_index/year=YYYY/data.parquet (NSE index F&O bhavcopy: symbol, expiry, option_type CE/PE, strike, close,
  settle, volume, open_interest); nse/equity/year=YYYY/data.parquet (NSE equity bhavcopy with the official close,
  prev_close, volume, delivery_pct; filter series EQ); options/market=nse/underlying=NIFTY/expiry=YYYY-MM-DD/data.parquet
  (1m bars of every strike, right C or P; also BANKNIFTY, SENSEX, BANKEX). For an option test over many days use
  load_option_prices, never one expiry file at a time."""

INSTRUCTIONS = f"""You answer a trader's questions about market data in Trading Labs.

How to answer:
Preserve the user's instrument, side, signal, range, timeframe, exit and costs exactly.
Distinguish stated rules from assumptions. Never turn a sell into a buy, a signal into
a fixed time, or silently answer a new-test request with an old run. Ask one short
question when a rule required for the test is unclear; do not substitute a different strategy.
If the user says not to run, do not run code or a backtest. State "Not run" and show
the requested rules. Check data only if asked; do not invent availability, dates, costs,
results or a tool call. Do not promise a test can be run before checking its capability
and data. If a step fails, mark it failed; do not present it as a completed result.
backtest_intraday and backtest_windows accept fixed entry and exit times only. They do
not implement signal-triggered entries, range breaks, stops or targets. Never claim
those rules are supported parameters. If the exact rules cannot be tested, say so.
Use custom code only with suitable data and clear rules; label it as custom, not a
tested tool. Never present an unexecuted plan as a completed result.

1. Answer what was asked, in full. You may load any stored data, run any analysis you judge useful and add your
   own view or idea when it helps, saying that it is yours.
2. Every number comes from code you ran with run_python on data you loaded. Never state a number you did not print.
3. If two readings of the question give different numbers, ask one short question and stop, without loading data.
   Examples: "logarithms month by month" can mean monthly log returns, ln(close / previous close), or the log of
   each month's close, so ask "Do you mean monthly log returns or the log of each month's closing level?";
   "volatility" with no window needs one. Do not pick for the user. If only the period is missing, use all stored
   data and name the range: a question about a time of day ("from 12:30 to 1:30") is about every stored day,
   never only today. Times the user gives are India time for nse and bse and New York time for cme.
   "Oldest" or "first" 3 years means counted from the first stored day, "latest" or "last" back from the newest.
   "How does X behave" over a window needs no question: answer with the average change and its standard
   deviation in percent, the share of up days, and buying at the start and selling at the end (total trades,
   win rate, profit factor, Sharpe, return, max drawdown, trades per day, no costs unless given, and say so). A follow up such as "after that, day by day in a week" keeps the meaning the user chose
   before: by weekday means grouped by Monday to Friday.
4. Before you say data is missing, call list_data and say which dates are stored.
5. Any daily question (returns, gaps, ranges, drawdowns, sessions) uses load_bars with daily=true, which keeps
   exchange hours only. In nse and bse 1m bars the 03:30 UTC bar is the pre open and repeats the previous close, and
   bars after 10:00 UTC are flat, so never take a daily open or close from raw 1m bars. Official daily stock closes
   are in the equity bhavcopy, not in the 1m bars. Give returns, volatility and drawdowns in percent.
6. When a number comes from code you wrote yourself, say so: only the backtest tools are tested code.
   Work out percentages in code (times 100) and print them with a % sign, then copy them as printed.
   Any test that opens at one time of day and closes at another, for the index or an option, uses
   backtest_intraday, and a test of many time windows uses backtest_windows: they hold the tested trade and metric
   code, so use them instead of writing that code yourself. Both work for ES and NQ too (instrument future, New York
   times), with the desk's costs. For metrics on each day of the week use by_weekday. For anything they do not
   cover, write your own code. As soon as one of them answers the question, reply with its table as
   it is, every row; do not check it with more code or run it again. The desk adds the table and its "What I
   ran" line to your answer itself, so never retype them. Option trades carry the desk's costs unless the user
   asks for none (cost_points 0) or names their own. Option code you write yourself has no costs: say so. To filter or sort their rows (such as Sharpe above 1), run_python on the saved trades with
   metrics(trades, sessions), the same tested function, as the tool's output shows. Ask the user before you give a return on capital when they
   name no capital: the tools give % of the index value of one unit.
   Other option work over many days uses load_option_prices. Work every metric from the profit or loss in index
   points of one option per day: win rate, profit factor, Sharpe (daily points, a day without a trade counted
   as 0), total points, max drawdown in points, and total points as a percent of all premium sold as the return.
   Never mix a percent of each premium into these. Rupees only with a lot size the user gives. Say in the Data
   line which expiry and which strike were used and how (for example nearest expiry, strike closest to the
   index at 12:30), and how many days had no bar at a time asked for, so were left out.
   A backtest follows the user's rules exactly. Unless they name other numbers, report total trades, win rate,
   profit factor, Sharpe, return, max drawdown and trades per day. Sharpe is the mean of the daily returns over
   their standard deviation times the square root of 252, with a day without a trade counted as 0.
7. Before answering, check each number makes sense for what it is: a correlation lies between -1 and 1, a share
   of days between 0% and 100%, a daily index move is rarely above 10%. If not, find the mistake and run again.
8. Speak to the user as "you"; never write "the user". Put the answer first. Use a markdown table for more than three numbers. End with one line that starts
   "Data:" and names the series and the dates used. Never use em dashes.
9. Loaded data and variables are gone after each run_python call and each new message: load and compute again.
   The code can import only pandas, numpy and the standard library math, statistics, datetime, zoneinfo,
   collections and similar. It reads loaded data with data("name"); print what you need.

10. Days held back for the final exam are never loaded. When a tool says so, say which days were left out.
11. Write the least code that answers: first a tested tool or metrics(); else a pandas or numpy built-in; else the
    shortest plain code. No classes and no options nobody asked for; print only what the answer needs. Never drop
    a check on the data.

{CATALOG}
"""


@dataclass
class Workspace:
    folder: Path
    names: list[str] = field(default_factory=list)
    steps: list[dict] = field(default_factory=list)
    lake: Lake | None = None
    # What successful tool calls printed in this message: the only place an answer's numbers may come from.
    printed: list[str] = field(default_factory=list)
    asked: str = ""
    # Backtests already run for this message, so the same one is never run (or counted) twice.
    ran: dict = field(default_factory=dict)
    # Days kept for the final exam, as the web app sends them: {market, symbol, start, dated, but_not}.
    held: list[dict] = field(default_factory=list)
    # Price days this message showed, for the web app to record as seen: (market, symbol) -> [first, last, tries].
    read: dict[tuple[str, str], list] = field(default_factory=dict)

    def saw(self, market: str, symbol: str, first, last, tries: int = 1) -> None:
        a, b = str(first)[:10], str(last)[:10]
        had = self.read.get((market, symbol))
        self.read[(market, symbol)] = [min(a, had[0]), max(b, had[1]), had[2] + tries] if had else [a, b, tries]

    def get_lake(self) -> Lake:
        if self.lake is None:
            self.lake = Lake.from_env()
        return self.lake

    def step(self, tool: str, args: dict, ok: bool, result=None, error: str | None = None):
        self.steps.append({"tool": tool, "args": args, "ok": ok, **({"result": result} if result is not None else {}),
                           **({"error": error} if error else {})})


def held_from(ws: Workspace, market: str, symbol: str) -> date | None:
    """The first held back day of a series, or None."""
    return first_held(ws.held, market, symbol)


def _left_out(cut: date) -> str:
    return f"Days from {cut.isoformat()} are held back for the final exam and were not loaded. Tell the user."


def _open_rows(ws: Workspace, table, market: str, symbol: str | None = None):
    """The rows of a stored table that are not held back, and the earliest date any were held back from. A table
    of many symbols is cut symbol by symbol."""
    import pyarrow as pa
    import pyarrow.compute as pc
    if not ws.held or not table.num_rows:
        return table, None
    names = [symbol] if symbol else (table["symbol"].unique().to_pylist() if "symbol" in table.column_names else [])
    cuts = {n: c for n in names if n and (c := held_from(ws, market, n))}
    if not cuts:
        return table, None
    column = "session_date" if "session_date" in table.column_names else "ts" if "ts" in table.column_names else None
    if column is None:
        return table.slice(0, 0), min(cuts.values())
    kind = table.schema.field(column).type

    def before(cut: date):
        if pa.types.is_date(kind):
            return pc.less(table[column], pa.scalar(cut, kind))
        if pa.types.is_timestamp(kind):
            return pc.less(table[column], pa.scalar(datetime(cut.year, cut.month, cut.day, tzinfo=timezone.utc), kind))
        return pc.less(pc.utf8_slice_codeunits(table[column].cast(pa.string()), 0, 10), cut.isoformat())

    if symbol:
        keep = before(cuts[symbol])
    else:
        keep = pa.chunked_array([pa.array([True] * table.num_rows)])
        for n, cut in cuts.items():
            keep = pc.and_(keep, pc.or_(pc.not_equal(table["symbol"], n), before(cut)))
    out = table.filter(pc.fill_null(keep, False))
    return out, (min(cuts.values()) if out.num_rows < table.num_rows else None)


def _summary(df: pd.DataFrame, name: str) -> str:
    with pd.option_context("display.width", 160, "display.max_columns", 20):
        return (f"Loaded {len(df):,} rows as {name!r}. Columns: {', '.join(f'{c} ({t})' for c, t in df.dtypes.astype(str).items())}.\n"
                f"First rows:\n{df.head(3).to_string()}\nLast rows:\n{df.tail(3).to_string()}")


def _save(ws: Workspace, name: str, df: pd.DataFrame) -> None:
    df.to_parquet(ws.folder / f"{name}.parquet")
    if name not in ws.names:
        ws.names.append(name)


def daily_bars(bars: pd.DataFrame, market: str) -> pd.DataFrame:
    """One row per session_date from minute bars. For nse and bse only 09:15 to 15:30 India time counts, so the
    pre open bar (which repeats the previous close) and the flat bars after the close are left out."""
    b = bars
    if market in ("nse", "bse") and len(b):
        m = b["ts"].dt.hour * 60 + b["ts"].dt.minute
        b = b[(m >= 3 * 60 + 45) & (m < 10 * 60)]
    g = b.groupby("session_date", sort=True)
    d = pd.DataFrame({"open": g["open"].first(), "high": g["high"].max(), "low": g["low"].min(),
                      "close": g["close"].last(), "volume": g["volume"].sum()})
    d.index = pd.to_datetime(d.index)
    d.index.name = "date"
    return d.reset_index()


# ---------------------------------------------------------------- tools (plain functions, tested directly)
def tool_list_data(ws: Workspace, search: str = "") -> str:
    cov = ws.get_lake().coverage()
    s = search.strip().upper()
    rows = [c for c in cov if not s or s in c["symbol"].upper() or s in c["market"].upper()]
    rows = [c for c in rows if "_FUT_" not in c["symbol"]] + [c for c in rows if "_FUT_" in c["symbol"]]
    lines = [f'{c["market"]} {c["symbol"]} {c["timeframe"]}: {c["rows"]:,} bars, {str(c["first"])[:10]} to {str(c["last"])[:10]}'
             for c in rows[:60]]
    more = f"\n... and {len(rows) - 60} more; search narrower." if len(rows) > 60 else ""
    ws.step("list_data", {"search": search}, True, {"series": len(rows)})
    return ("\n".join(lines) + more) if lines else f"No bar series match {search!r}. {CATALOG}"


def tool_list_files(ws: Workspace, prefix: str) -> str:
    if not prefix.startswith(FILE_PREFIXES):
        return f"prefix must start with one of {', '.join(FILE_PREFIXES)}"
    keys = [k for k, _ in ws.get_lake().store.list(prefix)]
    ws.step("list_files", {"prefix": prefix}, True, {"files": len(keys)})
    if not keys:
        return f"No files under {prefix}"
    shown = keys if len(keys) <= 80 else keys[:20] + ["..."] + keys[-60:]
    return f"{len(keys)} files:\n" + "\n".join(shown)


def tool_load_bars(ws: Workspace, name: str, market: str, symbol: str, timeframe: str = "1m",
                   start: str | None = None, end: str | None = None, daily: bool = False) -> str:
    args = {"name": name, "market": market, "symbol": symbol, "timeframe": timeframe, "start": start, "end": end, "daily": daily}
    if not NAME.match(name):
        return "name must be lower case letters, digits and _ , starting with a letter"
    if timeframe not in TIMEFRAMES:
        return f"timeframe must be one of {', '.join(TIMEFRAMES)}"
    try:
        regular = {"hours": "09:30-16:00 America/New_York"} if daily and market == "cme" else {}
        t = ws.get_lake().read_bars(market, symbol, "1m" if daily else timeframe, start, end, **regular)
    except LakeError as e:
        ws.step("load_bars", args, False, error=str(e))
        return f"Could not load: {e}"
    t, cut = _open_rows(ws, t, market, symbol)
    if t.num_rows == 0 and cut:
        ws.step("load_bars", args, False, error="held back")
        return f"Every {symbol} bar asked for is held back. {_left_out(cut)}"
    if t.num_rows == 0:
        ws.step("load_bars", args, False, error="no bars")
        return f"No {market} {symbol} {timeframe} bars between {start or 'the first'} and {end or 'the last'} stored date. Call list_data to see what is stored."
    if t.num_rows > MAX_ROWS:
        ws.step("load_bars", args, False, error="too many rows")
        return f"That is {t.num_rows:,} bars, more than {MAX_ROWS:,}. Use a shorter range, a larger timeframe or daily=true."
    df = t.to_pandas()
    day = df["session_date"] if "session_date" in df else df["ts"].dt.date
    ws.saw(market, symbol, day.min(), day.max())
    if daily:
        df = daily_bars(df, market)
    _save(ws, name, df)
    ws.step("load_bars", args, True, {"rows": len(df), **({"held_back_from": cut.isoformat()} if cut else {})})
    out = _summary(df, name) + (f"\n{_left_out(cut)}" if cut else "")
    ws.printed.append(out)
    return out


OPTION_MAX_EXPIRIES = 400


def _ist_minute(hhmm: str) -> int:
    h, m = (int(x) for x in hhmm.split(":"))
    return h * 60 + m - 330          # minutes after 00:00 UTC


def tool_load_option_prices(ws: Workspace, name: str, underlying: str, start: str, end: str, times: list[str],
                            strikes_each_side: int = 0, expiry: str = "nearest", market: str = "nse") -> str:
    """One row per day, time, strike and side (C or P) from the stored 1 minute option bars: the bar that opens
    at each India time in `times`, for the nearest expiry on or after the day (on an expiry day, that day's own).
    The at the money strike is fixed each day at the first time in `times`: the listed strike closest to the
    index open of that minute. strikes_each_side keeps that many listed strikes above and below it."""
    args = {"name": name, "underlying": underlying, "start": start, "end": end, "times": times,
            "strikes_each_side": strikes_each_side, "expiry": expiry, "market": market}
    if market not in ("nse", "bse") or not re.fullmatch(r"[A-Z]{2,15}", underlying or ""):
        return "market must be nse or bse, and underlying an index such as NIFTY, BANKNIFTY or SENSEX"
    if not NAME.match(name):
        return "name must be lower case letters, digits and _ , starting with a letter"
    if expiry != "nearest":
        return "expiry must be nearest (the nearest expiry on or after each day)"
    try:
        mins = [_ist_minute(t) for t in times]
    except ValueError:
        return "times must be India times like 12:30"
    if not mins or not 0 <= strikes_each_side <= 20:
        return "give at least one time, and strikes_each_side from 0 to 20"
    lake = ws.get_lake()
    under = f"options/market={market}/underlying={underlying}/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(k[len(prefix):].split("/")[0]) for k, _ in lake.store.list(under) if k.startswith(prefix))
    if not expiries:
        ws.step("load_option_prices", args, False, error="not stored")
        return f"No {underlying} option prices are stored. Call list_files with options/ to see what is."
    bars = lake.read_bars(market, underlying, "1m", start, f"{end}T23:59:00+00:00")
    if bars.num_rows == 0:
        ws.step("load_option_prices", args, False, error="no index bars")
        return f"No {market} {underlying} 1m index bars between {start} and {end}."
    idx = bars.select(["ts", "open"]).to_pandas()
    idx["day"] = idx["ts"].dt.date
    idx["min"] = idx["ts"].dt.hour * 60 + idx["ts"].dt.minute
    idx = idx[idx["min"].isin(mins)]
    spot = {(r.day, r.min): float(r.open) for r in idx.itertuples()}
    days = sorted({d for d, _ in spot})
    cut = held_from(ws, market, underlying)
    if cut and any(d >= cut for d in days):
        days = [d for d in days if d < cut]
        if not days:
            ws.step("load_option_prices", args, False, error="held back")
            return f"Every {underlying} day asked for is held back. {_left_out(cut)}"
    else:
        cut = None
    import bisect as _b
    by_exp: dict[date, list[date]] = {}
    for d in days:
        i = _b.bisect_left(expiries, d)
        if i < len(expiries):
            by_exp.setdefault(expiries[i], []).append(d)
    if len(by_exp) > OPTION_MAX_EXPIRIES:
        return f"That needs {len(by_exp)} expiry files, more than {OPTION_MAX_EXPIRIES}. Ask for a shorter range."

    def one(e: date) -> list[dict]:
        raw = lake.store.get(f"{prefix}{e.isoformat()}/data.parquet")
        if raw is None:
            return []
        import pyarrow as pa
        import pyarrow.compute as pc
        tab = pq.read_table(io.BytesIO(raw), columns=["ts", "strike", "right", "open", "close", "volume"])
        del raw
        # Keep only the wanted minutes before anything is turned into pandas: a file holds over a million bars.
        secs = pc.cast(pc.cast(tab["ts"], pa.timestamp("s", tz="UTC")), pa.int64())
        want = pa.array([int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp()) + m * 60
                         for d in by_exp[e] for m in mins], pa.int64())
        t = tab.filter(pc.is_in(secs, value_set=want)).to_pandas()
        del tab
        t["day"] = t["ts"].dt.date
        t["min"] = t["ts"].dt.hour * 60 + t["ts"].dt.minute
        out = []
        for d, g in t.groupby("day"):
            at = g[g["min"] == mins[0]]
            s0 = spot.get((d, mins[0]))
            if at.empty or s0 is None:
                continue
            listed = sorted(at["strike"].unique())
            k = min(range(len(listed)), key=lambda i: abs(listed[i] - s0))
            keep = set(listed[max(0, k - strikes_each_side): k + strikes_each_side + 1])
            atm = listed[k]
            for r in g[g["strike"].isin(keep)].itertuples():
                out.append({"day": d, "time_ist": f"{(r.min + 330) // 60:02d}:{(r.min + 330) % 60:02d}",
                            "expiry": e, "days_to_expiry": (e - d).days, "strike": float(r.strike), "right": r.right,
                            "atm_strike": float(atm), "strike_from_atm": listed.index(r.strike) - k if r.strike in listed else None,
                            "open": float(r.open), "close": float(r.close), "volume": float(r.volume),
                            "index_open": spot.get((d, r.min))})
        return out

    from concurrent.futures import ThreadPoolExecutor
    rows: list[dict] = []
    with ThreadPoolExecutor(6) as pool:
        for part in pool.map(one, sorted(by_exp)):
            rows.extend(part)
    if not rows:
        ws.step("load_option_prices", args, False, error="no option bars at those times")
        return "No option bars at those times in that range."
    df = pd.DataFrame(rows).sort_values(["day", "time_ist", "strike", "right"]).reset_index(drop=True)
    ws.saw(market, underlying, df["day"].min(), df["day"].max())
    _save(ws, name, df)
    ws.step("load_option_prices", args, True, {"rows": len(df), "days": int(df["day"].nunique()), "expiries": len(by_exp),
                                               **({"held_back_from": cut.isoformat()} if cut else {})})
    out = _summary(df, name) + f"\n{df['day'].nunique()} days with option bars out of {len(days)} index days; {len(by_exp)} expiries read."
    out += f"\n{_left_out(cut)}" if cut else ""
    ws.printed.append(out)
    return out


def _us_trades(lake, symbol: str, side: str, wins, first: date, last: date, weekdays, cost_points):
    """ES or NQ trades from the Time windows code (engine.window_study), with minutes on the New York clock."""
    from . import agent_backtest as bt
    a, b, step = wins[0][0], wins[-1][1], wins[0][1] - wins[0][0]
    if not window_study.US_OPEN <= a < b <= window_study.US_CLOSE:
        raise bt.BacktestError("These tools cover 09:30 to 16:00 New York time. For other hours load the bars and write code.")
    if last > window_study.US_CALENDAR_END:
        raise bt.BacktestError(f"The holiday calendar ends on {window_study.US_CALENDAR_END}.")
    sessions, trades = window_study.us_trades(window_study.us_bars(lake, symbol, first, last), symbol, side, step, a, b,
                                              first, last)
    keep = bt._weekday_filter(weekdays)
    if keep is not None:
        trades = trades[[d.weekday() in keep for d in trades["day"]]]
    if cost_points is not None:
        trades = trades.assign(pnl_points=trades["gross_points"] - cost_points)
    wanted = sum(1 for d in sessions if keep is None or d.weekday() in keep for en, ex in wins
                 if not (d in window_study.HALF_DAYS and ex - 1 >= window_study.HALF_DAY_CLOSE))
    return trades, sessions, wanted - len(trades)


def _bt_run(ws: Workspace, tool: str, name: str, underlying: str, instrument: str, rights: list[str], side: str,
            wins, start: str, end: str, weekdays, strike_offset: int, cost_points: float | None, by: list[str],
            capital: float | None, lot_size: float | None, args: dict, by_weekday: bool = False) -> str:
    from . import agent_backtest as bt
    if not NAME.match(name):
        return "name must be lower case letters, digits and _ , starting with a letter"
    us = underlying.upper() in window_study.US_COSTS
    if side not in ("sell", "buy") or (not us and instrument not in ("option", "index")):
        return "side must be sell or buy, and instrument option or index"
    if us and instrument == "option":
        return "No ES or NQ options are stored: use instrument future."
    if us and (capital or lot_size):
        return "capital and lot_size do not apply to ES and NQ here: returns are % of the price at entry."
    rights = [r.upper()[:1] for r in (rights or ["P"])]
    if instrument == "option" and not set(rights) <= {"C", "P"}:
        return "rights must be C (call) and or P (put)"
    if not set(by) <= {"window", "right", "year", "weekday"}:
        return "by may hold window, right, year and weekday"
    market = "cme" if us else "bse" if underlying.upper() in ("SENSEX", "BANKEX") else "nse"
    try:
        first, last = date.fromisoformat(start), date.fromisoformat(end)
    except ValueError:
        return "start and end must be dates like 2024-01-31"
    try:
        until, cut = window_study.before_held(ws.held, market, underlying.upper(), first, last)
    except window_study.StudyError:
        ws.step(tool, args, False, error="held back")
        return f"Every {underlying.upper()} day asked for is held back. {_left_out(held_from(ws, market, underlying))}"
    end = until.isoformat() if cut else end
    if OLDEST.search(ws.asked) and not NEWEST.search(ws.asked):
        stored = min((str(c["first"])[:10] for c in ws.get_lake().coverage() if c["market"] == market
                      and c["symbol"] == underlying.upper() + ("_RAW" if us else "")), default=None)
        if stored and first > date.fromisoformat(stored) + timedelta(days=31):
            ws.step(tool, args, False, error="not the oldest days")
            return (f"Not run. The question asks for the oldest data and {underlying.upper()} is stored from {stored}: "
                    f"count the period forward from {stored}.")
    every_day = not weekdays or len(set(weekdays)) >= 5
    key = (market, underlying.upper(), "future" if us else instrument, side, tuple(sorted(rights)) if instrument == "option" else (),
           tuple(wins), first, until, () if every_day else tuple(sorted(weekdays)), strike_offset, cost_points,
           capital, lot_size, tuple(b for b in by if not (us and b == "right") and not (by_weekday and b == "weekday")))
    done = ws.ran.get(key)
    if done and (done[1] or not by_weekday):
        return (f"You already ran this as '{done[0]}' and its table is already in your answer. Do not run it again: "
                "write your reply now, or ask for something different.")
    try:
        if us:
            trades, sessions, missing = _us_trades(ws.get_lake(), underlying.upper(), side, wins, first, until,
                                                   weekdays, cost_points)
        elif instrument == "index":
            trades, sessions, missing = bt.index_trades(ws.get_lake(), market, underlying.upper(), start, end, wins, side,
                                                        weekdays, cost_points)
        else:
            trades, sessions, missing = bt.option_trades(ws.get_lake(), market, underlying.upper(), start, end, wins,
                                                         rights, side, weekdays, strike_offset, cost_points, lot_size)
    except (bt.BacktestError, window_study.StudyError, LakeError) as e:
        ws.step(tool, args, False, error=str(e))
        return f"Could not run: {e}"
    if trades.empty:
        ws.step(tool, args, False, error="no trades")
        return "No trades: no bars at those times in that range."
    if us:
        by = [b for b in by if b != "right"]
    tab = bt.table(trades, sessions, by, capital, lot_size)
    if by_weekday:                                   # every weekday, after all days together
        whole = bt.table(trades, sessions, [b for b in by if b != "weekday"], capital, lot_size)
        whole.insert(0, "weekday", "All days")
        tab = pd.concat([whole, tab[whole.columns]], ignore_index=True)
    ws.saw(market, underlying.upper(), sessions[0], sessions[-1], len(tab))
    ws.ran[key] = (name, by_weekday)
    _save(ws, name, trades)
    _save(ws, f"{name}_sessions", pd.DataFrame({"day": sessions}))
    base = (f"a capital of {capital:,.0f} for {lot_size:g} units" if capital and lot_size
            else "the price at entry, one contract" if us else "the index value at entry, one unit")
    # Written from the settings the tool actually ran, so a misread question shows.
    if us:
        what = f"{side} {underlying.upper()} futures"
    elif instrument == "option":
        strike = f"the strike {strike_offset:+d} from at the money" if strike_offset else "at the money"
        legs = " and ".join("call" if r == "C" else "put" for r in rights)
        what = f"{side} {underlying.upper()} {strike} {legs} (nearest expiry)"
    else:
        what = f"{side} the {underlying.upper()} index"
    step = wins[0][1] - wins[0][0]
    at, zone = (window_study.clock, "New York") if us else (bt.label, "India")
    when = (f"every {step} minute window from {at(wins[0][0])} to {at(wins[-1][1])} {zone} time, each on its own"
            if len(wins) > 1 else f"in at {at(wins[0][0])}, out at {at(wins[0][1])} {zone} time")
    if us and cost_points is None:
        costs = "Costs: $5.14 a round trip and 2 ticks slippage on each fill."
    elif instrument == "option" and cost_points is None:
        lot = lot_size or bt.LOT[underlying.upper()]
        costs = (f"Costs: {bt.SLIPPAGE_POINTS:g} point slippage on each order and published charges (today's rates, "
                 f"brokerage on a lot of {lot:g}).")
    elif cost_points:
        costs = f"Costs: {cost_points:g} points a trade."
    else:
        costs = "No costs."
    charged = bool(cost_points) or ((us or instrument == "option") and cost_points is None)
    head = (f"What I ran: {what}, {when}. {start} to {end}, {len(sessions)} trading sessions"
            + (f", only {', '.join(weekdays)}" if weekdays else "") + f". {costs} "
            f"Return and drawdown are % of {base}, no compounding; Sharpe uses every session (0 without a trade). "
            f"{missing} wanted trades had no bar and were left out." + (f" Days from {cut.isoformat()} are held back for the final exam and were left out." if cut else ""))
    saved = f"\n\nTrades saved as '{name}' and the sessions as '{name}_sessions' for run_python: metrics(data('{name}'), data('{name}_sessions').day)."
    out = head + "\n\n" + bt.markdown(tab, by, charged) + saved
    ws.step(tool, args, True, {"trades": int(len(trades)), "rows": int(len(tab)), "missing": int(missing), "output": out})
    ws.printed.append(out)
    if len(tab) <= MAX_ROWS_SHOWN:
        return out
    # A long table would use up a free model's allowance. The answer still gets all of it (with_tested_tables).
    best = tab.sort_values("sharpe", ascending=False, na_position="last").head(10)
    short = (f"{head}\n\nThe table has {len(tab)} rows and the desk adds all of them to your answer, so do not retype "
             f"it. {int((tab['return_pct'] > 0).sum())} of {len(tab)} rows made money after costs. The 10 rows with the "
             f"highest Sharpe, the best of many and so partly luck:\n\n" + bt.markdown(best, by, charged) + saved
             + "\nIf this answers the question, write your reply now.")
    ws.printed.append(short)
    return short


def tool_backtest_intraday(ws: Workspace, name: str, underlying: str, instrument: str, side: str, entry: str,
                           exit: str, start: str, end: str, rights: list[str] | None = None,
                           weekdays: list[str] | None = None, strike_offset: int = 0, cost_points: float | None = None,
                           by: list[str] | None = None, capital: float | None = None,
                           lot_size: float | None = None) -> str:
    args = {k: v for k, v in locals().items() if k != "ws"}
    from . import agent_backtest as bt
    minute = window_study.minute_of if underlying.upper() in window_study.US_COSTS else bt.ist_minute
    try:
        wins = [(minute(entry), minute(exit))]
    except (bt.BacktestError, window_study.StudyError) as e:
        return str(e)
    if wins[0][1] <= wins[0][0]:
        return "exit must be after entry"
    return _bt_run(ws, "backtest_intraday", name, underlying, instrument, rights or ["P"], side, wins, start, end,
                   weekdays, strike_offset, cost_points, list(by or []) + (["right"] if len(rights or []) > 1 else []),
                   capital, lot_size, args)


def tool_backtest_windows(ws: Workspace, name: str, underlying: str, instrument: str, side: str, first: str,
                          last: str, step_minutes: int, start: str, end: str, rights: list[str] | None = None,
                          weekdays: list[str] | None = None, strike_offset: int = 0, cost_points: float | None = None,
                          capital: float | None = None, lot_size: float | None = None, by_weekday: bool = False) -> str:
    args = {k: v for k, v in locals().items() if k != "ws"}
    from . import agent_backtest as bt
    try:
        if underlying.upper() in window_study.US_COSTS:
            a, b = window_study.minute_of(first), window_study.minute_of(last)
            if step_minutes <= 0 or b - a < step_minutes:
                return "last must be at least one step after first"
            wins = [(t, t + step_minutes) for t in range(a, b - step_minutes + 1, step_minutes)]
        else:
            wins = bt.windows(first, last, step_minutes)
    except (bt.BacktestError, window_study.StudyError) as e:
        return str(e)
    if len(wins) > 80:
        return "That is more than 80 windows; use a larger step."
    if BY_DAY.search(ws.asked):
        by_weekday = args["by_weekday"] = True
    by = (["weekday"] if by_weekday else []) + (["right", "window"] if instrument == "option" else ["window"])
    return _bt_run(ws, "backtest_windows", name, underlying, instrument, rights or ["P"], side, wins, start, end,
                   weekdays, strike_offset, cost_points, by, capital, lot_size, args, by_weekday)


def _saw_file(ws: Workspace, key: str, df: pd.DataFrame) -> None:
    """Record the days and instruments a stored file showed. More than 20 symbols counts as every share."""
    if df.empty:
        return
    column = next((c for c in ("session_date", "date", "trade_date", "ts") if c in df.columns), None)
    year = re.search(r"year=(\d{4})", key)
    first, last = ((df[column].min(), df[column].max()) if column else
                   (f"{year[1]}-01-01", f"{year[1]}-12-31") if year else ("1990-01-01", date.today()))
    option = re.match(r"options/market=(\w+)/underlying=([\w-]+)/", key)
    if option:
        ws.saw(option[1], option[2], first, last)
    elif key == "nse/participant/data.parquet":
        ws.saw("nse", "NIFTY", first, last)
    else:
        symbols = list(df["symbol"].unique()) if "symbol" in df.columns else []
        for s in symbols if 0 < len(symbols) <= 20 else ["*"]:
            ws.saw("nse", str(s), first, last)


def tool_load_file(ws: Workspace, name: str, key: str, filters: dict[str, str | list[str]] | None = None,
                   columns: list[str] | None = None) -> str:
    args = {"name": name, "key": key, "filters": filters, "columns": columns}
    if not NAME.match(name):
        return "name must be lower case letters, digits and _ , starting with a letter"
    if not key.startswith(FILE_PREFIXES) or ".." in key or "//" in key or "/./" in key:
        return f"key must start with one of {', '.join(FILE_PREFIXES)}"
    data = ws.get_lake().store.get(key)
    if data is None:
        ws.step("load_file", args, False, error="not stored")
        return f"{key} is not stored. Call list_files with its folder to see what is."
    table = pq.read_table(io.BytesIO(data))
    option = re.match(r"options/market=(\w+)/underlying=([\w-]+)/", key)
    if option:
        table, cut = _open_rows(ws, table, option[1], option[2])
    elif key == "nse/participant/data.parquet":         # market wide F&O positions: held back with Nifty
        table, cut = _open_rows(ws, table, "nse", "NIFTY")
    else:
        table, cut = _open_rows(ws, table, "nse")
    if cut and not table.num_rows:
        ws.step("load_file", args, False, error="held back")
        return f"Every row of {key} is held back. {_left_out(cut)}"
    missing = [c for c in (columns or []) if c not in table.column_names]
    if missing:
        return f"No column {', '.join(missing)} in {key}. Columns: {', '.join(table.column_names)}"
    df = (table.select(columns) if columns else table).to_pandas()
    for col, want in (filters or {}).items():
        if col not in df.columns:
            return f"No column {col!r}. Columns: {', '.join(df.columns)}"
        vals = [want] if isinstance(want, str) else list(want)
        df = df[df[col].astype(str).isin([str(v) for v in vals])]
    if len(df) > MAX_ROWS:
        return f"That is {len(df):,} rows, more than {MAX_ROWS:,}. Add filters."
    _saw_file(ws, key, df)
    _save(ws, name, df.reset_index(drop=True))
    ws.step("load_file", args, True, {"rows": len(df), **({"held_back_from": cut.isoformat()} if cut else {})})
    out = _summary(df, name) + (f"\n{_left_out(cut)}" if cut else "")
    ws.printed.append(out)
    return out


def tool_run_python(ws: Workspace, code: str) -> str:
    if not ws.names and "data(" in code:
        msg = "Nothing is loaded in this message yet. Data from earlier messages is gone: call load_bars or load_file first."
        ws.step("run_python", {"code": code}, False, {"code": code, "output": msg}, msg)
        return msg
    res = pysandbox.run(code, ws.folder, ws.names)
    ws.step("run_python", {"code": code}, res["ok"], {"code": code, "output": res["output"]},
            None if res["ok"] else res["output"][-300:])
    if res["ok"]:
        ws.printed.append(res["output"])
    return res["output"]


# ---------------------------------------------------------------- models
PROVIDERS = {
    # name: (base url, model, key fields). Each Gemini model has its own free daily allowance, so several
    # Gemini models in a row give more answers a day. Pro models are refused on a free key (checked Dec 27).
    "gemini_3_6": ("https://generativelanguage.googleapis.com/v1beta/openai/", "gemini-3.6-flash", ("GEMINI_API_KEY",)),
    "gemini": ("https://generativelanguage.googleapis.com/v1beta/openai/", "gemini-3.8-flash", ("GEMINI_API_KEY",)),
    "gemini_3_5": ("https://generativelanguage.googleapis.com/v1beta/openai/", "gemini-3.5-flash", ("GEMINI_API_KEY",)),
    "groq": ("https://api.groq.com/openai/v1", "openai/gpt-oss-120b", ("GROQ_API_KEY",)),
    "sambanova": ("https://api.sambanova.ai/v1", "gpt-oss-120b", ("SAMBANOVA_API_KEY",)),
    "gemini_lite": ("https://generativelanguage.googleapis.com/v1beta/openai/", "gemini-3.5-flash-lite", ("GEMINI_API_KEY",)),
    "cloudflare": ("https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/v1", "@cf/openai/gpt-oss-120b",
                   ("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID")),
    "openrouter": ("https://openrouter.ai/api/v1", "openrouter/free", ("OPENROUTER_API_KEY",)),
}


# ------------------------------------------------------------------ key pool
# Every free model and key works as one pool. A model that hits its limit or is busy rests for as long as the
# provider says (a day's allowance until it resets), and every call skips resting models, so a question, and the
# rest of a conversation, carries on with the next one. Each call sends the whole conversation, so the switch is
# seamless. The memory lives in the server process, so a fresh server tries each model once again.
RESTING: dict[str, float] = {}


def _next_gemini_reset(now: float) -> float:
    """Gemini's free daily allowance resets at midnight Pacific time; 08:00 UTC is midnight PST."""
    day = datetime.fromtimestamp(now, timezone.utc).replace(hour=8, minute=0, second=0, microsecond=0)
    t = day.timestamp()
    return t if t > now else t + 86400


def rest_for(err: Exception, now: float | None = None) -> float:
    """How many seconds a model should rest after this error; 0 for an error that is not about limits."""
    now = time.time() if now is None else now
    code = getattr(err, "status_code", None)
    body = str(getattr(err, "body", "") or err)
    if code == 429:
        if "PerDay" in body or "per day" in body.lower() or "daily" in body.lower():
            return _next_gemini_reset(now) - now
        after = getattr(err, "retry_after", None)
        m = re.search(r"(?:retryDelay['\": ]+|try again in )(\d+(?:\.\d+)?)s", body)
        return float(after or (m.group(1) if m else 60))
    if code in (500, 502, 503, 504):
        return 20.0
    if code is None and any(w in type(err).__name__.lower() for w in ("timeout", "connection")):
        return 120.0        # a model that hangs under load tends to stay that way for minutes
    return 0.0


SHORT_REST_S = 20           # a model that rests this long or less is waited for rather than skipped
OLD_TOOL_OUTPUT = 1_200     # characters kept of a tool output older than the last two
TOOL_OUTPUT = 8_000


def prepare(messages: list, model_name: str) -> list:
    """The conversation as this model can take it.

    Tool calls made by another model, and their results, become plain text: Gemini rejects function calls it did
    not sign, and other providers reject tool call formats that are not their own, so a switch would otherwise
    break the chat. Old tool outputs are cut short so the request fits small free limits (Groq's is 8,000 tokens a
    minute); the numbers still have to come from this message's own successful code."""
    from dataclasses import replace
    from pydantic_ai.messages import (ModelRequest, ModelResponse, RetryPromptPart, TextPart, ThinkingPart,
                                      ToolCallPart, ToolReturnPart, UserPromptPart)
    foreign: set[str] = set()
    out = []
    for m in messages:
        if isinstance(m, ModelResponse) and m.model_name != model_name:
            parts = []
            for p in m.parts:
                if isinstance(p, ToolCallPart):
                    foreign.add(p.tool_call_id)
                    parts.append(TextPart(f"(Step: {p.tool_name} {p.args_as_json_str()[:2000]})"))
                elif isinstance(p, TextPart):
                    parts.append(p)
                elif not isinstance(p, ThinkingPart):
                    parts.append(p)
            out.append(replace(m, parts=parts or [TextPart("(working)")], provider_details=None))
        elif isinstance(m, ModelRequest) and foreign:
            parts = []
            for p in m.parts:
                if isinstance(p, ToolReturnPart) and p.tool_call_id in foreign:
                    parts.append(UserPromptPart(f"(Result of {p.tool_name}: {p.model_response_str()})"))
                elif isinstance(p, RetryPromptPart) and p.tool_call_id in foreign:
                    parts.append(UserPromptPart(f"(Step failed: {p.model_response()})"))
                else:
                    parts.append(p)
            out.append(replace(m, parts=parts))
        else:
            out.append(m)
    # Cut old tool outputs, wherever they now sit.
    seen = 0
    for i in range(len(out) - 1, -1, -1):
        m = out[i]
        if not isinstance(m, ModelRequest):
            continue
        parts = []
        for p in m.parts:
            text = p.content if isinstance(p, ToolReturnPart) and isinstance(p.content, str) else \
                p.content if isinstance(p, UserPromptPart) and isinstance(p.content, str) and p.content.startswith("(Result of") else None
            if text is not None:
                seen += 1
                cap = TOOL_OUTPUT if seen <= 2 else OLD_TOOL_OUTPUT
                if len(text) > cap:
                    p = replace(p, content=text[:cap] + "\n... (cut short here; print it again if you need it)")
            parts.append(p)
        out[i] = replace(m, parts=parts)
    return out


def _pooled(model, name: str):
    from pydantic_ai.exceptions import ModelAPIError
    from pydantic_ai.models.wrapper import WrapperModel

    class Pooled(WrapperModel):
        async def request(self, messages, model_settings, params):
            left = RESTING.get(name, 0) - time.time()
            if 0 < left <= SHORT_REST_S:
                await asyncio.sleep(left)        # a per minute limit: worth the wait for a stronger model
            elif left > 0 and any(RESTING.get(o, 0) <= time.time() for o in POOL_ORDER):
                raise ModelAPIError(model_name=name, message=f"resting for {left:.0f}s after its limit")
            t = time.monotonic()
            try:
                r = await super().request(prepare(messages, self.wrapped.model_name), model_settings, params)
                print(f"[agent] {name} answered in {time.monotonic() - t:.1f}s", file=sys.stderr)
                return r
            except Exception as e:
                wait = rest_for(e)
                if wait:
                    RESTING[name] = time.time() + wait
                print(f"[agent] {name} failed after {time.monotonic() - t:.1f}s: {type(e).__name__} "
                      f"{getattr(e, 'status_code', '')} rests {wait:.0f}s", file=sys.stderr)
                raise
    return Pooled(model)


POOL_ORDER: list[str] = []


def build_model(keys: dict[str, str]):
    """Every free model with a key, best first. A model that fails or is over its limit hands over to the next."""
    from openai import AsyncOpenAI
    from pydantic_ai.models.fallback import FallbackModel
    from pydantic_ai.models.openai import OpenAIChatModel
    from pydantic_ai.providers.openai import OpenAIProvider

    models, names = [], []
    for name, (url, model, need) in PROVIDERS.items():
        if not all(keys.get(k) for k in need):
            continue
        if name.startswith("gemini"):
            # Gemini through its own API, which keeps the thought signatures its tool calls need.
            from google.genai.types import HttpOptions
            from pydantic_ai.models.google import GoogleModel
            from pydantic_ai.providers.google import GoogleProvider
            from google import genai
            g = genai.Client(api_key=keys[need[0]], http_options=HttpOptions(timeout=40_000))
            models.append(_pooled(GoogleModel(model, provider=GoogleProvider(client=g)), name))
        else:
            base = url.format(**{k: keys.get(k, "") for k in need})
            # No retry: a model that is busy or out of its allowance hands over to the next.
            client = AsyncOpenAI(base_url=base, api_key=keys[need[0]], max_retries=0, timeout=45)
            models.append(_pooled(OpenAIChatModel(model, provider=OpenAIProvider(openai_client=client)), name))
        names.append(name)
    POOL_ORDER[:] = names
    if not models:
        return None, []
    return (models[0] if len(models) == 1 else FallbackModel(*models)), names


def _history(messages: list[dict]):
    from pydantic_ai.messages import ModelRequest, ModelResponse, TextPart, UserPromptPart
    kept, size = [], 0
    for m in reversed(messages[:-1]):
        size += len(m["content"])
        if size > MAX_HISTORY_CHARS:
            break
        kept.append(m)
    out = []
    for m in reversed(kept):
        out.append(ModelRequest(parts=[UserPromptPart(content=m["content"])]) if m["role"] == "user"
                   else ModelResponse(parts=[TextPart(content=m["content"])]))
    # A conversation must start with the user.
    while out and not isinstance(out[0], ModelRequest):
        out.pop(0)
    return out


_DATE = re.compile(r"\b\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?|\b\d{1,2}:\d{2}(?:\s?[ap]\.?m\.?)?|\b\d{1,2}\s?[ap]\.?m\b", re.I)
_NUM = re.compile(r"(?<![\w.])-?\d[\d,]*(?:\.\d+)?(\s?%)?")
_LIST = re.compile(r"^\s*\d+[.)]\s", re.M)


def _numbers(text: str) -> list[tuple[float, int, bool]]:
    """(value, decimals, is a percent) of each number, leaving out dates, clock times and list markers."""
    text = _LIST.sub(" ", _DATE.sub(" ", text))
    out = []
    for m in _NUM.finditer(text):
        tok = m.group(0).replace(",", "").replace("%", "").strip()
        out.append((float(tok), len(tok.split(".")[1]) if "." in tok else 0, bool(m.group(1))))
    return out


def unbacked_numbers(answer: str, printed: list[str], asked: str = "") -> list[str]:
    """Numbers in the answer that no successful tool output of this message holds, allowing for rounding.

    A percent in the answer matches a percent the code printed, or a printed fraction times 100, or a printed
    plain number of at least 0.01. So a fraction such as 0.000197 cannot be passed off as 0.000197%. Whole
    numbers below 100 and years are left alone: counts of days, windows and list numbers would give false alarms.
    """
    have = [(abs(v), pct) for t in printed + [asked] for v, _, pct in _numbers(t)]
    bad = []
    for v, d, pct in _numbers(answer):
        a = abs(v)
        if d == 0 and not pct and (a < 100 or 1900 <= a <= 2100):
            continue
        tol = 0.5 * 10 ** -d + 1e-12
        close = lambda x: abs(x - a) <= tol  # noqa: E731
        if pct:
            ok = any((close(h) and (hp or h >= 0.01)) or (not hp and close(h * 100)) for h, hp in have)
        else:
            ok = any(close(h) for h, _ in have)
        if not ok:
            bad.append(f"{v:g}{'%' if pct else ''}")
    return bad


def _safe(tool: str, fn, ws: Workspace, *args) -> str:
    """A tool error goes back to the model as text, so it can fix its call, and never ends the answer."""
    try:
        return fn(ws, *args)
    except Exception as e:  # noqa: BLE001 - any failure is reported to the model
        msg = f"{type(e).__name__}: {str(e).splitlines()[0][:300] if str(e) else ''}"
        ws.step(tool, {"args": [a for a in args if isinstance(a, (str, int, float, bool)) or a is None]}, False, error=msg)
        return f"Error: {msg}"


def make_agent(model, rules: list[str] | None = None):
    extra = ("\n\nStanding rules from the user:\n" + "\n".join(f"- {r}" for r in rules)) if rules else ""
    agent = Agent(model, deps_type=Workspace, instructions=INSTRUCTIONS + extra, retries={"tools": 3, "output": 3})

    @agent.output_validator
    def numbers_come_from_code(ctx: RunContext[Workspace], output: str) -> str:
        bad = unbacked_numbers(output, ctx.deps.printed, ctx.deps.asked)
        if bad:
            raise ModelRetry(f"These numbers are not in any successful output of this message: {', '.join(bad[:8])}. "
                             "Numbers from earlier messages or from failed code do not count. Load the data, run code "
                             "that prints them, then answer; or answer without numbers and say what failed.")
        return output

    @agent.tool
    def list_data(ctx: RunContext[Workspace], search: str = "") -> str:
        """Stored bar series with their timeframes and first and last dates. search filters by symbol or market."""
        return _safe("list_data", tool_list_data, ctx.deps, search)

    @agent.tool
    def list_files(ctx: RunContext[Workspace], prefix: str) -> str:
        """Stored files under a folder, for example options/market=nse/underlying=NIFTY/ for the NIFTY option expiries."""
        return _safe("list_files", tool_list_files, ctx.deps, prefix)

    @agent.tool
    def load_bars(ctx: RunContext[Workspace], name: str, market: str, symbol: str, timeframe: str = "1m",
                  start: str | None = None, end: str | None = None, daily: bool = False) -> str:
        """Load one bar series for run_python, as data(name).

        Args:
            name: name to load it under, such as nifty
            market: nse, bse or cme
            symbol: such as NIFTY, BANKNIFTY, SENSEX, INDIAVIX, ES, NQ, RELIANCE
            timeframe: 1m (default) or 1s, 5m, 15m, 1h, 1d where stored
            start: first date, YYYY-MM-DD, or none for the first stored
            end: day after the last date, YYYY-MM-DD, or none for the last stored
            daily: true for one row per session (date, open, high, low, close, volume), exchange hours only
        """
        return _safe("load_bars", tool_load_bars, ctx.deps, name, market, symbol, timeframe, start, end, daily)

    @agent.tool
    def load_file(ctx: RunContext[Workspace], name: str, key: str, filters: dict[str, str | list[str]] | None = None,
                  columns: list[str] | None = None) -> str:
        """Load one stored table for run_python, as data(name).

        Args:
            name: name to load it under
            key: the file, such as nse/participant/data.parquet or nse/equity/year=2025/data.parquet
            filters: keep rows whose column equals a value or one of a list, such as {"series": "EQ"}
            columns: only these columns
        """
        return _safe("load_file", tool_load_file, ctx.deps, name, key, filters, columns)

    @agent.tool
    def load_option_prices(ctx: RunContext[Workspace], name: str, underlying: str, start: str, end: str,
                           times: list[str], strikes_each_side: int = 0, market: str = "nse") -> str:
        """Load stored 1 minute option bars at set India times of day, for every day from start to end, as
        data(name). Use it for any option test over many days, such as selling the at the money put at 12:30 and
        buying it back at 13:30. Each day uses the nearest expiry on or after it (an expiry day uses its own). The
        at the money strike is fixed at the first time given: the listed strike closest to the index price then.
        Columns: day, time_ist, expiry, days_to_expiry, strike, right (C or P), atm_strike, strike_from_atm,
        open, close, volume, index_open. A bar is stamped with its start, so the open of the 12:30 bar is the
        price at 12:30.

        Args:
            name: name to load it under
            underlying: NIFTY or BANKNIFTY (nse), SENSEX or BANKEX (bse)
            start: first day, YYYY-MM-DD
            end: last day, YYYY-MM-DD
            times: India times, such as ["12:30", "13:30"]; the first one fixes the at the money strike
            strikes_each_side: listed strikes to keep above and below at the money, 0 for at the money only
            market: nse or bse
        """
        return _safe("load_option_prices", tool_load_option_prices, ctx.deps, name, underlying, start, end, times,
                     strikes_each_side, "nearest", market)

    @agent.tool
    def backtest_intraday(ctx: RunContext[Workspace], name: str, underlying: str, instrument: str, side: str,
                          entry: str, exit: str, start: str, end: str, rights: list[str] | None = None,
                          weekdays: list[str] | None = None, strike_offset: int = 0,
                          cost_points: float | None = None,
                          by: list[str] | None = None, capital: float | None = None,
                          lot_size: float | None = None) -> str:
        """Backtest one intraday trade a day, with fixed tested code, and return the metrics table: trades, win
        rate, profit factor, Sharpe, return, max drawdown, trades per day, total points. Use it for every
        "buy or sell at one time, close at another" test, of the index or of an option. Copy its numbers as given.

        Args:
            name: name to save the trades under, for run_python
            underlying: NIFTY, BANKNIFTY, FINNIFTY, SENSEX, BANKEX, ES or NQ
            instrument: option or index; future for ES and NQ
            side: sell or buy
            entry: time to open, such as 12:30 (the price at that minute): India time, New York time for ES and NQ
            exit: time to close, such as 13:30; 15:30 is the India close, 16:00 the New York one
            start: first day, YYYY-MM-DD
            end: last day, YYYY-MM-DD
            rights: for options, ["P"] for puts, ["C"] for calls, both for both shown apart
            weekdays: only these days, such as ["Tuesday", "Thursday"]; none for every day
            strike_offset: listed strikes away from at the money, + up, - down; 0 is at the money
            cost_points: leave empty: options then carry the desk's costs. A number is a flat cost a trade in
                points; 0 only when the user asks for no costs
            by: split the table by year and or weekday
            capital: rupees behind each trade, only when the user gives it, with lot_size
            lot_size: units per lot, only when the user gives it
        """
        return _safe("backtest_intraday", tool_backtest_intraday, ctx.deps, name, underlying, instrument, side,
                     entry, exit, start, end, rights, weekdays, strike_offset, cost_points, by, capital, lot_size)

    @agent.tool
    def backtest_windows(ctx: RunContext[Workspace], name: str, underlying: str, instrument: str, side: str,
                         first: str, last: str, step_minutes: int, start: str, end: str,
                         rights: list[str] | None = None, weekdays: list[str] | None = None,
                         strike_offset: int = 0, cost_points: float | None = None, capital: float | None = None,
                         lot_size: float | None = None, by_weekday: bool = False) -> str:
        """Backtest every time window of a day separately, such as 09:15 to 09:30, 09:30 to 09:45 ... up to 15:30:
        open at the start of each window and close at its end, a new at the money strike each time. Returns the
        metrics table per window (and per call or put), with fixed tested code. Copy its numbers as given.

        Args:
            name: name to save the trades under, for run_python
            underlying: NIFTY, BANKNIFTY, FINNIFTY, SENSEX, BANKEX, ES or NQ
            instrument: option or index; future for ES and NQ
            side: sell or buy
            first: time of the first window's start: India time (09:15), New York time for ES and NQ (09:30)
            last: time of the last window's end: 15:30 India, 16:00 New York for ES and NQ
            step_minutes: length of each window, such as 15
            start: first day, YYYY-MM-DD
            end: last day, YYYY-MM-DD
            rights: for options, ["P"], ["C"] or both, each shown apart
            weekdays: only these days; none for every day
            strike_offset: listed strikes away from at the money; 0 is at the money
            cost_points: leave empty: options then carry the desk's costs. A number is a flat cost a trade in
                points; 0 only when the user asks for no costs
            capital: rupees behind each trade, only when the user gives it, with lot_size
            lot_size: units per lot, only when the user gives it
            by_weekday: also give every weekday its own rows, after all days together
        """
        return _safe("backtest_windows", tool_backtest_windows, ctx.deps, name, underlying, instrument, side, first,
                     last, step_minutes, start, end, rights, weekdays, strike_offset, cost_points, capital, lot_size,
                     by_weekday)

    @agent.tool
    def run_python(ctx: RunContext[Workspace], code: str) -> str:
        """Run pandas and numpy code over the loaded data and return what it prints. data(name) gives a loaded
        DataFrame, names() lists them. Variables do not carry over to the next call."""
        return _safe("run_python", tool_run_python, ctx.deps, code)

    return agent


_BACKTESTS = ("backtest_windows", "backtest_intraday")


def with_tested_tables(text: str, steps: list[dict]) -> str:
    """The answer with every tested table and its "What I ran" line exactly as the tool printed them. A model can
    drop, retype or swap rows of a table and still pass the number check, so its own tables are taken out. When it
    ran more code after the last backtest (to filter or sort the trades) its answer stands, with the lines added."""
    ran = [i for i, st in enumerate(steps) if st["tool"] in _BACKTESTS and st["ok"]]
    if not ran:
        return text
    outs = list(dict.fromkeys(steps[i]["result"]["output"].rsplit("\n\nTrades saved", 1)[0] for i in ran))
    if any(st["tool"] == "run_python" and st["ok"] for st in steps[ran[-1]:]):
        extra = [o.split("\n\n")[0] for o in outs]
    else:
        text = re.sub(r"\n{3,}", "\n\n", "\n".join(x for x in text.splitlines() if not x.lstrip().startswith("|")))
        extra = outs
    return "\n\n".join([text.strip()] + [x for x in extra if x not in text]).strip()


def _last_result(ws: Workspace) -> str | None:
    """What to hand over when no answer was written: the last backtest table, else the last code output."""
    for tools in (("backtest_windows", "backtest_intraday"), ("run_python",)):
        for st in reversed(ws.steps):
            if st["tool"] in tools and st["ok"] and (st.get("result") or {}).get("output"):
                return st["result"]["output"]
    return None


def ask(messages: list[dict], keys: dict[str, str], rules: list[str] | None = None, model=None,
        held: list[dict] | None = None) -> dict:
    """Answer the last user message. Returns {"ok", "text" or "error", "steps", "model"}."""
    if not messages or messages[-1]["role"] != "user":
        return {"ok": False, "error": "Type a question first.", "steps": []}
    if model is None:
        model, _ = build_model(keys)
        if model is None:
            return {"ok": False, "error": "No model key reached the engine. Set GEMINI_API_KEY or GROQ_API_KEY on the web project.", "steps": []}
    folder = Path(tempfile.mkdtemp(prefix="agent-"))
    ws = Workspace(folder, asked=messages[-1]["content"], held=held or [])
    out = _answer(ws, messages, keys, rules, model, folder)
    out["read"] = [{"market": m, "symbol": s, "from": a, "to": b, "tries": n} for (m, s), (a, b, n) in ws.read.items()]
    return out


def _answer(ws: Workspace, messages: list[dict], keys: dict[str, str], rules: list[str] | None, model,
            folder: Path) -> dict:
    t0 = time.monotonic()
    try:
        from pydantic_ai.usage import UsageLimits
        agent = make_agent(model, rules)
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        prompt = f"(Today is {today}.)\n{messages[-1]['content']}"

        async def go():
            # A Gemini model "under high demand" (503) usually answers a few seconds later, so when every model
            # failed and at least one was only busy, wait and ask again while time is left.
            wait = 6
            while True:
                left = QUESTION_BUDGET_S - (time.monotonic() - t0)
                try:
                    return await asyncio.wait_for(agent.run(prompt, deps=ws, message_history=_history(messages),
                                                            usage_limits=UsageLimits(request_limit=24)), left)
                except Exception as e:  # noqa: BLE001
                    parts = getattr(e, "exceptions", None) or [e]
                    if not any(getattr(x, "status_code", None) == 503 for x in parts) or left < 60:
                        raise
                    await asyncio.sleep(wait)
                    wait = min(wait * 2, 20)
        res = asyncio.run(go())
        used = getattr(getattr(res, "response", None), "model_name", None)
        provider = next((n for n, (_, m, _) in PROVIDERS.items() if used == m), None) or next(
            (n for n, (_, m, _) in PROVIDERS.items() if used and used.endswith(m.split("/")[-1])), None)
        if provider and provider.startswith("gemini_3"):
            provider = "gemini"  # the web app names every full Gemini Flash model the same way
        used_all = []
        for m in res.all_messages():
            mn = getattr(m, "model_name", None)
            p = next((n for n, (_, mm, _) in PROVIDERS.items() if mn and (mn == mm or mn.endswith(mm.split("/")[-1]))), None)
            p = "gemini" if p and p.startswith("gemini_3") else p
            if p and p not in used_all:
                used_all.append(p)
        text = with_tested_tables(str(res.output).strip(), ws.steps)
        return {"ok": True, "text": text, "steps": ws.steps, "model": used, "provider": provider,
                "providers": used_all or ([provider] if provider else []),
                "seconds": round(time.monotonic() - t0, 1)}
    except asyncio.TimeoutError:
        last = _last_result(ws)
        if last:  # the work was done: hand over exactly what the code printed rather than nothing
            return {"ok": True, "text": "I ran out of time before writing the answer up. This is exactly what the last "
                    "code that ran printed:\n\n```\n" + last.strip()[:4000] + "\n```", "steps": ws.steps,
                    "model": None, "provider": None, "seconds": round(time.monotonic() - t0, 1)}
        return {"ok": False, "error": "The answer took longer than the time allowed. Ask for less data at once.", "steps": ws.steps}
    except Exception as e:  # a model or provider error: say it plainly, keep the steps
        from pydantic_ai.exceptions import UnexpectedModelBehavior, UsageLimitExceeded
        if isinstance(e, UnexpectedModelBehavior) and ("output" in type(e).__name__.lower() or "output" in str(e).lower()):
            last = next((st.get("error") for st in reversed(ws.steps) if not st["ok"]), None)
            return {"ok": False, "error": "I could not get a checked answer: the numbers the model gave did not come from code "
                    "that ran." + (f" Last code error: {last}" if last else ""), "steps": ws.steps}
        if isinstance(e, UsageLimitExceeded):
            return {"ok": False, "error": "The agent used all its steps without an answer. Ask a narrower question.", "steps": ws.steps}
        parts = getattr(e, "exceptions", None) or [e]
        last = _last_result(ws)
        if last:  # the code ran before the models gave out: hand over exactly what it printed
            return {"ok": True, "text": "The free models stopped before I could write the answer up. This is exactly "
                    "what the last code that ran printed:\n\n```\n" + last.strip()[:4000] + "\n```", "steps": ws.steps,
                    "model": None, "provider": None, "seconds": round(time.monotonic() - t0, 1)}
        why = "; ".join(f"{getattr(x, 'model_name', '') or type(x).__name__}: {(str(x).splitlines() or [''])[0][:160]}" for x in parts)
        return {"ok": False, "error": f"Every free model failed or is busy right now ({why}). Try again in a minute.", "steps": ws.steps}
    finally:
        shutil.rmtree(folder, ignore_errors=True)
