"""The combined study on made-up days: option numbers are right, stock inputs use day t only, the loader keeps only
the nearest expiry after each day, and a planted lead in one family is found."""
import io
import math
from datetime import date, timedelta

import numpy as np

from engine import participant_combo as pc
from engine import participant_ml as pm
from test_participant_study import made_up


def test_chain_numbers():
    F = 100.0
    chain = {("CE", 100.0): (2.0, 10, 1), ("PE", 100.0): (2.5, 20, 4), ("CE", 105.0): (0.5, 50, 5),
             ("PE", 95.0): (0.4, 40, 2), ("CE", 98.0): (3.0, 5, 0), ("PE", 102.0): (3.5, 5, 0)}
    v = pc._chain_numbers(chain, F)
    assert math.isclose(v["log put call oi"], math.log(65 / 65))
    assert math.isclose(v["put less call oi added"], (6 - 6) / 130)
    assert math.isclose(v["call wall distance"], 0.05) and math.isclose(v["put wall distance"], -0.05)
    assert math.isclose(v["straddle"], 4.5 / 100)
    assert math.isclose(v["skew"], (3.5 - 3.0) / 100)


def test_stock_inputs_use_day_t_only():
    dates = [date(2020, 1, 1) + timedelta(days=i) for i in range(60)]
    rng = np.random.default_rng(0)
    eq = {d: {s: (100.0, 100 * (1 + rng.normal(0, 0.01)), 50.0, 1000.0) for s in pc.STOCKS["BANKNIFTY"]} for d in dates}
    r1, r5 = np.zeros(60), np.zeros(60)
    X, names = pc.stock_family(dates, eq, pc.STOCKS["BANKNIFTY"], r1, r5)
    later = {d: dict(v) for d, v in eq.items()}
    for d in dates[40:]:
        later[d] = {s: (100.0, 150.0, 90.0, 9000.0) for s in pc.STOCKS["BANKNIFTY"]}
    X2, _ = pc.stock_family(dates, later, pc.STOCKS["BANKNIFTY"], r1, r5)
    assert np.allclose(X[:40], X2[:40], equal_nan=True)
    b = names.index("basket return")
    assert math.isclose(X[30, b], np.mean([eq[dates[30]][s][1] / 100 - 1 for s in pc.STOCKS["BANKNIFTY"]]))


def test_loader_keeps_only_the_nearest_expiry_after_each_day(tmp_path):
    import pyarrow as pa
    import pyarrow.parquet as pq
    from engine.lake import Lake
    lake = Lake(str(tmp_path))
    d1, d2 = date(2020, 3, 2), date(2020, 3, 5)
    rows = []
    for day in (d1, d2):
        for expiry in (date(2020, 3, 5), date(2020, 3, 12)):
            for right in ("CE", "PE"):
                rows.append({"session_date": day, "instrument": "option", "symbol": "NIFTY", "expiry": expiry,
                             "option_type": right, "strike": 100.0, "close": 1.0, "open_interest": 10.0,
                             "change_in_oi": 1.0})
    sink = io.BytesIO()
    pq.write_table(pa.Table.from_pylist(rows), sink)
    lake.store.put("nse/fo_index/year=2020/data.parquet", sink.getvalue())
    got = pc.load_options(lake, "NIFTY", [(date(2020, 1, 1), date(2020, 12, 31))])
    assert list(got[d1]) == [date(2020, 3, 5)]
    assert list(got[d2]) == [date(2020, 3, 12)]            # the expiring contract is not used on its own day


def test_a_planted_lead_in_one_family_is_found():
    dates, people, bars = made_up(900, True)
    n = len(dates)
    T = {"NIFTY": pm.targets(dates, bars)}
    rng = np.random.default_rng(4)
    noise = lambda k: rng.normal(size=(n, k))
    lead = np.r_[T["NIFTY"]["open to close"][:]]
    S = noise(3)
    S[:, 0] = np.where(np.isfinite(lead), (lead - 0.5) * 2 + rng.normal(0, 0.7, n), 0.0)   # day t knows day t+1
    fams = {"NIFTY": {"P": noise(3), "O": noise(3), "I": noise(3), "S": S}}
    only = {"NIFTY | open to close | S | logistic regression", "NIFTY | open to close | P | logistic regression"}
    old = pm.SHUFFLES
    pm.SHUFFLES = 50
    try:
        res = pc.run(dates, fams, T, np.ones(n, bool), only=only)
    finally:
        pm.SHUFFLES = old
    assert res["NIFTY | open to close | S | logistic regression"]["AUC"] > 0.75
    assert res["NIFTY | open to close | P | logistic regression"]["AUC"] < 0.6
    assert len(pc.COMBOS) == 15
