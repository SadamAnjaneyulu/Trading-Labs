"""The stock exam: the draw's pool, one stock's trades, the group's days and the bulk steps. Made-up prices only."""
import json
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pytest

from engine import bulk, stock_exam
from engine.backtest import Bars, Execution
from engine.checks import run_exam
from engine.groww_history import UNIVERSE_KEY
from engine.lake import Lake
from engine.metrics import Trade

from test_universe import day_bars, table

RULE = [{"metric": "return_pct", "op": ">", "value": 0}, {"metric": "profit_factor", "op": ">", "value": 1}]
ORB = {"range_bars": 3, "direction": "both", "stop_type": "range", "stop_value": 0.0, "target_type": "r", "target_value": 2.0, "intraday": True}
SPEC = {"template": "opening_range_breakout", "params": ORB, "timeframe": "1m", "resample_minutes": 5, "hours": "09:15-15:30 Asia/Kolkata", "start": "2024-01-01T00:00:00+00:00",
        "first": "2024-11-18", "last": "2025-01-31", "stocks": ["AAA", "BBB"], "fee_pct": 0.053, "slippage_pct": 0.01, "intrabar": "stop_first", "rule": RULE, "rule_mode": "all"}


def weekdays(first: date, last: date):
    return [d for i in range((last - first).days + 1) if (d := first + timedelta(days=i)).weekday() < 5]


def walk(days, seed, lift=0.0):
    """30 one minute bars a day around a random walk. `lift` pushes every day up after its first 15 minutes."""
    rng, out, p = np.random.default_rng(seed), [], 100.0
    for d in days:
        path = p * np.exp(np.cumsum(rng.normal(0, 0.002, 30)) + np.r_[np.zeros(15), np.linspace(0, lift, 15)])
        out += [r | {"high": r["open"] * 1.0005, "low": r["open"] * 0.9995} for r in day_bars(d, list(enumerate(path.tolist())))]
        p = path[-1]
    return out


DAYS = weekdays(date(2024, 9, 2), date(2025, 2, 14))


@pytest.fixture
def lake(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path / "lake"))
    lake = Lake.from_env()
    for i, s in enumerate(("AAA", "BBB", "NIFTY")):
        lake.write_bars(table(walk(DAYS, i, 0.02)), "nse", s, "1m")
    return lake


def test_one_stock_trades_as_it_would_in_an_exam_of_its_own(lake):
    s = stock_exam.load_spec(dict(SPEC, stocks=["AAA"]))
    b = stock_exam._bars(s, lake, "AAA")
    r = stock_exam.trade_stock(s, b)
    own = run_exam("opening_range_breakout", ORB, b, Execution(1.0, 1.0, 0.0, 0.0, "stop_first", 1.0, 252, 0.063), s["_first"], s["_last"], rule=RULE, n_boot=50)
    assert len(r["trades"]) == own["metrics"]["total_trades"] > 20
    assert min(d for d, _ in r["trades"]) >= s["_first"].toordinal() and max(d for d, _ in r["trades"]) <= s["_last"].toordinal()
    assert r["days"] == own["sessions"]


def test_a_day_is_the_average_of_the_group(lake):
    s = stock_exam.load_spec(dict(SPEC))
    d = date(2024, 12, 2).toordinal()
    rows = [{"symbol": "AAA", "trades": [[d, 0.04], [d + 1, -0.02]], "carried": False}, {"symbol": "BBB", "trades": [[d, -0.01]], "carried": False}]
    m = stock_exam.judge(s, rows, stock_exam._calendar(s, lake), n_boot=50)["metrics"]
    assert m["total_trades"] == 3 and abs(m["return_pct"] - 0.5) < 1e-9
    assert abs(m["max_drawdown_pct"] - (0.02 / 2.03) * 100) < 1e-9        # the loss inside day one never showed at its close


def test_the_workflow_reads_the_stored_rule_and_prints_no_name(lake, monkeypatch, capsys):
    lake.store.put(stock_exam.spec_key("e1"), json.dumps(SPEC).encode())
    monkeypatch.setenv("SPEC", json.dumps({"kind": "stock_exam", "run_id": "e1"}))
    monkeypatch.setenv("OF", "2")
    assert bulk.main(["", "plan"]) == 0
    for i in ("0", "1"):
        monkeypatch.setenv("SHARD", i)
        assert bulk.main(["", "shard"]) == 0
    assert bulk.main(["", "reduce"]) == 0
    r = json.loads(lake.store.get("bulk/e1/result.json"))
    assert r["status"] == "pass" and r["sessions"] == len(weekdays(date(2024, 11, 18), date(2025, 1, 31)))
    assert [x["symbol"] for x in r["rows"]] == ["AAA", "BBB"] and [c["name"] for c in r["checks"]] == ["return_pct", "profit_factor", "luck"]
    out = capsys.readouterr().out
    assert "AAA" not in out and "BBB" not in out and "pass" not in out and "opening" not in out


def test_a_read_error_stops_the_exam_and_a_stock_without_bars_counts_as_no_trade(lake):
    s = stock_exam.load_spec(dict(SPEC, stocks=["AAA", "GONE"]))
    row = stock_exam.run_shard(s, lake, {}, 1, 2)["rows"][0]
    assert row["trades"] == [] and row["note"]
    with pytest.raises(stock_exam.StockExamError):
        stock_exam.reduce(s, {}, [stock_exam.run_shard(s, lake, {}, 1, 2)], stock_exam._calendar(s, lake))

    def broken(*a, **k):
        raise OSError("the store did not answer")
    lake.resample_bars = broken
    with pytest.raises(stock_exam.StockExamError, match="OSError"):
        stock_exam.run_shard(s, lake, {}, 0, 2)


@pytest.mark.parametrize("change", [{"params": ORB | {"stop_type": "points", "stop_value": 5.0}}, {"params": ORB | {"target_type": "points"}}, {"params": ORB | {"intraday": False}},
                                    {"first": "2024-11-15"}, {"stocks": ["AAA", "AAA"]}, {"stocks": []}])
def test_what_cannot_sit_it(change):
    with pytest.raises(ValueError):
        stock_exam.load_spec(SPEC | change)


def store_years(lake, years):
    lake.store.put(UNIVERSE_KEY, json.dumps({"years": [{"from": f"{y}-01-01", "to": f"{y}-12-31", "symbols": s} for y, s in years.items()]}).encode())


def test_the_pool_stops_at_the_first_name_the_download_never_reached(lake):
    one = table(day_bars(DAYS[0], [(0, 1.0)]))
    for s in ("M_M", "ZZZ"):
        lake.write_bars(table(day_bars(DAYS[-1], [(0, 1.0)])), "nse", s, "1m")
    lake.write_bars(one, "nse", "HALT", "1m")
    # ZZZ is stored because it was among the most traded later. RRR was not, and is missing.
    store_years(lake, {2022: ["OLD"], 2023: ["ZZZ", "RRR", "M&M", "HALT", "BBB", "AAA"], 2024: ["AAA", "NEW"]})
    p = stock_exam.pool(lake)
    assert p["stocks"] == ["AAA", "BBB", "HALT", "M_M"] and p["ranked"] == 6 and p["ranked_to"] == "2023-12-31"
    assert p["first"] == "2024-11-18" and p["last"] == DAYS[-1].isoformat()    # HALT ended long before and does not shorten it


def test_the_pool_says_what_is_missing(lake):
    with pytest.raises(stock_exam.StockExamError):
        stock_exam.pool(lake)
    store_years(lake, {2024: ["AAA"]})
    with pytest.raises(stock_exam.StockExamError):
        stock_exam.pool(lake)


def group(seed: int, edge: float, days: int = 260, stocks: int = 50):
    """Daily results of 50 stocks that share most of one day's luck, as measured on the stored ones, with a true yearly Sharpe."""
    rng = np.random.default_rng(seed)
    common, own = rng.standard_normal(days) * 0.01, rng.standard_normal((stocks, days)) * 0.02
    sd = float(np.sqrt(0.01 ** 2 + 0.02 ** 2 / stocks))
    return common + own + edge * sd / np.sqrt(252)


@pytest.mark.parametrize("edge, low, high", [(0.0, 1, 10), (2.0, 53, 77)])
def test_how_often_a_group_that_moves_together_passes(edge, low, high):
    """No edge passes about 5 times in 100 and a yearly Sharpe of 2 about 65 in 100 over 260 days, though 50 stocks trade
    every day. Judged by trades, luck would pass far more often."""
    days = weekdays(date(2024, 11, 18), date(2026, 1, 1))[:261]
    ts = np.array([datetime(d.year, d.month, d.day, 4, tzinfo=timezone.utc).timestamp() * 1e6 for d in days], dtype=np.int64)
    c = 100 + np.arange(261.0)
    market = Bars(ts, np.arange(261, dtype=np.int32), days, c, c, c, c)
    s = stock_exam.load_spec(dict(SPEC, stocks=[f"S{i}" for i in range(50)], first=days[1].isoformat() if days[1] > date(2024, 11, 18) else "2024-11-18", last=days[-1].isoformat()))
    passed = 0
    for seed in range(200):
        g = group(seed, edge)
        rows = [{"symbol": f"S{i}", "trades": [[d.toordinal(), float(x)] for d, x in zip(days[1:], g[i])], "carried": False} for i in range(50)]
        passed += stock_exam.judge(s, rows, market, n_boot=200)["status"] == "pass"
    assert low <= passed / 2 <= high


def test_the_api_stores_a_rule_once_and_refuses_what_cannot_sit(lake):
    from fastapi.testclient import TestClient

    from engine.api import app
    c = TestClient(app)
    assert c.get("/research/stock-pool").status_code == 422
    store_years(lake, {2023: ["AAA", "BBB"]})
    assert c.get("/research/stock-pool").json()["stocks"] == ["AAA", "BBB"]
    assert c.post("/research/stock-exam/x1", json=SPEC).json() == {"stored": True}
    assert c.post("/research/stock-exam/x1", json=SPEC).status_code == 409
    assert stock_exam.job("x1", lake)[0]["params"] == ORB
    assert c.post("/research/stock-exam/x2", json=SPEC | {"params": ORB | {"intraday": False}}).status_code == 422
