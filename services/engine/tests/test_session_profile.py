from datetime import date, datetime, time, timedelta, timezone
from math import log

import numpy as np
import pyarrow as pa
import pytest
from fastapi.testclient import TestClient

from engine.api import app
from engine.lake import Lake
from engine.session_profile import IST, session_profile

DAY = date(2026, 4, 1)
TIMESTAMP = pa.timestamp("us", tz="UTC")


def bars(days, india=True, *, missing=None, duplicate=None, extra=False, widths=None):
    opens_at, minutes = (time(9, 15), 375) if india else (time.min, 1440)
    zone = IST if india else timezone.utc
    stamps, opens, highs, lows, closes = [], [], [], [], []
    for index, day in enumerate(days):
        opening = datetime.combine(day, opens_at, zone)
        first = -1 if extra else 0
        last = minutes + 1 if extra else minutes
        for minute in range(first, last):
            if day == missing and minute == 50:
                continue
            offset = 49 if day == duplicate and minute == 50 else minute
            stamps.append(opening + timedelta(minutes=offset))
            if widths is not None:
                width = widths[index]
                opens.append(100)
                highs.append(100 + width)
                lows.append(100 - width)
                closes.append(100)
            else:
                opens.append(100 if minute == 0 else 110)
                highs.append(120 if minute == 0 else 111)
                lows.append(90 if minute == 0 else 109)
                closes.append(110)
    return pa.table({
        "ts": pa.array(stamps, type=TIMESTAMP),
        "open": opens, "high": highs, "low": lows, "close": closes,
    })


def test_regular_sessions_use_open_then_completed_closes_and_only_future_extremes():
    days = [DAY + timedelta(days=i) for i in range(23)]
    before = days[-1]
    result = session_profile(bars(days, missing=days[0], duplicate=days[1], extra=True), "nse", before)
    assert result["first"] == days[2].isoformat()
    assert result["last"] == days[-2].isoformat()
    assert result["sessions"] == 20
    points = result["points"]
    assert len(points) == 376
    assert points[0] == {"low": pytest.approx(-0.1), "high": pytest.approx(0.2), "rv50": 0, "coverage": None}
    assert points[1] == {
        "low": pytest.approx(-1 / 110), "high": pytest.approx(1 / 110),
        "rv50": pytest.approx(log(1.1)), "coverage": None,
    }
    assert points[-1] == {"low": 0, "high": 0, "rv50": pytest.approx(log(1.1)), "coverage": None}


def test_low_and_high_quantiles_and_past_only_joint_coverage():
    days = [DAY + timedelta(days=i) for i in range(30)]
    widths = [1] * 20 + list(range(2, 12))
    result = session_profile(bars(days, widths=widths), "bse", days[-1] + timedelta(days=1))
    expected_width = np.quantile(widths, 0.9) / 100
    assert result["points"][150] == {
        "low": pytest.approx(-expected_width), "high": pytest.approx(expected_width), "rv50": 0,
        "coverage": 0,
    }
    assert result["points"][-1]["coverage"] == 1


@pytest.mark.parametrize("market", ["binance", "binance-perp"])
def test_crypto_covers_utc_day_and_keeps_latest_sixty_complete_sessions(market):
    days = [DAY + timedelta(days=i) for i in range(62)]
    result = session_profile(bars(days, india=False), market, days[-1])
    assert result["sessions"] == 60
    assert result["first"] == days[1].isoformat()
    assert result["last"] == days[-2].isoformat()
    assert len(result["points"]) == 1441
    assert result["points"][0]["coverage"] == 1


def test_route_loads_one_minute_bars_with_local_date_bounds(monkeypatch):
    days = [DAY + timedelta(days=i) for i in range(20)]
    before = days[-1] + timedelta(days=1)
    client = TestClient(app)
    body = {"market": "nse", "symbol": "NIFTY", "before": before.isoformat()}

    class Feed:
        def read_bars(self, market, symbol, timeframe, start, end):
            assert (market, symbol, timeframe) == ("nse", "NIFTY", "1m")
            assert datetime.fromisoformat(start) == datetime.combine(before - timedelta(days=100), time.min, IST)
            assert datetime.fromisoformat(end) == datetime.combine(before, time.min, IST)
            return bars(days)

    monkeypatch.setattr(Lake, "from_env", Feed)
    response = client.post("/options/session-profile", json=body)
    assert response.status_code == 200, response.text
    assert response.json()["sessions"] == 20
    assert client.post("/options/session-profile", json=body | {"market": "cme"}).status_code == 422
    assert client.post("/options/session-profile", json=body | {"before": "2026-04-31"}).status_code == 422


def test_insufficient_complete_sessions():
    with pytest.raises(ValueError, match="20 complete one-minute sessions, found 1"):
        session_profile(bars([DAY]), "nse", DAY + timedelta(days=1))
