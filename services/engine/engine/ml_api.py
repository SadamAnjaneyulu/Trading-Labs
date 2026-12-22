"""HTTP routes for the ML models. Registered on the shared app by main.py (kept apart from api.py)."""
from __future__ import annotations

from datetime import date
from typing import Literal

from fastapi import HTTPException
from pydantic import Field

from .api import ExecutionIn, ParamValue, Strict, WalkForwardIn, _load_bars, app
from .backtest import TEMPLATES, BacktestError, Bars, Execution
from .ml import FEATURE_DOCS, MODELS, run_ml
from .research import evaluate_trade_lists


class MLIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: str
    start: date | None = None
    end: date | None = None
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str | None = Field(None, max_length=80)
    mode: Literal["signal", "filter"]
    model: Literal["linear", "logistic", "boosted_trees"]
    model_params: dict[str, ParamValue] = Field(max_length=10)
    features: list[str] = Field(min_length=1, max_length=16)
    thresholds: list[float] = Field(min_length=1, max_length=20)
    direction: Literal["long", "short", "both"] | None = None
    exits: dict[str, ParamValue] | None = Field(None, max_length=10)
    template: Literal["opening_range_breakout", "gap", "ma_cross", "rsi_reversion"] | None = None
    template_params: dict[str, ParamValue] | None = Field(None, max_length=20)
    execution: ExecutionIn
    is_end: date
    folds: int = Field(ge=2, le=20)
    train_mode: Literal["rolling", "anchored"]
    oos_mode: Literal["frozen", "refit"]
    prior_trials: int = Field(ge=0, le=10**7)
    walk_forward: WalkForwardIn | None = None
    extra_costs: list[float] = Field(default_factory=list, max_length=10)
    monte_carlo_runs: int = Field(0, ge=0, le=5000)
    regime_lookback: int | None = Field(None, ge=5, le=250)
    pbo_blocks: int = Field(16, ge=4, le=20, multiple_of=2)
    seed: int = Field(0, ge=0, le=2**32 - 1)


@app.get("/ml/catalog")
def ml_catalog():
    return {"models": {k: {p: t.__name__ for p, t in v.items()} for k, v in MODELS.items()},
            "features": FEATURE_DOCS, "templates": list(TEMPLATES)}


@app.post("/research/ml")
def research_ml(body: MLIn):
    if body.mode == "signal" and (body.direction is None or body.exits is None):
        raise HTTPException(422, "signal mode needs direction and exits")
    if body.mode == "filter" and (body.template is None or body.template_params is None):
        raise HTTPException(422, "filter mode needs template and template_params")
    t = _load_bars(body)
    ex = Execution(**body.execution.model_dump())
    try:
        b = Bars.from_table(t)
        r = run_ml(mode=body.mode, model=body.model, model_params=body.model_params, features=body.features,
                   thresholds=body.thresholds, exits=body.exits or {}, direction=body.direction or "both", b=b, ex=ex,
                   is_end=body.is_end, folds=body.folds, train_mode=body.train_mode, oos_mode=body.oos_mode,
                   template=body.template, template_params=body.template_params)
        ev = evaluate_trade_lists(
            r["combos"], r["per_combo"], r["ambiguous"], b, ex, body.is_end,
            walk_forward=body.walk_forward.model_dump() if body.walk_forward else None,
            extra_costs=body.extra_costs, monte_carlo_runs=body.monte_carlo_runs,
            regime_lookback=body.regime_lookback, pbo_blocks=body.pbo_blocks, seed=body.seed,
            prior_trials=body.prior_trials)
    except (BacktestError, ValueError) as err:
        raise HTTPException(422, str(err))
    out = {"kind": "ml", "mode": body.mode, "model": body.model, "features": r["features"],
           "rules": {"folds": body.folds, "train_mode": body.train_mode, "oos_mode": body.oos_mode,
                     "purge": "a training sample is used only when its label was known before the test chunk's first bar",
                     "tree_leaf_l2": 1.0 if body.model == "boosted_trees" else None},
           "models": r["models"], **ev}
    if body.mode == "filter":
        unf = evaluate_trade_lists([{"unfiltered": body.template}], [r["unfiltered_trades"]], [0], b, ex, body.is_end)
        out["unfiltered"] = {k: unf["rows"][0][k] for k in ("in_sample", "out_of_sample")}
    return out
