"""The chat agent's ES and NQ backtests (the Time windows code) and its record of what it read."""
import pandas as pd
import pytest

from engine import qa_agent as qa
from engine.lake import Lake, read_bars_csv


@pytest.fixture
def ws(tmp_path):
    lake = Lake(str(tmp_path / "lake"))
    rows = ["datetime,open,high,low,close,volume"]
    for d in pd.bdate_range("2022-01-03", "2022-01-07"):
        for m in range(570, 960):
            o = 4000 + (m % 7)
            rows.append(f"{d.date()} {m // 60:02d}:{m % 60:02d},{o},{o + 9},{o - 9},{o + 2},0")
    lake.write_bars(read_bars_csv(("\n".join(rows) + "\n").encode(), "America/New_York"), "cme", "ES_RAW", "1m")
    folder = tmp_path / "run"
    folder.mkdir()
    return qa.Workspace(folder, lake=lake)


def windows(ws, **kw):
    args = dict(name="t", underlying="ES", instrument="future", side="buy", first="09:30", last="16:00",
                step_minutes=5, start="2021-12-28", end="2022-01-07") | kw
    return qa.tool_backtest_windows(ws, **args)


def test_es_windows_run_on_the_new_york_clock_with_desk_costs(ws):
    out = windows(ws)
    assert "buy ES futures, every 5 minute window from 09:30 to 16:00 New York time" in out
    assert "$5.14 a round trip" in out and "Return before costs" in out
    assert out.count("\n| 09:") + out.count("\n| 1") == 78
    assert ws.read == {("cme", "ES"): ["2022-01-03", "2022-01-07", 78]}


def test_weekday_rows_are_all_in_the_answer_and_short_for_the_model(ws):
    short = windows(ws, by_weekday=True)
    full = ws.steps[-1]["result"]["output"]
    assert ws.steps[-1]["result"]["rows"] == 468
    assert full.count("| All days |") == 78 and full.count("| Monday |") == 78
    assert "do not retype" in short and len(short) < len(full) / 4
    answer = qa.with_tested_tables("Here are your results.", ws.steps)
    assert answer.count("| Friday |") == 78


def test_es_held_back_days_and_wrong_asks(ws):
    ws.held = [{"market": "cme", "symbol": "ES", "start": "2022-01-05"}]
    assert "2022-01-03 to 2022-01-04, 2 trading sessions" in windows(ws).replace("2021-12-28", "2022-01-03")
    assert "held back" in windows(ws, start="2022-01-05")
    assert "options" in windows(ws, instrument="option")
    assert "09:30 to 16:00" in windows(ws, first="08:00", step_minutes=30)


def test_one_es_trade_a_day_and_loading_bars_are_recorded(ws):
    out = qa.tool_backtest_intraday(ws, "one", "ES", "future", "sell", "15:55", "16:00", "2022-01-03", "2022-01-07")
    assert "in at 15:55, out at 16:00 New York time" in out
    qa.tool_load_bars(ws, "b", "cme", "ES_RAW", "1m", "2022-01-04", "2022-01-06")
    assert ws.read[("cme", "ES")] == ["2022-01-03", "2022-01-07", 1]
    assert ws.read[("cme", "ES_RAW")][:2] == ["2022-01-04", "2022-01-05"]
