from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from engine.api import app
from engine.desk import _states

client = TestClient(app)
start = date(2024, 1, 1)


def rows(values, offset=0):
    return "\n".join(f"{start + timedelta(days=i)},{v}" for i, v in enumerate(values, offset))


history = rows([1, -1] * 50)
split = str(start + timedelta(days=100))


def test_forward_matches_replay_and_no_lookahead():
    data = dict(trades_csv=history, forward_csv=rows([-10, -40, 70], 100))
    result = client.post("/desk/monitor", json=data).raise_for_status().json()
    replay = client.post("/desk/monitor", json=dict(trades_csv=history + "\n" + data["forward_csv"], cutoff=split))
    assert result == replay.json()
    assert result["training"] == 100 and result["observed"] == 3
    assert result["net"] == 20 and result["worst"] == 50 and result["depth"] == 0
    assert [event["status"] for event in result["events"]] == ["normal", "critical", "warning"]
    assert result["windows"][0]["pnl"]["actual"] is None
    data["forward_csv"] = rows([-100] * 105, 100)
    loss = client.post("/desk/monitor", json=data).json()
    assert loss["warning"] == result["warning"] and loss["critical"] == result["critical"]
    assert loss["status"] == "critical" and loss["depth"] == 10500
    assert len(loss["curve"]) == 100 and loss["curve"][-1]["value"] == -10000
    assert loss["windows"][0]["pnl"]["actual"] == -1000
    assert loss["windows"][0]["pnl"]["rank"] == 0
    assert loss["windows"][0]["drawdown"]["rank"] == 1


def test_hysteresis():
    assert list(_states([0, 10, 9, 20, 6, 5], 10, 20)) == [
        "normal", "warning", "warning", "critical", "critical", "normal"]


@pytest.mark.parametrize("other", [{}, {"cutoff": split}, {"forward_csv": rows([1], 99)},
                                   {"forward_csv": "bad\n" + rows([1], 100)},
                                   {"cutoff": split, "forward_csv": rows([1], 100)},
                                   {"cutoff": "2024-02-01"}])
def test_reject_inadequate_or_ambiguous_data(other):
    assert client.post("/desk/monitor", json=dict(trades_csv=history, **other)).status_code == 422


def test_volatility_sizing_preserves_alignment_and_floors():
    # Perfectly opposite, including weekends. Post-cutoff values cannot affect sizing.
    request = dict(lists=[dict(weight=w, trades_csv=rows([v, -v] * 50 + [99999]))
                          for w, v in [(1, 1), (2, -2)]], budget=10, cutoff=split, days_per_year=365)
    result = client.post("/desk/allocate", json=request).raise_for_status().json()
    assert result["days"] == 100
    assert result["correlation"][0][1] == pytest.approx(-1)
    assert [r["units"] for r in result["rows"]] == [3, 3]
    assert result["volatility"] == pytest.approx(3 * (100 / 99)**0.5)
    request["budget"] = 1
    assert client.post("/desk/allocate", json=request).json()["rows"][0]["units"] == 0
    request["lists"][0]["trades_csv"] = rows([5] * 100)
    assert client.post("/desk/allocate", json=request).status_code == 422


def test_partial_portfolio_is_rejected():
    request = dict(lists=[dict(name="one", trades_csv=history), dict(name="two", trades_csv="bad")],
                   rules=dict(size=10000, target=500, max_drawdown=500))
    response = client.post("/funded/simulate", json=request)
    assert response.status_code == 422 and "two" in response.json()["detail"]
