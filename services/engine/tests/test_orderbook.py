"""Order book study against simulated daily files where the link between lean and return is known."""
import io
import re
import zipfile
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pytest
from fastapi.testclient import TestClient

from engine import binance, orderbook
from engine.api import app
from engine.lake import LakeError

UTC = timezone.utc
NOW = datetime(2026, 3, 10, 12, tzinfo=UTC)
START = date(2026, 1, 1)
DAYS = 40
T0 = int(datetime(2026, 1, 1, tzinfo=UTC).timestamp())
RNG = np.random.default_rng(3)
# lean[i] is in force from 5 minute i - 1 to i, so it is known at i and moves the bar that starts there.
LEAN = RNG.uniform(-0.5, 0.5, DAYS * 288 + 1)
STEPS = 0.001 * LEAN + RNG.normal(0, 0.0005, len(LEAN))
CLOSE = 100 * np.cumprod(1 + np.concatenate([[0], STEPS[1:-1]]))         # CLOSE[i]: price at grid i + 1


def zipped(text):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("x.csv", text)
    return 200, b.getvalue()


@pytest.fixture
def feed(monkeypatch, tmp_path):
    state = {"missing": set(), "calls": []}

    def get(url, fields=None):
        state["calls"].append(url)
        if m := re.search(r"/daily/bookDepth/BTCUSDT/BTCUSDT-bookDepth-([\d-]+)\.zip$", url):
            day = (date.fromisoformat(m[1]) - START).days
            if not 0 <= day < DAYS or m[1] in state["missing"]:
                return 404, b""
            out = ["timestamp,percentage,depth,notional"]
            for s in range(8, 86400, 30):
                lean = LEAN[day * 288 + s // 300 + 1]
                at = datetime.fromtimestamp(T0 + day * 86400 + s, UTC).strftime("%Y-%m-%d %H:%M:%S")
                for p, k in ((-1, 1), (1, 1), (-0.2, 0), (0.2, 0)):
                    if p in (-0.2, 0.2) and day < 5:
                        continue                                    # older files have no 0.2% band
                    out.append(f"{at},{p:.2f},{100 * (1 - np.sign(p) * lean * k)},1")
            return zipped("\n".join(out))
        if m := re.search(r"/daily/klines/BTCUSDT/5m/BTCUSDT-5m-([\d-]+)\.zip$", url) or re.search(r"/monthly/klines/BTCUSDT/5m/BTCUSDT-5m-([\d-]+)\.zip$", url):
            monthly = "/monthly/" in url
            d = date.fromisoformat(m[1] + ("-01" if monthly else ""))
            end = binance._next_month(d) if monthly else d + timedelta(days=1)
            i = np.arange((d - START).days * 288, (end - START).days * 288)
            i = i[(i >= 0) & (i < DAYS * 288)]
            return zipped("\n".join(f"{(T0 + k * 300) * 1000},{CLOSE[k]},{CLOSE[k]},{CLOSE[k]},{CLOSE[k]},1,0,0,0,0,0,0" for k in i.tolist())) if len(i) else (404, b"")
        return 404, b""

    monkeypatch.setattr(binance, "_get", get)
    monkeypatch.setattr(binance.tempfile, "gettempdir", lambda: str(tmp_path))
    return state


def study(end=START + timedelta(days=DAYS - 1), start=START, symbol="BTCUSDT"):
    return orderbook.order_book_study(symbol, start, end, now=NOW)


def test_finds_the_planted_link_and_only_there(feed):
    r = study()
    cell = {(x["band_pct"], x["horizon_minutes"]): x for x in r["rows"]}
    link = cell[1.0, 5]
    assert link["corr"] > 0.4 and link["passes"] and link["first_half"] > 0.3 and link["second_half"] > 0.3
    assert link["fifths_bps"] == sorted(link["fifths_bps"]) and link["fifths_bps"][4] == pytest.approx(4, abs=0.6)
    assert link["n"] == DAYS * 288 - 1                              # the last sample has no later price
    assert cell[1.0, 240]["independent"] == (DAYS * 288 - 48) // 48
    assert all(cell[0.2, h]["corr"] is None for h in orderbook.HORIZONS)     # a book that never leans says nothing
    assert cell[0.2, 5]["n"] == (DAYS - 5) * 288 - 1
    assert r["tests"] == 4 and r["strict_t"] == pytest.approx(2.498, abs=0.01)


def test_the_lean_is_never_read_early(feed):
    """If the lean were taken one step late, the planted link would vanish into the past return."""
    grid, bands = orderbook._day("BTCUSDT", START)
    assert grid[0] == T0 + 300 and grid[-1] == T0 + 86400
    assert np.allclose(bands[1.0], LEAN[1:289])


def test_missing_days_leave_gaps(feed):
    feed["missing"] = {"2026-01-10", "2026-01-11"}
    r = study()
    assert r["missing_days"] == ["2026-01-10", "2026-01-11"]
    assert r["rows"][4]["n"] == (DAYS - 2) * 288 - 1


def test_old_snapshots_are_not_used(feed, monkeypatch):
    monkeypatch.setattr(orderbook, "MAX_AGE", 10)                   # the last one before each sample is 22 s old
    assert np.isnan(orderbook._day("BTCUSDT", START)[1][1.0]).all()


@pytest.mark.parametrize("kw, message", [
    ({"symbol": "btcusdt"}, "capitals"),
    ({"symbol": "NOPE"}, "no order book history"),
    ({"start": date(2022, 12, 31)}, "starts on 2023-01-01"),
    ({"end": date(2026, 3, 10)}, "2026-03-09"),
    ({"end": date(2025, 12, 1)}, "before start"),
    ({"start": date(2025, 1, 1)}, "limit is 120"),
])
def test_refuses_what_it_cannot_answer(feed, kw, message):
    with pytest.raises(LakeError, match=message):
        study(**kw)


def test_endpoint(feed):
    c = TestClient(app)
    r = c.post("/research/order-book", json={"symbol": "BTCUSDT", "start": "2026-01-01", "end": "2026-01-09"})
    assert r.status_code == 200 and r.json()["days"] == 9
    assert c.post("/research/order-book", json={"symbol": "BTCUSDT", "start": "2020-01-01", "end": "2020-01-02"}).status_code == 422
