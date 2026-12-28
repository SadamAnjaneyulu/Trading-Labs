from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine import blocks15_volume_study as study
from engine import day_study as ds
from engine import next15_markets as m
from engine.lake import Lake

from test_next15_markets import grid

NIFTY = m.MARKETS["NIFTY"]


def said_volume(g, informative, seed=5):
    """days x slots of futures volume. Informative volume rises in the 15 minutes before a big block."""
    rng = np.random.default_rng(seed)
    v = np.exp(rng.normal(10, 0.3, g.o.shape))
    if informative:
        park = np.log(g.h / g.l) ** 2
        for k in range(3, NIFTY.slots - 2, 3):
            v[:, k - 3:k] *= (park[:, k:k + 3].sum(axis=1) / np.median(park) / 3)[:, None]
    return v


def test_volume_is_added_over_contracts_into_the_right_slots():
    day = date(2024, 1, 2)
    opens = datetime(2024, 1, 2, 3, 45, tzinfo=timezone.utc)
    t = pa.table({"session_date": pa.array([day] * 3, pa.date32()),
                  "ts": pa.array([opens, opens + timedelta(minutes=4), opens + timedelta(minutes=5)],
                                 pa.timestamp("us", tz="UTC")),
                  "volume": [1.0, 2.0, 4.0]})
    out = np.zeros((1, 75))
    study.add_volume(out, t, {day: 0})
    study.add_volume(out, t, {day: 0})
    assert out[0, :3].tolist() == [6.0, 8.0, 0.0]
    assert np.isnan(study.traded_days(out)).all()                    # two slots is not a traded day


def test_volume_inputs_use_only_what_had_traded():
    g = grid(200, slots=75)
    volume = said_volume(g, False)
    V, Y = study.volume_inputs(NIFTY, volume)
    day, bar = 150, 30
    other = volume.copy()
    other[day, bar:] *= 50
    other[day + 1:] *= 3
    V2, Y2 = study.volume_inputs(NIFTY, other)
    upto = bar - m.AHEAD + 1                                          # times up to `bar` bars closed
    np.testing.assert_allclose(V[day, :upto], V2[day, :upto])
    np.testing.assert_allclose(V[:day], V2[:day])
    assert Y[day, 0] == Y2[day, 0]
    assert not np.allclose(V[day, upto:], V2[day, upto:])


def results(informative):
    g = grid(700, slots=75)                                           # 2022 to late 2024
    empty = ds.to_days(pa.table({"session_date": pa.array([], pa.date32()), "ts": pa.array([], pa.timestamp("us", tz="UTC")),
                                 **{k: pa.array([], pa.float64()) for k in ("open", "high", "low", "close")}}))
    vix = {d: 15.0 for d in g.dates}
    return study.study(NIFTY, g, said_volume(g, informative), vix, empty, False)


def test_volume_that_leads_the_move_narrows_the_ranges_and_noise_does_not():
    good, noise = results(True), results(False)
    for r, passes in ((good, True), (noise, False)):
        all_ = {"NIFTY": r, "BANKNIFTY": r, "SENSEX": r, "nifty_later": r}
        v = study.verdict(all_, "volume", 1)
        assert v["passes"] is passes, v
    assert good["today"]["stays"]["80"]["blocks"] == good["volume"]["stays"]["80"]["blocks"] > 1000
    assert abs(noise["volume"]["over_today"]["gain"]) < 0.005


def test_days_from_the_held_back_date_are_never_fitted():
    g = grid(820, slots=75)
    after = np.array([d >= study.HELD_FROM for d in g.dates])
    assert after.any() and (~after).sum() > 500
    volume = said_volume(g, True)
    other = volume.copy()
    other[after] = said_volume(g, False, seed=8)[after]
    vix = {d: 15.0 for d in g.dates}
    inputs = lambda v: study.with_columns(study.bk.inputs(NIFTY, g, vix), *study.volume_inputs(NIFTY, v))
    a, b = (study.bk.line_said(inputs(v), ~after) for v in (volume, other))
    np.testing.assert_allclose(a[~after], b[~after])


def test_one_column_is_compared_on_its_days_only():
    loss = np.array([[1.0], [np.nan], [3.0]])
    out = study.compare(loss, loss / 2)
    assert out["days"] == 2 and out["gain"] == 1.0


def write(lake, market, symbol, dates, close, volume):
    """5 minute bars stored as the minute series: the study buckets by the clock."""
    n, S = close.shape
    ts = [datetime(d.year, d.month, d.day, 3, 45, tzinfo=timezone.utc) + timedelta(minutes=5 * j)
          for d in dates for j in range(S)]
    c = close.ravel()
    o = np.r_[c[0], c[:-1]]
    lake.write_bars(pa.table({"ts": pa.array(ts, pa.timestamp("us", tz="UTC")),
                              "session_date": pa.array([d for d in dates for _ in range(S)], pa.date32()),
                              "open": o, "high": np.maximum(o, c) * 1.0002, "low": np.minimum(o, c) * 0.9998,
                              "close": c, "volume": volume.ravel()}), market, symbol, "1m")


def test_the_whole_run_reads_the_lake_and_answers(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    lake = Lake(str(tmp_path))
    dates, d = [], date(2023, 3, 1)
    while d < date(2025, 10, 1):
        if d.weekday() < 5 and not date(2025, 1, 1) <= d < date(2025, 7, 1):
            dates.append(d)
        d += timedelta(days=1)
    for i, (market, symbol) in enumerate((("nse", "NIFTY"), ("nse", "BANKNIFTY"), ("bse", "SENSEX"))):
        g = grid(len(dates), seed=10 + i, slots=75)
        write(lake, market, symbol, dates, g.c, np.zeros_like(g.c))
        volume = said_volume(g, True)
        for expiry in ("2023-12-28", "2025-12-30"):
            write(lake, market, f"{symbol}_FUT_{expiry}", dates, g.c, volume / 2)
    vix = 15 * np.exp(np.random.default_rng(1).normal(0, 0.01, (len(dates), 75)))
    write(lake, "nse", "INDIAVIX", dates, vix, np.zeros_like(vix))
    closes, bars = study.vix_data(lake, "2025-09-01")
    assert max(closes) == bars.dates[-1] == date(2025, 8, 29)          # later days get their own VIX, not the last old one
    out = study.run(lake, True)
    assert set(out["verdict"]) == {"volume", "live_vix"}
    assert out["NIFTY"]["left_out_days"] <= 25 and out["NIFTY"]["days"] > 100
    assert out["nifty_later"]["days"] > 30
    assert out["verdict"]["volume"]["rules"]["1 beyond luck"]
    assert not out["verdict"]["live_vix"]["passes"]                   # noise
