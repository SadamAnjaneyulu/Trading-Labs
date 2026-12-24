"""Option chain analytics: checked against published values, closed forms and simulation."""
import math
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pytest

from engine.options import (IST, OptionsError, analyze_chain, black76, calibrate_heston, curve_iv, fit_curve, fit_garch, forecast,
                            garch_variances, greeks, heston_price, implied_forward, implied_vol, sessions_left,
                            simulate_garch, simulate_heston)

# Fang and Oosterlee (2008), section 5.2: S = K = 100, r = q = 0.
FANG = {"v0": 0.0175, "kappa": 1.5768, "theta": 0.0398, "xi": 0.5751, "rho": -0.5711}
NOW = "2026-03-02T10:00:00+05:30"
TRUE = {"v0": 0.02, "kappa": 4.0, "theta": 0.03, "xi": 0.6, "rho": -0.6}


def chain(expiry="2026-03-10T15:30:00+05:30", F=22000.0, params=TRUE, rate=0.06, spread=0.5, strikes=None):
    T = (datetime.fromisoformat(expiry) - datetime.fromisoformat(NOW)).total_seconds() / (365 * 86400)
    strikes = strikes if strikes is not None else np.arange(21400.0, 22650.0, 100.0)
    quotes = []
    for right in ("C", "P"):
        mid = heston_price(F, strikes, T, rate, params, right == "C")
        for k, m in zip(strikes, mid):
            quotes.append({"strike": float(k), "right": right, "bid": float(max(m - spread / 2, 0)),
                           "ask": float(m + spread / 2)})
    return {"expiry": expiry, "quotes": quotes}


def test_black76_parity_and_iv_round_trip():
    K = np.array([80.0, 100.0, 125.0])
    for call in (True, False):
        price = black76(100.0, K, 0.25, 0.3, 0.05, call)
        assert implied_vol(price, 100.0, K, 0.25, 0.05, call) == pytest.approx([0.3] * 3, abs=1e-6)
    diff = black76(100.0, K, 0.25, 0.3, 0.05, True) - black76(100.0, K, 0.25, 0.3, 0.05, False)
    assert diff == pytest.approx(math.exp(-0.05 * 0.25) * (100 - K))


def test_iv_is_missing_for_impossible_prices():
    out = implied_vol(np.array([0.0, 150.0, np.nan]), 100.0, np.array([90.0, 90.0, 90.0]), 0.5, 0.0, True)
    assert np.isnan(out).all()


def test_greeks_match_finite_differences():
    F, K, T, s, r = 100.0, 105.0, 0.2, 0.22, 0.04
    for call in (True, False):
        g = greeks(F, K, T, s, r, call)
        price = lambda f=F, t=T, v=s: float(black76(f, K, t, v, r, call))
        assert float(g["delta"]) == pytest.approx((price(F + 0.01) - price(F - 0.01)) / 0.02, rel=1e-5)
        assert float(g["gamma"]) == pytest.approx((price(F + 0.1) - 2 * price() + price(F - 0.1)) / 0.01, rel=1e-4)
        assert float(g["vega"]) == pytest.approx((price(v=s + 1e-4) - price(v=s - 1e-4)) / 2e-4 / 100, rel=1e-5)
        assert float(g["theta"]) == pytest.approx(-(price(t=T + 1e-5) - price(t=T - 1e-5)) / 2e-5 / 365, rel=1e-4)


def test_forward_comes_from_parity():
    K = np.arange(90.0, 111.0, 5.0)
    c, p = black76(101.3, K, 0.1, 0.25, 0.07, True), black76(101.3, K, 0.1, 0.25, 0.07, False)
    F, used = implied_forward(K, c, p, 0.1, 0.07)
    assert F == pytest.approx(101.3, abs=1e-8) and used == 5


@pytest.mark.parametrize("T,expected", [(1.0, 5.785155450), (10.0, 22.318945791)])
def test_heston_reference_values(T, expected):
    assert float(heston_price(100.0, 100.0, T, 0.0, FANG, True)) == pytest.approx(expected, abs=1e-5)


@pytest.mark.parametrize("T", [1 / 365 / 6, 1 / 365, 7 / 365, 0.25, 1.0])
def test_heston_without_vol_of_vol_is_black(T):
    p = {"v0": 0.04, "kappa": 2.0, "theta": 0.04, "xi": 0.01, "rho": 0.0}
    K = np.array([95.0, 99.0, 100.0, 101.0, 105.0])
    assert heston_price(100.0, K, T, 0.0, p, True) == pytest.approx(black76(100.0, K, T, 0.2, 0.0, True), abs=2e-3)


def test_heston_short_expiry_agrees_with_simulation():
    T = 5 / 365
    end = simulate_heston(100.0, T, TRUE, 400_000, np.random.default_rng(1))
    K = np.array([97.0, 100.0, 103.0])
    sim = np.maximum(end[:, None] - K, 0)
    err = 4 * sim.std(axis=0) / math.sqrt(len(end)) + 0.003
    assert np.all(np.abs(sim.mean(axis=0) - heston_price(100.0, K, T, 0.0, TRUE, True)) < err)


def test_calibration_recovers_a_heston_surface():
    out = analyze_chain([chain(), chain("2026-03-31T15:30:00+05:30")], NOW, 0.06)
    assert out["heston"]["rmse_vol_points"] < 0.05 and out["heston"]["expiries"] == 2
    p = out["heston"]["params"]
    assert p["rho"] == pytest.approx(-0.6, abs=0.1) and p["v0"] == pytest.approx(0.02, abs=0.003)
    first = out["slices"][0]
    assert first["forward"] == pytest.approx(22000, abs=0.5)
    assert not any(r["model"].get("beyond_spread") for r in first["rows"])
    atm = next(r for r in first["rows"] if r["strike"] == 22000)
    assert atm["call"]["delta"] - atm["put"]["delta"] == pytest.approx(math.exp(-0.06 * first["T"]), abs=1e-6)


def test_a_quote_away_from_the_surface_is_flagged():
    raw = chain()
    bumped = next(q for q in raw["quotes"] if q["strike"] == 22300 and q["right"] == "C")
    bumped["bid"] += 12
    bumped["ask"] += 12
    out = analyze_chain([raw], NOW, 0.06)
    flags = {r["strike"]: r["model"] for r in out["slices"][0]["rows"] if r["model"].get("beyond_spread")}
    assert flags[22300]["mispricing"] > 5 and flags[22300]["iv_points"] > 0


def test_imbalance_uses_the_depth_and_one_sided_quotes_are_not_priced():
    raw = chain()
    raw["quotes"][0] |= {"depth": [[1, 300, 2, 100], [0.9, 100, 2.1, 100]]}
    raw["quotes"][1] |= {"bid_size": 10, "ask_size": 30}
    raw["quotes"][2] |= {"bid": 0}
    rows = analyze_chain([raw], NOW, 0.06, heston=False)["slices"][0]["rows"]
    assert rows[0]["call"]["imbalance"] == pytest.approx(200 / 600) and rows[0]["call"]["levels"] == 2
    assert rows[1]["call"]["imbalance"] == pytest.approx(-0.5) and rows[1]["call"]["levels"] == 1
    assert rows[2]["call"]["mid"] is None and rows[2]["call"]["iv"] is None and "delta" not in rows[2]["call"]


def test_expired_and_empty_chains():
    out = analyze_chain([chain("2026-03-10T15:30:00+05:30"), {"expiry": "2026-03-01T15:30:00+05:30", "quotes": []}],
                        NOW, 0.06, heston=False)
    assert len(out["slices"]) == 1 and "future" in out["skipped"][0]["why"]
    with pytest.raises(OptionsError, match="forward"):
        analyze_chain([{"expiry": "2026-03-10T15:30:00+05:30", "quotes": []}], NOW, 0.06)


def test_too_few_quotes_skips_heston_but_keeps_greeks():
    out = analyze_chain([chain(strikes=np.array([21900.0, 22000.0, 22100.0]))], NOW, 0.06)
    assert out["heston"] is None and "at least 6" in out["heston_skipped"]


def test_start_params_give_the_same_fit():
    cold = analyze_chain([chain()], NOW, 0.06)["heston"]
    warm = calibrate_heston  # public so that a caller can pass the last fit back
    again = analyze_chain([chain()], NOW, 0.06, start=cold["params"])["heston"]
    assert warm and again["rmse_vol_points"] <= cold["rmse_vol_points"] + 0.01


def garch_closes(n=3000, omega=2e-6, alpha=0.08, beta=0.9, seed=3):
    rng = np.random.default_rng(seed)
    h, px = omega / (1 - alpha - beta), [100.0]
    for z in rng.standard_normal(n):
        e = math.sqrt(h) * z
        px.append(px[-1] * math.exp(e))
        h = omega + alpha * e * e + beta * h
    return px


def test_garch_recovers_known_parameters():
    fit = fit_garch(garch_closes())
    assert fit["alpha"] == pytest.approx(0.08, abs=0.03) and fit["beta"] == pytest.approx(0.9, abs=0.05)
    var = garch_variances(fit, 2000)
    assert var[0] == pytest.approx(fit["next_var"])
    assert math.sqrt(var[-1] * 252) == pytest.approx(fit["long_run_vol"], rel=1e-3)


def test_garch_wants_a_year_of_closes():
    with pytest.raises(OptionsError, match="250"):
        fit_garch(garch_closes(100))


def test_sessions_left_counts_weekdays_and_the_rest_of_today():
    at = lambda d, h, m: datetime(2026, 3, d, h, m, tzinfo=IST)
    assert sessions_left(at(2, 9, 15), at(6, 15, 30), 252) == pytest.approx(5)      # Monday open to Friday
    assert sessions_left(at(6, 15, 30), at(10, 15, 30), 252) == pytest.approx(2)    # over a weekend
    assert sessions_left(at(10, 12, 22), at(10, 15, 30), 252) == pytest.approx(188 / 375)
    assert sessions_left(at(2, 0, 0), at(3, 12, 0), 365) == pytest.approx(1.5)


def test_simulated_garch_has_no_drift_and_the_forecast_variance():
    fit = fit_garch(garch_closes())
    end = simulate_garch(100.0, fit, 10.0, 200_000, np.random.default_rng(2))
    assert end.mean() == pytest.approx(100.0, abs=0.05)
    assert np.log(end / 100).var() == pytest.approx(garch_variances(fit, 10).sum(), rel=0.03)


def test_histogram_covers_the_wider_model():
    wild = {"v0": 0.25, "kappa": 2.0, "theta": 0.25, "xi": 0.8, "rho": -0.3}       # far wider than the GARCH fit
    out = forecast(garch_closes(), 252, NOW, "2026-03-10T15:30:00+05:30", 22000.0, 0.06, [22000.0], wild, paths=4000)
    for model in out["models"].values():
        assert model["histogram"][0] < 0.01 and model["histogram"][-1] < 0.01


def test_forecast_shapes():
    out = forecast(garch_closes(), 252, NOW, "2026-03-10T15:30:00+05:30", 22000.0, 0.06,
                   [21500.0, 22000.0, 22500.0], TRUE, paths=4000)
    assert set(out["models"]) == {"garch", "heston"} and len(out["edges"]) == 41
    g = out["models"]["garch"]
    assert sum(g["histogram"]) == pytest.approx(1) and g["above"] == sorted(g["above"], reverse=True)
    again = forecast(garch_closes(), 252, NOW, "2026-03-10T15:30:00+05:30", 22000.0, 0.06,
                     [21500.0, 22000.0, 22500.0], TRUE, paths=4000)
    assert again["models"]["garch"]["value"] == g["value"]          # same seed, no flicker between refreshes


def test_routes():
    from fastapi.testclient import TestClient

    from main import app

    api = TestClient(app)
    body = {"now": NOW, "rate": 0.06, "slices": [chain()]}
    out = api.post("/options/analyze", json=body)
    assert out.status_code == 200 and out.json()["heston"]["quotes"] == 13
    none = api.post("/options/analyze", json=body | {"fit": []})
    assert none.json()["heston"] is None
    fc = api.post("/options/forecast", json={"closes": garch_closes(400), "days_per_year": 252, "now": NOW,
                                            "expiry": "2026-03-10T15:30:00+05:30", "forward": 22000, "rate": 0.06,
                                            "strikes": [22000], "heston": out.json()["heston"]["params"],
                                            "paths": 2000})
    assert fc.status_code == 200 and fc.json()["models"]["heston"]["value"][0] > 0
    assert api.post("/options/analyze", json=body | {"now": "not a time now"}).status_code == 422


def test_the_documented_start_command_serves_every_route():
    """README and Docker run `engine.api:app`; a fresh interpreter, so no other test has imported the routes."""
    code = "from engine.api import app; print(sorted(app.openapi()['paths']))"
    out = subprocess.run([sys.executable, "-c", code], cwd=Path(__file__).parents[1], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    for route in ("/options/analyze", "/options/forecast"):
        assert route in out.stdout



@pytest.mark.parametrize("minutes", [1, 5])
def test_short_dated_prices_are_bounded_or_withheld(minutes):
    p = dict(v0=.01, kappa=3, theta=.01, xi=.1, rho=-.5)
    K = np.arange(18000., 26001., 10)
    T = minutes / (365 * 1440)
    prices = heston_price(22000., K, T, .06, p, K >= 22000.)
    assert np.all(prices[np.isfinite(prices)] >= 0)
    assert prices[400] == pytest.approx(22000 * .1 * math.sqrt(T / (2 * math.pi)), rel=1e-4)
    assert not np.isfinite(prices[450]) or prices[450] < .0001


def test_one_expiry_holds_term_parameters_fixed():
    result = analyze_chain([chain()], NOW, .06, start=TRUE)
    assert result["heston"]["params"]["kappa"] == pytest.approx(3)
    assert result["heston"]["params"]["theta"] == pytest.approx(result["slices"][0]["atm_iv"] ** 2)


def test_fractional_variances_stay_in_chronological_order():
    from engine.options import session_weights

    weights = session_weights(datetime(2026, 3, 2, 12, 22, 30, tzinfo=IST),
                              datetime(2026, 3, 3, 15, 30, tzinfo=IST), 252)
    assert weights == pytest.approx([.5, 1])
    utc = timezone.utc
    assert session_weights(datetime(2026, 3, 2, 6, tzinfo=utc),
                           datetime(2026, 3, 3, 8, tzinfo=utc), 365) == pytest.approx([.75, 1 / 3])


def test_the_previous_close_gives_each_contracts_earlier_volatility():
    prev_at, expiry = "2026-03-01T15:30:00+05:30", "2026-03-10T15:30:00+05:30"
    strikes = np.arange(21200.0, 22650.0, 100.0)    # out to 25 delta on both sides

    def price(F, at, vol, call):
        T = (datetime.fromisoformat(expiry) - datetime.fromisoformat(at)).total_seconds() / (365 * 86400)
        return black76(F, strikes, T, vol, 0.06, call)

    quotes = []
    for right, call in (("C", True), ("P", False)):
        for k, now, before in zip(strikes, price(22000.0, NOW, 0.15, call), price(21850.0, prev_at, 0.20, call)):
            quotes.append({"strike": float(k), "right": right, "bid": float(now) - 0.05, "ask": float(now) + 0.05,
                           "prev": float(before), "oi": 1000.0, "oi_change": -50.0})
    out = analyze_chain([{"expiry": expiry, "quotes": quotes}], NOW, 0.06, heston=False, prev_at=prev_at)
    for row in out["slices"][0]["rows"]:
        side = row["call" if row["otm"] == "C" else "put"]
        assert side["iv_prev"] == pytest.approx(0.20, abs=1e-4) and side["iv"] == pytest.approx(0.15, abs=1e-3)
        assert side["oi_change"] == -50 and side["oi"] == 1000
    # One volatility for every strike, today and at the close: no skew either time.
    slice_ = out["slices"][0]
    assert slice_["skew"]["skew"] == pytest.approx(0, abs=1e-3) and slice_["skew"]["atm"] == pytest.approx(0.15, abs=1e-3)
    assert slice_["skew_prev"]["atm"] == pytest.approx(0.20, abs=1e-3)
    without = analyze_chain([{"expiry": expiry, "quotes": quotes}], NOW, 0.06, heston=False)
    assert without["slices"][0]["skew_prev"] is None
    assert "iv_prev" not in without["slices"][0]["rows"][0]["call"]


def test_the_fair_curve_follows_a_smile_and_flags_one_quote_off_it():
    F, T, r = 22000.0, 5 / 365, 0.06
    K = np.arange(21000.0, 23050.0, 50.0)
    k = np.log(K / F) / (0.12 * math.sqrt(T))
    true = 0.12 * np.sqrt(0.7 + 0.25 * (-0.4 * k + np.sqrt(k ** 2 + 1.2)))       # a skewed, curved smile
    curve = fit_curve(F, K, true, T, r)
    assert curve["quotes"] == len(K) and curve["rmse_vol_points"] < 0.05
    assert curve_iv(curve, F, K) == pytest.approx(true, abs=3e-3)          # loosest at the far wings, which weigh least
    assert np.isnan(curve_iv(curve, F, [20950.0, 23100.0])).all()      # nothing is claimed beyond the quotes
    assert fit_curve(F, K[:11], true[:11], T, r) is None
    expiry = "2026-03-07T15:30:00+05:30"
    T = (datetime.fromisoformat(expiry) - datetime.fromisoformat(NOW)).total_seconds() / (365 * 86400)
    quotes = []
    for right in ("C", "P"):
        mid = black76(F, K, T, true, r, right == "C")
        for strike, price in zip(K, mid):
            price += 25.0 if (strike == 22300.0 and right == "C") else 0.0
            quotes.append({"strike": float(strike), "right": right, "bid": float(max(price - 0.5, 0.05)),
                           "ask": float(price + 0.5)})
    quotes.append({"strike": 23500.0, "right": "C", "bid": 0.0, "ask": 0.1})       # listed, not two sided
    out = analyze_chain([{"expiry": expiry, "quotes": quotes}], NOW, r, heston=False)
    rows = {row["strike"]: row for row in out["slices"][0]["rows"]}
    assert rows[22300.0]["fair"]["beyond_spread"] and rows[22300.0]["fair"]["mispricing"] > 15
    q = rows[22300.0]["call" if rows[22300.0]["otm"] == "C" else "put"]
    assert rows[22300.0]["fair"]["half_spread"] == pytest.approx((q["ask"] - q["bid"]) / 2)
    assert abs(rows[22000.0]["fair"]["mispricing"]) < 3 and "model" not in rows[22000.0]
    assert rows[23500.0]["fair"] == {"price": None, "iv": None}
    assert out["slices"][0]["curve"]["quotes"] == len(K)
