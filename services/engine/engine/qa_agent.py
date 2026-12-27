"""The research chat agent: answers questions about the stored market data by writing and running Python.

Built on Pydantic AI (MIT). The model gets five tools:

  list_data    which bar series and files are stored, and their dates
  list_files   the files under one folder, such as the option expiries of an underlying
  load_bars    one bar series, raw or as daily bars, saved for the code under a name
  load_file    one stored table (FII and DII positions, F&O and equity bhavcopy, an options expiry)
  run_python   pandas and numpy code over what was loaded (engine/pysandbox.py)

Only the engine reads the lake. The code runs in a locked child process and sees nothing but the loaded files.
The model keys come with each request from the web app, so the engine keeps none.
"""
from __future__ import annotations

import asyncio
import re
import shutil
import tempfile
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import io

import pandas as pd
import pyarrow.parquet as pq
from pydantic_ai import Agent, ModelRetry, RunContext

from . import pysandbox
from .lake import Lake, LakeError, TIMEFRAMES

NAME = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
FILE_PREFIXES = ("nse/participant/", "nse/fo_index/", "nse/equity/", "options/")
MAX_ROWS = 2_500_000
QUESTION_BUDGET_S = 230
MAX_HISTORY_CHARS = 24_000

CATALOG = """Stored data (read it with the tools; times are UTC):
- nse: NIFTY, BANKNIFTY, FINNIFTY, INDIAVIX 1m from 2020; NIFTY sector indices (NIFTYIT, NIFTYPHARMA, ...) and
  NIFTY100, NIFTY500, NIFTYMIDCAP 1m from 2025; about 1,650 NSE stocks 1m from 2020 (symbols as on NSE, with
  & and - written as _ , for example M_M for M&M). NSE trades 03:45 to 10:00 UTC (09:15 to 15:30 India time).
- bse: SENSEX 1m from Sep 2022, BANKEX and BSE100 1m from 2025, index futures per expiry such as
  SENSEX_FUT_2026-12-31.
- cme: ES and NQ continuous front month, 1m and 1s, from Dec 2021. New York regular hours are 09:30 to 16:00
  America/New_York: the 09:30 open is the open of the 09:30 bar and the 16:00 close is the close of the 15:59 bar.
- No gold, no crypto, no US stocks in this store.
- Files (load_file): nse/participant/data.parquet (FII, DII, CLIENT, PRO and TOTAL F&O positions by day, report
  'oi' or 'volume'; columns future_index_long/short, option_index_call_long/short, ...);
  nse/fo_index/year=YYYY/data.parquet (NSE index F&O bhavcopy: symbol, expiry, option_type CE/PE, strike, close,
  settle, volume, open_interest); nse/equity/year=YYYY/data.parquet (NSE equity bhavcopy with the official close,
  prev_close, volume, delivery_pct; filter series EQ); options/market=nse/underlying=NIFTY/expiry=YYYY-MM-DD/data.parquet
  (1m bars of every strike, right C or P; also BANKNIFTY, SENSEX, BANKEX)."""

INSTRUCTIONS = f"""You answer a trader's questions about market data in Trading Labs.

How to answer:
1. Answer exactly what was asked, and nothing extra: no unasked tables, studies, advice or summaries.
2. Every number comes from code you ran with run_python on data you loaded. Never state a number you did not print.
3. If two readings of the question give different numbers, ask one short question and stop, without loading data.
   Examples: "logarithms month by month" can mean monthly log returns, ln(close / previous close), or the log of
   each month's close, so ask "Do you mean monthly log returns or the log of each month's closing level?";
   "volatility" with no window needs one. Do not pick for the user. If only the period is missing, use all stored
   data and name the range: a question about a time of day ("from 12:30 to 1:30") is about every stored day,
   never only today. Times the user gives are India time for nse and bse and New York time for cme.
   "How does X behave" over a window needs no question: answer with the average change and its standard
   deviation in percent, the share of up days, and buying at the start and selling at the end (total trades,
   win rate, profit factor, Sharpe, return, max drawdown, trades per day, no costs unless given, and say so). A follow up such as "after that, day by day in a week" keeps the meaning the user chose
   before: by weekday means grouped by Monday to Friday.
4. Before you say data is missing, call list_data and say which dates are stored.
5. Any daily question (returns, gaps, ranges, drawdowns, sessions) uses load_bars with daily=true, which keeps
   exchange hours only. In nse and bse 1m bars the 03:30 UTC bar is the pre open and repeats the previous close, and
   bars after 10:00 UTC are flat, so never take a daily open or close from raw 1m bars. Official daily stock closes
   are in the equity bhavcopy, not in the 1m bars. Give returns, volatility and drawdowns in percent.
6. Work out percentages in code (times 100) and print them with a % sign, then copy them as printed.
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

    def get_lake(self) -> Lake:
        if self.lake is None:
            self.lake = Lake.from_env()
        return self.lake

    def step(self, tool: str, args: dict, ok: bool, result=None, error: str | None = None):
        self.steps.append({"tool": tool, "args": args, "ok": ok, **({"result": result} if result is not None else {}),
                           **({"error": error} if error else {})})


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
        t = ws.get_lake().read_bars(market, symbol, "1m" if daily else timeframe, start, end)
    except LakeError as e:
        ws.step("load_bars", args, False, error=str(e))
        return f"Could not load: {e}"
    if t.num_rows == 0:
        ws.step("load_bars", args, False, error="no bars")
        return f"No {market} {symbol} {timeframe} bars between {start or 'the first'} and {end or 'the last'} stored date. Call list_data to see what is stored."
    if t.num_rows > MAX_ROWS:
        ws.step("load_bars", args, False, error="too many rows")
        return f"That is {t.num_rows:,} bars, more than {MAX_ROWS:,}. Use a shorter range, a larger timeframe or daily=true."
    df = t.to_pandas()
    if daily:
        df = daily_bars(df, market)
    _save(ws, name, df)
    ws.step("load_bars", args, True, {"rows": len(df)})
    out = _summary(df, name)
    ws.printed.append(out)
    return out


def tool_load_file(ws: Workspace, name: str, key: str, filters: dict[str, str | list[str]] | None = None,
                   columns: list[str] | None = None) -> str:
    args = {"name": name, "key": key, "filters": filters, "columns": columns}
    if not NAME.match(name):
        return "name must be lower case letters, digits and _ , starting with a letter"
    if not key.startswith(FILE_PREFIXES) or ".." in key:
        return f"key must start with one of {', '.join(FILE_PREFIXES)}"
    data = ws.get_lake().store.get(key)
    if data is None:
        ws.step("load_file", args, False, error="not stored")
        return f"{key} is not stored. Call list_files with its folder to see what is."
    table = pq.read_table(io.BytesIO(data))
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
    _save(ws, name, df.reset_index(drop=True))
    ws.step("load_file", args, True, {"rows": len(df)})
    out = _summary(df, name)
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
        return 30.0
    return 0.0


def _pooled(model, name: str):
    from pydantic_ai.exceptions import ModelAPIError
    from pydantic_ai.models.wrapper import WrapperModel

    class Pooled(WrapperModel):
        async def request(self, messages, model_settings, params):
            until = RESTING.get(name, 0)
            if until > time.time() and any(RESTING.get(o, 0) <= time.time() for o in POOL_ORDER):
                raise ModelAPIError(model_name=name, message=f"resting for {until - time.time():.0f}s after its limit")
            try:
                return await super().request(messages, model_settings, params)
            except Exception as e:
                wait = rest_for(e)
                if wait:
                    RESTING[name] = time.time() + wait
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
    def run_python(ctx: RunContext[Workspace], code: str) -> str:
        """Run pandas and numpy code over the loaded data and return what it prints. data(name) gives a loaded
        DataFrame, names() lists them. Variables do not carry over to the next call."""
        return _safe("run_python", tool_run_python, ctx.deps, code)

    return agent


def ask(messages: list[dict], keys: dict[str, str], rules: list[str] | None = None, model=None) -> dict:
    """Answer the last user message. Returns {"ok", "text" or "error", "steps", "model"}."""
    if not messages or messages[-1]["role"] != "user":
        return {"ok": False, "error": "Type a question first.", "steps": []}
    if model is None:
        model, _ = build_model(keys)
        if model is None:
            return {"ok": False, "error": "No model key reached the engine. Set GEMINI_API_KEY or GROQ_API_KEY on the web project.", "steps": []}
    folder = Path(tempfile.mkdtemp(prefix="agent-"))
    ws = Workspace(folder, asked=messages[-1]["content"])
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
        return {"ok": True, "text": str(res.output).strip(), "steps": ws.steps, "model": used, "provider": provider,
                "providers": used_all or ([provider] if provider else []),
                "seconds": round(time.monotonic() - t0, 1)}
    except asyncio.TimeoutError:
        last = next((st["result"]["output"] for st in reversed(ws.steps) if st["tool"] == "run_python" and st["ok"]), None)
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
        last = next((st["result"]["output"] for st in reversed(ws.steps) if st["tool"] == "run_python" and st["ok"]), None)
        if last:  # the code ran before the models gave out: hand over exactly what it printed
            return {"ok": True, "text": "The free models stopped before I could write the answer up. This is exactly "
                    "what the last code that ran printed:\n\n```\n" + last.strip()[:4000] + "\n```", "steps": ws.steps,
                    "model": None, "provider": None, "seconds": round(time.monotonic() - t0, 1)}
        why = "; ".join(f"{getattr(x, 'model_name', '') or type(x).__name__}: {(str(x).splitlines() or [''])[0][:160]}" for x in parts)
        return {"ok": False, "error": f"Every free model failed or is busy right now ({why}). Try again in a minute.", "steps": ws.steps}
    finally:
        shutil.rmtree(folder, ignore_errors=True)
