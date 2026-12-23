"""Hand checked cases for the template backtester's execution rules."""
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest
from fastapi.testclient import TestClient

from engine.backtest import BacktestError, Bars, Execution, expand_grid, run_backtest
from engine.lake import BARS_SCHEMA, Lake

EX = Execution(point_value=2, contracts=1, cost_per_contract=0, slippage_points=0, intrabar="stop_first", capital=10_000)
BASE = {"stop_type": "none", "stop_value": 0, "target_type": "none", "target_value": 0, "intraday": True}


def bars(sessions):
    """sessions: list of lists of (o, h, l, c); 1 minute bars from 14:30 UTC each day."""
    ts, sd, o, h, l, c = [], [], [], [], [], []
    for d, rows in enumerate(sessions):
        day = date(2025, 1, 6) + timedelta(days=d)
        for i, (a, b_, e, f) in enumerate(rows):
            ts.append(datetime(day.year, day.month, day.day, 14, 30, tzinfo=timezone.utc) + timedelta(minutes=i))
            sd.append(day)
            o.append(a); h.append(b_); l.append(e); c.append(f)
    t = pa.table({"ts": ts, "session_date": sd, "open": o, "high": h, "low": l, "close": c,
                  "volume": [1.0] * len(o), "open_interest": [None] * len(o)}, schema=BARS_SCHEMA)
    return Bars.from_table(t)


def orb(**kw):
    return {"range_bars": 2, "direction": "both", **BASE, **kw}


S1 = [(100, 101, 99, 100), (100, 102, 99, 101),       # range 99..102
      (101, 103, 100, 103),                           # close 103 > 102: breakout long
      (103, 106, 102.5, 105),                         # entry at open 103
      (105, 107, 104, 106)]                           # last bar: session end exit at 106


def test_orb_enters_next_open_and_exits_at_session_end():
    r = run_backtest("opening_range_breakout", orb(), bars([S1]), EX)
    t = r["trades"]
    assert len(t) == 1 and t[0]["side"] == "long" and t[0]["entry"] == 103 and t[0]["exit"] == 106
    assert t[0]["reason"] == "session_end" and t[0]["pnl"] == 6.0     # 3 points x $2


def test_range_stop_and_r_target():
    # stop at range low 99, risk 4, 0.5R target = 105, hit on bar 3 (high 106)
    r = run_backtest("opening_range_breakout", orb(stop_type="range", target_type="r", target_value=0.5), bars([S1]), EX)
    t = r["trades"][0]
    assert t["exit"] == 105 and t["reason"] == "target"


def test_both_hit_in_one_bar_follows_intrabar_rule():
    s = [(100, 101, 99, 100), (100, 102, 99, 101), (101, 103, 100, 103),
         (103, 106, 98, 104), (104, 104, 104, 104)]       # entry bar touches 98 (stop 99) and 106 (target 105)
    p = orb(stop_type="range", target_type="r", target_value=0.5)
    assert run_backtest("opening_range_breakout", p, bars([s]), EX)["trades"][0]["exit"] == 99
    opt = Execution(**{**EX.__dict__, "intrabar": "target_first"})
    assert run_backtest("opening_range_breakout", p, bars([s]), opt)["trades"][0]["exit"] == 105
    sk = Execution(**{**EX.__dict__, "intrabar": "skip"})
    r = run_backtest("opening_range_breakout", p, bars([s]), sk)
    assert r["trades"] == [] and r["rows"][0]["ambiguous_bars"] == 1


def test_target_only_fills_when_price_trades_past_it():
    # stop at range low 99, risk 4, 0.5R target = 105. A bar that only reaches 105 does not fill the limit order.
    head = [(100, 101, 99, 100), (100, 102, 99, 101), (101, 103, 100, 103)]
    p = orb(stop_type="range", target_type="r", target_value=0.5)
    touched = head + [(103, 105, 102.5, 104), (104, 104.5, 103, 104)]
    t = run_backtest("opening_range_breakout", p, bars([touched]), EX)["trades"][0]
    assert t["reason"] == "session_end" and t["exit"] == 104
    through = head + [(103, 105.05, 102.5, 104), (104, 104.5, 103, 104)]
    t = run_backtest("opening_range_breakout", p, bars([through]), EX)["trades"][0]
    assert t["reason"] == "target" and t["exit"] == 105
    short = [(100, 101, 99, 100), (100, 101, 98, 99), (99, 99, 97, 97),          # close 97 < 98: breakout short
             (97, 97.5, 95, 96), (96, 97, 95.5, 96)]                              # target 97 - 0.5 x 4 = 95, touched only
    t = run_backtest("opening_range_breakout", p, bars([short]), EX)["trades"][0]
    assert t["side"] == "short" and t["reason"] == "session_end"


def test_a_touch_that_rounding_leaves_a_hair_below_is_still_only_a_touch():
    # 100.1 + 0.2 is 100.3 on the screen and 100.29999999999998 in floating point.
    day = [(100, 100.05, 99.95, 100), (100, 100.05, 99.95, 100), (100, 100.1, 100, 100.1),
           (100.1, 100.3, 100.05, 100.2), (100.2, 100.25, 100.1, 100.2)]
    p = orb(target_type="points", target_value=0.2)
    assert run_backtest("opening_range_breakout", p, bars([day]), EX)["trades"][0]["reason"] == "session_end"


def test_gap_through_stop_fills_at_open_with_slippage_and_costs():
    s = [(100, 101, 99, 100), (100, 102, 99, 101), (101, 103, 100, 103),
         (103, 104, 102, 103), (97, 98, 96, 97)]          # opens at 97, below stop 99
    ex = Execution(**{**EX.__dict__, "slippage_points": 0.25, "cost_per_contract": 1.5})
    t = run_backtest("opening_range_breakout", orb(stop_type="range"), bars([s]), ex)["trades"][0]
    assert t["entry"] == 103.25 and t["exit"] == 96.75 and t["reason"] == "stop"
    assert t["pnl"] == pytest.approx((96.75 - 103.25) * 2 - 1.5)


def test_gap_fade_enters_session_open():
    day1 = [(100, 100, 100, 100)] * 3
    day2 = [(102, 102.5, 101, 101.5), (101.5, 101.6, 100.8, 101)]   # +2% gap, fade = short at 102
    p = {"gap_pct": 1.0, "mode": "fade", "direction": "both", **BASE}
    t = run_backtest("gap", p, bars([day1, day2]), EX)["trades"]
    assert len(t) == 1 and t[0]["side"] == "short" and t[0]["entry"] == 102 and t[0]["exit"] == 101


def test_ma_cross_reverses_at_next_open():
    closes = [10, 10, 10, 11, 12, 13, 12, 11, 10, 9, 9]
    s = [(c, c + 0.1, c - 0.1, c) for c in closes]
    p = {"fast": 2, "slow": 3, "direction": "both", **{**BASE, "intraday": False}}
    t = run_backtest("ma_cross", p, bars([s]), EX)["trades"]
    assert [x["side"] for x in t] == ["long", "short"]
    assert t[0]["reason"] == "signal" and t[0]["exit_ts"] == t[1]["entry_ts"]


def test_no_lookahead_breakout_bar_is_not_the_entry_bar():
    r = run_backtest("opening_range_breakout", orb(), bars([S1]), EX)
    assert r["trades"][0]["entry_ts"].endswith("14:33:00+00:00")


def test_grid_reports_every_combination_and_limits():
    g = expand_grid("opening_range_breakout", orb(range_bars=[1, 2, 3], direction=["long", "short"]))
    assert len(g) == 6
    with pytest.raises(BacktestError):
        expand_grid("opening_range_breakout", {"range_bars": 2})       # missing parameters are refused, not defaulted
    with pytest.raises(BacktestError):
        expand_grid("opening_range_breakout", orb(range_bars=list(range(1, 600))))
    r = run_backtest("opening_range_breakout", orb(range_bars=[1, 2]), bars([S1, S1]), EX)
    assert r["combinations"] == 2 and len(r["rows"]) == 2 and r["trades"] is None
    assert set(r["rows"][0]["metrics"]) >= {"total_trades", "win_rate", "profit_factor", "sharpe",
                                            "return_pct", "max_drawdown_pct", "trades_per_day"}


def test_api_runs_against_the_lake(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    monkeypatch.delenv("ENGINE_TOKEN", raising=False)
    b = bars([S1, S1])
    t = pa.table({"ts": [datetime.fromtimestamp(x / 1e6, tz=timezone.utc) for x in b.ts],
                  "session_date": [b.session_date[s] for s in b.session], "open": b.o, "high": b.h, "low": b.l,
                  "close": b.c, "volume": [1.0] * b.n, "open_interest": [None] * b.n}, schema=BARS_SCHEMA)
    Lake(str(tmp_path)).write_bars(t, "cme", "MNQ", "1m")
    from engine.api import app
    body = {"market": "cme", "symbol": "MNQ", "timeframe": "1m", "template": "opening_range_breakout",
            "params": orb(), "execution": {k: v for k, v in EX.__dict__.items()}}
    import json
    raw = json.dumps(body)
    res = TestClient(app).post("/backtest/run", content=raw, headers={"content-type": "application/json", "content-length": str(len(raw))})
    assert res.status_code == 200, res.text
    assert res.json()["rows"][0]["metrics"]["total_trades"] == 2


def test_trades_carry_mae_and_mfe():
    # long from 103: lowest low after entry 102.5 (-0.5 pt), highest high 107 (+4 pt), $2 a point
    t = run_backtest("opening_range_breakout", orb(), bars([S1]), EX)["trades"][0]
    assert t["mae"] == -1.0 and t["mfe"] == 8.0
    assert t["session"] == "2025-01-06"       # the exit's session date, which validations split on


def test_time_slot_trades_the_bar_at_that_local_time_and_leaves_after_the_hold():
    def day(d, closes):
        # 03:45 UTC is 09:15 in India: five minute bars.
        ts = [datetime(2024, 1, d, 3, 45, tzinfo=timezone.utc) + timedelta(minutes=5 * i) for i in range(len(closes))]
        return [(t, date(2024, 1, d), c, c + 0.5, c - 0.5, c) for t, c in zip(ts, closes)]
    rows = day(1, [100, 101, 102, 103, 104]) + day(2, [200, 201])
    opens = np.array([r[2] for r in rows], float)
    b = Bars(np.array([int(r[0].timestamp() * 1_000_000) for r in rows]), np.array([0] * 5 + [1] * 2, np.int32), [date(2024, 1, 1), date(2024, 1, 2)],
             opens, np.array([r[3] for r in rows], float), np.array([r[4] for r in rows], float), np.array([r[5] for r in rows], float))
    p = {"entry_time": "09:25", "tz": "Asia/Kolkata", "hold_bars": 1, "direction": "short",
         "stop_type": "none", "stop_value": 0.0, "target_type": "none", "target_value": 0.0, "intraday": True}
    ex = Execution(1.0, 1.0, 0.0, 0.0, "stop_first", 100_000.0)
    r = run_backtest("time_slot", p, b, ex)
    row = r["rows"][0]
    assert row["metrics"]["total_trades"] == 1           # the second day has no 09:25 bar
    assert row["metrics"]["net_pnl"] == pytest.approx(-1.0)  # sold at 102, bought back at 103
    with pytest.raises(BacktestError):
        expand_grid("time_slot", {**p, "direction": "both"})
    with pytest.raises(BacktestError):
        expand_grid("time_slot", {**p, "entry_time": "25:00"})
