"""POST /agent/ask: the research chat agent (engine/qa_agent.py)."""
from __future__ import annotations

from typing import Literal

from fastapi.concurrency import run_in_threadpool
from pydantic import Field

from . import qa_agent
from .api import Strict, app

KEY_NAMES = Literal["GEMINI_API_KEY", "GROQ_API_KEY", "SAMBANOVA_API_KEY", "OPENROUTER_API_KEY",
                  "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]


class AgentMessage(Strict):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=60_000)


class Held(Strict):
    market: str = Field(max_length=20)
    symbol: str = Field(max_length=40)          # "*" is every share of the market
    start: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    dated: bool = False                          # the symbol is the start of each expiry's name
    but_not: list[str] = Field(default_factory=list, max_length=200)


class AgentIn(Strict):
    messages: list[AgentMessage] = Field(min_length=1, max_length=60)
    # The web app's free model keys, sent with each question so the engine stores none. Never logged or returned.
    keys: dict[KEY_NAMES, str] = Field(default_factory=dict)
    rules: list[str] = Field(default_factory=list, max_length=30)
    # The user's held back days; the agent's loaders leave them out.
    held: list[Held] = Field(default_factory=list, max_length=500)


@app.post("/agent/ask")
async def agent_ask(body: AgentIn):
    msgs = [m.model_dump() for m in body.messages]
    keys = {k: v.strip() for k, v in body.keys.items() if v and v.strip()}
    held = [h.model_dump() for h in body.held]
    return await run_in_threadpool(qa_agent.ask, msgs, keys, [r[:500] for r in body.rules], None, held)
