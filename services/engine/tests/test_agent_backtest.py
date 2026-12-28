"""The agent's fixed backtests and metrics, against numbers worked out by hand."""
import io
import math

import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine import agent_backtest as bt, qa_agent
from engine.lake import Lake, read_bars_csv
from engine.trade_metrics import metrics


def test_metrics_match_hand_worked_numbers():
    t = pd.DataFrame({"day": ["2025-01-01", "2025-01-02", "2025-01-03"], "pnl_points": [10, -5, 20], "base": [1000] * 3})
    m = metrics(t, ["2025-01-01", "2025-01-02", "2025-01-03", "2025-01-06"])
    # Daily returns 1%, -0.5%, 2%, 0: mean 0.625, sample sd sqrt(3.6875 / 3).
    assert m["total_trades"] == 3 and m["win_rate"] == pytest.approx(200 / 3)
    assert m["profit_factor"] == pytest.approx(6.0) and m["return_pct"] == pytest.approx(2.5)
    assert m["sharpe"] == pytest.approx(0.625 / math.sqrt(3.6875 / 3) * math.sqrt(252))
    assert m["max_drawdown_pct"] == pytest.approx(0.5) and m["max_drawdown_points"] == 5.0
    assert m["trades_per_day"] == 0.75 and m["total_points"] == 25.0


def test_drawdown_counts_from_the_start_and_profit_factor_needs_a_loss():
    t = pd.DataFrame({"day": ["2025-01-01", "2025-01-02"], "pnl_points": [-10, -20], "base": [1000, 1000]})
    assert metrics(t, ["2025-01-01", "2025-01-02"])["max_drawdown_pct"] == pytest.approx(3.0)
    w = pd.DataFrame({"day": ["2025-01-01"], "pnl_points": [5], "base": [1000]})
    assert metrics(w, ["2025-01-01"])["profit_factor"] is None


CSV = b"""datetime,open,high,low,close,volume
2025-01-06 12:30:00,100,101,100,101,0
2025-01-06 13:29:00,102,103,102,103,0
2025-01-06 15:29:00,104,105,104,105,0
2025-01-07 12:30:00,200,201,200,201,0
2025-01-07 13:29:00,198,198,197,197,0
2025-01-07 15:29:00,190,191,190,191,0
"""


@pytest.fixture
def lake(tmp_path):
    lk = Lake(str(tmp_path / "lake"))
    lk.write_bars(read_bars_csv(CSV, "Asia/Kolkata"), "nse", "NIFTY", "1m")
    return lk


def test_index_trades_buy_at_the_open_and_sell_at_the_close_a_minute_before(lake):
    tr, sessions, missing = bt.index_trades(lake, "nse", "NIFTY", "2025-01-01", "2025-01-10",
                                            [(bt.ist_minute("12:30"), bt.ist_minute("13:30"))], "buy")
    assert list(tr["pnl_points"]) == [3.0, -3.0] and missing == 0 and len(sessions) == 2   # 103-100, 197-200
    # A 15:30 exit is the close of the 15:29 bar; Tuesday only.
    tr, _, _ = bt.index_trades(lake, "nse", "NIFTY", "2025-01-01", "2025-01-10",
                               [(bt.ist_minute("12:30"), bt.ist_minute("15:30"))], "sell", weekdays=["Tuesday"])
    assert list(tr["pnl_points"]) == [9.0]                                                 # 200 - 191


def _expiry(rows):
    t = pa.table({"ts": pa.array([pd.Timestamp(f"{d} {hm}", tz="Asia/Kolkata").tz_convert("UTC") for d, hm, *_ in rows],
                                 pa.timestamp("us", tz="UTC")),
                  "strike": [r[2] for r in rows], "right": [r[3] for r in rows],
                  "open": [r[4] for r in rows], "close": [r[5] for r in rows]})
    b = io.BytesIO()
    pq.write_table(t, b)
    return b.getvalue()


def test_option_trades_pick_the_strike_at_entry_and_the_nearest_expiry(lake):
    # Jan 6: index 100 at 12:30, so strike 100; Jan 7: index 200, strike 200. Expiry Jan 7 covers both days;
    # a later expiry with other prices must be ignored.
    lake.store.put("options/market=nse/underlying=NIFTY/expiry=2025-01-07/data.parquet", _expiry([
        ("2025-01-06", "12:30", 100.0, "P", 10.0, 11.0), ("2025-01-06", "13:29", 100.0, "P", 7.0, 6.0),
        ("2025-01-06", "12:30", 150.0, "P", 30.0, 30.0), ("2025-01-06", "13:29", 150.0, "P", 30.0, 30.0),
        ("2025-01-07", "12:30", 200.0, "P", 20.0, 21.0), ("2025-01-07", "13:29", 200.0, "P", 24.0, 25.0),
        ("2025-01-07", "12:30", 200.0, "C", 5.0, 5.0), ("2025-01-07", "13:29", 200.0, "C", 4.0, 3.0)]))
    lake.store.put("options/market=nse/underlying=NIFTY/expiry=2025-01-14/data.parquet", _expiry([
        ("2025-01-06", "12:30", 100.0, "P", 99.0, 99.0)]))
    w = [(bt.ist_minute("12:30"), bt.ist_minute("13:30"))]
    tr, sessions, missing = bt.option_trades(lake, "nse", "NIFTY", "2025-01-01", "2025-01-10", w, ["P", "C"], "sell")
    p = tr[tr["right"] == "P"]
    assert list(p["strike"]) == [100.0, 200.0] and list(p["pnl_points"]) == [4.0, -5.0]   # 10-6, 20-25
    assert list(tr[tr["right"] == "C"]["pnl_points"]) == [2.0] and missing == 1            # no call on Jan 6
    tab = bt.table(tr, sessions, ["right"])
    put = tab[tab["right"] == "P"].iloc[0]
    # +4 on 100 is +4%, -5 on 200 is -2.5%: profit factor 4 / 2.5 on returns, though -1 point in all.
    assert put["total_trades"] == 2 and put["profit_factor"] == pytest.approx(1.6) and put["win_rate"] == 50.0
    assert put["total_points"] == -1.0 and put["return_pct"] == pytest.approx(1.5)


def test_the_tool_answers_with_a_table_and_saves_the_trades(lake, tmp_path):
    folder = tmp_path / "ws"
    folder.mkdir()
    ws = qa_agent.Workspace(folder, lake=lake)
    out = qa_agent.tool_backtest_windows(ws, "grid", "NIFTY", "index", "buy", "12:30", "13:30", 60,
                                         "2025-01-01", "2025-01-10")
    assert "| 12:30-13:30 | 2 | 50.00% | 2.00 |" in out and ws.steps[-1]["ok"]      # +3% and -1.5%
    assert (folder / "grid.parquet").exists() and (folder / "grid_sessions.parquet").exists()
    assert qa_agent.unbacked_numbers("Win rate 50.00%, profit factor 2.00", ws.printed) == []


def test_an_answer_that_drops_the_tested_table_gets_it_back(lake, tmp_path, monkeypatch):
    from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart
    from pydantic_ai.models.function import FunctionModel
    calls = []

    def script(messages, info):
        calls.append(1)
        if len(calls) == 1:
            return ModelResponse(parts=[ToolCallPart("backtest_intraday", {
                "name": "t", "underlying": "NIFTY", "instrument": "index", "side": "buy", "entry": "12:30",
                "exit": "13:30", "start": "2025-01-01", "end": "2025-01-10"})])
        return ModelResponse(parts=[TextPart("Data: t, 2025-01-01 to 2025-01-10")])

    monkeypatch.setattr(qa_agent.Workspace, "get_lake", lambda self: lake)
    r = qa_agent.ask([{"role": "user", "content": "buy 12:30 sell 13:30"}], {}, model=FunctionModel(script))
    assert r["ok"] and "| Trades | Win rate |" in r["text"] and "| 2 | 50.00% |" in r["text"]
