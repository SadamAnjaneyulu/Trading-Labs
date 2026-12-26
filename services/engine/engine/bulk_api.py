"""Read a bulk run's result from the lake. Registered on the shared app by main.py."""
from __future__ import annotations

import json
from datetime import date, datetime
from typing import Literal

from fastapi import HTTPException, Query
from pydantic import Field

from .api import RuleIn, Strict, app
from . import stock_exam
from .backtest import BacktestError
from .bulk import RUN_ID
from .lake import Lake, LakeError

MAX_PAGE = 500


@app.get("/bulk/result/{run_id}")
def bulk_result(run_id: str, offset: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=MAX_PAGE),
                only: str = Query("all", pattern="^(all|survivors)$")):
    """The combined result of a finished bulk run: the head, the validation of survivors, and one page of
    discovery rows. 404 while the run has not finished."""
    if not RUN_ID.match(run_id):
        raise HTTPException(422, "bad run id")
    store = Lake.from_env().store
    raw = store.get(f"bulk/{run_id}/result.json")
    if raw is None:
        plan = store.get(f"bulk/{run_id}/plan.json")
        done = sum(1 for k, _ in store.list(f"bulk/{run_id}/") if k.rsplit("/", 1)[-1].startswith("shard-"))
        raise HTTPException(404, json.dumps({"finished": False, "plan": json.loads(plan) if plan else None, "shards_done": done}))
    r = json.loads(raw)
    rows = r.pop("rows")
    if only == "survivors":
        rows = [x for x in rows if x["survived"]]
    return r | {"rows_total": len(rows), "offset": offset, "rows": rows[offset:offset + limit]}


@app.get("/idea_runs/result/{run_id}")
def idea_run_result(run_id: str):
    """The result of an idea run (engine/idea_runs.py) on GitHub Actions. 404 while it has not finished."""
    if not RUN_ID.match(run_id):
        raise HTTPException(422, "bad run id")
    raw = Lake.from_env().store.get(f"idea_runs/{run_id}/result.json")
    if raw is None:
        raise HTTPException(404, json.dumps({"finished": False}))
    return json.loads(raw)


@app.get("/research/stock-pool")
def stock_pool():
    """The stocks a stock exam may draw from and the days they share. No price is read."""
    try:
        return stock_exam.pool(Lake.from_env())
    except (stock_exam.StockExamError, LakeError) as e:
        raise HTTPException(422, str(e))


class StockExamIn(Strict):
    template: str
    params: dict
    timeframe: Literal["1m"] = "1m"
    resample_minutes: int | None = Field(None, ge=1, le=1440)
    hours: str = Field(max_length=80)
    start: datetime
    first: date
    last: date
    stocks: list[str] = Field(min_length=1, max_length=200)
    fee_pct: float
    slippage_pct: float
    intrabar: Literal["stop_first", "target_first", "skip"]
    rule: list[RuleIn] = Field(min_length=1, max_length=10)
    rule_mode: Literal["all", "any"] = "all"


@app.post("/research/stock-exam/{run_id}")
def store_stock_exam(run_id: str, body: StockExamIn):
    """Stores the rule and the drawn stocks for the bulk workflow, which is told the run id only: its inputs and logs
    are public. An exam that is stored stays as it is."""
    if not RUN_ID.match(run_id):
        raise HTTPException(422, "bad run id")
    spec = body.model_dump(mode="json")
    try:
        stock_exam.load_spec(spec)
    except (stock_exam.StockExamError, BacktestError) as e:
        raise HTTPException(422, str(e))
    store = Lake.from_env().store
    if store.get(stock_exam.spec_key(run_id)) is not None:
        raise HTTPException(409, "This exam is already stored.")
    store.put(stock_exam.spec_key(run_id), json.dumps(spec).encode())
    return {"stored": True}
