import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pytest

from engine import next15 as live
from engine import next15_study as nx
from engine import desk15_study as desk
from engine import day_study as ds

from test_day_study import days
from test_desk15_study import vix_for

BARS, LAST = 30, 699


def minutes(d, day, bars):
    """Five one-minute rows a slot that make up that day's 5 minute bars."""
    out = []
    for j in range(bars):
        o, h, l, c = d.o[day, j], d.h[day, j], d.l[day, j], d.c[day, j]
        rows = [(o, o, o, o), (o, h, o, h), (h, h, l, l), (l, c, l, c), (c, c, c, c)]
        out += [(5 * j + i, *row) for i, row in enumerate(rows)]
    return out


def first(d, n):
    return ds.Days(d.dates[:n], d.o[:n], d.h[:n], d.l[:n], d.c[:n], d.bars[:n])


@pytest.fixture(scope="module")
def data():
    d = days(LAST + 1)
    return d, vix_for(d)


def read(d, vix, day=LAST, bars=BARS, frozen=None):
    return live.reading(first(d, day), vix, d.dates[day], minutes(d, day, bars), frozen or d.dates[day])


def test_the_live_reading_is_what_the_study_would_have_said(data):
    d, vix = data
    day, i = d.n - 1, nx.TIMES.index(BARS)
    out = read(d, vix)
    t = nx.table(d, vix)
    fitted = nx.fit(t["X"][:day][np.isfinite(t["X"][:day]).all(axis=2) & np.isfinite(t["y"]["up"][:day])],
                    t["y"]["up"][:day][np.isfinite(t["X"][:day]).all(axis=2) & np.isfinite(t["y"]["up"][:day])])
    assert out["up"]["chance"] == pytest.approx(float(nx.chance(fitted, t["X"][day, i][None])[0]), rel=1e-9)
    assert out["up"]["usually"] == pytest.approx(t["base"]["up"][day, i], rel=1e-9)
    record = nx.score(nx.walk(t["X"][:day], t["y"]["up"][:day]), t["y"]["up"][:day], t["base"]["up"][:day])
    assert out["up"]["high"] == record["highest_tenth"] and out["up"]["days"] == record["days"]
    size = desk.size_inputs(d, ds.morning(d, ds.shape(d), np.array([vix[x] for x in d.dates])))
    assert out["against_usual"] > 0
    assert out["as_at"] == "11:45" and out["until"] == "12:00" and not out["final"]
    assert out["price"] == pytest.approx(d.c[day, BARS - 1])
    for r, n in zip(out["ranges"], (1, 2)):
        assert r["sd"] == n and r["low"] < out["price"] < r["high"] and 0 < r["inside"] <= r["of"]
    assert out["sd_points"] == pytest.approx(out["ranges"][0]["high"] - out["price"])
    assert size["X"][day, i, 1] == pytest.approx(np.log(size["usual"][day, i]))


def test_the_size_is_the_study_line_fitted_on_earlier_days(data):
    d, vix = data
    day, i = d.n - 1, nx.TIMES.index(BARS)
    out = read(d, vix)
    morning = ds.morning(d, ds.shape(d), np.array([vix[x] for x in d.dates]))
    size = desk.size_inputs(d, morning)
    v, X = size["v"][:day], size["X"][:day]
    ok = np.isfinite(X).all(axis=2) & np.isfinite(v)
    beta, spread = desk.fit_line(X[ok], np.log(v[ok]))
    raw = desk.walk_line(X, np.log(v))[:, i]
    mine = np.exp(size["X"][day, i] @ beta + spread / 2)
    said = mine * np.nanmean(v[:, i] / raw)
    assert out["against_usual"] == pytest.approx(np.sqrt(said / size["usual"][day, i]), rel=1e-9)


def test_held_back_days_and_later_bars_are_not_learned_from(data):
    d, vix = data
    lock = d.dates[650]
    plain = read(d, vix, frozen=lock)
    wild = d.c.copy()
    wild[651:698] *= np.exp(np.random.default_rng(1).normal(0, 0.02, (47, 75)))
    other = ds.Days(d.dates, d.o, np.maximum(d.h, wild), np.minimum(d.l, wild), wild, d.bars)
    changed = read(other, vix, frozen=lock)
    assert changed["fitted_to"] == plain["fitted_to"] == d.dates[649].isoformat()
    assert changed["up"]["high"] == plain["up"]["high"] and changed["up"]["days"] == plain["up"]["days"]
    assert [r["inside"] for r in changed["ranges"]] == [r["inside"] for r in plain["ranges"]]


def test_corrected_history_is_fitted_again(data):
    d, vix = data
    before = read(d, vix)
    fixed = {x: (v + 3 if x < d.dates[300] else v) for x, v in vix.items()}   # no close changes
    after = read(d, fixed)
    live._FITS.clear()
    assert after == read(d, fixed)
    assert after["up"] != before["up"]


def test_times_it_will_not_read(data):
    d, vix = data
    for bars in (1, 2):
        with pytest.raises(ValueError, match="09:30"):
            read(d, vix, bars=bars)
    with pytest.raises(ValueError, match="09:15"):
        live.today_bars(minutes(d, LAST, 10)[5:])
    late = read(d, vix, bars=75)
    assert late["final"] and late["as_at"] == "15:00" and late["until"] == "15:15"


def test_the_route(data, monkeypatch):
    from fastapi.testclient import TestClient
    from engine import morning
    from engine.api import app
    d, vix = data
    day = d.n - 1
    monkeypatch.setattr(morning, "_stored", lambda today: (first(d, day), vix))
    midnight = datetime.combine(d.dates[day], datetime.min.time(), timezone.utc).timestamp()
    opening = int(midnight + ds.OPEN_UTC) * 1000
    body = {"today": d.dates[day].isoformat(), "frozen_before": d.dates[day].isoformat(),
            "bars": [{"at": opening + 60_000 * m, "open": o, "high": h, "low": l, "close": c}
                     for m, o, h, l, c in minutes(d, day, BARS)]}
    r = TestClient(app).post("/markets/next15", json=body)
    assert r.status_code == 200, r.text
    assert r.json()["as_at"] == "11:45"
    made = r.json()["made"]                  # what the forecast record keeps beside each forecast
    assert made["engine"] and len(made["inputs"]) == 64


@pytest.mark.parametrize("module", ["morning", "next15", "straddle_study", "api"])
def test_each_module_imports_on_its_own(module):
    subprocess.run([sys.executable, "-c", f"import engine.{module}"], check=True, cwd=Path(__file__).parents[1])
