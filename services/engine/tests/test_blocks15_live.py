import numpy as np
import pytest

from engine import blocks15_live as live
from engine import day_study as ds

from test_day_study import days
from test_desk15_study import vix_for
from test_next15 import first, minutes

LAST = 449


@pytest.fixture(scope="module")
def data():
    d = days(LAST + 1)
    return d, vix_for(d)


def read(d, vix, upto, frozen=None, rows=None):
    """The reading when `upto` minutes of the last day have printed."""
    rows = minutes(d, LAST, 75) if rows is None else rows
    return live.reading(first(d, LAST), vix, d.dates[LAST], [x for x in rows if x[0] < upto],
                        frozen or d.dates[LAST])


def bands(out):
    return [(b["from"], b["price"], b["ranges"]) for b in out["blocks"]]


def test_a_block_is_there_from_its_start_and_never_moves(data):
    d, vix = data
    opening = read(d, vix, 1)
    assert [(b["from"], b["to"], b["done"]) for b in opening["blocks"]] == [("09:15", "09:30", False)]
    assert opening["blocks"][0]["price"] == pytest.approx(d.o[LAST, 0])
    assert [b["from"] for b in read(d, vix, 14)["blocks"]] == ["09:15"]
    started = read(d, vix, 15)                                      # the 09:29 minute is in: 09:30 starts
    assert [b["from"] for b in started["blocks"]] == ["09:15", "09:30"] and started["blocks"][0]["done"]
    assert bands(read(d, vix, 29))[:2] == bands(started)
    end = read(d, vix, 375)
    assert len(end["blocks"]) == 25 and end["blocks"][-1]["to"] == "15:30" and all(b["done"] for b in end["blocks"])
    assert bands(end)[:2] == bands(started)


def test_what_printed_after_a_block_started_cannot_move_it(data):
    d, vix = data
    rows = minutes(d, LAST, 75)
    wild = [x if x[0] < 45 else (x[0], x[1] * 1.01, x[2] * 1.02, x[3] * 0.98, x[4] * 1.01) for x in rows]
    a, b = read(d, vix, 75, rows=rows), read(d, vix, 75, rows=wild)
    assert bands(a)[:4] == bands(b)[:4] and bands(a)[4:] != bands(b)[4:]
    assert a["blocks"][3]["seen"] != b["blocks"][3]["seen"]


def test_wider_chances_give_wider_ranges_around_the_price(data):
    d, vix = data
    out = read(d, vix, 100)
    for block in out["blocks"]:
        for kind in ("ends", "stays"):
            r = block["ranges"][kind]
            assert r["70"]["high"] < r["80"]["high"] < r["90"]["high"] and r["70"]["low"] < block["price"]
        assert block["ranges"]["stays"]["80"]["points"] > block["ranges"]["ends"]["80"]["points"]
    for level in ("70", "80", "90"):
        assert abs(out["record"]["ends"][level]["ended_inside"] - int(level) / 100) < 0.05
        assert abs(out["record"]["stays"][level]["stayed_inside"] - int(level) / 100) < 0.05


def test_the_saved_model_is_not_refitted_on_later_days(data, monkeypatch):
    d, vix = data
    monkeypatch.setattr(live, "FITTED_BEFORE", d.dates[400])
    saved = read(d, vix, 100, frozen=d.dates[400])
    for lock in (d.dates[420], d.dates[LAST]):
        later = read(d, vix, 100, frozen=lock)
        assert bands(later) == bands(saved) and later["record"] == saved["record"]
        assert later["fitted_to"] == d.dates[399].isoformat()


def test_held_back_days_are_not_counted(data):
    d, vix = data
    lock = d.dates[400]
    plain = read(d, vix, 30, frozen=lock)
    c = d.c.copy()
    c[401:420] *= np.exp(np.random.default_rng(1).normal(0, 0.02, (19, 75)))
    other = ds.Days(d.dates, d.o, np.maximum(d.h, c), np.minimum(d.l, c), c, d.bars)
    changed = read(other, vix, 30, frozen=lock)
    assert changed["record"] == plain["record"] and changed["fitted_to"] == d.dates[399].isoformat()


def test_times_it_will_not_read(data):
    d, vix = data
    with pytest.raises(ValueError, match="09:15"):
        live.today_rows(minutes(d, LAST, 10)[5:])
    with pytest.raises(ValueError, match="gaps"):
        live.today_rows([x for x in minutes(d, LAST, 30) if not 30 <= x[0] < 90])
    with pytest.raises(ValueError, match="ends on"):
        live.reading(first(d, 300), vix, d.dates[LAST], minutes(d, LAST, 3), d.dates[LAST])


def test_the_route(data, monkeypatch):
    from datetime import datetime, timezone

    from fastapi.testclient import TestClient

    from engine import morning
    from engine.api import app
    d, vix = data
    monkeypatch.setattr(morning, "_stored", lambda today: (first(d, LAST), vix))
    opening = datetime.combine(d.dates[LAST], datetime.min.time(), timezone.utc).timestamp() + ds.OPEN_UTC
    bars = [{"at": int((opening + 60 * x) * 1000), "open": o, "high": h, "low": l, "close": c}
            for x, o, h, l, c in minutes(d, LAST, 4)]
    body = {"today": str(d.dates[LAST]), "frozen_before": str(d.dates[LAST]), "bars": bars, "symbol": "NIFTY"}
    got = TestClient(app).post("/markets/blocks15", json=body)
    assert got.status_code == 200 and [b["from"] for b in got.json()["blocks"]] == ["09:15", "09:30"]
