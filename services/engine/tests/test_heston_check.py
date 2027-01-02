from datetime import date, datetime, time

import numpy as np

from engine.heston_check import RATE, halves, last_prices, one, snapshot
from engine.options import IST, SECONDS_PER_YEAR, heston_price

TRUE = {"v0": 0.0169, "kappa": 4.0, "theta": 0.0225, "xi": 0.8, "rho": -0.55}
NOW = datetime(2024, 6, 3, 9, 30, tzinfo=IST)


def chain(expiry: date) -> dict:
    T = (datetime.combine(expiry, time(15, 30), IST) - NOW).total_seconds() / SECONDS_PER_YEAR
    K = np.arange(22000.0, 24001.0, 50.0)
    return {(float(k), call): float(v) for call in (True, False)
            for k, v in zip(K, heston_price(23000.0, K, T, RATE, TRUE, call))}


def test_a_reading_uses_only_bars_closed_before_it():
    # minutes are counted from 09:15, so a 09:30 reading may use starts 10 to 14
    t = (np.array([0] * 4), np.array([9, 12, 14, 15]), np.array([100.0] * 4), np.array([True] * 4),
         np.array([1.0, 2.0, 3.0, 4.0]))
    assert last_prices(t, 0, 9 * 60 + 30) == {(100.0, True): 3.0}


def test_prices_from_heston_are_priced_back_on_the_strikes_left_out():
    expiries = [date(2024, 6, 6), date(2024, 6, 13)]
    slices, why = snapshot([(e, chain(e)) for e in expiries], NOW)
    assert why == "" and abs(slices[0]["F"] - 23000.0) < 1e-6
    fit, test = halves(slices[0])
    assert not set(fit["K"]) & set(test["K"]) and len(fit["K"]) + len(test["K"]) == len(slices[0]["K"])
    rows = one(("2024-06-03", "09:30", False, slices))["fits"]["site, two expiries"]["rows"]
    assert np.median([r[2] for r in rows]) < 0.05
