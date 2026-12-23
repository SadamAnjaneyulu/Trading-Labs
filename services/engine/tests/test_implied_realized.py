from datetime import date, timedelta

import numpy as np
import pytest
from fastapi.testclient import TestClient

from engine import implied_realized as iv
from engine.api import app
from engine.lake import Lake

from tests.test_outlook import walk


def days(n, start=date(2023, 1, 1)):
    return [str(start + timedelta(days=i)) for i in range(n)]


def swinging(n, size=0.01):
    """Closes that move up and down by the same log amount every session."""
    return 100 * np.exp(size * (np.arange(n) % 2))


def test_known_swings_give_the_known_realised_volatility():
    out = iv.compare(days(300), swinging(300), np.full(300, 20.0))
    want = 0.01 * np.sqrt(252) * 100
    assert out["all"]["days"] == 300 - 21 and out["separate"] == (300 - 21) // 21
    assert out["all"]["realised"] == pytest.approx(want) and out["gap"] == pytest.approx(20 - want)
    assert out["all"]["higher"] == out["all"]["inside"] == 279
    assert out["gap_low"] == pytest.approx(20 - want) == pytest.approx(out["gap_high"])


def test_only_the_next_sessions_are_read():
    closes, vix = swinging(200), np.full(200, 15.0)
    closes[150:] *= np.exp(np.arange(50) * 0.05)  # a jump far later
    out = iv.compare(days(200), closes, vix)
    early = out["series"]["realised"][0]
    assert early == pytest.approx(0.01 * np.sqrt(252) * 100, abs=0.01)
    assert out["worst"]["realised"] > early


def test_windows_across_missing_sessions_and_days_without_vix_are_left_out():
    dates = days(150) + days(150, date(2024, 1, 1))
    vix = np.full(300, 12.0)
    vix[5] = np.nan
    out = iv.compare(dates, swinging(300), vix)
    assert out["skipped"] == 21 and out["all"]["days"] == 279 - 21 - 1
    assert dates[5] not in out["series"]["dates"]
    assert out["gap"] < 0 and out["all"]["higher"] == 0


def test_too_few_days_is_an_error_and_a_short_sample_has_no_range():
    with pytest.raises(ValueError, match="at least 60"):
        iv.compare(days(70), swinging(70), np.full(70, 12.0))
    assert iv.compare(days(100), swinging(100), np.full(100, 12.0))["gap_low"] is None


def test_the_endpoint_stops_before_the_date_asked(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    monkeypatch.delenv("ENGINE_TOKEN", raising=False)
    table, last = walk(130, step=1, per_day=375)
    for symbol in ("NIFTY", "INDIAVIX"):
        Lake.from_env().write_bars(table, "nse", symbol, "1m")
    client = TestClient(app)
    ask = {"market": "nse", "symbol": "NIFTY", "before": str(last)}
    r = client.post("/markets/vix", json=ask)
    assert r.status_code == 200, r.text
    assert r.json()["all"]["days"] == 129 - 21 and r.json()["to"] < str(last)
    assert client.post("/markets/vix", json=ask | {"symbol": "BANKNIFTY"}).status_code == 422
