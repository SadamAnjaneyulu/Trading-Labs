from datetime import date, datetime, time, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest
from fastapi.testclient import TestClient

from engine import nextday as nd
from engine import outlook as o
from engine.api import app
from engine.lake import Lake

IST = timezone(timedelta(hours=5, minutes=30))


def walk(days=160, seed=1, step=5, per_day=75, drop=()):
    """A random walk, so no level in it can truly hold better than chance."""
    rng = np.random.default_rng(seed)
    price, cols = 1000.0, {k: [] for k in ("ts", "session_date", "open", "high", "low", "close", "volume", "open_interest")}
    day = date(2025, 1, 1)
    made = 0
    while made < days:
        day += timedelta(days=1)
        if day.weekday() > 4:
            continue
        made += 1
        opening = datetime.combine(day, time(9, 15), IST)
        price *= 1 + rng.normal(0, 0.004)
        for i in range(10 if made in drop else per_day):
            path = price * np.exp(np.cumsum(rng.normal(0, 0.0004, 5)))
            cols["ts"].append(opening + timedelta(minutes=step * i))
            cols["session_date"].append(day)
            cols["open"].append(price)
            cols["high"].append(max(price, path.max()))
            cols["low"].append(min(price, path.min()))
            cols["close"].append(path[-1])
            cols["volume"].append(0)
            cols["open_interest"].append(0)
            price = path[-1]
    cols["ts"] = pa.array(cols["ts"], pa.timestamp("us", tz="UTC"))
    cols["session_date"] = pa.array(cols["session_date"], pa.date32())
    return pa.table(cols), day


def test_sessions_leave_out_short_days_and_anything_from_the_cutoff():
    table, last = walk(80, drop={10})
    s = o.Sessions(table, 5, last)
    assert s.n == 78 and s.dropped == 1 and s.dates[-1] < str(last)
    assert s.by_volume is False


def test_hold_and_break_are_read_from_bar_order():
    high = np.array([[10.0, 10.0, 8.0], [10.0, 11.5, 9.0], [10.2, 9.9, 9.9], [9.0, 9.0, 9.0]])
    low = np.array([[9.5, 8.5, 7.0], [9.5, 8.5, 8.0], [9.6, 9.6, 9.6], [8.0, 8.0, 8.0]])
    level, barrier = np.full(4, 10.0), np.full(4, 1.0)
    # held; both in one bar counts as broke; touched but neither; never touched
    assert o.outcomes(high, low, level, barrier) == (1, 1, 1)


def test_levels_use_only_earlier_sessions():
    table, last = walk(120)
    s = o.Sessions(table, 5, last + timedelta(days=1))
    full = o.level_table(s, 5)
    cut = o.Sessions(table, 5, date.fromisoformat(s.dates[90]))
    short = o.level_table(cut, 5)
    for key in o.LEVELS:
        assert np.allclose(full[key][5:91], short[key][5:91], equal_nan=True), key


def test_a_random_walk_shows_no_level_that_beats_random_lines():
    table, last = walk(250, seed=3)
    s = o.Sessions(table, 5, last + timedelta(days=1))
    rows = o.levels(s, 5)
    assert [r["key"] for r in sorted(rows, key=lambda r: r["key"])] == sorted(o.LEVELS)
    assert all(r["verdict"] != "better" for r in rows)
    tested = [r for r in rows if r["rate"] is not None and r["random"] is not None]
    assert tested and all(r["resolved"] >= o.MIN_TOUCHES and r["held"] <= r["resolved"] <= r["touches"] <= r["days"] for r in tested)


def test_a_level_that_really_holds_is_found():
    table, last = walk(250, seed=3)
    s = o.Sessions(table, 5, last + timedelta(days=1))
    # Each day's own high, which no real level could know, turns price back by construction.
    out = o.test_level(s, np.r_[s.H, np.nan] - 1e-6, 20, np.random.default_rng(1))
    assert out["rate"] == 1 and out["random"] < 0.7 and out["p"] <= o.BAR


def test_ranges_widen_with_confidence_and_report_how_often_they_held():
    table, last = walk(250)
    s = o.Sessions(table, 5, last + timedelta(days=1))
    out = o.ranges(s)
    for span in ("day", "week"):
        rows = out[span]["rows"]
        assert rows[0]["width"] < rows[1]["width"] < rows[2]["width"]
        assert rows[1]["low"] < s.C[-1] < rows[1]["high"]
        checked = rows[1]["checked"]
        assert 0.6 < checked["inside"] / checked["of"] <= 1
    assert out["week"]["n"] == len(range(s.n - 5, 21, -5))


def test_both_sides_of_a_range_hold_together_as_often_as_said():
    rng = np.random.default_rng(9)
    up, down = np.abs(rng.normal(0, 1, 4000)), np.abs(rng.normal(0, 1, 4000))
    u, d = o.reach(up, down, 0.8)
    assert ((up <= u) & (down <= d)).mean() == pytest.approx(0.8, abs=0.01)
    assert u > np.quantile(up, 0.8) and d > np.quantile(down, 0.8)


def test_probabilities_carry_their_counts():
    table, last = walk(200)
    s = o.Sessions(table, 5, last + timedelta(days=1))
    p = o.probabilities(s, crypto=False)
    for row in p["day"]:
        assert row["all"]["k"] <= row["all"]["n"] and row["like"]["n"] <= row["all"]["n"]
    assert p["day"][0]["all"]["n"] == s.n - 20
    assert len(o.probabilities(s, crypto=True)["day"]) == len(p["day"]) - 2


def test_forecasts_use_only_earlier_days():
    var = np.exp(np.random.default_rng(5).normal(-9, 0.5, 200))
    full = nd.har_forecast(var)
    for t in (100, 150):
        assert nd.har_forecast(var[:t])[t] == pytest.approx(full[t])
    for name, forecast in nd.simple_forecasts(var).items():
        assert nd.simple_forecasts(var[:120])[name][120] == pytest.approx(forecast[120]), name
    assert np.isnan(full[:nd.HAR_START + nd.HAR_WARM - 1]).all()


def test_har_beats_simple_guesses_when_volatility_really_clusters():
    rng = np.random.default_rng(11)
    log = np.zeros(900)
    for t in range(1, 900):
        log[t] = 0.7 * log[t - 1] + 0.25 * log[max(0, t - 5):t].mean() + rng.normal(0, 0.4)
    var = np.exp(log - 9)
    days = np.arange(100, 900)
    ours = nd.qlike(var[days], nd.har_forecast(var)[days]).mean()
    for name, forecast in nd.simple_forecasts(var).items():
        assert ours < nd.qlike(var[days], forecast[days]).mean(), name


def test_reach_levels_are_reached_about_as_often_as_said():
    table, last = walk(400, seed=8)
    s = o.Sessions(table, 5, last + timedelta(days=1))
    var, _ = nd.day_variance(s)
    _, sigma = nd.volatility(s, var, None, 252)
    out = nd.reach_levels(s, sigma)
    assert [r["side"] for r in out["rows"]] == ["above"] * 3 + ["below"] * 3
    assert [r["chance"] for r in out["rows"]] == [0.10, 0.25, 0.5, 0.5, 0.25, 0.10]
    for r in out["rows"]:
        assert r["of"] > 200 and r["reached"] / r["of"] == pytest.approx(r["chance"], abs=0.08)
    assert [r["price"] for r in out["rows"]] == sorted((r["price"] for r in out["rows"]), reverse=True)


def test_a_random_walk_shows_no_intraday_momentum():
    table, last = walk(300, seed=12)
    s = o.Sessions(table, 5, last + timedelta(days=1))
    rows = nd.intraday_momentum(s, 5)
    assert len(rows) == 2 and all(r["n"] > 250 and not r["better"] for r in rows)
    assert nd._coin(60, 60) < 1e-17 and nd._coin(0, 60) == pytest.approx(1)


def test_gaps_and_the_window_carry_their_counts():
    table, last = walk(200)
    s = o.Sessions(table, 5, last + timedelta(days=1))
    var, gap = nd.day_variance(s)
    _, sigma = nd.volatility(s, var, None, 252)
    rows = nd.gap_study(s, gap, sigma)
    assert all(0 <= r["carried"] <= r["n"] and 0 <= r["filled"] <= r["n"] for r in rows) and sum(r["n"] for r in rows) > 0
    one, quarter = nd.window_read(s, var, 1, 252), nd.window_read(s, var, 63, 252)
    assert one["straightness"] is None and one["high"] == s.H[-1] and one["runs"] == s.n - 1
    assert quarter["low"] == s.L[-63:].min() and quarter["change"] == pytest.approx(s.C[-1] / s.C[-64] - 1)
    assert 0 <= quarter["vol_rank"] <= 1 and 0 <= quarter["close_at"] <= 1


def test_india_vix_is_used_and_scored_when_stored(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    table, last = walk(130, step=1, per_day=375)
    Lake.from_env().write_bars(table, "nse", "NIFTY", "1m")
    s, _ = o.load("nse", "NIFTY", last + timedelta(days=1))
    assert o.india_vix("nse", "NIFTY", s) is None
    level = 12 + np.sin(np.arange(table.num_rows) / 900)
    vix = table.set_column(table.schema.get_field_index("open"), "open", pa.array(level))
    for name in ("high", "low", "close"):
        vix = vix.set_column(vix.schema.get_field_index(name), name, pa.array(level))
    Lake.from_env().write_bars(vix, "nse", "INDIAVIX", "1m")
    values = o.india_vix("nse", "NIFTY", s)
    assert np.isfinite(values[:s.n]).all() and o.india_vix("nse", "BANKNIFTY", s) is None
    out = o.outlook(s, 5, False, 5, values)
    assert out["forecast"]["model"] == "HAR with implied volatility"
    assert out["forecast"]["against"][0]["name"] == "HAR without implied volatility"
    assert out["implied"]["of"] == s.n - 1 and out["implied"]["move"] == pytest.approx(values[s.n - 1] / 100 / 252 ** 0.5)


def test_price_monte_carlo_offers_four_checked_methods():
    close = 100 * np.exp(np.cumsum(np.random.default_rng(2).normal(0, 0.01, 400)))
    out = o.price_monte_carlo(close, 5, paths=2000)
    assert [m["key"] for m in out["methods"]] == list(o.METHODS)
    for m in out["methods"]:
        assert len(m["bands"]["p50"]) == 6 and m["end"]["p5"] < close[-1] < m["end"]["p95"]
        assert 0.55 < m["checked"]["inside"] / m["checked"]["of"] <= 1
    with pytest.raises(ValueError):
        o.price_monte_carlo(close[:50], 5)


def test_trade_monte_carlo_keeps_the_total_when_only_the_order_changes():
    pnl = np.random.default_rng(4).normal(10, 100, 120)
    out = o.trade_monte_carlo(pnl, 100_000, runs=500)
    by = {m["key"]: m for m in out["methods"]}
    total = pnl.sum() / 1000
    assert by["reshuffle"]["return_pct"]["p5"] == pytest.approx(total) == pytest.approx(out["actual"]["return_pct"])
    assert by["bootstrap"]["return_pct"]["p5"] < by["bootstrap"]["return_pct"]["p95"]
    assert len(by["skip"]["bands"]["p50"]) == len(out["at"]) and out["at"][-1] == 120
    with pytest.raises(ValueError):
        o.trade_monte_carlo(pnl[:5], 100_000)


def test_endpoints_read_the_lake(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    monkeypatch.delenv("ENGINE_TOKEN", raising=False)
    table, last = walk(130, step=1, per_day=375)
    Lake.from_env().write_bars(table, "nse", "NIFTY", "1m")
    client = TestClient(app)
    ask = {"market": "nse", "symbol": "NIFTY", "before": str(last + timedelta(days=1))}
    r = client.post("/markets/outlook", json=ask | {"days": 4})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["sessions"] == 130 and body["bar_minutes"] == 5 and len(body["bars"]) == 4 * 75
    mc = client.post("/markets/montecarlo", json=ask | {"horizon": 5}).json()
    assert mc["garch_needs"] == 250 and [m["key"] for m in mc["methods"]] == ["normal", "bootstrap", "block"]
    assert client.post("/markets/outlook", json=ask | {"market": "made-up"}).status_code == 422
    r = client.post("/research/trade-monte-carlo", json={"pnl": [5.0, -3.0] * 10, "capital": 1000})
    assert r.status_code == 200 and r.json()["trades"] == 20


def test_volatility_and_price_paths_reach_the_last_finished_session(tmp_path, monkeypatch):
    """The stored days end where the last download did; finished sessions sent with the request are added."""
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    monkeypatch.delenv("ENGINE_TOKEN", raising=False)
    table, last = walk(301, step=1, per_day=375)
    days = table["session_date"].to_pylist()
    previous = max(d for d in days if d < last)
    Lake.from_env().write_bars(table.filter(pa.array([d < last for d in days])), "nse", "NIFTY", "1m")
    rows = [r for r in table.to_pylist() if r["session_date"] >= previous]      # the newest stored day joins them up
    recent = [{"at": int(r["ts"].timestamp() * 1000), **{k: r[k] for k in ("open", "high", "low", "close")}} for r in rows]
    client = TestClient(app)
    ask = {"market": "nse", "symbol": "NIFTY", "before": str(last + timedelta(days=1))}
    for path, extra in (("/markets/garch", {"ahead": 10}), ("/markets/montecarlo", {"horizon": 5})):
        stored = client.post(path, json=ask | extra)
        topped = client.post(path, json=ask | extra | {"recent": recent})
        assert stored.status_code == 200 and topped.status_code == 200, stored.text + topped.text
        assert stored.json()["last"] == str(previous) and topped.json()["last"] == str(last)
        held = client.post(path, json=ask | extra | {"before": str(last), "recent": recent}).json()
        assert held["last"] == str(previous)                                    # a held back day is not let in
