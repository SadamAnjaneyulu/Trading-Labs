"""The four model study on made-up days: scores are right, models learn a planted rule, and nothing later is seen."""
import numpy as np

from engine import participant_ml as pm
from test_participant_study import made_up

PAIRS = [("future_index_long", "future_index_short"), ("option_index_call_long", "option_index_call_short"),
         ("option_index_put_long", "option_index_put_short")]


def test_auc_and_classes():
    y = np.array([0, 0, 1, 1.0])
    assert pm.auc(np.array([0.1, 0.2, 0.8, 0.9]), y) == 1.0
    assert pm.auc(np.array([0.5, 0.5, 0.5, 0.5]), y) == 0.5
    c = pm.classes(np.array([0, 1, 1, 1.0]), y)
    assert c["accuracy"] == 0.75 and c["precision up"] == 2 / 3 and c["recall up"] == 1.0 and c["recall down"] == 0.5


def test_models_learn_a_planted_rule():
    rng = np.random.default_rng(2)
    X = rng.normal(size=(900, 6))
    y = (X[:, 1] + 0.3 * rng.normal(size=900) > 0).astype(float)
    for model in pm.MODELS:
        p = pm.fit_predict(model, X[:600], y[:600], X[600:])
        assert pm.auc(p, y[600:]) > 0.8, model


def test_targets_are_the_next_session_and_features_use_no_later_file():
    dates, people, bars = made_up(400)
    t = pm.targets(dates, bars)
    o, _, _, c = next(iter(bars[dates[11]].values()))
    assert t["open to close"][10] == float(c > o)
    X, names = pm.features(dates, people, PAIRS)
    later = {r: {d: {w: dict(v) for w, v in rows.items()} for d, rows in people[r].items()} for r in people}
    for d in dates[300:]:
        later["oi"][d]["FII"]["future_index_long"] *= 3
        later["volume"][d]["DII"]["option_index_put_short"] *= 4
    X2, _ = pm.features(dates, later, PAIRS)
    assert np.allclose(X[:300], X2[:300], equal_nan=True)


def test_run_finds_a_planted_lead_with_every_model():
    dates, people, bars = made_up(1100, True)
    X, _ = pm.features(dates, people, PAIRS)
    T = {"NIFTY": pm.targets(dates, bars)}
    old = pm.SHUFFLES
    pm.SHUFFLES = 50
    try:
        res = pm.run(dates, X, T, np.ones(len(dates), bool), only={f"NIFTY | open to close | {m}" for m in pm.MODELS})
    finally:
        pm.SHUFFLES = old
    for k, r in res.items():
        assert r["AUC"] > 0.6 and r["accuracy"] > r["always up"]["accuracy"], k
