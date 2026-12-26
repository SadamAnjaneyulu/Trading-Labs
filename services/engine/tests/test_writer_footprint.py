import math

import pytest

from engine import writer_footprint as wf
from test_option_selling import made_up, store


def test_implied_sd_inverts_black():
    for call in (True, False):
        p = wf.black(10000.0, 10200.0, 0.03, call)
        assert wf.implied_sd(p, 10000.0, 10200.0, call) == pytest.approx(0.03, rel=1e-6)


def test_features_find_walls_and_max_pain():
    F = 10000.0
    chain = {}
    for k in range(9500, 10501, 100):
        K = float(k)
        c, p = wf.black(F, K, 0.02, True), wf.black(F, K, 0.02, False)
        chain[K] = {"C": (c, c, 5.0, 100.0, 0.0), "P": (p, p, 5.0, 100.0, 0.0)}
    chain[10300.0]["C"] = chain[10300.0]["C"][:3] + (900.0, 50.0)
    chain[9800.0]["P"] = chain[9800.0]["P"][:3] + (700.0, 20.0)
    f = wf.features(chain, F, 200.0)
    assert (f["call_wall"], f["put_wall"]) == (10300.0, 9800.0)
    assert 9800.0 <= f["max_pain"] <= 10300.0
    assert abs(f["skew"]) < 1e-3
    inside = f["walls"]["walls"][2]
    assert inside == pytest.approx(wf.above(F, 9800, 0.02) - wf.above(F, 10300, 0.02), abs=1e-3)


def test_whole_run_on_made_up_data(tmp_path):
    out = wf.run(store(tmp_path, made_up()))
    part = out["series"]["NIFTY weekly"]
    assert part["usable"] > 50
    assert out["tries"] == 28
    assert part["direction"]["skew"]["cycles_scored"] > 0
