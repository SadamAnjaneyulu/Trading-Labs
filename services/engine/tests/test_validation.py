import numpy as np
import pytest

from engine.trades import parse_trades
from engine.validation import cost_stress, pbo_cscv, reality_check, walk_forward_efficiency


def test_pbo_pure_noise_near_half():
    rng = np.random.default_rng(1)
    r = pbo_cscv(rng.normal(0, 0.01, size=(1600, 50)), n_blocks=10)
    assert r.n_splits == 252
    assert 0.3 < r.pbo < 0.7


def test_pbo_one_real_edge_near_zero():
    rng = np.random.default_rng(2)
    m = rng.normal(0, 0.01, size=(1600, 50))
    m[:, 7] += 0.004  # strong genuine drift in one column
    r = pbo_cscv(m, n_blocks=10)
    assert r.pbo < 0.05 and r.median_oos_rank > 0.95


def test_pbo_input_checks():
    with pytest.raises(ValueError):
        pbo_cscv(np.zeros((100, 1)))
    with pytest.raises(ValueError):
        pbo_cscv(np.zeros((100, 5)), n_blocks=7)


def test_reality_check_noise_not_significant():
    rng = np.random.default_rng(3)
    r = reality_check(rng.normal(0, 0.01, size=(750, 40)), n_boot=500, seed=1)
    assert r.p_value > 0.05
    assert r.null_best_sharpe_p50 > 0  # best of 40 noise strategies still looks positive


def test_reality_check_real_edge_significant():
    rng = np.random.default_rng(4)
    m = rng.normal(0, 0.01, size=(750, 40))
    m[:, 3] += 0.003
    r = reality_check(m, n_boot=500, seed=1)
    assert r.best_index == 3 and r.p_value < 0.01 and r.sharpe_percentile > 99


def test_wfe_arithmetic():
    out = walk_forward_efficiency([(0.10, 252, 0.05, 252), (0.20, 252, 0.10, 252)])
    assert out["wfe"] == pytest.approx(0.5) and out["oos_positive_folds"] == 2
    assert walk_forward_efficiency([(-0.1, 252, 0.1, 252)])["wfe"] is None


def test_cost_stress_lowers_pnl_exactly():
    tr = parse_trades("2025-01-02,100\n2025-01-03,-50\n2025-01-06,200")
    rows = cost_stress(tr, 10000, [0, 10])
    assert rows[0]["net_pnl"] == 250 and rows[1]["net_pnl"] == 220
