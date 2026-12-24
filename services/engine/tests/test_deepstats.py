"""Deeper statistics: hand checked strategy stats and known processes for the market tests."""
import json
import math
from datetime import date, datetime, timezone

import numpy as np
import pyarrow as pa
from fastapi.testclient import TestClient

from engine.deepstats import half_life, hurst, series_stats, session_closes, strategy_stats, variance_ratio
from engine.lake import BARS_SCHEMA, Lake
from engine.trades import Trade
from test_golden import EX, random_walk


def test_sortino_kelly_and_tails_by_hand():
    b = random_walk(3, sessions=10, per=5)
    d = list(b.session_date)
    # three consecutive sessions on weekdays: daily returns 1%, -0.5%, 2% on 10,000
    trades = [Trade(d[1], "", 100.0), Trade(d[2], "", -50.0), Trade(d[3], "", 200.0)]
    assert all(x.weekday() < 5 for x in d[1:4]) and (d[3] - d[1]).days == 2
    s = strategy_stats(trades, b, 10_000, 252)
    r = np.array([0.01, -0.005, 0.02])
    assert math.isclose(s["sortino"], r.mean() / math.sqrt((0.005 ** 2) / 3) * math.sqrt(252), rel_tol=1e-5)
    assert math.isclose(s["kelly_win_loss"], 2 / 3 - (1 / 3) / 3, rel_tol=1e-5)          # W 2/3, R 150/50
    assert math.isclose(s["kelly_leverage"], r.mean() / r.var(ddof=1), rel_tol=1e-5)
    assert s["worst_day_pct"] == -0.5 and s["best_day_pct"] == 2.0


def test_beta_of_a_strategy_that_is_twice_the_market():
    b = random_walk(5, sessions=40, per=5)
    days, closes = session_closes(b)
    trades = [Trade(days[i], "", 2 * 50_000 * (closes[i] / closes[i - 1] - 1)) for i in range(1, len(days))]
    s = strategy_stats(trades, b, 50_000, 252)
    assert math.isclose(s["beta"], 2.0, rel_tol=1e-6) and math.isclose(s["correlation"], 1.0, rel_tol=1e-6)
    assert s["beta_sessions"] == len(days) - 1


def test_market_tests_tell_random_walk_mean_reversion_and_trend_apart():
    rng = np.random.default_rng(1)
    rw = np.cumsum(rng.normal(0, 1, 20_000))
    ou = np.zeros(20_000)
    for i in range(1, 20_000):
        ou[i] = 0.95 * ou[i - 1] + rng.normal()
    trend = np.cumsum(np.convolve(rng.normal(0, 1, 20_100), np.ones(20) / 20, "valid"))[:20_000]

    assert abs(hurst(rw, 50) - 0.5) < 0.05
    assert hurst(ou, 50) < 0.4 and hurst(trend, 50) > 0.7
    assert abs(variance_ratio(rw, 8)["z"]) < 2.5
    assert variance_ratio(ou, 8)["z"] < -3 and variance_ratio(trend, 8)["z"] > 3
    hl = half_life(ou)
    assert abs(hl["half_life"] - (-math.log(2) / math.log(0.95))) < 2.5 and hl["t_stat"] < -10
    assert half_life(trend)["half_life"] is None


def test_series_stats_on_sessions_and_bars():
    b = random_walk(2, sessions=120, per=60)
    s = series_stats(b, "sessions", 10, [2, 4])
    assert s["points"] == 120 and s["half_life"]["unit"] == "sessions" and len(s["variance_ratios"]) == 2
    assert series_stats(b, "bars", 50, [2])["points"] == b.n


def _lake(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    monkeypatch.delenv("ENGINE_TOKEN", raising=False)
    b = random_walk(9, sessions=60, per=30)
    t = pa.table({"ts": [datetime.fromtimestamp(x / 1e6, tz=timezone.utc) for x in b.ts],
                  "session_date": [b.session_date[s] for s in b.session], "open": b.o, "high": b.h, "low": b.l,
                  "close": b.c, "volume": [1.0] * b.n, "open_interest": [None] * b.n}, schema=BARS_SCHEMA)
    Lake(str(tmp_path)).write_bars(t, "cme", "MNQ", "1m")
    from engine.api import app
    return TestClient(app)


def _post(c, path, body):
    raw = json.dumps(body)
    return c.post(path, content=raw, headers={"content-type": "application/json", "content-length": str(len(raw))})


def test_api_deep_stats_and_series_stats(tmp_path, monkeypatch):
    c = _lake(tmp_path, monkeypatch)
    one = {"range_bars": 6, "direction": "both", "stop_type": "range", "stop_value": 0, "target_type": "r", "target_value": 2, "intraday": True}
    base = {"market": "cme", "symbol": "MNQ", "timeframe": "1m"}
    r = _post(c, "/research/deep-stats", {**base, "template": "opening_range_breakout", "params": one, "execution": EX.__dict__})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["metrics"]["total_trades"] == j["total_trades"] == len(j["trades"]) > 0
    assert {"sortino", "daily_excess_kurtosis", "kelly_win_loss", "beta"} <= set(j["deep"]) and j["fingerprint"]["data"]["rows"] > 0
    days = sorted({t["session"] for t in j["trades"]})
    cut = days[len(days) // 2]
    k = _post(c, "/research/deep-stats", {**base, "template": "opening_range_breakout", "params": one, "execution": EX.__dict__, "is_end": cut}).json()
    assert 0 < k["total_trades"] < j["total_trades"] and all(t["session"] <= cut for t in k["trades"])
    assert k["total_trades"] == sum(1 for t in j["trades"] if t["session"] <= cut) == sum(k["exit_reasons"].values())
    grid = {**one, "range_bars": [3, 6]}
    assert _post(c, "/research/deep-stats", {**base, "template": "opening_range_breakout", "params": grid, "execution": EX.__dict__}).status_code == 422
    s = _post(c, "/research/series-stats", {**base, "level": "sessions", "max_lag": 10, "vr_lags": [2, 4]})
    assert s.status_code == 200, s.text
    assert s.json()["points"] == 60
    assert _post(c, "/research/series-stats", {**base, "level": "sessions", "max_lag": 10}).status_code == 422


def test_deep_stats_in_sample_equals_the_validation(tmp_path, monkeypatch):
    """One trade list and one window must give one set of numbers, flat days at the edges included."""
    c = _lake(tmp_path, monkeypatch)
    one = {"range_bars": 6, "direction": "long", "stop_type": "range", "stop_value": 0, "target_type": "r", "target_value": 2, "intraday": True}
    base = {"market": "cme", "symbol": "MNQ", "timeframe": "1m", "template": "opening_range_breakout", "execution": EX.__dict__}
    days = [d.isoformat() for d in sorted(set(random_walk(9, sessions=60, per=30).session_date))]
    traded = {t["session"] for t in _post(c, "/research/deep-stats", {**base, "params": one}).json()["trades"]}
    # end the in sample window on a session without a trade, where the two calendars differed
    cut = next(d for d in days[30:] if d not in traded)
    v = _post(c, "/research/validate", {**base, "params": one, "is_end": cut})
    assert v.status_code == 200, v.text
    d = _post(c, "/research/deep-stats", {**base, "params": one, "is_end": cut}).json()
    want = v.json()["rows"][0]["in_sample"]
    for k, x in d["metrics"].items():
        assert x == want[k], k


def test_api_final_exam(tmp_path, monkeypatch):
    """The exam's days are counted without a price, and the exam reads from where the count says it fits."""
    c = _lake(tmp_path, monkeypatch)
    days = [d.isoformat() for d in sorted(set(random_walk(9, sessions=60, per=30).session_date))]
    base = {"market": "cme", "symbol": "MNQ", "timeframe": "1m"}
    r = _post(c, "/research/days", {**base, "spans": [{"first": days[40], "last": days[49]}, {"first": "2099-01-01", "last": "2099-02-01"}]}).json()
    s = r["spans"][0]
    assert (r["last"], s["first"], s["last"], s["sessions"], s["days"]) == (days[-1], days[40], days[49], 10, days[40:50])
    assert r["spans"][1] == {"first": None, "last": None, "sessions": 0}
    assert set(s) == {"first", "last", "sessions", "from", "until", "start", "days"}
    # Ten sessions of 30 bars do not fit in 299, exactly fit in 300, and leave room for one more in 330.
    span = {"spans": [{"first": days[40], "last": days[49]}], "start": f"{days[0]}T00:00:00Z"}
    starts = [_post(c, "/research/days", {**base, **span, "max_bars": n}).json()["spans"][0]["start"] for n in (299, 300, 330)]
    assert starts[0] is None and starts[1] == s["from"] and starts[2] < s["from"]

    one = {"range_bars": 6, "direction": "both", "stop_type": "range", "stop_value": 0, "target_type": "r", "target_value": 2, "intraday": True}
    rule = [{"metric": "return_pct", "op": ">", "value": 0}]
    exam = {**base, "execution": EX.__dict__, "first": days[40], "last": days[49], "rule": rule}
    # The end of the read is the first bar after the last exam day, so a later price cannot reach it.
    a = _post(c, "/research/exam", {**exam, "template": "opening_range_breakout", "params": one, "end": s["until"]})
    b = _post(c, "/research/exam", {**exam, "template": "opening_range_breakout", "params": one})
    assert a.status_code == 200, a.text
    assert a.json()["sessions"] == 10 and a.json()["metrics"] == b.json()["metrics"] and a.json()["fingerprint"]
    assert _post(c, "/research/exam", {**exam, "template": "opening_range_breakout", "params": one, "first": "2099-01-01", "last": "2099-02-01"}).status_code == 422

    code = _post(c, "/research/code-exam", {**exam, "before_csv": "", "before_entries": [], "full_csv": "", "full_entries": []})
    assert code.status_code == 200 and code.json()["status"] == "fail"
    # The web app sends the same body to both kinds of tests, `hold` included.
    body = {**base, "execution": EX.__dict__, "is_end": days[39], "rule": rule, "limits": {}, "trades_csv": "", "stressed_csv": "", "entries": [], "lookahead_changed": 0, "lookahead_compared": 0, "hold": True}
    assert _post(c, "/research/code-checks", body).status_code == 200
