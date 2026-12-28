"""The research chat agent: its code check, its child process and its tools, with a scripted model (no network)."""
import time
import json
from datetime import date, datetime, timezone

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from engine import pysandbox, qa_agent
from engine.lake import Lake, read_bars_csv

CSV = b"""datetime,open,high,low,close,volume
2025-01-02 09:00:00,100,100,100,100,0
2025-01-02 09:15:00,101,103,100,102,10
2025-01-02 15:29:00,102,104,101,103,10
2025-01-02 15:45:00,103,103,103,103,0
2025-01-03 09:15:00,103,106,102,105,10
2025-01-03 15:29:00,105,107,104,106,10
"""


@pytest.fixture
def ws(tmp_path, monkeypatch):
    root = tmp_path / "lake"
    monkeypatch.setenv("LAKE_ROOT", str(root))
    lake = Lake(str(root))
    lake.write_bars(read_bars_csv(CSV, "Asia/Kolkata"), "nse", "NIFTY", "1m")
    folder = tmp_path / "ws"
    folder.mkdir()
    return qa_agent.Workspace(folder, lake=lake)


@pytest.mark.parametrize("code", [
    "import os", "import subprocess", "from pathlib import Path", "open('/etc/passwd')", "x = data('a').__class__",
    "eval('1')", "getattr(data, 'x')", "import pandas as pd\npd.read_csv('x')", "data('a').to_csv('x')",
    "import numpy as np\nnp.load('x')", "data('a').query('close > 1')", "_x = 1", "from . import x",
])
def test_check_refuses_file_process_and_internals(code):
    assert pysandbox.check(code)


def test_check_allows_ordinary_analysis():
    assert pysandbox.check("import numpy as np\nimport pandas as pd\nfrom zoneinfo import ZoneInfo\n"
                           "d = data('a')\nprint(np.log(d.close).diff().std(), type(d), len(d))") == []


def test_run_sees_only_loaded_data_and_no_environment(tmp_path, monkeypatch):
    monkeypatch.setenv("SECRET_FOR_TEST", "hidden")
    pd.DataFrame({"close": [1.0, 2.0, 4.0]}).to_parquet(tmp_path / "a.parquet")
    out = pysandbox.run("print(data('a').close.sum(), names())", tmp_path, ["a"])
    assert out == {"ok": True, "output": "7.0 ['a']\n"}
    # The child's environment is empty: even a module that is allowed cannot find the engine's settings.
    leak = pysandbox.run("import json\nprint('ok')", tmp_path, ["a"])
    assert leak["ok"] and "hidden" not in leak["output"]


def test_run_reports_errors_and_stops_runaway_code(tmp_path):
    assert pysandbox.run("x = 1 / 0", tmp_path, [])["output"].strip().startswith("ZeroDivisionError")
    slow = pysandbox.run("while True:\n    pass", tmp_path, [], timeout=2)
    assert not slow["ok"] and "longer than" in slow["output"]
    assert "print the result" in pysandbox.run("x = 1", tmp_path, [])["output"]


def test_daily_bars_keep_exchange_hours_only(ws):
    msg = qa_agent.tool_load_bars(ws, "nifty", "nse", "NIFTY", daily=True)
    assert "Loaded 2 rows" in msg
    d = pd.read_parquet(ws.folder / "nifty.parquet")
    # The 09:00 pre open bar and the 15:45 flat bar are not part of the day.
    assert d.open.tolist() == [101, 103] and d.close.tolist() == [103, 106]


def test_tools_refuse_bad_names_and_paths(ws):
    assert "name must be" in qa_agent.tool_load_bars(ws, "Bad Name", "nse", "NIFTY")
    assert "key must start" in qa_agent.tool_load_file(ws, "x", "raw/secret.parquet")
    assert "key must start" in qa_agent.tool_load_file(ws, "x", "options/../raw/x")
    assert "No nse NOPE" in qa_agent.tool_load_bars(ws, "x", "nse", "NOPE")
    assert "NIFTY 1m" in qa_agent.tool_list_data(ws, "nifty")


def test_agent_loads_runs_and_answers_with_a_scripted_model(ws, monkeypatch):
    from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart
    from pydantic_ai.models.function import FunctionModel

    def script(messages, info):
        calls = sum(1 for m in messages for p in getattr(m, "parts", []) if p.part_kind == "tool-return")
        if calls == 0:
            return ModelResponse(parts=[ToolCallPart("load_bars", {"name": "n", "market": "nse", "symbol": "NIFTY", "daily": True})])
        if calls == 1:
            return ModelResponse(parts=[ToolCallPart("run_python", {"code": "import numpy as np\nd = data('n')\nprint(round(float(np.log(d.close).diff().iloc[-1]), 6))"})])
        out = [p.content for m in messages for p in getattr(m, "parts", []) if p.part_kind == "tool-return"][-1]
        return ModelResponse(parts=[TextPart(f"The last daily log return is {out.strip()}.\n\nData: nse NIFTY daily, 2025-01-02 to 2025-01-03.")])

    monkeypatch.setattr(qa_agent.Workspace, "get_lake", lambda self: ws.lake)
    res = qa_agent.ask([{"role": "user", "content": "Last daily log return of Nifty?"}], {}, model=FunctionModel(script))
    assert res["ok"], res
    want = str(round(float(np.log(106 / 103)), 6))
    assert want in res["text"]
    assert [s["tool"] for s in res["steps"]] == ["load_bars", "run_python"]
    assert res["steps"][1]["result"]["output"].strip() == want


def test_no_key_is_a_plain_error():
    res = qa_agent.ask([{"role": "user", "content": "hi"}], {})
    assert not res["ok"] and "No model key" in res["error"]


def test_endpoint_needs_a_question(monkeypatch):
    from engine.api import app
    c = TestClient(app)
    r = c.post("/agent/ask", json={"messages": [{"role": "user", "content": "hi"}], "keys": {}})
    assert r.status_code == 200 and r.json()["ok"] is False
    assert c.post("/agent/ask", json={"messages": [], "keys": {}}).status_code == 422
    assert c.post("/agent/ask", json={"messages": [{"role": "user", "content": "x"}], "keys": {"EVIL": "x"}}).status_code == 422


def test_a_failing_tool_goes_back_to_the_model_as_text(ws, monkeypatch):
    def boom(*a, **k):
        raise ValueError("broken store")
    monkeypatch.setattr(ws.lake, "coverage", boom)
    out = qa_agent._safe("list_data", qa_agent.tool_list_data, ws, "nifty")
    assert out.startswith("Error: ValueError: broken store") and ws.steps[-1]["ok"] is False


def test_load_file_names_the_columns_it_has(ws):
    df = pd.DataFrame({"session_date": ["2025-01-01"], "client_type": ["FII"], "report": ["oi"]})
    buf = __import__("io").BytesIO()
    df.to_parquet(buf)
    ws.lake.store.put("nse/participant/data.parquet", buf.getvalue())
    msg = qa_agent.tool_load_file(ws, "p", "nse/participant/data.parquet", columns=["date"])
    assert "No column date" in msg and "client_type" in msg
    assert "Loaded 1 rows" in qa_agent.tool_load_file(ws, "p", "nse/participant/data.parquet", {"client_type": "FII"})


def test_numbers_must_come_from_code_that_ran():
    u = qa_agent.unbacked_numbers
    printed = ["0.000197\n0.0029297", "152 0.539474 0.378852", "-16.568%"]
    assert u("Average change 0.02%, standard deviation 0.29%", printed) == []
    assert u("Average change 0.000197%", printed) == ["0.000197%"]          # a fraction passed off as a percent
    assert u("152 trades, 53.95% won, 37.89% return, drawdown -16.57% on 2026-01-02 at 12:30 pm", printed) == []
    assert u("The average change was 0.31%", printed) == ["0.31%"]
    assert u("Over the last 5 sessions, in 2025", []) == []                   # small counts and years are left alone


def test_an_answer_with_numbers_no_code_printed_is_sent_back(ws, monkeypatch):
    from pydantic_ai.messages import ModelResponse, TextPart
    from pydantic_ai.models.function import FunctionModel

    seen = []

    def script(messages, info):
        retries = [p for m in messages for p in getattr(m, "parts", []) if p.part_kind == "retry-prompt"]
        seen.append(len(retries))
        return ModelResponse(parts=[TextPart("The average change is 0.31%.")])

    monkeypatch.setattr(qa_agent.Workspace, "get_lake", lambda self: ws.lake)
    res = qa_agent.ask([{"role": "user", "content": "Average Nifty change?"}], {}, model=FunctionModel(script))
    assert not res["ok"] and "did not come from code" in res["error"]
    assert len(seen) >= 2                                                        # it was told and asked again


def test_code_before_any_load_is_told_to_load_first(ws):
    msg = qa_agent.tool_run_python(ws, "print(data('nifty').close.mean())")
    assert "call load_bars" in msg and ws.steps[-1]["ok"] is False


def test_printed_results_are_handed_over_when_the_model_gives_out(ws, monkeypatch):
    from pydantic_ai.messages import ModelResponse, ToolCallPart
    from pydantic_ai.models.function import FunctionModel

    calls = []

    def script(messages, info):
        calls.append(1)
        if len(calls) == 1:
            return ModelResponse(parts=[ToolCallPart("run_python", {"code": "print('mean 0.0123%')"})])
        raise RuntimeError("model gave out")

    monkeypatch.setattr(qa_agent.Workspace, "get_lake", lambda self: ws.lake)
    res = qa_agent.ask([{"role": "user", "content": "x"}], {}, model=FunctionModel(script))
    assert res["ok"] and "mean 0.0123%" in res["text"] and "stopped before" in res["text"]


def test_a_model_at_its_limit_rests_and_the_next_carries_on(ws, monkeypatch):
    """Two pooled models: the first answers 429 with a daily limit, the second answers. The chat goes on with
    the second, and the next question skips the first without asking it."""
    from pydantic_ai.exceptions import ModelHTTPError
    from pydantic_ai.messages import ModelResponse, TextPart
    from pydantic_ai.models.fallback import FallbackModel
    from pydantic_ai.models.function import FunctionModel

    calls = {"a": 0, "b": 0}

    def a(messages, info):
        calls["a"] += 1
        raise ModelHTTPError(429, "model-a", body={"error": {"message": "quota GenerateRequestsPerDay exceeded"}})

    def b(messages, info):
        calls["b"] += 1
        seen = [p.content for m in messages for p in getattr(m, "parts", []) if p.part_kind == "user-prompt"]
        return ModelResponse(parts=[TextPart(f"b saw {len(seen)} user messages")])

    monkeypatch.setattr(qa_agent, "RESTING", {})
    qa_agent.POOL_ORDER[:] = ["a", "b"]
    pool = FallbackModel(qa_agent._pooled(FunctionModel(a), "a"), qa_agent._pooled(FunctionModel(b), "b"))
    monkeypatch.setattr(qa_agent.Workspace, "get_lake", lambda self: ws.lake)
    chat = [{"role": "user", "content": "first"}, {"role": "assistant", "content": "ok"}, {"role": "user", "content": "second"}]
    r1 = qa_agent.ask(chat, {}, model=pool)
    assert r1["ok"] and r1["text"] == "b saw 2 user messages" and calls == {"a": 1, "b": 1}
    assert qa_agent.RESTING["a"] - time.time() > 60                              # rests until the daily reset
    r2 = qa_agent.ask(chat, {}, model=pool)
    assert r2["ok"] and calls == {"a": 1, "b": 2}                                # a was skipped, not asked


def test_rest_times_follow_the_provider():
    from pydantic_ai.exceptions import ModelHTTPError
    now = 1_766_000_000.0
    day = qa_agent.rest_for(ModelHTTPError(429, "g", body="quotaId: GenerateRequestsPerDayPerProjectPerModel"), now)
    assert 0 < day <= 86400
    assert qa_agent.rest_for(ModelHTTPError(429, "q", body="Please try again in 7.5s"), now) == 7.5
    assert qa_agent.rest_for(ModelHTTPError(503, "g", body="high demand"), now) == 20.0
    assert qa_agent.rest_for(ValueError("bad"), now) == 0.0


def test_option_prices_at_set_times_use_the_nearest_expiry_and_the_strike_at_entry(tmp_path, monkeypatch):
    import io as _io
    import pyarrow as pa
    import pyarrow.parquet as pq
    root = tmp_path / "lake2"
    lake = Lake(str(root))
    csv = b"""datetime,open,high,low,close,volume
2025-01-02 12:30:00,23020,23030,23010,23025,0
2025-01-02 13:30:00,23060,23070,23050,23065,0
2025-01-09 12:30:00,23180,23190,23170,23185,0
2025-01-09 13:30:00,23150,23160,23140,23155,0
"""
    lake.write_bars(read_bars_csv(csv, "Asia/Kolkata"), "nse", "NIFTY", "1m")

    def expiry_file(day, rows):
        t = pa.table({"ts": pa.array([pd.Timestamp(f"{day} {hm}", tz="Asia/Kolkata").tz_convert("UTC") for hm, *_ in rows],
                                     pa.timestamp("us", tz="UTC")),
                      "strike": [r[1] for r in rows], "right": [r[2] for r in rows], "open": [r[3] for r in rows],
                      "close": [r[3] + 1 for r in rows], "volume": [10.0] * len(rows)})
        b = _io.BytesIO(); pq.write_table(t, b); return b.getvalue()

    # Expiry Jan 2 (that day's own) and Jan 9; a later expiry must not be used for Jan 9.
    lake.store.put("options/market=nse/underlying=NIFTY/expiry=2025-01-02/data.parquet", expiry_file("2025-01-02", [
        ("12:30", 23000.0, "P", 40.0), ("12:30", 23050.0, "P", 70.0), ("13:30", 23000.0, "P", 12.0), ("13:30", 23050.0, "P", 30.0)]))
    lake.store.put("options/market=nse/underlying=NIFTY/expiry=2025-01-09/data.parquet", expiry_file("2025-01-09", [
        ("12:30", 23200.0, "P", 55.0), ("12:30", 23150.0, "P", 30.0), ("13:30", 23200.0, "P", 60.0)]))
    lake.store.put("options/market=nse/underlying=NIFTY/expiry=2025-01-16/data.parquet", expiry_file("2025-01-09", [
        ("12:30", 23200.0, "P", 999.0)]))
    folder = tmp_path / "w2"; folder.mkdir()
    w = qa_agent.Workspace(folder, lake=lake)
    out = qa_agent.tool_load_option_prices(w, "puts", "NIFTY", "2025-01-01", "2025-01-10", ["12:30", "13:30"])
    assert "2 days with option bars" in out and w.steps[-1]["ok"]
    df = pd.read_parquet(folder / "puts.parquet")
    jan2 = df[df["day"].astype(str) == "2025-01-02"]
    assert set(jan2["strike"]) == {23000.0} and list(jan2["open"]) == [40.0, 12.0]   # 23020 is closest to 23000
    jan9 = df[df["day"].astype(str) == "2025-01-09"]
    assert set(jan9["expiry"].astype(str)) == {"2025-01-09"} and set(jan9["strike"]) == {23200.0}
    assert list(jan9["open"]) == [55.0, 60.0]


def test_a_switch_turns_the_other_models_tool_steps_into_text_and_cuts_old_outputs():
    from pydantic_ai.messages import (ModelRequest, ModelResponse, TextPart, ToolCallPart, ToolReturnPart,
                                      UserPromptPart)
    msgs = [ModelRequest(parts=[UserPromptPart("q")])]
    for i in range(4):
        msgs.append(ModelResponse(parts=[ToolCallPart("run_python", {"code": f"print({i})"}, tool_call_id=f"c{i}")],
                                  model_name="openai/gpt-oss-120b"))
        msgs.append(ModelRequest(parts=[ToolReturnPart("run_python", "x" * 5000, tool_call_id=f"c{i}")]))
    out = qa_agent.prepare(msgs, "gemini-3.6-flash")
    kinds = [p.part_kind for m in out for p in m.parts]
    assert "tool-call" not in kinds and "tool-return" not in kinds
    results = [p.content for m in out for p in m.parts if p.part_kind == "user-prompt" and p.content.startswith("(Result")]
    assert len(results) == 4 and len(results[0]) < 1400 and len(results[-1]) > 4000   # old ones cut, last two kept
    same = qa_agent.prepare(msgs, "openai/gpt-oss-120b")                                 # its own steps stay as they are
    assert sum(p.part_kind == "tool-call" for m in same for p in m.parts) == 4


def test_a_short_rest_is_waited_out(monkeypatch):
    import asyncio as aio
    from pydantic_ai.messages import ModelRequest, ModelResponse, TextPart, UserPromptPart
    from pydantic_ai.models import ModelRequestParameters
    from pydantic_ai.models.function import FunctionModel
    slept = []

    async def fake_sleep(s):
        slept.append(s)
    monkeypatch.setattr(qa_agent, "RESTING", {"a": time.time() + 5})
    monkeypatch.setattr(qa_agent.asyncio, "sleep", fake_sleep)
    qa_agent.POOL_ORDER[:] = ["a", "b"]
    m = qa_agent._pooled(FunctionModel(lambda msgs, info: ModelResponse(parts=[TextPart("ok")])), "a")
    r = aio.run(m.request([ModelRequest(parts=[UserPromptPart("q")])], None, ModelRequestParameters()))
    assert r.parts[0].content == "ok" and slept and 0 < slept[0] <= 5


HELD = [{"market": "nse", "symbol": "NIFTY", "start": "2025-01-03"},
        {"market": "nse", "symbol": "*", "start": "2025-01-02", "but_not": ["NIFTY"]},
        {"market": "nse", "symbol": "NIFTY_FUT_", "start": "2025-01-03", "dated": True}]


def test_held_back_bars_are_never_loaded(ws):
    ws.held = HELD
    out = qa_agent.tool_load_bars(ws, "n", "nse", "NIFTY")
    assert "held back" in out and "2025-01-03" in out
    df = pd.read_parquet(ws.folder / "n.parquet")
    assert len(df) == 4 and str(df.session_date.max()) == "2025-01-02"
    assert ws.steps[-1]["result"]["held_back_from"] == "2025-01-03"
    assert "Every NIFTY bar asked for is held back" in qa_agent.tool_load_bars(ws, "m", "nse", "NIFTY", start="2025-01-03")


def test_held_from_matches_shares_and_every_expiry(tmp_path):
    w = qa_agent.Workspace(tmp_path, held=HELD)
    assert qa_agent.held_from(w, "nse", "RELIANCE").isoformat() == "2025-01-02"
    assert qa_agent.held_from(w, "nse", "NIFTY").isoformat() == "2025-01-03"
    assert qa_agent.held_from(w, "nse", "NIFTY_FUT_2026-12-31").isoformat() == "2025-01-03"
    assert qa_agent.held_from(w, "cme", "NQ") is None


def test_held_back_rows_of_stored_files_are_left_out(tmp_path):
    import pyarrow as pa
    days = [date(2025, 1, 2), date(2025, 1, 3)]
    w = qa_agent.Workspace(tmp_path, held=HELD)
    many = pa.table({"session_date": pa.array(days * 2), "symbol": ["NIFTY", "NIFTY", "RELIANCE", "RELIANCE"]})
    out, cut = qa_agent._open_rows(w, many, "nse")
    assert out.to_pylist() == [{"session_date": days[0], "symbol": "NIFTY"}] and cut.isoformat() == "2025-01-02"
    stamps = pa.array([datetime(2025, 1, 2, 4, tzinfo=timezone.utc), datetime(2025, 1, 3, 4, tzinfo=timezone.utc)],
                      pa.timestamp("us", tz="UTC"))
    out, cut = qa_agent._open_rows(w, pa.table({"ts": stamps}), "nse", "NIFTY")
    assert out.num_rows == 1 and cut.isoformat() == "2025-01-03"
    assert qa_agent._open_rows(w, pa.table({"x": [1]}), "nse", "NIFTY")[0].num_rows == 0


def test_a_file_key_cannot_be_respelled_to_skip_the_held_days(ws):
    ws.held = HELD
    assert "key must start with" in qa_agent.tool_load_file(ws, "o", "options//market=nse/underlying=NIFTY/expiry=2025-01-09/data.parquet")
