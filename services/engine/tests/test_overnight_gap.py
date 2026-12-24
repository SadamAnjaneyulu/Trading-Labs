"""The overnight gap test, on made up prices."""
import math
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine import day_study as ds
from engine.forecasting import overnight_gap as og

N, LEARN, START = 640, 520, 540             # sessions, the first held back one, the first test one


def weekdays(n: int) -> list[date]:
    out, d = [], date(2021, 1, 4)
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def made(seed: int = 1, pull: float = 0.0, change_from: int = N) -> tuple[pa.Table, pa.Table]:
    """1 minute bars. With `pull`, tomorrow's gap leans the way today moved. From session `change_from` on, the
    prices are different."""
    rng, other = np.random.default_rng(seed), np.random.default_rng(seed + 99)
    nifty = {k: [] for k in ("ts", "open", "high", "low", "close", "session_date")}
    vix = {k: [] for k in nifty}
    price, lean = 15000.0, 0.0
    for i, day in enumerate(weekdays(N)):
        r = rng if i < change_from else other
        price *= math.exp(r.normal(0, 0.003) + pull * lean)
        opening = datetime.combine(day, datetime.min.time(), timezone.utc) + timedelta(seconds=ds.OPEN_UTC)
        closes = price * np.exp(np.cumsum(r.normal(0, 0.0004, 375)))
        opens = np.r_[price, closes[:-1]]
        for box, o, c in ((nifty, opens, closes), (vix, 12 + opens / price, 12 + closes / price)):
            box["ts"] += [opening + timedelta(minutes=m) for m in range(375)]
            box["open"] += list(o)
            box["close"] += list(c)
            box["high"] += list(np.maximum(o, c) * 1.0001)
            box["low"] += list(np.minimum(o, c) * 0.9999)
            box["session_date"] += [day] * 375
        lean = math.copysign(1.0, closes[-1] - price)
        price = float(closes[-1])
    as_table = lambda box: pa.table({k: pa.array(v, pa.timestamp("us", tz="UTC") if k == "ts" else None)
                                     for k, v in box.items()})
    return as_table(nifty), as_table(vix)


@pytest.fixture
def fixed(monkeypatch):
    d = weekdays(N)
    monkeypatch.setattr(og, "LEARN_END", d[LEARN])
    monkeypatch.setattr(og, "FIRST", d[START])
    monkeypatch.setattr(og, "LAST", d[-1])
    monkeypatch.setattr(og, "PERIODS", (("all", d[START], d[-1]),))
    return d


NO_BOOST = dict(chances=("logistic",))


def test_a_row_reads_the_right_minutes():
    bars, vix = made()
    t = og.table(bars, vix)
    i = 40
    day = [np.asarray(bars[k].to_numpy(zero_copy_only=False), float)[375 * i:375 * (i + 1)] for k in ("open", "close")]
    before = np.asarray(bars["close"].to_numpy(zero_copy_only=False), float)[375 * i - 1]
    nxt = np.asarray(bars["open"].to_numpy(zero_copy_only=False), float)[375 * (i + 1)]
    x = dict(zip(og.NAMES, t.X[i]))
    assert t.dates[i] == weekdays(N)[i]
    assert x["from the open"] == pytest.approx(math.log(day[1][359] / day[0][0]))      # the bar that ends at 15:15
    assert x["from the last close"] == pytest.approx(math.log(day[1][359] / before))
    assert x["last 30 minutes"] == pytest.approx(math.log(day[1][359] / day[1][329]))
    assert x["this morning's gap"] == pytest.approx(math.log(day[0][0] / before))
    assert t.gap[i] == pytest.approx(math.log(nxt / day[1][374]))
    assert x["days to the next session"] == (t.dates[i + 1] - t.dates[i]).days
    assert math.isnan(t.gap[-1])


def test_no_gap_is_measured_across_a_broken_or_missing_session():
    bars, vix = made()
    d = weekdays(N)
    day = bars["session_date"].to_pylist()
    minute = np.tile(np.arange(375), N)
    keep = [not (x == d[50] and m > 100) and x not in d[60:66] for x, m in zip(day, minute)]
    t = og.table(bars.filter(pa.array(keep)), vix)
    gap = dict(zip(t.dates, t.gap))
    assert d[50] not in gap and math.isnan(gap[d[49]])
    assert math.isnan(gap[d[59]]) and not math.isnan(gap[d[58]])


def test_nothing_after_15_15_reaches_the_inputs():
    bars, vix = made()
    t = og.table(bars, vix)
    minute = np.tile(np.arange(375), N)
    late = (minute >= 360) & (np.arange(len(minute)) // 375 == 100)
    changed = bars
    for k in ("open", "high", "low", "close"):
        v = np.asarray(bars[k].to_numpy(zero_copy_only=False), float).copy()
        v[late] *= 1.05
        changed = changed.set_column(changed.schema.get_field_index(k), k, pa.array(v))
    u = og.table(changed, vix)
    assert np.allclose(u.X[100], t.X[100])
    assert not math.isclose(u.gap[100], t.gap[100])


def test_later_days_change_no_learning_forecast_and_no_fitted_model(fixed):
    a, b = (og.table(*made(change_from=c)) for c in (N, LEARN + 1))
    assert og.learning(a, **NO_BOOST) == og.learning(b, **NO_BOOST)
    H = og._har_inputs(a.gap)
    fit = np.flatnonzero(og.usable(a))[:300]
    at = fit[-5:]
    one = og.forecasts(a, fit, at, H, ("logistic",), og.BANDS)
    two = og.forecasts(b, fit, at, og._har_inputs(b.gap), ("logistic",), og.BANDS)
    for name in one:
        assert np.allclose(one[name], two[name]), name


def test_the_quantile_line_finds_the_percentiles():
    y = np.random.default_rng(3).normal(0, 1, 4000)
    for tau in og.TAUS:
        got = og.quantile_line(np.ones((len(y), 1)), y, tau)[0]
        assert (y < got).mean() == pytest.approx(tau, abs=0.005)


def test_a_planted_pattern_passes_and_plain_noise_does_not(fixed):
    found = {}
    for pull in (0.0, 0.006):
        t = og.table(*made(pull=pull))
        learnt = og.learning(t, **NO_BOOST)
        found[pull] = og.test(t, learnt["picked"])
    assert found[0.006]["verdict"]["up, down, flat"]["passes"] is True
    assert found[0.0]["verdict"]["up, down, flat"]["passes"] is False
    marks = found[0.0]["verdict"]
    assert set(marks) == {"up, down, flat", "percentiles", "expected gap", "after the gap"}
    assert found[0.0]["days"] == N - START - 1
    assert set(found[0.0]["calibration"]) == set(og.CLASSES)


def test_lightgbm_runs_where_it_is_installed(fixed):
    pytest.importorskip("lightgbm")
    t = og.table(*made(pull=0.006))
    out = og.learning(t)
    assert out["scores"]["chance"]["LightGBM"] < out["scores"]["chance"]["usual shares"]


def test_the_checks_run_and_the_approved_gap_matches_the_test(fixed):
    from engine.forecasting import overnight_gap_checks as checks

    bars, vix = made(pull=0.006)
    t = og.table(bars, vix)
    out = checks.checks(t, checks.prices(bars))
    approved = out["targets"]["first price (the approved gap)"]
    mark = og.test(t, {"chance": "logistic", "percentiles": "HAR width"})["verdict"]["up, down, flat"]
    assert approved["same forecast"]["gain"] == pytest.approx(mark["against"]["usual shares"]["gain"])
    assert approved["same forecast"]["direction"] > 0.6
    assert set(out["inputs, rank correlation with the gap"]) == set(og.NAMES)
