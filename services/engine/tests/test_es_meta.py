import numpy as np
import pytest

pytest.importorskip("sklearn")
from engine.es_meta import trade, outcomes, labels, counts, paired


def test_barrier_ticks_and_stop_gap():
    x = np.zeros((4, 5, 3))
    x[1, :, 0] = [31.25, 31.5, 32, 0, 0]
    x[2, :, 0] = [0, 0, -9, -8.5, 0]
    x[0, 4, 1] = x[2, 4, 1] = -12
    dollars, tie = trade(x, 20)
    np.testing.assert_allclose(dollars, [-130, 3020, -1005, -130, -1330])
    assert tie.tolist() == [False, False, True, False, False]
    soft = trade(x, 20, stop=850)[0]
    np.testing.assert_allclose(soft, [-130, 3020, -830, -830, -1330])
    assert labels(x)["mfe"][2] == 32
    assert labels(x)["mae"][2] == 9


def test_open_above_target_beats_later_stop_and_skip_is_flat():
    x = np.zeros((4, 2, 2))
    x[0, :, 1] = x[1, :, 1] = 35
    x[2, :, 1] = -15
    net, ambiguous = trade(x, np.array([20, 0]))
    np.testing.assert_allclose(net, [3020, 0])
    assert not ambiguous.any()


def test_daily_reset_carries_remaining_target_and_breach_ends_attempt():
    x = np.zeros((4, 4, 2))
    x[1, :, 0] = [18, 18, 0, 45]
    x[2, 2, 0] = -10
    x[3, :, 1] = [16, 17, 0, 20]
    one, two = outcomes(x, np.full(4, 20), 1.30)
    assert one[0].tolist() == [False, False, False, True]
    assert two[0].tolist() == [True, False, False]
    assert two[1].tolist() == [False, True, True]
    assert counts(two, np.ones(3, bool))["deep"] == 1
    assert outcomes(x, np.full(4, 20), 1.30, stop=850)[1][0][-1]
    bank = outcomes(x, np.full(4, 20), 1.30, bank=True)
    assert not bank[0][0].any()
    assert bank[1][0][0]


def test_skipped_first_day_and_paired_identity():
    x = np.zeros((4, 3, 2))
    x[1, :, :] = 38
    one, two = outcomes(x, np.array([0, 20, 0]), 1.30)
    assert two[0].all()
    assert two[2].tolist() == [False, True]
    assert paired(one[0], one[0], np.ones(3, bool))["hi"] == 0


def test_consistency_and_exit_slip():
    from engine.es_rules import attempts

    x = np.zeros((4, 4, 2))
    x[1, :, 0] = [20, 20, 20, 0]
    x[2, 3, 0] = -10
    size = np.array([20, 20, 30, 40])
    assert attempts(x, size, 1.30, 50)[1].tolist() == [True, False, False]
    assert attempts(x, size, 1.30, 55)[1].tolist() == [True, True, False]
    assert attempts(x, size, 1.30, 100, 0.25)[3][-1] < attempts(x, size, 1.30)[3][-1]
