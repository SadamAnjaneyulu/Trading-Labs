"""Research checks: IS/OOS split, walk forward, PBO, Monte Carlo, regimes, time of day profile, trade scoring."""
import json
import math
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest
from fastapi.testclient import TestClient

from engine.backtest import BacktestError, Bars, Execution, run_backtest
from engine.lake import BARS_SCHEMA, Lake
from engine.metrics import compute_metrics
from engine.research import _bh, evaluate_trade_lists, monte_carlo, score_trades, time_of_day_profile, validate_grid
from engine.trades import Trade

EX = Execution(point_value=2, contracts=1, cost_per_contract=1, slippage_points=0.25, intrabar="stop_first", capital=10_000)
MA = {"fast": [3, 5], "slow": [10, 20], "direction": "both", "stop_type": "points", "stop_value": 5,
      "target_type": "none", "target_value": 0, "intraday": False}


def table(n_sessions=160, per=12, seed=1, start=date(2024, 1, 2), drift_slot=None):
    """Random walk bars, `per` 5 minute bars a session from 14:30 UTC on weekdays.
    drift_slot: index of the bar within the session that gets a positive drift."""
    rng = np.random.default_rng(seed)
    ts, sd, o, h, l, c = [], [], [], [], [], []
    px, day = 100.0, start
    k = 0
    while k < n_sessions:
        if day.weekday() < 5:
            for i in range(per):
                r = rng.normal(0, 0.002) + (0.003 if drift_slot is not None and i == drift_slot else 0)
                op = px
                cl = op * math.exp(r)
                ts.append(datetime(day.year, day.month, day.day, 14, 30, tzinfo=timezone.utc) + timedelta(minutes=5 * i))
                sd.append(day)
                o.append(op); c.append(cl)
                h.append(max(op, cl) * (1 + abs(rng.normal(0, 0.0005))))
                l.append(min(op, cl) * (1 - abs(rng.normal(0, 0.0005))))
                px = cl
            k += 1
        day += timedelta(days=1)
    return pa.table({"ts": ts, "session_date": sd, "open": o, "high": h, "low": l, "close": c,
                     "volume": [1.0] * len(o), "open_interest": [None] * len(o)}, schema=BARS_SCHEMA)


def test_split_adds_up_to_the_full_run():
    t = table()
    b = Bars.from_table(t)
    is_end = b.session_date[99]
    r = validate_grid("ma_cross", MA, b, EX, is_end)
    full = run_backtest("ma_cross", MA, b, EX)
    assert r["combinations"] == 4 and len(r["rows"]) == 4
    assert r["in_sample"]["sessions"] == 100 and r["out_of_sample"]["sessions"] == 60
    for row, f in zip(r["rows"], full["rows"]):
        assert row["params"] == f["params"]
        # A position held across is_end is one trade on each side of it; its P&L is split, never counted twice.
        assert row["in_sample"]["total_trades"] + row["out_of_sample"]["total_trades"] - f["metrics"]["total_trades"] in (0, 1)
        assert row["in_sample"]["net_pnl"] + row["out_of_sample"]["net_pnl"] == pytest.approx(f["metrics"]["net_pnl"])
        assert row["dsr"] is None or 0 <= row["dsr"] <= 1
    assert r["deflated_sharpe"]["n_trials"] == 4
    assert "pbo" in r and 0 <= r["pbo"]["pbo"] <= 1


def test_split_needs_both_windows():
    b = Bars.from_table(table(n_sessions=20))
    with pytest.raises(BacktestError):
        validate_grid("ma_cross", MA, b, EX, b.session_date[-1])
    with pytest.raises(BacktestError):
        validate_grid("ma_cross", MA, b, EX, b.session_date[0] - timedelta(days=1))


def test_walk_forward_stays_inside_in_sample():
    b = Bars.from_table(table())
    is_end = b.session_date[99]
    r = validate_grid("ma_cross", MA, b, EX, is_end, walk_forward={"folds": 4, "mode": "rolling", "select_by": "sharpe"})
    wf = r["walk_forward"]
    assert len(wf["folds"]) == 4 and wf["n_folds"] == 4
    for f in wf["folds"]:
        assert f["test"][1] <= is_end.isoformat()
        assert f["train"][1] < f["test"][0]
    anch = validate_grid("ma_cross", MA, b, EX, is_end, walk_forward={"folds": 4, "mode": "anchored", "select_by": "return_pct"})
    assert all(f["train"][0] == b.session_date[0].isoformat() for f in anch["walk_forward"]["folds"])


def test_walk_forward_picks_the_highest_training_value():
    b = Bars.from_table(table(seed=3))
    is_end = b.session_date[99]
    r = validate_grid("ma_cross", MA, b, EX, is_end, walk_forward={"folds": 2, "mode": "rolling", "select_by": "return_pct"})
    f = r["walk_forward"]["folds"][0]
    lo, hi = date.fromisoformat(f["train"][0]), date.fromisoformat(f["train"][1])
    # Recompute every combination's training return by hand.
    from engine.backtest import expand_grid, simulate
    first, last = b.session_bounds()
    best = max(expand_grid("ma_cross", MA), key=lambda p: sum(
        x.pnl for x, _ in simulate("ma_cross", p, b, EX, first, last)[0] if lo <= x.day <= hi))
    assert f["chosen"] == best


def test_cost_stress_and_monte_carlo_and_regimes():
    b = Bars.from_table(table())
    r = validate_grid("ma_cross", MA, b, EX, b.session_date[99], extra_costs=[0, 5], monte_carlo_runs=200,
                      regime_lookback=10)
    row = r["rows"][0]
    assert [c["extra_cost_per_trade"] for c in row["cost_stress"]] == [0, 5]
    base, worse = row["cost_stress"]
    assert base["in_sample"]["net_pnl"] == pytest.approx(row["in_sample"]["net_pnl"])
    assert worse["in_sample"]["net_pnl"] == pytest.approx(row["in_sample"]["net_pnl"] - 5 * row["in_sample"]["total_trades"])
    mc = row["monte_carlo"]
    assert mc["runs"] == 200 and mc["reshuffled_max_drawdown_pct"]["p50"] <= mc["reshuffled_max_drawdown_pct"]["p99"]
    assert r["regimes"]["lookback_sessions"] == 10
    reg = row["regimes"]["in_sample"]
    vol = sum(reg[k]["total_trades"] for k in ("low_vol", "mid_vol", "high_vol") if k in reg)
    trend = sum(reg[k]["total_trades"] for k in ("trend_up", "trend_down") if k in reg)
    assert vol == trend <= row["in_sample"]["total_trades"]


def test_regime_labels_use_only_earlier_sessions():
    from engine.research import session_regimes
    b = Bars.from_table(table(n_sessions=40))
    lab1 = session_regimes(b, 10)
    # Change the last session's prices: no label for earlier sessions may move.
    t2 = table(n_sessions=40)
    c = t2["close"].to_numpy().copy()
    c[-12:] *= 1.5
    b2 = Bars.from_table(t2.set_column(t2.schema.get_field_index("close"), "close", pa.array(c)))
    lab2 = session_regimes(b2, 10)
    for d in b.session_date[:-1]:
        assert lab1.get(d) == lab2.get(d)


def test_monte_carlo_reshuffle_keeps_net_and_bounds_drawdown():
    rng = np.random.default_rng(0)
    pnl = np.array([100.0] * 10)
    mc = monte_carlo(pnl, 10_000, 50, rng)
    assert mc["reshuffled_max_drawdown_pct"]["p99"] == 0 and mc["bootstrap_prob_loss"] == 0
    pnl = np.array([300, -100, -100, -100, 200, -50, 400, -300.0])
    mc = monte_carlo(pnl, 10_000, 500, rng)
    assert mc["reshuffled_max_drawdown_pct"]["p50"] > 0
    assert mc["reshuffled_longest_losing_run"]["p95"] <= 5


def test_window_widens_the_daily_series():
    tr = [Trade(date(2024, 1, 3), "2024-01-03", 100.0), Trade(date(2024, 1, 4), "2024-01-04", -50.0)]
    plain = compute_metrics(tr, 10_000)
    wide = compute_metrics(tr, 10_000, window=(date(2024, 1, 1), date(2024, 1, 31)))
    assert plain.days == 2 and wide.days == 23          # weekdays in January 2024
    assert wide.trades_per_day == pytest.approx(2 / 23)


def test_benjamini_hochberg_matches_hand_values():
    p = np.array([0.01, 0.04, 0.03, 0.005])
    # sorted 0.005 0.01 0.03 0.04 -> x4/rank: 0.02 0.02 0.04 0.04
    assert _bh(p).tolist() == pytest.approx([0.02, 0.04, 0.04, 0.02])


def test_time_profile_finds_a_planted_slot_and_uses_local_time():
    t = table(n_sessions=300, drift_slot=3, seed=7)
    is_end = date(2024, 9, 30)
    r = time_of_day_profile(t, "America/New_York", 5, "bar", "time_of_day", is_end, 0.05)
    labels = [x["bucket"] for x in r["buckets"]]
    # 14:30 UTC is 09:30 in New York in winter and 10:30 in summer, so both clocks appear.
    assert "09:30" in labels and "10:30" in labels
    flagged = [x["bucket"] for x in r["buckets"] if x["flagged"]]
    assert {"09:45", "10:45"} <= set(flagged)
    held = {x["bucket"] for x in r["buckets"] if x.get("held_out_of_sample")}
    assert {"09:45", "10:45"} <= held
    assert r["flagged_and_held_out_of_sample"] == len(held)
    assert r["tests"] == len(r["buckets"])


def test_time_profile_bucket_sums_bars_per_session():
    t = table(n_sessions=30, seed=2)
    r = time_of_day_profile(t, "UTC", 60, "bar", "time_of_day", None, 0.05)
    assert [x["bucket"] for x in r["buckets"]] == ["14:00", "15:00"]
    assert all(x["in_sample"]["n"] == 30 for x in r["buckets"])
    w = time_of_day_profile(t, "UTC", 5, "close_to_close", "weekday", None, 0.05)
    assert {x["bucket"] for x in w["buckets"]} <= {"Mon", "Tue", "Wed", "Thu", "Fri"}


def test_time_profile_rejects_a_bad_zone():
    with pytest.raises(BacktestError):
        time_of_day_profile(table(n_sessions=5), "Mars/Base", 5, "bar", "time_of_day", None, 0.05)


def test_score_trades_split_and_costs():
    tr = [Trade(date(2024, 1, 2) + timedelta(days=i), "x", float(p)) for i, p in enumerate([50, -20, 30, -10, 40, -30])]
    r = score_trades(tr, 10_000, 252, is_end=date(2024, 1, 4), n_trials=10, trial_sharpe_sd_annual=0.5,
                     extra_costs=[2], monte_carlo_runs=100)
    assert r["in_sample"]["total_trades"] == 3 and r["out_of_sample"]["total_trades"] == 3
    assert r["all"]["net_pnl"] == 60
    assert r["in_sample"]["cost_stress"][0]["net_pnl"] == 60 - 6
    assert "dsr" in r["in_sample"] and "dsr" not in r["out_of_sample"]
    assert r["monte_carlo"]["runs"] == 100


def _post(client, path, body):
    raw = json.dumps(body)
    return client.post(path, content=raw, headers={"content-type": "application/json", "content-length": str(len(raw))})


def test_api_routes(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    monkeypatch.delenv("ENGINE_TOKEN", raising=False)
    Lake(str(tmp_path)).write_bars(table(), "cme", "MNQ", "5m")
    from engine.api import app
    c = TestClient(app)
    ex = {k: v for k, v in EX.__dict__.items()}
    base = {"market": "cme", "symbol": "MNQ", "timeframe": "5m"}
    r = _post(c, "/research/validate", {**base, "template": "ma_cross", "params": MA, "execution": ex,
                                        "is_end": "2024-05-20", "walk_forward": {"folds": 3, "mode": "rolling", "select_by": "sharpe"},
                                        "extra_costs": [2], "monte_carlo_runs": 50, "regime_lookback": 10})
    assert r.status_code == 200, r.text
    assert r.json()["walk_forward"]["n_folds"] == 3
    r = _post(c, "/research/validate", {**base, "template": "ma_cross", "params": MA, "execution": ex})
    assert r.status_code == 422                       # is_end is required
    r = _post(c, "/research/time-profile", {**base, "tz": "America/Chicago", "group": "time_of_day", "bucket_minutes": 5,
                                            "return_kind": "bar", "is_end": "2024-05-20", "fdr_alpha": 0.05})
    assert r.status_code == 200, r.text
    r = _post(c, "/research/time-profile", {**base, "tz": "America/Chicago", "group": "time_of_day", "bucket_minutes": 5,
                                            "fdr_alpha": 0.05})
    assert r.status_code == 422                       # return_kind is required
    r = _post(c, "/research/score", {"trades_csv": "2024-01-02,10\n2024-01-03,-5\n2024-01-04,7", "capital": 1000,
                                     "n_trials": 1, "is_end": "2024-01-03"})
    assert r.status_code == 200 and r.json()["out_of_sample"]["total_trades"] == 1


def test_a_narrow_grid_is_deflated_no_less_than_one_version():
    """A grid of near copies has almost no spread of its own. It must not forget what was tried before."""
    b = Bars.from_table(table(n_sessions=60))
    tr = [Trade(d, "x", 40.0 if i % 3 else -35.0) for i, d in enumerate(b.session_date)]
    near = [tr, tr[:-1] + [Trade(tr[-1].day, "x", tr[-1].pnl + 0.01)]]
    narrow = evaluate_trade_lists([{"v": 1}, {"v": 2}], near, [0, 0], b, EX, b.session_date[44], prior_trials=500)
    alone = evaluate_trade_lists([{"v": 1}], [tr], [0], b, EX, b.session_date[44], prior_trials=500)
    assert alone["rows"][0]["dsr"] is not None
    assert narrow["rows"][0]["dsr"] <= alone["rows"][0]["dsr"] + 1e-6
