"""HTTP API for the Trading Lab web app.

Every input model rejects NaN and infinity, and every size that drives compute is capped,
so a single request cannot hold a worker for long.
"""
from __future__ import annotations

import hmac
import os
from datetime import date
from typing import Literal

import math

import numpy as np
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from . import __version__
from .funded import HARD_CAP_DAYS, EvalRules, simulate_evaluation
from .metrics import compute_metrics
from .trades import daily_map, daily_series_with_mask, date_range, parse_trades_report
from .validation import cost_stress, pbo_cscv, reality_check, walk_forward_efficiency

MAX_CSV_CHARS = 2_000_000
MAX_LISTS = 10
MAX_MATRIX_CELLS = 2_000_000
MAX_BOOT_WORK = 200_000_000  # n_boot * T * N

MAX_BODY_BYTES = 25 * 1024 * 1024
MAX_PBO_WORK = 2_000_000_000  # splits * cells
ENGINE_TOKEN = os.environ.get("ENGINE_TOKEN", "")

# The engine is internal: no public docs, and every request except /health needs the shared token when one is set.
app = FastAPI(title="Trading Lab Engine", version=__version__, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def _guard(request: Request, call_next):
    if request.url.path != "/health":
        if ENGINE_TOKEN and not hmac.compare_digest(request.headers.get("authorization", ""), f"Bearer {ENGINE_TOKEN}"):
            return JSONResponse(status_code=401, content={"detail": "Unauthorized"})
        size = request.headers.get("content-length")
        if size is None or not size.isdigit() or int(size) > MAX_BODY_BYTES:
            return JSONResponse(status_code=413, content={"detail": "Request body missing a length or larger than 25 MB"})
    return await call_next(request)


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
    return {"ok": True, "version": __version__}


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


# ---------- funded lab ----------
class TradeList(Strict):
    name: str = Field(min_length=1, max_length=120)
    contracts: float = Field(1, gt=0, le=1000)
    trades_csv: str = Field(max_length=MAX_CSV_CHARS)


class RulesIn(Strict):
    size: float = Field(gt=0)
    target: float = Field(gt=0)
    max_drawdown: float = Field(gt=0)
    drawdown_type: Literal["eod", "static"] = "eod"
    trailing_lock: float | None = Field(None, gt=0)
    daily_loss_limit: float | None = Field(None, gt=0)
    daily_loss_mode: Literal["cap", "fail"] = "cap"
    min_days: int = Field(0, ge=0, le=HARD_CAP_DAYS)
    max_days: int | None = Field(None, ge=1, le=HARD_CAP_DAYS)
    eval_fee: float = Field(0, ge=0)
    activation_fee: float = Field(0, ge=0)


class FundedIn(Strict):
    lists: list[TradeList] = Field(min_length=1, max_length=MAX_LISTS)
    rules: RulesIn
    n_sims: int = Field(20000, ge=100, le=100_000)
    seed: int = Field(1, ge=0, le=2**32 - 1)
    block: int = Field(1, ge=1, le=60)
    oos_start: date | None = None
    days_per_year: Literal[252, 365] = 252


@app.post("/funded/simulate")
def funded(body: FundedIn):
    rules = EvalRules(**body.rules.model_dump())
    try:
        rules.validate()
    except ValueError as e:
        raise HTTPException(422, str(e))

    parsed, rejected = [], {}
    for lst in body.lists:
        rep = parse_trades_report(lst.trades_csv)
        rejected[lst.name] = rep.rejected_lines
        if rep.trades:
            parsed.append((lst.name, lst.contracts, rep.trades))
    if not parsed:
        raise HTTPException(422, "No list has valid trades")

    def run(name: str, group: list) -> dict:
        start = max(date_range(t)[0] for _, _, t in group)   # common period only
        end = min(date_range(t)[1] for _, _, t in group)
        if body.oos_start and body.oos_start > start:
            start = body.oos_start
        if start > end:
            return {"name": name, "error": "No shared days in range"}
        try:
            days, traded = daily_series_with_mask([daily_map(t, c) for _, c, t in group], start, end,
                                                  skip_weekends=body.days_per_year == 252)
        except ValueError as e:
            return {"name": name, "error": str(e)}
        if len(days) < 20:
            return {"name": name, "error": f"Only {len(days)} days to sample from (need 20)"}
        res = simulate_evaluation(days, rules, body.n_sims, body.seed, body.block, traded).to_dict()
        return {"name": name, "contracts": [c for _, c, _ in group], "from": start.isoformat(),
                "to": end.isoformat(), **res}

    runs = []
    if len(parsed) > 1:
        runs.append(run("All lists on one account", parsed))
    for p in parsed:
        runs.append(run(p[0] + (" alone" if len(parsed) > 1 else ""), [p]))
    return {"runs": runs, "rejected_lines": rejected}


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
