"""POST /study/windows: the Time windows page (engine/window_study.py)."""
from __future__ import annotations

from datetime import date
from typing import Literal

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import Field

from . import window_study
from .agent_api import Held
from .api import Strict, app
from .lake import Lake, LakeError


class WindowsIn(Strict):
    symbol: Literal["ES", "NQ", "NIFTY", "BANKNIFTY", "SENSEX"]
    instrument: Literal["future", "index", "call", "put", "call_put"]
    side: Literal["buy", "sell"]
    step: int = Field(ge=1, le=390)
    first: str = Field(pattern=r"^\d{2}:\d{2}$")
    last: str = Field(pattern=r"^\d{2}:\d{2}$")
    start: date
    end: date
    # The user's held back days; they are never read.
    held: list[Held] = Field(default_factory=list, max_length=500)


@app.post("/study/windows")
async def study_windows(body: WindowsIn):
    args = body.model_dump()
    try:
        return await run_in_threadpool(lambda: window_study.run(Lake.from_env(), **args))
    except (window_study.StudyError, LakeError) as e:
        raise HTTPException(422, str(e))
