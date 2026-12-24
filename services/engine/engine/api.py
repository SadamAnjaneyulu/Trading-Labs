"""HTTP API for the Trading Lab web app.

Every input model rejects NaN and infinity, and every size that drives compute is capped,
so a single request cannot hold a worker for long.
"""
from __future__ import annotations

import hmac
import os
from dataclasses import replace
from datetime import date, datetime, time, timedelta, timezone

import duckdb
from itertools import combinations
from types import SimpleNamespace
from typing import Literal

import math

import numpy as np
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from . import __version__, desk
from . import lab, nse_history
from .funded import (DD, DLL, HARD_CAP_DAYS, PASS, SIZES, EvalRules, PayoutRules, Start, compare_sizes, no_edge,
                     pool_from_days, pool_from_trade_days, simulate_attempts, simulate_evaluation, simulate_funded)
from .metrics import compute_metrics
from .trades import daily_map, daily_series_with_mask, date_range, has_excursions, parse_trades_report, trade_days
from .lake import TIMEFRAMES, Lake, LakeError, read_bars_csv
from .store import StoreError
from .validation import cost_stress, pbo_cscv, reality_check, walk_forward_efficiency
from .backtest import TEMPLATES, BacktestError, Bars, Execution, run_backtest
from .checks import MAX_SEARCH, Sessions, plan_window, run_checks, run_code_checks, run_code_exam, run_exam
from .events import event_study
from .deepstats import day_stats, deep_backtest, series_stats
from .relationship import relationship
from .research import MAX_CODE_COMBOS, score_code_sets, score_trades, time_of_day_profile, validate_code_sets, validate_grid
from .codecheck import MAX_CODE_CHARS, check_code
from .orderbook import order_book_study
from .fingerprint import ENGINE_COMMIT, run_fingerprint

MAX_CSV_CHARS = 2_000_000
MAX_LISTS = 10
MAX_MATRIX_CELLS = 2_000_000
MAX_BOOT_WORK = 200_000_000  # n_boot * T * N

MAX_BODY_BYTES = 25 * 1024 * 1024
MAX_PBO_WORK = 2_000_000_000  # splits * cells
ENGINE_TOKEN = os.environ.get("ENGINE_TOKEN", "")
# On Vercel (or with ENGINE_REQUIRE_TOKEN=1) a missing token fails closed instead of leaving the engine open.
REQUIRE_TOKEN = bool(os.environ.get("VERCEL")) or os.environ.get("ENGINE_REQUIRE_TOKEN") == "1"

# The engine is internal: no public docs, and every request except /health needs the shared token when one is set.
app = FastAPI(title="Trading Lab Engine", version=__version__, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def _guard(request: Request, call_next):
    if request.url.path != "/health":
        if not ENGINE_TOKEN and REQUIRE_TOKEN:
            # Deployed on a public host with no token configured: refuse everything rather than run open.
            return JSONResponse(status_code=503, content={"detail": "ENGINE_TOKEN is not set on the engine"})
        if ENGINE_TOKEN and not hmac.compare_digest(request.headers.get("authorization", ""), f"Bearer {ENGINE_TOKEN}"):
            return JSONResponse(status_code=401, content={"detail": "Unauthorized"})
        size = request.headers.get("content-length")
        has_body = request.method in ("POST", "PUT", "PATCH")
        if has_body and (size is None or not size.isdigit() or int(size) > MAX_BODY_BYTES):
            return JSONResponse(status_code=413, content={"detail": "Request body missing a length or larger than 25 MB"})
    return await call_next(request)


@app.exception_handler(StoreError)
async def _store_error(_: Request, exc: StoreError):
    return JSONResponse(status_code=502, content={"detail": f"Market data storage error: {exc}"})


@app.exception_handler(RequestValidationError)
async def _validation_error(_: Request, exc: RequestValidationError):
    # Echoing the raw input back can contain NaN, which is not valid JSON, so return locations and messages only.
    return JSONResponse(status_code=422, content={"detail": [
        {"loc": list(e.get("loc", [])), "msg": e.get("msg", "invalid")} for e in exc.errors()]})


class Strict(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")


def _parse(csv_text: str):
    rep = parse_trades_report(csv_text)
    if not rep.trades:
        raise HTTPException(422, "No valid trades found. Expected one `date,pnl` per line.")
    return rep


@app.get("/health")
def health():
    return {"ok": True, "version": __version__, "commit": ENGINE_COMMIT}


# ---------- metrics ----------
class MetricsIn(Strict):
    trades_csv: str = Field(max_length=MAX_CSV_CHARS)
    capital: float = Field(gt=0)
    days_per_year: Literal[252, 365] = 252
    n_trials: int = Field(1, ge=1, le=10**9)
    trial_sharpe_sd_annual: float = Field(0.5, ge=0, le=20)


@app.post("/metrics")
def metrics(body: MetricsIn):
    rep = _parse(body.trades_csv)
    try:
        m = compute_metrics(rep.trades, body.capital, body.days_per_year, body.n_trials, body.trial_sharpe_sd_annual)
    except ValueError as e:
        raise HTTPException(422, str(e))
    if m is None:
        raise HTTPException(422, "No valid trades found")
    return {**m.to_dict(), "rejected_lines": rep.rejected_lines, "rejected_examples": rep.rejected_examples}


# ---------- prop desk ----------
class MonitorIn(Strict):
    trades_csv: str = Field(max_length=MAX_CSV_CHARS)
    forward_csv: str | None = Field(None, max_length=MAX_CSV_CHARS)
    cutoff: date | None = None
    seed: int = Field(1, ge=0, le=4294967295)


def _desk_trades(text: str):
    report = _parse(text)
    if report.rejected_lines:
        raise HTTPException(422, "Desk requires clean trade rows. Remove headers and invalid lines or resave in Performance.")
    if any(abs(t.pnl) > 1e12 for t in report.trades):
        raise HTTPException(422, "Trade P&L exceeds the desk limit")
    return report.trades


@app.post("/desk/monitor")
def monitor(body: MonitorIn):
    history = _desk_trades(body.trades_csv)
    forward = _desk_trades(body.forward_csv) if body.forward_csv is not None else None
    try:
        return desk.monitor(history, forward, body.cutoff, body.seed)
    except ValueError as e:
        raise HTTPException(422, str(e))


class AllocationList(Strict):
    trades_csv: str = Field(max_length=MAX_CSV_CHARS)
    weight: float = Field(gt=0, le=100)


class AllocateIn(Strict):
    lists: list[AllocationList] = Field(min_length=1, max_length=MAX_LISTS)
    budget: float = Field(gt=0, le=1e9)
    cutoff: date
    days_per_year: Literal[252, 365] = 252


@app.post("/desk/allocate")
def allocate(body: AllocateIn):
    try:
        return desk.allocate([_desk_trades(item.trades_csv) for item in body.lists],
                             [item.weight for item in body.lists], body.budget, body.cutoff, body.days_per_year == 252)
    except ValueError as e:
        raise HTTPException(422, str(e))


# ---------- funded lab ----------
class TradeList(Strict):
    name: str = Field(min_length=1, max_length=120)
    contracts: float = Field(1, gt=0, le=1000)
    trades_csv: str = Field(max_length=MAX_CSV_CHARS)
    minis: float | None = Field(None, gt=0, le=1000)   # mini contracts one unit of this list holds (micro = 0.1)


class Tier(Strict):
    from_profit: float
    minis: float = Field(gt=0)
    daily_loss_limit: float | None = Field(None, gt=0)


class RulesIn(Strict):
    size: float = Field(gt=0)
    target: float = Field(gt=0)
    max_drawdown: float = Field(gt=0)
    drawdown_type: Literal["eod", "intraday", "static"] = "eod"
    check_open_pnl: bool = False
    excursion_order: Literal["worst", "best"] = "worst"
    consistency_pct: float | None = Field(None, gt=0, le=100)
    trailing_lock: float | None = Field(None, gt=0)
    daily_loss_limit: float | None = Field(None, gt=0)
    daily_loss_mode: Literal["cap", "fail", "fail_below_start"] = "cap"
    min_days: int = Field(0, ge=0, le=HARD_CAP_DAYS)
    max_days: int | None = Field(None, ge=1, le=HARD_CAP_DAYS)
    eval_fee: float = Field(0, ge=0)
    activation_fee: float = Field(0, ge=0)
    monthly_fee: float = Field(0, ge=0)
    phase2_target: float | None = Field(None, gt=0)
    size_tiers: list[Tier] | None = Field(None, min_length=1, max_length=20)

    def build(self) -> EvalRules:
        d = self.model_dump(exclude={"size_tiers"})
        return EvalRules(**d, size_tiers=_tiers(self.size_tiers))


def _tiers(tiers: list[Tier] | None):
    return None if tiers is None else [(t.from_profit, t.minis, t.daily_loss_limit) for t in tiers]


class PayoutIn(Strict):
    """Funded account rules. Account fields left empty copy the evaluation's."""
    size: float | None = Field(None, gt=0)
    max_drawdown: float | None = Field(None, gt=0)
    drawdown_type: Literal["eod", "intraday", "static"] | None = None
    trailing_lock: float | None = Field(None, gt=0)
    daily_loss_limit: float | None = Field(None, gt=0)
    daily_loss_mode: Literal["cap", "fail", "fail_below_start"] | None = None
    horizon_days: int = Field(60, ge=1, le=HARD_CAP_DAYS)
    min_days_between: int = Field(0, ge=0, le=HARD_CAP_DAYS)
    buffer: float = Field(0, ge=0)
    min_payout: float = Field(0, ge=0)
    max_payout: float | None = Field(None, gt=0)
    profit_split: float = Field(1.0, gt=0, le=1)
    max_payouts: int | None = Field(None, ge=1, le=1000)
    close_after_max_payouts: bool = False
    consistency_pct: float | None = Field(None, gt=0, le=100)
    n_accounts: int = Field(20000, ge=100, le=100_000)
    size_tiers: list[Tier] | None = Field(None, min_length=1, max_length=20)
    min_winning_days: int = Field(0, ge=0, le=HARD_CAP_DAYS)
    winning_day_min: float = Field(0, ge=0)
    min_cycle_profit: float = Field(0, ge=0)
    payout_fraction: float | None = Field(None, gt=0, le=1)
    cycle_multiple: float | None = Field(None, gt=0)
    max_payout_steps: list[float] | None = Field(None, min_length=1, max_length=50)
    after_payout_floor: float | None = None
    min_cycle_profit_steps: list[float] | None = Field(None, min_length=1, max_length=50)
    consistency_steps: list[float] | None = Field(None, min_length=1, max_length=50)


class FundedIn(Strict):
    lists: list[TradeList] = Field(min_length=1, max_length=MAX_LISTS)
    rules: RulesIn
    n_sims: int = Field(20000, ge=100, le=100_000)
    seed: int = Field(1, ge=0, le=2**32 - 1)
    block: int = Field(1, ge=1, le=60)
    oos_start: date | None = None
    days_per_year: Literal[252, 365] = 252
    payout: PayoutIn | None = None
    open_pnl_if_available: bool = False   # lists without MAE/MFE: run without the open loss check and say so
    instant: bool = False                 # no evaluation: the account is funded once the price is paid


# Upper bound on account steps per request (sims x days x trades per day, summed over runs). About 4e7 steps
# run per second, so this keeps one request well under a minute. Evaluation counts 3 passes: the main sims
# plus the attempt chains used for cost and days to funded.
FUNDED_WORK_BUDGET = 1.5e9
FUNDED_EVAL_PASSES = 3
SIZE_SIMS = 5000      # evaluations per size, and as many again with no edge, for the first setup only


@app.post("/funded/simulate")
def funded(body: FundedIn):
    payout_rules = None
    if body.instant and body.payout is None:
        raise HTTPException(422, "An instant funded account needs its payout rules")
    try:
        rules = body.rules.build()
        rules.validate()
        if body.payout is not None:
            p = body.payout.model_dump(exclude={"size_tiers"})
            n_accounts = p.pop("n_accounts")
            p["size_tiers"] = _tiers(body.payout.size_tiers) or rules.size_tiers
            for k in ("size", "max_drawdown", "drawdown_type", "trailing_lock", "daily_loss_limit", "daily_loss_mode"):
                if p[k] is None:
                    p[k] = getattr(rules, k)
            payout_rules = PayoutRules(**p, check_open_pnl=rules.check_open_pnl, excursion_order=rules.excursion_order)
            payout_rules.validate()
    except ValueError as e:
        raise HTTPException(422, str(e))
    parsed, rejected = _parse_lists(body.lists)
    minis = {lst.name: None if lst.minis is None else lst.minis * lst.contracts for lst in body.lists}

    def build(name: str, group: list):
        # the open loss check needs MAE and MFE; where it is optional, lists without them run without it
        unchecked = (body.open_pnl_if_available and rules.check_open_pnl and rules.drawdown_type != "intraday"
                     and not all(has_excursions(t) for _, _, t in group))
        ev_rules = replace(rules, check_open_pnl=rules.check_open_pnl and not unchecked)
        fn_rules = None if payout_rules is None else replace(payout_rules, check_open_pnl=payout_rules.check_open_pnl and not unchecked)
        ask = _request_minis([minis[n] for n, _, _ in group])
        ev_rules = replace(ev_rules, request_minis=ask)
        fn_rules = None if fn_rules is None else replace(fn_rules, request_minis=ask)
        notes = []
        if (body.open_pnl_if_available and fn_rules is not None and fn_rules.needs_trades and not ev_rules.needs_trades
                and not all(has_excursions(t) for _, _, t in group)):
            if body.instant:
                return {"name": name, "error": "This funded account needs MAE and MFE on every trade, and the lists have none."}
            fn_rules = None
            notes.append("Payouts were not simulated: this funded account needs MAE and MFE on every trade, and the lists have none.")
        needs_trades = (not body.instant and ev_rules.needs_trades) or (fn_rules is not None and fn_rules.needs_trades)
        if unchecked:
            notes.append("Losses on open trades were not checked: the lists have no MAE and MFE, so this is optimistic.")
        if (ev_rules.size_tiers or (fn_rules and fn_rules.size_tiers)) and ask is None:
            notes.append("The firm's contract limit was not applied: say how many mini contracts each list holds.")
        notes += _scaled_note(ev_rules.size_tiers, ask)
        start = max(date_range(t)[0] for _, _, t in group)   # common period only
        end = min(date_range(t)[1] for _, _, t in group)
        if body.oos_start and body.oos_start > start:
            start = body.oos_start
        if start > end:
            return {"name": name, "error": "No shared days in range"}
        weekdays = body.days_per_year == 252
        try:
            if needs_trades:
                if not all(has_excursions(t) for _, _, t in group):
                    return {"name": name, "error": "Intraday drawdown and open P&L checks need MAE and MFE on every trade (columns named mae and mfe)"}
                day_trades, traded = trade_days([(c, t) for _, c, t in group], start, end, weekdays)
                pool = pool_from_trade_days(day_trades, traded)
            else:
                days, traded = daily_series_with_mask([daily_map(t, c) for _, c, t in group], start, end, weekdays)
                pool = pool_from_days(days, traded)
        except ValueError as e:
            return {"name": name, "error": str(e)}
        if len(pool) < 20:
            return {"name": name, "error": f"Only {len(pool)} days to sample from (need 20)"}
        return name, group, start, end, pool, ev_rules, fn_rules, notes

    def per_day(pool, r) -> int:
        return pool.t_pnl.shape[1] if pool.has_trades and r.needs_trades else 1

    def work(pool, k) -> float:
        w = 0 if body.instant else FUNDED_EVAL_PASSES * body.n_sims * (rules.max_days or HARD_CAP_DAYS) * k
        if payout_rules is not None:
            w += body.payout.n_accounts * payout_rules.horizon_days * k
        return float(w)

    def run(built) -> dict:
        if isinstance(built, dict):
            return built
        name, group, start, end, pool, ev_rules, fn_rules, notes = built
        out = {"name": name, "contracts": [c for _, c, _ in group], "from": start.isoformat(),
               "to": end.isoformat(), "notes": notes}
        if body.instant:
            # nothing to pass: the price buys one funded account
            cost = ev_rules.eval_fee + ev_rules.activation_fee
            out["instant"] = True
            out["funded"] = simulate_funded(pool, fn_rules, body.payout.n_accounts, body.seed + 1, body.block,
                                            cost_per_funded=cost or None).to_dict()
            return out
        ev = simulate_evaluation(pool, ev_rules, body.n_sims, body.seed, body.block)
        out |= ev.to_dict()
        if fn_rules is not None:
            out["funded"] = simulate_funded(pool, fn_rules, body.payout.n_accounts, body.seed + 1, body.block,
                                            cost_per_funded=ev.cost_per_funded).to_dict()
        return out

    built = []
    if len(parsed) > 1:
        built.append(build("All lists on one account", parsed))
    for p in parsed:
        built.append(build(p[0] + (" alone" if len(parsed) > 1 else ""), [p]))
    # sizes are compared for the first setup, by pass chance, so there is nothing to compare for instant funding
    sized = None if body.instant else next((b for b in built if not isinstance(b, dict)), None)
    size_sims = min(body.n_sims, SIZE_SIMS)
    total = sum(work(b[4], per_day(b[4], b[5])) for b in built if not isinstance(b, dict))
    if sized is not None:
        total += 2.0 * len(SIZES) * size_sims * (rules.max_days or HARD_CAP_DAYS) * per_day(sized[4], sized[5])
    if total > FUNDED_WORK_BUDGET:
        raise HTTPException(413, "Too much work for one request: lower simulations, max days, payout accounts or horizon, or run fewer lists")
    runs = [run(b) for b in built]
    if sized is not None:
        runs[built.index(sized)]["sizes"] = compare_sizes(sized[4], sized[5], size_sims, body.seed, body.block)
    return {"runs": runs, "rejected_lines": rejected}


def _parse_lists(lists: list[TradeList]):
    parsed, rejected = [], {}
    for lst in lists:
        rep = parse_trades_report(lst.trades_csv)
        rejected[lst.name] = rep.rejected_lines
        if not rep.trades:
            raise HTTPException(422, f"No valid trades in {lst.name}")
        parsed.append((lst.name, lst.contracts, rep.trades))
    return parsed, rejected


def _scaled_note(tiers, ask: float | None) -> list[str]:
    """Says so when the firm's limit cut the days down, since that assumes the lists trade together."""
    allowed = None if not tiers else tiers[0][1]
    if ask is None or allowed is None or ask <= allowed:
        return []
    return [f"Some setups ask for up to {ask:g} mini contracts at once and this account starts with {allowed:g}, "
            "so their days are scaled down as if every list were in a trade together."]


def _request_minis(minis: list[float | None]) -> float | None:
    """Mini contracts asked for at once, counted as if every list were in a trade together."""
    return None if any(m is None for m in minis) else sum(minis)


# ---------- which of the chosen lists to trade ----------
MAX_TODAY_LISTS = 4       # 15 mixes
TODAY_SPLIT_DAYS = 60     # fewer shared days than this and nothing is held back


class StartIn(Strict):
    balance: float = Field(gt=0)
    threshold: float = Field(ge=0)
    peak: float | None = Field(None, gt=0)
    used_days: int = Field(0, ge=0, le=HARD_CAP_DAYS)
    traded_days: int = Field(0, ge=0, le=HARD_CAP_DAYS)
    best_day: float = Field(0, ge=0)


class TodayIn(Strict):
    lists: list[TradeList] = Field(min_length=1, max_length=MAX_TODAY_LISTS)
    rules: RulesIn
    start: StartIn | None = None
    n_sims: int = Field(5000, ge=100, le=20000)
    seed: int = Field(1, ge=0, le=2**32 - 1)
    block: int = Field(1, ge=1, le=60)
    days_per_year: Literal[252, 365] = 252
    open_pnl_if_available: bool = False


@app.post("/funded/today")
def funded_today(body: TodayIn):
    """Every mix of the chosen lists, from where the account stands. The mix is picked on the older
    two thirds of the shared days and then measured again on the newest third."""
    try:
        rules = body.rules.build()
        rules.validate()
    except ValueError as e:
        raise HTTPException(422, str(e))
    start = None if body.start is None else Start(**body.start.model_dump())
    if start is not None and start.balance <= start.threshold:
        raise HTTPException(422, "The balance is at or below the drawdown threshold: this account has already failed")
    parsed, rejected = _parse_lists(body.lists)
    notes = []
    if (body.open_pnl_if_available and rules.check_open_pnl and rules.drawdown_type != "intraday"
            and not all(has_excursions(t) for _, _, t in parsed)):
        rules = replace(rules, check_open_pnl=False)
        notes.append("Losses on open trades were not checked: a list has no MAE and MFE, so this is optimistic.")
    if rules.needs_trades and not all(has_excursions(t) for _, _, t in parsed):
        raise HTTPException(422, "Intraday drawdown and open P&L checks need MAE and MFE on every trade (columns named mae and mfe)")
    minis = [None if lst.minis is None else lst.minis * lst.contracts for lst in body.lists]
    if rules.size_tiers and any(m is None for m in minis):
        notes.append("The firm's contract limit was not applied: say how many mini contracts each list holds.")

    # one shared period for every mix, so they are compared on the same days
    first = max(date_range(t)[0] for _, _, t in parsed)
    last = min(date_range(t)[1] for _, _, t in parsed)
    if first > last:
        raise HTTPException(422, "The lists share no days")
    weekdays = body.days_per_year == 252
    days, _ = daily_series_with_mask([daily_map(t, c) for _, c, t in parsed], first, last, weekdays)
    if len(days) < 20:
        raise HTTPException(422, f"Only {len(days)} shared days to sample from (need 20)")
    held_back = len(days) >= TODAY_SPLIT_DAYS
    traded_by_any = {x.day for _, _, t in parsed for x in t}
    calendar = [d for d in (first + timedelta(i) for i in range((last - first).days + 1))
                if not weekdays or d.weekday() < 5 or d in traded_by_any]
    cut = calendar[len(calendar) * 2 // 3 - 1] if held_back else last

    def pool(idx, a: date, b: date):
        group = [parsed[i] for i in idx]
        if rules.needs_trades:
            return pool_from_trade_days(*trade_days([(c, t) for _, c, t in group], a, b, weekdays))
        # one calendar for every mix: a day only another list traded is a flat, untraded day here
        maps = [daily_map(t, c) for _, c, t in group]
        span = [d for d in calendar if a <= d <= b]
        return pool_from_days(np.array([sum(m.get(d, 0.0) for m in maps) for d in span]),
                              np.array([any(d in m for m in maps) for d in span]))

    mixes = [m for k in range(1, len(parsed) + 1) for m in combinations(range(len(parsed)), k)]
    runs = 3 if held_back else 2
    steps = runs * len(mixes) * body.n_sims * (rules.max_days or HARD_CAP_DAYS)
    if rules.needs_trades:
        steps *= max(1, pool(range(len(parsed)), first, last).t_pnl.shape[1])
    if steps > FUNDED_WORK_BUDGET:
        raise HTTPException(413, "Too much work for one request: lower simulations or max days, or pick fewer lists")

    def measure(p, r) -> dict:
        out, used = simulate_attempts(p, r, body.n_sims, np.random.default_rng(body.seed), body.block, start=start)
        luck, _ = simulate_attempts(no_edge(p), r, body.n_sims, np.random.default_rng(body.seed), body.block, start=start)
        passed = used[out == PASS]
        return {"pass_rate": float((out == PASS).mean()), "no_edge_pass_rate": float((luck == PASS).mean()),
                "fail_drawdown": float((out == DD).mean()), "fail_daily_limit": float((out == DLL).mean()),
                "median_days_left": float(np.median(passed)) - (start.used_days if start else 0) if passed.size else None}

    rows = []
    for m in mixes:
        r = replace(rules, request_minis=_request_minis([minis[i] for i in m]))
        choose = measure(pool(m, first, cut), r)
        newer = measure(pool(m, cut + timedelta(1), last), r) if held_back else None
        # tomorrow alone: the chance that one more day ends the attempt
        out, _ = simulate_attempts(pool(m, first, last), r, body.n_sims, np.random.default_rng(body.seed), 1,
                                   start=start, horizon=(start.used_days if start else 0) + 1)
        rows.append({"lists": [parsed[i][0] for i in m], "choose": choose, "newer": newer,
                     "breach_next_day": float(np.isin(out, [DD, DLL]).mean())})
    notes += _scaled_note(rules.size_tiers, _request_minis(minis))
    # equal chances of passing: the one less likely to lose the account, then the fewer lists
    rows.sort(key=lambda x: (-x["choose"]["pass_rate"],
                             x["choose"]["fail_drawdown"] + x["choose"]["fail_daily_limit"], len(x["lists"])))
    return {"rows": rows, "from": first.isoformat(), "to": last.isoformat(),
            "cut": cut.isoformat() if held_back else None, "shared_days": int(len(days)),
            "n_sims": body.n_sims, "notes": notes, "rejected_lines": rejected}


# ---------- validation ----------
class MatrixIn(Strict):
    """returns[t][n]: one row per period, one column per parameter combination."""
    returns: list[list[float]] = Field(min_length=10)
    n_blocks: int = Field(16, ge=2, le=20)
    max_splits: int | None = Field(5000, ge=1, le=20000)
    n_boot: int = Field(2000, ge=100, le=20000)
    mean_block: float = Field(5.0, ge=1, le=250)
    seed: int = Field(0, ge=0, le=2**32 - 1)
    periods_per_year: int = Field(252, ge=1, le=366)


def _matrix(rows: list[list[float]]) -> np.ndarray:
    widths = {len(r) for r in rows}
    if len(widths) != 1:
        raise HTTPException(422, "Every row must have the same number of strategies")
    if len(rows) * next(iter(widths)) > MAX_MATRIX_CELLS:
        raise HTTPException(413, f"Matrix too large (max {MAX_MATRIX_CELLS:,} cells)")
    return np.asarray(rows, dtype=float)


@app.post("/validate/pbo")
def validate_pbo(body: MatrixIn):
    m = _matrix(body.returns)
    splits = min(body.max_splits or math.comb(body.n_blocks, body.n_blocks // 2), math.comb(body.n_blocks, body.n_blocks // 2))
    if splits * m.size > MAX_PBO_WORK:
        raise HTTPException(413, "Too much work for one request: lower the number of blocks or the matrix size")
    try:
        return pbo_cscv(m, body.n_blocks, body.max_splits, body.seed).to_dict()
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.post("/validate/reality-check")
def validate_rc(body: MatrixIn):
    m = _matrix(body.returns)
    if body.n_boot * m.size > MAX_BOOT_WORK:
        raise HTTPException(413, "n_boot x matrix size is too large; lower n_boot or the matrix")
    try:
        return reality_check(m, body.n_boot, body.mean_block, body.seed, body.periods_per_year).to_dict()
    except ValueError as e:
        raise HTTPException(422, str(e))


class Fold(Strict):
    is_return: float
    is_days: int = Field(gt=0)
    oos_return: float
    oos_days: int = Field(gt=0)


class FoldsIn(Strict):
    folds: list[Fold] = Field(min_length=1, max_length=500)


@app.post("/validate/walk-forward")
def validate_wf(body: FoldsIn):
    return walk_forward_efficiency([(f.is_return, f.is_days, f.oos_return, f.oos_days) for f in body.folds])


class CostIn(Strict):
    trades_csv: str = Field(max_length=MAX_CSV_CHARS)
    capital: float = Field(gt=0)
    extra_costs: list[float] = Field(min_length=1, max_length=20)
    days_per_year: Literal[252, 365] = 252


@app.post("/validate/cost-stress")
def validate_cost(body: CostIn):
    rep = _parse(body.trades_csv)
    try:
        return {"rows": cost_stress(rep.trades, body.capital, body.extra_costs, body.days_per_year)}
    except ValueError as e:
        raise HTTPException(422, str(e))


# ---------------------------------------------------------------- market data lake
MAX_BAR_ROWS = 200_000


class BarsQuery(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: datetime | None = None
    end: datetime | None = None
    limit: int = Field(10_000, ge=1, le=MAX_BAR_ROWS)
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)


def _columns(t) -> dict:
    d = t.to_pydict()
    for k in ("ts",):
        if k in d:
            d[k] = [x.isoformat() for x in d[k]]
    if "session_date" in d:
        d["session_date"] = [x.isoformat() for x in d["session_date"]]
    return {"rows": t.num_rows, "columns": d}


@app.get("/lake/coverage")
def lake_coverage():
    return {"series": Lake.from_env().coverage()}


@app.get("/lake/holdings")
def lake_holdings():
    """Bars series and options expiries for the Data page. Answers in bounded time while a download is running."""
    return Lake.from_env().holdings()


class ExpiryQuery(Strict):
    market: str = Field(min_length=1, max_length=64)
    underlying: str = Field(min_length=1, max_length=64)
    expiry: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")


@app.get("/lake/nse")
def lake_nse():
    """How far NSE's end of day files are stored: days and dates per file, no market data."""
    return {"datasets": nse_history.coverage(Lake.from_env()), "as_of": datetime.now(timezone.utc).isoformat(timespec="seconds")}


@app.post("/lake/option-expiry")
def lake_option_expiry(q: ExpiryQuery):
    try:
        out = Lake.from_env().option_expiry(q.market, q.underlying, q.expiry)
    except LakeError as err:
        raise HTTPException(422, str(err))
    if out is None:
        raise HTTPException(404, f"No options are stored for {q.underlying} expiring {q.expiry}")
    return out


@app.post("/lake/bars")
def lake_bars(q: BarsQuery):
    if q.timeframe not in TIMEFRAMES:
        raise HTTPException(422, f"timeframe must be one of {', '.join(TIMEFRAMES)}")
    lake = Lake.from_env()
    s = q.start.isoformat() if q.start else None
    e = q.end.isoformat() if q.end else None
    try:
        t = lake.resample_bars(q.market, q.symbol, q.timeframe, q.resample_minutes, s, e, q.hours) if q.resample_minutes \
            else lake.read_bars(q.market, q.symbol, q.timeframe, s, e, q.limit + 1, q.hours)
    except LakeError as err:
        raise HTTPException(422, str(err))
    truncated = t.num_rows > q.limit
    t = t.slice(0, q.limit)
    return {**_columns(t), "truncated": truncated, "fingerprint": run_fingerprint(t)}


class IngestIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    tz: str = Field(min_length=1, max_length=64)
    session_cutover: str | None = Field(None, pattern=r"^\d{1,2}:\d{2}$")
    csv: str = Field(min_length=1, max_length=20_000_000)


@app.post("/lake/ingest")
def lake_ingest(body: IngestIn):
    if body.timeframe not in TIMEFRAMES:
        raise HTTPException(422, f"timeframe must be one of {', '.join(TIMEFRAMES)}")
    try:
        t = read_bars_csv(body.csv.encode(), body.tz, body.session_cutover)
        return Lake.from_env().write_bars(t, body.market, body.symbol, body.timeframe)
    except (LakeError, duckdb.Error) as err:
        raise HTTPException(422, str(err))


class IngestObjectIn(Strict):
    key: str = Field(min_length=1, max_length=200)
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    tz: str = Field(min_length=1, max_length=64)
    session_cutover: str | None = Field(None, pattern=r"^\d{1,2}:\d{2}$")


@app.post("/lake/ingest-object")
def lake_ingest_object(body: IngestObjectIn):
    """Ingest a CSV already uploaded to the lake's inbox/ (direct browser upload), then delete it."""
    if body.timeframe not in TIMEFRAMES:
        raise HTTPException(422, f"timeframe must be one of {', '.join(TIMEFRAMES)}")
    try:
        return Lake.from_env().ingest_object(body.key, body.market, body.symbol, body.timeframe, body.tz,
                                             body.session_cutover)
    except (LakeError, duckdb.Error) as err:
        raise HTTPException(422, str(err))
    except StoreError as err:
        raise HTTPException(502, f"storage error: {err}")


# ---------------------------------------------------------------- trade lists
class ParseIn(Strict):
    trades_csv: str = Field(max_length=MAX_CSV_CHARS)


@app.post("/trades/parse")
def trades_parse(body: ParseIn):
    """Normalised trades for storage: one row per trade, sorted, with optional MAE and MFE."""
    rep = _parse(body.trades_csv)
    return {
        "trades": [{"ts": t.ts, "day": t.day.isoformat(), "secs": t.secs, "pnl": t.pnl, "mae": t.mae, "mfe": t.mfe}
                   for t in rep.trades],
        "rejected_lines": rep.rejected_lines, "rejected_examples": rep.rejected_examples,
    }


# ---------------------------------------------------------------- template backtests
MAX_BACKTEST_BARS = 2_000_000
ParamValue = float | int | str | bool | list[float | int | str | bool]


class ExecutionIn(Strict):
    point_value: float = Field(gt=0, le=1e7)
    contracts: float = Field(gt=0, le=10_000)
    cost_per_contract: float = Field(ge=0, le=1e6)
    slippage_points: float = Field(ge=0, le=1e6)
    intrabar: Literal["stop_first", "target_first", "skip"]
    capital: float = Field(gt=0)
    days_per_year: Literal[252, 365] = 252
    fee_pct: float = Field(0, ge=0, le=5)


class BacktestIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: datetime | None = None
    end: datetime | None = None
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)
    template: Literal["opening_range_breakout", "gap", "ma_cross", "rsi_reversion", "time_slot", "band_fade"]
    params: dict[str, ParamValue] = Field(max_length=20)
    execution: ExecutionIn


@app.get("/backtest/templates")
def backtest_templates():
    return {"templates": {k: {"doc": v["doc"], "params": {p: t.__name__ for p, t in v["params"].items()}}
                          for k, v in TEMPLATES.items()}}


def _load_bars(body, year: int | None = None):
    if body.timeframe not in TIMEFRAMES:
        raise HTTPException(422, f"timeframe must be one of {', '.join(TIMEFRAMES)}")
    lake = Lake.from_env()
    s = body.start.isoformat() if body.start else None
    e = body.end.isoformat() if body.end else None
    hours = getattr(body, "hours", None)
    try:
        t = lake.resample_bars(body.market, body.symbol, body.timeframe, body.resample_minutes, s, e, hours, year) \
            if body.resample_minutes else lake.read_bars(body.market, body.symbol, body.timeframe, s, e, MAX_BACKTEST_BARS + 1, hours, year)
    except LakeError as err:
        raise HTTPException(422, str(err))
    if t.num_rows > MAX_BACKTEST_BARS:
        raise HTTPException(422, f"More than {MAX_BACKTEST_BARS:,} bars; narrow the dates or resample.")
    return t


@app.post("/backtest/run")
def backtest_run(body: BacktestIn):
    t = _load_bars(body)
    try:
        r = run_backtest(body.template, body.params, Bars.from_table(t), Execution(**body.execution.model_dump()))
    except BacktestError as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


class DeepStatsIn(BacktestIn):
    is_end: date | None = None


@app.post("/research/deep-stats")
def research_deep_stats(body: DeepStatsIn):
    """One combination: the seven metrics, its trades and the deeper statistics (Sortino, tails, Kelly, beta)."""
    t = _load_bars(body)
    try:
        r = deep_backtest(body.template, body.params, Bars.from_table(t), Execution(**body.execution.model_dump()), body.is_end)
    except BacktestError as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


class RuleIn(Strict):
    metric: Literal["total_trades", "win_rate", "profit_factor", "sharpe", "return_pct", "max_drawdown_pct", "trades_per_day"]
    op: Literal[">", ">=", "<="]
    value: float


class LimitsIn(Strict):
    dsr: float | None = None
    pbo: float | None = None
    wfe: float | None = None
    null: float | None = None
    top5: float | None = None


class ChecksIn(BacktestIn):
    is_end: date
    combination: int = Field(1, ge=1, le=MAX_SEARCH)
    trial_sharpe_sd_annual: float | None = Field(None, ge=0, le=100, allow_inf_nan=False)
    rule: list[RuleIn] = Field(min_length=1, max_length=10)
    rule_mode: Literal["all", "any"] = "all"
    limits: LimitsIn
    prior_trials: int = Field(0, ge=0, le=10**7)
    folds: int = Field(5, ge=2, le=20)
    regime_lookback: int = Field(20, ge=5, le=250)
    stress_multiple: float = Field(2.0, ge=1, le=10)
    go_past: list[Literal["backtest", "lookahead", "overfitting", "walk_forward", "stress", "held_back"]] = Field(default_factory=list, max_length=6)
    hold: bool = False


@app.post("/research/checks")
def research_checks(body: ChecksIn):
    """One version through the tests in order, stopping at the first that fails."""
    t = _load_bars(body)
    try:
        r = run_checks(
            body.template, body.params, Bars.from_table(t), Execution(**body.execution.model_dump()), body.is_end,
            body.combination, rule=[x.model_dump() for x in body.rule], rule_mode=body.rule_mode,
            limits=body.limits.model_dump(), prior_trials=body.prior_trials, folds=body.folds,
            regime_lookback=body.regime_lookback, stress_multiple=body.stress_multiple, go_past=tuple(body.go_past),
            trial_sharpe_sd_annual=body.trial_sharpe_sd_annual, hold=body.hold)
    except (BacktestError, ValueError) as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


class ExamIn(BacktestIn):
    first: date
    last: date
    rule: list[RuleIn] = Field(min_length=1, max_length=10)
    rule_mode: Literal["all", "any"] = "all"


@app.post("/research/exam")
def research_exam(body: ExamIn):
    """The final exam: one frozen version on the sessions from first to last, with the luck check."""
    t = _load_bars(body)
    try:
        r = run_exam(body.template, body.params, Bars.from_table(t), Execution(**body.execution.model_dump()), body.first, body.last,
                     rule=[x.model_dump() for x in body.rule], rule_mode=body.rule_mode)
    except (BacktestError, ValueError) as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


class CodeExamIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: datetime | None = None
    end: datetime | None = None
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)
    before_csv: str = Field(max_length=20_000_000)
    before_entries: list[str] = Field(max_length=1_000_000)
    full_csv: str = Field(max_length=20_000_000)
    full_entries: list[str] = Field(max_length=1_000_000)
    execution: ExecutionIn
    first: date
    last: date
    rule: list[RuleIn] = Field(min_length=1, max_length=10)
    rule_mode: Literal["all", "any"] = "all"


@app.post("/research/code-exam")
def research_code_exam(body: CodeExamIn):
    """The final exam for AI written code, from the trade lists the sandbox produced."""
    t = _load_bars(body)
    try:
        r = run_code_exam(body.before_csv, body.before_entries, body.full_csv, body.full_entries, Bars.from_table(t),
                          Execution(**body.execution.model_dump()), body.first, body.last, rule=[x.model_dump() for x in body.rule], rule_mode=body.rule_mode)
    except (BacktestError, ValueError) as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


class SpanIn(Strict):
    first: date
    last: date


class DaysIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)
    start: datetime | None = None
    max_bars: int = Field(200_000, ge=100, le=2_000_000)
    spans: list[SpanIn] = Field(min_length=1, max_length=50)


@app.post("/research/days")
def research_days(body: DaysIn):
    """The trading days stored in each span, and from where to read so that the days before it warm the rule up without
    going over max_bars. Dates and bar counts only: no price and no return."""
    start = body.start or datetime.combine(min(s.first for s in body.spans), time(), timezone.utc) - timedelta(days=2)
    # Bars are asked for one year at a time, so a long history still fits.
    try:
        years = [y for y in Lake.from_env().years(body.market, body.symbol, body.timeframe) or [] if y >= start.year]
    except LakeError as err:
        raise HTTPException(422, str(err))
    series = body.model_dump(exclude={"spans", "max_bars"}) | {"start": start, "end": None}
    parts = [Sessions.of(Bars.from_table(t)) for t in (_load_bars(SimpleNamespace(**series), y) for y in years or [None]) if t.num_rows]
    if not parts:
        return {"last": None, "spans": [{"first": None, "last": None, "sessions": 0} for _ in body.spans]}
    s = Sessions.join(parts)
    iso = lambda i: datetime.fromtimestamp(s.first_ts[i] / 1e6, tz=timezone.utc).isoformat()
    out = []
    for span in body.spans:
        inside = [i for i, d in enumerate(s.day) if span.first <= d <= span.last]
        if not inside:
            out.append({"first": None, "last": None, "sessions": 0})
            continue
        after = inside[-1] + 1
        # The oldest session from which every bar up to the last day fits. Past the first day, the span itself is too long.
        room = int(np.searchsorted(np.cumsum(s.bars[:after][::-1]), body.max_bars, side="right"))
        fits = after - room <= inside[0]
        out.append({"first": s.day[inside[0]].isoformat(), "last": s.day[inside[-1]].isoformat(), "sessions": len(inside),
                    "from": iso(inside[0]), "until": iso(after) if after < len(s.day) else None,
                    "start": iso(after - room) if fits else None, "days": [s.day[i].isoformat() for i in inside]})
    return {"last": s.day[-1].isoformat(), "spans": out}


class CodeChecksIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: datetime | None = None
    end: datetime | None = None
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)
    params: dict[str, float | int | str | bool] = Field(default_factory=dict, max_length=40)
    trades_csv: str = Field(max_length=20_000_000)
    stressed_csv: str = Field(max_length=20_000_000)
    entries: list[str] = Field(max_length=1_000_000)
    held_csv: str | None = Field(None, max_length=20_000_000)
    held_entries: list[str] | None = Field(None, max_length=1_000_000)
    lookahead_changed: int | None = Field(None, ge=0)
    lookahead_compared: int = Field(ge=0)
    execution: ExecutionIn
    is_end: date
    rule: list[RuleIn] = Field(min_length=1, max_length=10)
    limits: LimitsIn
    prior_trials: int = Field(0, ge=0, le=10**7)
    stress_multiple: float = Field(2.0, ge=1, le=10)
    go_past: list[Literal["backtest", "lookahead", "overfitting", "walk_forward", "stress", "held_back"]] = Field(default_factory=list, max_length=6)
    hold: bool = False


@app.post("/research/code-checks")
def research_code_checks(body: CodeChecksIn):
    """The gated tests for AI written code, from the trade lists the sandbox produced."""
    t = _load_bars(body)
    try:
        r = run_code_checks(
            body.params, body.trades_csv, body.stressed_csv, body.lookahead_changed, body.lookahead_compared, Bars.from_table(t),
            Execution(**body.execution.model_dump()), body.is_end, entries=body.entries, held_csv=None if body.hold else body.held_csv, held_entries=body.held_entries, rule=[x.model_dump() for x in body.rule],
            limits=body.limits.model_dump(), prior_trials=body.prior_trials, stress_multiple=body.stress_multiple, go_past=tuple(body.go_past))
    except (BacktestError, ValueError) as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


class WindowIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: datetime | None = None
    end: datetime | None = None
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)
    share: float = Field(0.7, ge=0.5, le=0.9)
    max_bars: int = Field(200_000, ge=100, le=2_000_000)
    hold_from: date | None = None


@app.post("/research/window")
def research_window(body: WindowIn):
    """How much data a series has, and where to split it. Returns dates and one price level, no returns."""
    # One year at a time, so a history longer than one backtest may read can still be cut down to what fits.
    try:
        years = Lake.from_env().years(body.market, body.symbol, body.timeframe) or [None]
    except LakeError as err:
        raise HTTPException(422, str(err))
    parts = [Sessions.of(Bars.from_table(t)) for t in (_load_bars(body, y) for y in years) if t.num_rows]
    try:
        return plan_window(Sessions.join(parts), share=body.share, max_bars=body.max_bars, hold_from=body.hold_from)
    except BacktestError as err:
        raise HTTPException(422, str(err))


class SeriesStatsIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: datetime | None = None
    end: datetime | None = None
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)
    level: Literal["bars", "sessions"]
    max_lag: int = Field(ge=3, le=500)
    vr_lags: list[int] = Field(min_length=1, max_length=8)


@app.post("/research/series-stats")
def research_series_stats(body: SeriesStatsIn):
    """Random walk and mean reversion tests on log prices: Hurst, variance ratios, half life."""
    if any(q < 2 or q > 500 for q in body.vr_lags):
        raise HTTPException(422, "each vr_lags value must be 2 to 500")
    t = _load_bars(body)
    try:
        b = Bars.from_table(t)
        r = {**series_stats(b, body.level, body.max_lag, body.vr_lags), "days": day_stats(b)}
    except BacktestError as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


# ---------------------------------------------------------------- research checks
class WalkForwardIn(Strict):
    folds: int = Field(ge=2, le=20)
    mode: Literal["rolling", "anchored"]
    select_by: Literal["sharpe", "profit_factor", "return_pct", "win_rate"]


class ValidateIn(BacktestIn):
    is_end: date
    walk_forward: WalkForwardIn | None = None
    extra_costs: list[float] = Field(default_factory=list, max_length=10)
    monte_carlo_runs: int = Field(0, ge=0, le=5000)
    regime_lookback: int | None = Field(None, ge=5, le=250)
    pbo_blocks: int = Field(16, ge=4, le=20, multiple_of=2)
    seed: int = Field(0, ge=0, le=2**32 - 1)
    prior_trials: int = Field(0, ge=0, le=10**7)


class RelationshipIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    other_market: str = Field(min_length=1, max_length=64)
    other_symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: datetime | None = None
    end: datetime | None = None
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)
    max_lag: int = Field(ge=0, le=60)
    share: float | None = Field(None, gt=0, le=1)


@app.post("/research/relationship")
def research_relationship(body: RelationshipIn):
    """Correlation, beta and lead or lag between two series, on the bars both have."""
    t = _load_bars(body)
    other = _load_bars(body.model_copy(update={"market": body.other_market, "symbol": body.other_symbol}))
    daily = (body.resample_minutes or 0) >= 1440 or body.timeframe == "1d"
    try:
        r = relationship(Bars.from_table(t), Bars.from_table(other), daily=daily, max_lag=body.max_lag, share=body.share)
    except BacktestError as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


@app.post("/research/validate")
def research_validate(body: ValidateIn):
    """A template grid split at is_end: IS and OOS metrics for every combination, plus the IS only checks."""
    t = _load_bars(body)
    try:
        r = validate_grid(
            body.template, body.params, Bars.from_table(t), Execution(**body.execution.model_dump()), body.is_end,
            walk_forward=body.walk_forward.model_dump() if body.walk_forward else None,
            extra_costs=body.extra_costs, monte_carlo_runs=body.monte_carlo_runs,
            regime_lookback=body.regime_lookback, pbo_blocks=body.pbo_blocks, seed=body.seed,
            prior_trials=body.prior_trials)
    except (BacktestError, ValueError) as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


Scalar = float | int | str | bool


class CodeValidateIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: datetime | None = None
    end: datetime | None = None
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)
    combos: list[dict[str, Scalar]] = Field(min_length=1, max_length=MAX_CODE_COMBOS)
    trades_csv: list[str] = Field(min_length=1, max_length=MAX_CODE_COMBOS)
    execution: ExecutionIn
    is_end: date | None = None
    walk_forward: WalkForwardIn | None = None
    extra_costs: list[float] = Field(default_factory=list, max_length=10)
    monte_carlo_runs: int = Field(0, ge=0, le=5000)
    regime_lookback: int | None = Field(None, ge=5, le=250)
    pbo_blocks: int = Field(16, ge=4, le=20, multiple_of=2)
    seed: int = Field(0, ge=0, le=2**32 - 1)
    prior_trials: int = Field(0, ge=0, le=10**7)


@app.post("/research/code-grid")
def research_code_grid(body: CodeValidateIn):
    """AI written code over a parameter grid, one trade list per combination from the sandbox.
    Without is_end: desk metrics per combination, like run_backtest. With is_end: the full validation."""
    if body.is_end is None and (body.walk_forward or body.extra_costs or body.monte_carlo_runs or body.regime_lookback):
        raise HTTPException(422, "Walk forward, cost stress, Monte Carlo and regimes need is_end.")
    t = _load_bars(body)
    try:
        b, ex = Bars.from_table(t), Execution(**body.execution.model_dump())
        if body.is_end is None:
            return {**score_code_sets(body.combos, body.trades_csv, b, ex), "fingerprint": run_fingerprint(t)}
        r = validate_code_sets(
            body.combos, body.trades_csv, b, ex, body.is_end,
            walk_forward=body.walk_forward.model_dump() if body.walk_forward else None,
            extra_costs=body.extra_costs, monte_carlo_runs=body.monte_carlo_runs,
            regime_lookback=body.regime_lookback, pbo_blocks=body.pbo_blocks, seed=body.seed,
            prior_trials=body.prior_trials)
    except (BacktestError, ValueError) as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


class ProfileIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: datetime | None = None
    end: datetime | None = None
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)
    tz: str = Field(min_length=1, max_length=64)
    group: Literal["time_of_day", "weekday"]
    bucket_minutes: int = Field(ge=1, le=1440)
    return_kind: Literal["bar", "close_to_close"]
    is_end: date | None = None
    fdr_alpha: float = Field(gt=0, lt=1)


@app.post("/research/time-profile")
def research_time_profile(body: ProfileIn):
    t = _load_bars(body)
    try:
        r = time_of_day_profile(t, body.tz, body.bucket_minutes, body.return_kind, body.group, body.is_end,
                                body.fdr_alpha)
    except BacktestError as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


class EventsIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: datetime | None = None
    end: datetime | None = None
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)
    events: list[datetime] = Field(max_length=200_000)
    horizons: list[int] = Field(max_length=10)
    to_close: bool = True
    tests: int = Field(ge=1, le=10**9)


@app.post("/research/events")
def research_events(body: EventsIn):
    t = _load_bars(body)
    try:
        r = event_study(t, body.events, body.horizons, body.to_close, body.tests)
    except BacktestError as err:
        raise HTTPException(422, str(err))
    return {**r, "fingerprint": run_fingerprint(t)}


class OrderBookIn(Strict):
    symbol: str = Field(min_length=1, max_length=64)
    start: date
    end: date


@app.post("/research/order-book")
def research_order_book(body: OrderBookIn):
    try:
        return order_book_study(body.symbol, body.start, body.end)
    except LakeError as err:
        raise HTTPException(422, str(err))


class ScoreIn(Strict):
    trades_csv: str = Field(max_length=MAX_CSV_CHARS)
    capital: float = Field(gt=0)
    days_per_year: Literal[252, 365] = 252
    is_end: date | None = None
    n_trials: int = Field(ge=1, le=10**9)
    trial_sharpe_sd_annual: float = Field(0.5, ge=0, le=20)
    extra_costs: list[float] = Field(default_factory=list, max_length=10)
    monte_carlo_runs: int = Field(0, ge=0, le=5000)
    seed: int = Field(0, ge=0, le=2**32 - 1)
    # The days that were tested, when the caller knows them. A pasted list has none.
    sessions: list[date] | None = Field(None, max_length=200_000)


@app.post("/research/score")
def research_score(body: ScoreIn):
    """Desk metrics for any trade list, split at is_end, with cost stress and Monte Carlo."""
    rep = _parse(body.trades_csv)
    try:
        return score_trades(rep.trades, body.capital, body.days_per_year, is_end=body.is_end, n_trials=body.n_trials,
                            trial_sharpe_sd_annual=body.trial_sharpe_sd_annual, extra_costs=body.extra_costs,
                            monte_carlo_runs=body.monte_carlo_runs, seed=body.seed, sessions=body.sessions) | {
            "rejected_lines": rep.rejected_lines}
    except ValueError as err:
        raise HTTPException(422, str(err))


# ---------------------------------------------------------------- AI written code checks
class CodeCheckIn(Strict):
    code: str = Field(min_length=1, max_length=MAX_CODE_CHARS)


@app.post("/code/check")
def code_check(body: CodeCheckIn):
    """Static checks on strategy code. Parses only; the code is never run here."""
    return check_code(body.code)


# Interactive research views
class DiagnosticIn(Strict):
    trades_csv: str = Field(max_length=MAX_CSV_CHARS)
    capital: float = Field(ge=0.01, le=1e14)
    days_per_year: Literal[252, 365]
    window: int = Field(ge=5, le=252)
    extra: float = Field(ge=0, le=1e7)


@app.post("/charts/performance")
def diagnostics(body: DiagnosticIn):
    try:
        report = _parse(body.trades_csv)
        if any(abs(t.pnl) > 1e12 for t in report.trades):
            raise ValueError("Check trade size and currency")
        data = lab.diagnostic(report.trades, body.capital, body.days_per_year, body.window, body.extra)
        return {**data, "version": lab.version(body.trades_csv), "skipped": report.rejected_lines}
    except ValueError as err:
        raise HTTPException(422, str(err))


class RegimeIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: datetime | None = None
    end: datetime | None = None
    resample_minutes: None = None
    window: int = Field(ge=5, le=252)
    days_per_year: Literal[252, 365]


@app.post("/charts/regime")
def regimes(body: RegimeIn):
    from .deepstats import session_closes
    t = _load_bars(body)
    try:
        days, prices = session_closes(Bars.from_table(t))
        return {**lab.regime(days, prices, body.window, body.days_per_year), "fingerprint": run_fingerprint(t)}
    except (BacktestError, ValueError) as err:
        raise HTTPException(422, str(err))


class IvPoint(Strict):
    days: int = Field(ge=1, le=3650)
    strike: float = Field(gt=0, le=1e10)
    iv: float = Field(gt=0, le=1000)


class SurfaceIn(Strict):
    rows: list[IvPoint] = Field(min_length=4, max_length=3600)


@app.post("/charts/iv")
def iv_surface(body: SurfaceIn):
    try:
        return {**lab.surface(body.rows), "version": lab.version(body.model_dump_json())}
    except ValueError as err:
        raise HTTPException(422, str(err))


class Level(Strict):
    price: float = Field(gt=0, le=1e10)
    qty: float = Field(gt=0, le=1e12)


class DepthIn(Strict):
    bids: list[Level] = Field(min_length=1, max_length=50)
    asks: list[Level] = Field(min_length=1, max_length=50)


@app.post("/charts/depth")
def depth(body: DepthIn):
    try:
        return {**lab.book_depth(body.bids, body.asks), "version": lab.version(body.model_dump_json())}
    except ValueError as err:
        raise HTTPException(422, str(err))


class Plan(Strict):
    name: str = Field(min_length=1, max_length=120)
    rules: RulesIn
    min_day_profit: float = Field(0, ge=0, le=1e9)


class CompareIn(Strict):
    lists: list[TradeList] = Field(min_length=1, max_length=8)
    plans: list[Plan] = Field(min_length=1, max_length=4)
    cutoff: date
    horizon: int = Field(ge=1, le=90)
    block: int = Field(ge=1, le=10)
    days_per_year: Literal[252, 365]


@app.post("/desk/compare")
def compare_plans(body: CompareIn):
    if sum(p.rules.check_open_pnl or p.rules.drawdown_type == "intraday" for p in body.plans) * len(body.lists) > 8:
        raise HTTPException(422, "Compare up to eight strategy and intraday rule pairs.")
    lists = [(x.name, _desk_trades(x.trades_csv), x.contracts) for x in body.lists]
    try:
        return {**lab.compare(lists, body.plans, body.cutoff, body.horizon, body.block, body.days_per_year),
                "version": lab.version(body.model_dump_json())}
    except ValueError as err:
        raise HTTPException(422, str(err))


class FactorsIn(Strict):
    csv: str = Field(max_length=2_000_000)
    cost: float = Field(ge=0, le=5000)


@app.post("/charts/factors")
def factor_panel(body: FactorsIn):
    try:
        return lab.factors(body.csv, body.cost)
    except ValueError as err:
        raise HTTPException(422, str(err))


# Registered here so that `uvicorn engine.api:app` (README, Docker) serves every route. At the end, because these
# modules import `app` from this one.
from . import analogs, bulk_api, garch, ml_api, morning, options_api, outlook, session_profile  # noqa: E402,F401
