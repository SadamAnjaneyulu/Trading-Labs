from datetime import date

import numpy as np

from engine.intraday_bias import SLOTS, families, forward, grid, luck, study, tstat

FIRST = date(2025, 12, 22)


def walk(days, seed, slot=None, bps=0.0):
    """Random prices with louder afternoons and fat tails, and an optional planted bias in one slot."""
    rng = np.random.default_rng(seed)
    r = rng.standard_t(4, ((days + 1), SLOTS)) * (4 + 4 * np.sin(np.arange(SLOTS) / SLOTS * np.pi)) / 1e4
    if slot is not None:
        r[:, slot] += bps / 1e4
    return 100 * np.exp(np.concatenate([[0], r.ravel()[:-1]]).cumsum())


def test_grid_places_bars_and_leaves_holes():
    t0 = 1766361600 * 10**6                 # 2025-12-22 00:00 UTC
    g = grid(np.array([t0, t0 + 600_000_000]), np.array([1.0, 3.0]), FIRST, 1)
    assert g[0] == 1 and np.isnan(g[1]) and g[2] == 3 and len(g) == 2 * SLOTS


def test_return_starts_at_the_slot_open():
    o = np.full(2 * SLOTS, 100.0)
    o[8:] = 101.0                           # the move happens during the slot that opens at 00:35
    r = forward(o, 1, 1)[0]
    assert abs(r[7] - 100) < 1e-9 and np.count_nonzero(r) == 1


def test_weekday_labels():
    o = np.full(9 * SLOTS, 100.0)
    o[2 * SLOTS + 5 * 12 + 1:] = 101.0      # Wednesday, between 05:00 and 06:00, as FIRST is a Monday
    labels, raw, _ = families(o, FIRST, 8)["weekday"]
    assert labels[int(np.nanargmax(np.nanmean(raw, axis=0)))] == "Wed 05:00"


def test_planted_bias_is_found_and_confirmed():
    out = study(walk(365, 1, 100, 4.0), FIRST, walk(500, 2, 100, 4.0), date(2024, 8, 9), draws=1000)
    hits = [p for p in out["passed"] if p["family"] == "slot"]
    assert [h["at"] for h in hits] == ["08:20"] and hits[0]["confirmed"]


def test_random_prices_rarely_pass():
    wrong = 0
    for seed in range(40):
        x = families(walk(200, seed + 10), FIRST, 200)["slot"][2]
        wrong += np.abs(tstat(x)[2]).max() > np.quantile(luck(x, 500, seed), 0.95)
    assert wrong <= 6                       # 2 expected at 5%
