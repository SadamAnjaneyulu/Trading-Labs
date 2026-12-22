"""ML models: fit correctness, no look ahead, purged walk forward, and the API route."""
import math
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine.backtest import BacktestError, Bars, Execution
from engine.lake import BARS_SCHEMA
from engine.ml import BoostedTrees, Linear, Logistic, run_ml
from engine.research import evaluate_trade_lists

EX = Execution(point_value=1, contracts=1, cost_per_contract=0, slippage_points=0, intrabar="stop_first", capital=10_000)
EXITS = {"stop_type": "none", "stop_value": 0, "target_type": "none", "target_value": 0, "intraday": False}


def bars(n_sessions=120, per=24, phi=0.0, seed=3):
    """Bars whose open to open returns follow an AR(1) with coefficient phi (phi=0 is a random walk)."""
    rng = np.random.default_rng(seed)
    ts, sd, o, h, l, c = [], [], [], [], [], []
    px, prev, day, k = 100.0, 0.0, date(2024, 1, 2), 0
    while k < n_sessions:
        if day.weekday() < 5:
            for i in range(per):
                r = phi * prev + rng.normal(0, 0.002)
                prev = r
                op, cl = px, px * math.exp(r)
                ts.append(datetime(day.year, day.month, day.day, 14, 30, tzinfo=timezone.utc) + timedelta(minutes=5 * i))
                sd.append(day); o.append(op); c.append(cl)
                h.append(max(op, cl) * 1.0002); l.append(min(op, cl) * 0.9998)
                px = cl
            k += 1
        day += timedelta(days=1)
    return pa.table({"ts": ts, "session_date": sd, "open": o, "high": h, "low": l, "close": c,
                     "volume": [1.0] * len(o), "open_interest": [None] * len(o)}, schema=BARS_SCHEMA)


def run(b, model="logistic", hp=None, **kw):
    hp = hp or {"l2": 0.0, "learning_rate": 0.5, "iterations": 200, "horizon_bars": 1}
    args = dict(mode="signal", model=model, model_params=hp, features=["ret_1", "ret_3", "vol_12"],
                thresholds=[0.5], exits=EXITS, direction="both", b=b, ex=EX, is_end=b.session_date[79],
                folds=4, train_mode="anchored", oos_mode="frozen")
    args.update(kw)
    return run_ml(**args)


def test_linear_matches_least_squares():
    rng = np.random.default_rng(0)
    x = rng.normal(size=(500, 3))
    y = x @ np.array([1.0, -2.0, 0.5]) + 3 + rng.normal(0, 0.1, 500)
    m = Linear(x, y, 0.0)
    ref = np.linalg.lstsq(np.c_[np.ones(500), x], y, rcond=None)[0]
    assert np.allclose(m.predict(x), np.c_[np.ones(500), x] @ ref, atol=1e-8)


def test_logistic_and_trees_learn_a_clear_rule():
    rng = np.random.default_rng(1)
    x = rng.normal(size=(2000, 2))
    y = (x[:, 0] > 0.3).astype(float)
    lg = Logistic(x, y, 0.0, 1.0, 500)
    bt = BoostedTrees(x, y, 30, 2, 0.3, 20)
    assert ((lg.predict(x) > 0.5) == (y > 0)).mean() > 0.95
    assert ((bt.predict(x) > 0.5) == (y > 0)).mean() > 0.97
    assert bt.importance[0] > bt.importance[1]


def test_models_find_planted_momentum_out_of_fold():
    b = Bars.from_table(bars(phi=0.3))
    r = run(b)
    d = r["models"][0]["diagnostics"]
    assert d["out_of_sample"]["information_coefficient"] > 0.15
    assert d["out_of_sample"]["hit_rate"] > 55


def test_random_walk_shows_no_edge():
    b = Bars.from_table(bars(phi=0.0))
    d = run(b)["models"][0]["diagnostics"]
    assert abs(d["out_of_sample"]["information_coefficient"]) < 0.08


def test_no_look_ahead_changing_the_future_leaves_the_past():
    t = bars(phi=0.3)
    b1 = Bars.from_table(t)
    cut = int(b1.n * 0.55)          # inside an in sample fold
    c2 = b1.c.copy(); c2[cut:] *= 1.3
    b2 = Bars(b1.ts, b1.session, b1.session_date, b1.o.copy(), b1.h.copy(), b1.l.copy(), c2)
    b2.o[cut:] *= 1.3; b2.h[cut:] *= 1.3; b2.l[cut:] *= 1.3
    for model, hp in (("logistic", None), ("boosted_trees", {"trees": 20, "depth": 2, "learning_rate": 0.2, "min_leaf": 20, "horizon_bars": 2}),
                      ("linear", {"l2": 0.01, "horizon_bars": 2})):
        thr = [0.5] if model != "linear" else [0.0]
        r1, r2 = run(b1, model, hp, thresholds=thr), run(b2, model, hp, thresholds=thr)
        cut_ts = datetime.fromtimestamp(b1.ts[cut - 1] / 1e6, tz=timezone.utc).isoformat()
        early1 = [(x.ts, round(x.pnl, 6)) for x in r1["per_combo"][0] if x.ts < cut_ts]
        early2 = [(x.ts, round(x.pnl, 6)) for x in r2["per_combo"][0] if x.ts < cut_ts]
        assert early1 and early1 == early2, model


def test_filter_mode_only_removes_or_reorders_template_trades():
    b = Bars.from_table(bars(phi=0.2))
    tp = {"fast": 5, "slow": 20, "direction": "both", "stop_type": "none", "stop_value": 0,
          "target_type": "none", "target_value": 0, "intraday": False}
    r = run(b, "logistic", {"l2": 0.0, "learning_rate": 0.5, "iterations": 100}, mode="filter",
            template="ma_cross", template_params=tp, thresholds=[0.5, 0.6])
    assert len(r["combos"]) == 2
    assert all(len(p) <= len(r["unfiltered_trades"]) + 5 for p in r["per_combo"])
    assert len(r["per_combo"][1]) <= len(r["per_combo"][0]) + 5


def test_grid_counts_every_combination_and_feeds_the_gates():
    b = Bars.from_table(bars(phi=0.3))
    r = run(b, thresholds=[0.5, 0.55], exits=EXITS | {"intraday": [False, True]},
            model_params={"l2": [0.0, 0.1], "learning_rate": 0.5, "iterations": 100, "horizon_bars": 1})
    assert len(r["combos"]) == 2 * 2 * 2
    ev = evaluate_trade_lists(r["combos"], r["per_combo"], r["ambiguous"], b, EX, b.session_date[79], prior_trials=10)
    assert ev["deflated_sharpe"]["n_trials"] == 18 and len(ev["rows"]) == 8


def test_bad_inputs_are_refused():
    b = Bars.from_table(bars(n_sessions=100))
    with pytest.raises(BacktestError):
        run(b, features=["ret_1", "made_up"])
    with pytest.raises(BacktestError):
        run(b, thresholds=[0.3])
    with pytest.raises(BacktestError):
        run(b, model_params={"l2": 0.0})


def test_api_route(monkeypatch):
    from fastapi.testclient import TestClient
    import engine.ml_api as mapi
    from main import app
    t = bars(phi=0.3)
    monkeypatch.setattr(mapi, "_load_bars", lambda body: t)
    body = {"market": "cme", "symbol": "X", "timeframe": "5m", "mode": "signal", "model": "logistic",
            "model_params": {"l2": 0.0, "learning_rate": 0.5, "iterations": 100, "horizon_bars": 1},
            "features": ["ret_1", "ret_3"], "thresholds": [0.5], "direction": "both", "exits": EXITS,
            "execution": {"point_value": 1, "contracts": 1, "cost_per_contract": 0, "slippage_points": 0,
                          "intrabar": "stop_first", "capital": 10000},
            "is_end": t["session_date"][79 * 24].as_py().isoformat(), "folds": 4, "train_mode": "anchored",
            "oos_mode": "refit", "prior_trials": 0}
    r = TestClient(app).post("/research/ml", json=body)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["combinations"] == 1 and j["models"][0]["diagnostics"]["out_of_sample"]["predictions"] > 0
    assert set(j["rows"][0]["out_of_sample"]) >= {"total_trades", "win_rate", "profit_factor", "sharpe", "return_pct",
                                                 "max_drawdown_pct", "trades_per_day"}


def test_filter_reads_the_score_known_before_the_entry():
    """A filter that accepts everything keeps every template trade once it has been fitted. Reading the score of any
    other bar than the one before the entry drops most of them, or reads the future."""
    b = Bars.from_table(bars(phi=0.2))
    tp = {"fast": 5, "slow": 20, "direction": "both", "stop_type": "none", "stop_value": 0,
          "target_type": "none", "target_value": 0, "intraday": False}
    # A filter on a linear model may take a threshold below any forecast, which accepts every fitted bar.
    r = run(b, "linear", {"l2": 0.01}, mode="filter", template="ma_cross", template_params=tp, thresholds=[-1e9])
    kept, every = r["per_combo"][0], r["unfiltered_trades"]
    fitted_from = min(t.day for t in kept)
    assert [(t.ts, t.pnl) for t in kept] == [(t.ts, t.pnl) for t in every if t.day >= fitted_from]
