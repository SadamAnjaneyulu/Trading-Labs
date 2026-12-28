"""The chat agent's ES and NQ backtests (the Time windows code) and its record of what it read."""
import pandas as pd
import pytest

from engine import pysandbox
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


def test_daily_es_bars_keep_the_new_york_regular_hours(ws):
    night = "datetime,open,high,low,close,volume\n" + "".join(
        f"2022-01-04 {t},9000,9000,9000,9000,0\n" for t in ("00:00", "09:29", "16:00", "23:59"))
    ws.lake.write_bars(read_bars_csv(night.encode(), "America/New_York"), "cme", "ES_RAW", "1m")
    qa.tool_load_bars(ws, "d", "cme", "ES_RAW", daily=True)
    day = pd.read_parquet(ws.folder / "d.parquet").set_index("date").loc["2022-01-04"]
    assert day.open == 4000 + 570 % 7 and day.close == 4000 + 959 % 7 + 2


def test_oldest_years_start_at_the_first_stored_day(ws):
    ws.lake.write_bars(read_bars_csv(b"datetime,open,high,low,close,volume\n2021-10-01 09:30,1,1,1,1,0\n",
                                     "America/New_York"), "cme", "ES_RAW", "1m")
    ws.asked = "Backtest from the oldest 3 year data"
    assert "stored from 2021-10-01" in windows(ws, start="2022-01-03") and not ws.ran and not ws.read
    assert "What I ran" in windows(ws, start="2021-10-01")
    ws.asked, ws.ran = "the oldest 3 years against the latest year", {}
    assert "What I ran" in windows(ws, start="2022-01-03")


def test_the_same_backtest_is_run_and_counted_once(ws):
    windows(ws, by_weekday=True)
    again = windows(ws, name="other", weekdays=["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"])
    assert "already ran this as 't'" in again
    assert len(ws.steps) == 1 and ws.read == {("cme", "ES"): ["2022-01-03", "2022-01-07", 468]}
    assert "What I ran" in windows(ws, side="sell")


def test_a_day_by_day_question_gets_the_weekday_rows(ws):
    ws.asked = "the metrics for each and every 5 minutes for day by day in a week"
    windows(ws)
    assert ws.steps[-1]["result"]["rows"] == 468 and ws.steps[-1]["args"]["by_weekday"]


def test_own_code_can_work_on_years_of_minute_bars(tmp_path):
    n = 1_100_000
    ts = pd.date_range("2021-12-27", periods=n, freq="1min", tz="UTC")
    pd.DataFrame({"ts": ts, "session_date": ts.date, "open": 1.0, "close": 1.0}).to_parquet(tmp_path / "es.parquet")
    code = ('d = data("es")\nt = d.ts.dt.tz_convert("America/New_York")\n'
            'print(len(d.assign(time=t.dt.time, day=t.dt.date).groupby("day").close.last()))')
    res = pysandbox.run(code, tmp_path, ["es"])
    assert res["ok"], res["output"]
