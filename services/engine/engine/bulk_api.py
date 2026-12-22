"""Read a bulk run's result from the lake. Registered on the shared app by main.py."""
from __future__ import annotations

import json

from fastapi import HTTPException, Query

from .api import app
from .bulk import RUN_ID
from .lake import Lake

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
