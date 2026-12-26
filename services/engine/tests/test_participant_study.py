"""The participant study on made-up days: answers line up with the next session, inputs and fits never see later days,
and a planted lead is found while pure noise passes nothing."""
from datetime import date, timedelta

import numpy as np

from engine import participant_study as ps


def weekdays(first: date, n: int) -> list:
    out, d = [], first
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def made_up(n: int = 1300, lead: bool = True, seed: int = 5):
    """FII's futures share change on day t sets the sign of day t+1's open to close move when `lead` is on."""
    rng = np.random.default_rng(seed)
    dates = weekdays(date(2015, 1, 1), n)
    oi, vol, bars = {}, {}, {}
    price, fii_long = 10_000.0, 50_000.0
    last_change = 0.0
    for d in dates:
        open_ = price * (1 + rng.normal(0, 0.003))
        drift = (0.006 if last_change > 0 else -0.006) if lead and last_change else 0.0
        close = open_ * (1 + drift + rng.normal(0, 0.006))
        high, low = max(open_, close) * (1 + abs(rng.normal(0, 0.002))), min(open_, close) * (1 - abs(rng.normal(0, 0.002)))
        expiry = date(d.year, d.month, 28) if d.day <= 28 else date(d.year + (d.month == 12), d.month % 12 + 1, 28)
        bars[d] = {expiry: (open_, high, low, close)}
        price = close
        before = fii_long
        fii_long = float(rng.uniform(30_000, 70_000))
        last_change = fii_long - before
        rows = {}
        for who in ps.WHO + ("TOTAL",):
            long = fii_long if who == "FII" else float(rng.uniform(30_000, 70_000))
            rows[who] = {"future_index_long": long, "future_index_short": 50_000.0,
                         "option_index_call_long": float(rng.uniform(1, 2)), "option_index_call_short": 1.5,
                         "option_index_put_long": float(rng.uniform(1, 2)), "option_index_put_short": 1.5}
        oi[d] = rows
        vol[d] = {w: dict(r) for w, r in rows.items()}
    return dates, {"oi": oi, "volume": vol}, bars


def test_answers_are_the_next_session():
    dates, _, bars = made_up(60)
    q = ps.questions(dates, bars)
    for t in (5, 30):
        o, _, _, c = next(iter(bars[dates[t + 1]].values()))
        assert q["open to close"][t] == float(c > o)
        assert np.isclose(q["move"][t], c - o)
    assert np.isnan(q["open to close"][-1])


def test_inputs_use_no_later_file():
    dates, people, _ = made_up(400)
    a = ps.inputs(dates, people)
    later = {r: {d: ({w: dict(v) for w, v in rows.items()}) for d, rows in people[r].items()} for r in people}
    for d in dates[300:]:
        later["oi"][d]["FII"]["future_index_long"] *= 3
        later["volume"][d]["TOTAL"]["option_index_call_long"] *= 5
    b = ps.inputs(dates, later)
    for k in a:
        assert np.allclose(a[k][:300], b[k][:300], equal_nan=True), k


def test_fits_use_no_later_answer():
    rng = np.random.default_rng(1)
    X, y = rng.normal(size=(600, 2)), (rng.random(600) > 0.5).astype(float)
    pos = np.arange(600, dtype=float)
    a = ps.walk(X, y, pos, 5, "line", 300)
    y2 = y.copy()
    y2[400:] = 1 - y2[400:]
    b = ps.walk(X, y2, pos, 5, "line", 300)
    # the block starting at row 400 is fitted on rows up to 395, so every forecast before 420 is the same
    assert np.allclose(a[300:420], b[300:420])


def test_planted_lead_is_found_and_noise_is_not():
    for lead in (True, False):
        dates, people, bars = made_up(1300, lead)
        F, q = ps.inputs(dates, people), ps.questions(dates, bars)
        X = np.column_stack([F[c] for c in ps.GROUPS["H2 FII futures flow"]])
        r = ps.score_try(X, q, "open to close", "line", dates, np.ones(len(dates), bool), None, q["move"], q["open"])
        if lead:
            assert r["beats"] and r["chance"] < 0.01 and r["right"] > 0.6
            assert r["trade"]["return"] > r["always buy"]["return"]
        else:
            assert not (r["beats"] and r["chance"] < 0.01)


def test_size_try_runs_against_the_plain_model():
    dates, people, bars = made_up(1000)
    F, q = ps.inputs(dates, people), ps.questions(dates, bars)
    X = np.column_stack([F[c] for c in ps.GROUPS["H7 Activity"]])
    r = ps.score_try(X, q, "size", "ridge", dates, np.ones(len(dates), bool), None)
    assert r["days"] > 100 and "vs plain" in r


def test_held_window_is_refused():
    try:
        ps._check_span(date(2024, 1, 1), date(2025, 1, 1))
    except SystemExit:
        return
    raise AssertionError("the held back window was let through")


def test_hints_score_only_the_three_tries_on_new_days(monkeypatch):
    dates, people, bars = made_up(1400)
    F, q = ps.inputs(dates, people), ps.questions(dates, bars)
    ml = np.column_stack([F["fii change"], F["dii change"]])
    monkeypatch.setattr(ps, "build", lambda lake, spans, with_ml: (dates, F, {s: q for s in ps.INDICES}, ml, {}))
    monkeypatch.setattr(ps, "NEW", (dates[1000], dates[-1]))
    out = ps.hints(None)
    assert set(out["new"]) == set(ps.HINTS)
    for r in out["new"].values():
        assert r["from"] >= dates[1000 + ps.NEW_WARM].isoformat()
