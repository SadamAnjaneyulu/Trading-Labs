from datetime import date, timedelta

from fastapi.testclient import TestClient
import numpy as np
import pytest

from engine.api import app
from engine.lab import regime

client = TestClient(app)


def test_equity_flat_days_and_cost():
    r = client.post("/charts/performance", json=dict(trades_csv="2025-01-03,110\n2025-01-07,-50", capital=1000,
                                                    days_per_year=252, window=5, extra=10)).json()
    assert r["days"] == 3 and r["net"] == 40
    assert r["worst"] == pytest.approx(60/1100)
    assert r["es"] == .06 and r["months"]["2025-01"] == pytest.approx(.04)
    assert r["points"][0]["sharpe"] is None


def test_market_regime_is_causal():
    days = [date(2025, 1, 1)+timedelta(days=i) for i in range(10)]
    full = regime(days, np.arange(1, 11), 5, 252)
    assert full["latest"]["regime"] == "Uptrend"
    assert regime(days[:8], np.arange(1, 9), 5, 252)["latest"] == full["points"][2]
    assert regime(days, np.ones(10), 5, 252)["latest"]["regime"] == "Range"


def test_surface_gaps_and_depth():
    rows = [dict(days=d, strike=k, iv=v) for d, k, v in [(5, 90, 20), (5, 100, 26), (5, 120, 20), (20, 90, 19)]]
    data = client.post("/charts/iv", json={"rows": rows}).json()
    assert data["flags"][0]["offset"] == 6 and data["z"][1][1] is None
    assert client.post("/charts/iv", json={"rows": rows+rows}).status_code == 422
    d = dict(bids=[dict(price=99, qty=3)], asks=[dict(price=101, qty=1)])
    data = client.post("/charts/depth", json=d).json()
    assert data["microprice"] == 100.5 and data["imbalance"] == .5
    d["bids"][0]["price"] = 101
    assert client.post("/charts/depth", json=d).status_code == 422


def test_deadline_and_profitable_day_gate():
    ts = "\n".join(f"{date(2025,1,1)+timedelta(days=i)},100" for i in range(60))
    plan = dict(name="A", rules=dict(size=10000, target=300, max_drawdown=500, min_days=3))
    body = dict(lists=[dict(name="one", trades_csv=ts)], plans=[plan, dict(plan, name="B", min_day_profit=110)],
                cutoff="2025-01-01", horizon=4, block=1, days_per_year=365)
    a, b = client.post("/desk/compare", json=body).raise_for_status().json()["runs"]
    assert a["rows"][0]["curve"] == [0, 0, 1, 1]
    assert b["rows"][0]["probability"] == 0
    body["cutoff"] = "2025-02-20"
    assert client.post("/desk/compare", json=body).status_code == 422


def test_compare_honors_min_days_and_plan_max_days():
    start = date(2025, 1, 1)
    wins = "\n".join(f"{start+timedelta(days=i)},100" for i in range(60))
    losses = "\n".join(f"{start+timedelta(days=i)},-200" for i in range(60))
    rules = dict(size=10000, target=300, max_drawdown=500)
    body = dict(lists=[dict(name="wins", trades_csv=wins), dict(name="losses", trades_csv=losses)],
                plans=[dict(name="too late", rules=dict(rules, min_days=4)),
                       dict(name="on time", rules=dict(rules, min_days=3))],
                cutoff="2025-01-01", horizon=3, block=1, days_per_year=365)
    runs = client.post("/desk/compare", json=body).raise_for_status().json()["runs"]
    late, on_time = runs
    assert late["horizon"] == 3 and late["rows"][0]["curve"] == [0, 0, 0]
    assert all(row["low"] == row["high"] == 0 for row in late["rows"])
    assert next(row for row in late["rows"] if row["name"] == "losses")["breach"] > 0
    assert on_time["rows"][0]["curve"] == [0, 0, 1]
    assert next(row for row in on_time["rows"] if row["name"] == "losses")["breach"] > 0

    body["horizon"] = 5
    body["plans"] = [dict(name="short plan", rules=dict(rules, max_days=2))]
    short = client.post("/desk/compare", json=body).raise_for_status().json()["runs"][0]
    assert short["horizon"] == 2
    assert all(len(row["curve"]) == 2 for row in short["rows"])


def test_factor_panel_uses_future_prices_and_both_legs():
    lines = [f"{date(2024,1,1)+timedelta(days=i)},S{j},{j},{100*(1+j*.01)**i}" for i in range(25) for j in range(5)]
    result = client.post("/charts/factors", json=dict(csv="\n".join(lines), cost=10)).raise_for_status().json()
    assert result["decay"][0]["rank"] == pytest.approx(1)
    assert result["decay"][-1]["n"] == 5
    assert result["points"][0]["spread"] == pytest.approx(.04-.002)
    assert result["points"][1]["turnover"] == 0
    for bad in [lines[1:], lines+lines[:1]]:
        assert client.post("/charts/factors", json=dict(csv="\n".join(bad), cost=0)).status_code == 422
