import json
import math
import subprocess
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pyarrow as pa
import pytest

from engine import model_check as mc
from engine.options import black76

WEB = Path(__file__).resolve().parents[3] / "apps" / "web"


def minutes_table(n=330, seed=5, start=date(2020, 1, 1)) -> pa.Table:
    """Random walk minute bars, 09:15 to 15:29, with wandering size."""
    rng = np.random.default_rng(seed)
    days, d = [], start
    while len(days) < n:
        if d.weekday() < 5:
            days.append(d)
        d += timedelta(days=1)
    size = 0.0004 * np.exp(np.clip(np.cumsum(rng.normal(0, 0.1, n)), -1, 1))
    ts, sess, o, h, lo, c = [], [], [], [], [], []
    price = 20000.0
    for i, day in enumerate(days):
        price *= np.exp(rng.normal(0, 0.003))
        base = datetime(day.year, day.month, day.day, 3, 45, tzinfo=timezone.utc)
        steps = np.exp(rng.normal(0, size[i], 375))
        path = price * np.cumprod(steps)
        opens = np.r_[price, path[:-1]]
        for k in range(375):
            ts.append(base + timedelta(minutes=k)); sess.append(day); o.append(opens[k]); c.append(path[k])
            h.append(max(opens[k], path[k]) * 1.0001); lo.append(min(opens[k], path[k]) * 0.9999)
        price = path[-1]
    return pa.table({"ts": pa.array(ts, pa.timestamp("us", tz="UTC")), "session_date": pa.array(sess, pa.date32()),
                     "open": o, "high": h, "low": lo, "close": c, "volume": np.zeros(len(o))})


@pytest.fixture(scope="module")
def bars():
    return minutes_table()


def test_window_reads_only_earlier_days():
    dates = [date(2021, 1, 1) + timedelta(days=k) for k in range(10)]
    assert mc.window(dates, 9, 3) == 6          # days 6, 7, 8 are within 3 calendar days before day 9


def test_garch_tab_scores_bands_and_skill(bars, monkeypatch):
    monkeypatch.setattr(mc, "MC_PATHS", 300)
    dates, closes = mc.daily(bars)
    tab = mc.garch_tab(dates, closes)
    assert tab["rows"] and all(dates[r["j"]] >= mc.FIRST for r in tab["rows"])
    # Each forecast uses only closes before its day: changing a later close leaves it alone.
    j = tab["rows"][0]["j"]
    later = closes.copy(); later[j:] *= 1.05
    again = mc.garch_tab(dates, later)
    assert again["rows"][0]["next"] == pytest.approx(tab["rows"][0]["next"])
    s = mc.score_tab(tab)
    one = s["1 garch tab, next session"]["inside 1 sigma"]
    assert one["said"] == pytest.approx(mc.ONE) and 0 <= one["happened"] <= 1
    assert "luck" in s["1 garch tab, next session"]["skill against flat"]
    assert set(s["5 monte carlo tab"]) == {f"{k}, {h} sessions" for k in ("normal", "bootstrap", "block", "garch") for h in (5, 20)}


def test_label_gain_sign():
    move = np.r_[np.full(50, 2.0), np.full(50, 1.0)]
    high = np.r_[np.ones(50, bool), np.zeros(50, bool)]
    assert mc.label_gain(high, move).mean() > 0
    assert mc.label_gain(~high, move).mean() < 0


def test_atm_at_recovers_the_volatility():
    F, T, iv = 22000.0, 3 / 365, 0.12
    K = np.arange(21000, 23001, 50, dtype=float)
    rows = {"od": [], "om": [], "strike": [], "call": [], "close": []}
    for k in K:
        for call in (True, False):
            p = float(black76(F, k, T, iv, mc.RATE, call))
            rows["od"].append(100); rows["om"].append(3); rows["strike"].append(k); rows["call"].append(call); rows["close"].append(p)
    table = tuple(np.array(rows[k]) for k in ("od", "om", "strike", "call", "close"))
    got = mc.atm_at(table, 100, 9 * 60 + 20, T)
    assert got is not None
    assert got[0] == pytest.approx(iv, abs=2e-3) and got[1] == pytest.approx(F, rel=1e-3)
    # A trade from 09:20 on is not used.
    assert mc.atm_at((table[0], table[1] + 10, *table[2:]), 100, 9 * 60 + 20, T) is None


def test_similar_matches_only_earlier_days(bars):
    sim = mc.similar(bars)
    assert set(sim) == {"next15", "hour", "close"}
    s = mc.score_similar(sim)["8 similar days"]["close"]
    assert s["asks"] == len(sim["close"])


def test_skill_count_and_holm():
    tries = {"A": {"1 x": {"skill a": {"luck": 0.001, "gain": 1, "first_half": 1, "second_half": 1, "passes": True}},
                   "2 y": {"bigger on high days": {"luck": 0.04, "gain": 1, "first_half": 1, "second_half": 1}}}}
    assert mc.verdicts(tries)["skill tries"] == 2
    assert tries["A"]["1 x"]["skill a"]["passes"] is True
    assert tries["A"]["2 y"]["bigger on high days"]["passes"] is True       # Holm: 0.001 x 2, then 0.04 x 1
    assert tries["A"]["2 y"]["bigger on high days"]["luck after holm"] == pytest.approx(0.04)


@pytest.mark.skipif(not (WEB / "node_modules").exists(), reason="needs the web app's packages")
def test_live_answers_end_to_end(bars, tmp_path):
    dates, closes = mc.daily(bars)
    asks = mc.live_asks(dates, closes)
    for s in ("NIFTY", "BANKNIFTY", "SENSEX"):
        (tmp_path / f"{s}.live.json").write_text(json.dumps(asks))
    subprocess.run(["npx", "jiti", "scripts/model-check.ts", str(tmp_path)], cwd=WEB, check=True)
    answers = json.loads((tmp_path / "NIFTY.live.answers.json").read_text())
    out = mc.score_live(json.loads(json.dumps(asks)), answers)
    assert len(answers["usual"]) == len(asks["usual"]) and all(a > 0 for a in answers["usual"])
    assert set(out["6 monte carlo live paths"]) == {"1 sessions", "5 sessions", "10 sessions", "20 sessions"}


# ------------------------------------------------------------------ model_fix
from engine import model_fix as mf
from engine import reel_study as rs


def test_touch_jumps_matches_the_formula_with_no_gap():
    rng = np.random.default_rng(1)
    levels = np.log(np.array([1.01, 1.02, 0.99, 0.98]))
    got = mf.touch_jumps(levels, [("path", 1e-4)], -0.5e-4, rng)
    want = [mf.touch_formula(a, 0.01, -0.5e-4) for a in levels]
    assert got == pytest.approx(want, abs=0.02)
    # A gap with no path can only lower the chance of a touch.
    split = mf.touch_jumps(levels, [("path", 0.6e-4), ("jump", 0.3e-4), ("path", 0.1e-4)], -0.5e-4, np.random.default_rng(1))
    assert (split <= got + 0.01).all()


def test_shrink_weight_needs_spread_beyond_sampling_error():
    rows = [{"day": k // 3, "upn": 20, "n": 40, "base": 0.5} for k in range(300)]
    assert all(math.isinf(m) for m in mf.shrink_weights(rows))       # no spread at all
    rng = np.random.default_rng(2)
    rows = [{"day": k // 3, "upn": int(rng.binomial(40, 0.2 if k % 2 else 0.8)), "n": 40, "base": 0.5} for k in range(600)]
    ms = mf.shrink_weights(rows)
    assert math.isinf(ms[0]) and np.isfinite(ms[-1]) and 0 < ms[-1] < 20


def test_spot_rows_use_only_earlier_days(bars):
    d = rs.to_days(bars)
    a = mf.spot_rows(d, date(2021, 3, 1), date(2021, 6, 30))
    t = a["rows"][0]["t"]
    later = d.c.copy(); later[t:] *= 1.1               # the asking day's own close and after
    d2 = rs.Days(d.dates, d.o, d.h, d.l, later, d.v)
    b = mf.spot_rows(d2, date(2021, 3, 1), date(2021, 6, 30))
    x, y = a["rows"][0], b["rows"][0]
    assert x["garch"] == pytest.approx(y["garch"]) and x["har"] == pytest.approx(y["har"], nan_ok=True)
