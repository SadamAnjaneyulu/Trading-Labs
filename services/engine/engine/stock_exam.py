"""The stock exam: a frozen rule on 50 stocks no idea has opened, over the days that were held back.

It runs on the bulk workflow (engine.bulk hands a spec with "kind": "stock_exam" to this module). The web app draws the
stocks at random and stores them before anything runs, so nobody can pick them by result. The rule and its settings
are the ones that went through steps 1 to 5, applied to each stock with the same code as a single backtest.

The repository is public and so are its logs: the workflow is given a run id only. The rule and the stocks are read
from the lake, and no step prints a name, a price or a result.

Money: every trade puts the same amount in and each stock has one such amount, so a day's result is the average of the
group. Luck is judged on those days, so 50 stocks that move together on one day count once.
"""
from __future__ import annotations

import json
from collections import Counter
from dataclasses import replace
from datetime import date, timedelta

import numpy as np

from .backtest import BacktestError, Bars, Execution, expand_grid, simulate
from .checks import _after, _exam, _head
from .groww_history import UNIVERSE_KEY, lake_name
from .lake import Lake
from .metrics import Trade
from .universe import HOURS, UniverseError

MARKET, CALENDAR_SYMBOL = "nse", "NIFTY"
SHARDS = 10
FIRST_DAY = date(2024, 11, 18)          # the days before are the ones ideas are built on
RULE_KEYS = ("template", "params", "timeframe", "resample_minutes", "hours", "start", "first", "last", "stocks", "fee_pct", "slippage_pct", "intrabar", "rule", "rule_mode")


class StockExamError(UniverseError):
    pass


def in_points(params: dict) -> bool:
    return "points" in (params.get("stop_type"), params.get("target_type"))


def load_spec(s: dict) -> dict:
    missing = [k for k in RULE_KEYS if k not in s]
    if missing:
        raise StockExamError(f"the exam needs {', '.join(missing)}")
    if in_points(s["params"]):
        raise StockExamError("Stops and targets in points mean something else on every stock. Use percent, the range or none.")
    if not s["params"].get("intraday"):
        # A stored split looks like a loss of half or more overnight. About 1 stock in 12 had one in 2023 and 2024.
        raise StockExamError("Stock prices are stored as they traded, not adjusted for splits. A rule that holds overnight would count a split as a loss, so only rules that close the same day can sit the stock exam.")
    first, last = date.fromisoformat(s["first"]), date.fromisoformat(s["last"])
    if first < FIRST_DAY or last < first:
        raise StockExamError(f"the exam's days start on {FIRST_DAY} or later")
    if not s["stocks"] or len(set(s["stocks"])) != len(s["stocks"]):
        raise StockExamError("name every stock once")
    if not all(isinstance(s[k], (int, float)) and 0 <= s[k] <= 1 for k in ("fee_pct", "slippage_pct")):
        raise StockExamError("fee_pct and slippage_pct must be 0 to 1")
    params = expand_grid(s["template"], s["params"], 1)[0]
    return s | {"params": params, "_first": first, "_last": last}


def _bars(spec: dict, lake: Lake, symbol: str) -> Bars:
    end = (spec["_last"] + timedelta(days=1)).isoformat()
    a = (MARKET, symbol, spec["timeframe"])
    return Bars.from_table(lake.resample_bars(*a, spec["resample_minutes"], spec["start"], end, spec["hours"]) if spec["resample_minutes"]
                           else lake.read_bars(*a, start=spec["start"], end=end, hours=spec["hours"]))


def _execution(spec: dict, stocks: int = 1) -> Execution:
    # Slippage is a share of the price, like a fee: a fixed number of points means nothing across stocks.
    return Execution(1.0, 1.0, 0.0, 0.0, spec["intrabar"], float(stocks), 252, spec["fee_pct"] + spec["slippage_pct"])


def trade_stock(spec: dict, b: Bars) -> dict:
    """One stock's trades on the exam's days as [day, return], in fractions of the amount put in."""
    b = _head(b, sum(d <= spec["_last"] for d in b.session_date))
    before = sum(d < spec["_first"] for d in b.session_date)
    ex = _execution(spec)

    def trades(x: Bars):
        out, _, _ = simulate(spec["template"], spec["params"], x, ex, *x.session_bounds(), {})
        return [(replace(t, pnl=t.pnl / abs(d["entry"])), d) for t, d in out]

    after, carried = _after(trades(_head(b, before)) if before else [], trades(b), spec["_first"] - timedelta(days=1))
    return {"trades": [[t.day.toordinal(), t.pnl] for t in after], "carried": carried, "days": len(b.session_date) - before}


def plan(spec: dict, lake: Lake) -> dict:
    return {"kind": "stock_exam", "shards": min(SHARDS, len(spec["stocks"])), "stocks": spec["stocks"]}


def run_shard(spec: dict, lake: Lake, plan_: dict, shard: int, of: int) -> dict:
    """A stock whose bars the rule cannot trade counts as no trade. Any other error stops the exam before a result."""
    rows = []
    for symbol in spec["stocks"][shard::of]:
        try:
            r = trade_stock(spec, _bars(spec, lake, symbol))
        except BacktestError as e:
            r = {"trades": [], "carried": False, "days": 0, "note": str(e)}
        except Exception as e:      # the log is public, and a lake error names the stock
            raise StockExamError(f"A stock could not be read or tested ({type(e).__name__}).") from None
        rows.append({"symbol": symbol} | r)
    return {"shard": shard, "rows": rows}


def _drawdown(trades: list[Trade], capital: float) -> float:
    """Many stocks are open at once, so drawdown is read at each day's close and not trade by trade."""
    daily: Counter = Counter()
    for t in trades:
        daily[t.day] += t.pnl
    equity = np.r_[0.0, np.cumsum([daily[d] for d in sorted(daily)])] + capital
    peak = np.maximum.accumulate(equity)
    return float(((peak - equity) / peak).max()) * 100


def judge(spec: dict, rows: list[dict], market: Bars, n_boot: int = 5000) -> dict:
    """The same pass mark as an exam on the rule's own instrument. `market` holds the exchange's trading days."""
    n = len(spec["stocks"])
    flat = sorted((d, r["symbol"], x) for r in rows for d, x in r["trades"])
    trades = [Trade(day=date.fromordinal(d), ts="", pnl=x, secs=0, idx=i, mae=0.0, mfe=0.0) for i, (d, _, x) in enumerate(flat)]
    b = _head(market, sum(d <= spec["_last"] for d in market.session_date))
    before = sum(d < spec["_first"] for d in b.session_date)
    r = _exam(trades, any(x["carried"] for x in rows), b, before, _execution(spec, n), spec["rule"], spec["rule_mode"], n_boot, 0)
    if trades:
        r["metrics"]["max_drawdown_pct"] = _drawdown(trades, float(n))
    return r


def reduce(spec: dict, plan_: dict, shards: list[dict], market: Bars) -> dict:
    got = {r["symbol"]: r for s in shards for r in s["rows"]}
    if set(got) != set(spec["stocks"]):
        raise StockExamError("Some stocks have no result from the shards.")
    rows = [got[s] for s in spec["stocks"]]
    return {"kind": "stock_exam", "run_id": spec["run_id"]} | judge(spec, rows, market) | {
        "failed": [], "rows": [{"symbol": r["symbol"], "trades": len(r["trades"]), "days": r["days"], "return_pct": sum(x for _, x in r["trades"]) * 100, "note": r.get("note")} for r in rows]}


def spec_key(run_id: str) -> str:
    return f"bulk/{run_id}/spec.json"


def _calendar(spec: dict, lake: Lake) -> Bars:
    """The exchange's trading days with NIFTY's closes, from a few days before the exam."""
    start = (spec["_first"] - timedelta(days=10)).isoformat()
    return _bars(spec | {"timeframe": "1m", "resample_minutes": None, "hours": HOURS, "start": start}, lake, CALENDAR_SYMBOL)


def job(run_id: str, lake: Lake):
    """The spec from the lake, and the three steps the bulk workflow runs."""
    stored = lake.store.get(spec_key(run_id))
    if stored is None:
        raise StockExamError("This exam's rule and stocks were never stored.")
    spec = load_spec(json.loads(stored)) | {"run_id": run_id}
    return spec, plan, run_shard, lambda s, p, shards: reduce(s, p, shards, _calendar(s, lake))


# ---------------------------------------------------------------- which stocks a draw may use
def pool(lake: Lake, seconds: float = 20) -> dict:
    """The stocks a draw may use and the days they all have. Reads names and dates, never a price.

    The names are the 1,000 most traded of the last full calendar year before the exam's days, so a stock that did well
    later is no likelier to be drawn. The download went from A to Z and stopped, then took only the most traded of 2026.
    A name after the point where it stopped is stored because it was still traded a lot in 2026. That is hindsight, so
    the names count only up to the first one that is not stored.
    """
    saved = lake.store.get(UNIVERSE_KEY)
    if not saved:
        raise StockExamError("No list of the most traded stocks is stored.")
    years = [y for y in json.loads(saved)["years"] if date.fromisoformat(y["to"]) < FIRST_DAY]
    if not years:
        raise StockExamError(f"No list of the most traded stocks from before {FIRST_DAY} is stored.")
    listed = years[-1]
    series, _ = lake._series(seconds)
    ends = {d["symbol"]: d["last"] for d in series if d["market"] == MARKET and d["timeframe"] == "1m"}
    names = sorted({lake_name(s) for s in listed["symbols"]})
    stocks = names[:next((i for i, s in enumerate(names) if s not in ends), len(names))]
    if any(ends[s] is None for s in stocks):
        raise StockExamError("The stored stocks are still being counted. Try again in a minute.")
    if not stocks:
        raise StockExamError("None of the most traded stocks is stored.")
    days = [date.fromisoformat(ends[s][:10]) for s in stocks]
    # A stock that stopped trading must not cut the exam short for the others. It counts as no trade from then on.
    last = min(d for d in days if d >= max(days) - timedelta(days=10))
    return {"stocks": stocks, "ranked": len(names), "ranked_from": listed["from"], "ranked_to": listed["to"], "first": FIRST_DAY.isoformat(), "last": last.isoformat()}
