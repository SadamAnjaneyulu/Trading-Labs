"""Conditions read only what was known, and scoring all mixes at once matches the site's own metrics."""
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine import conditions as c
from engine.lake import BARS_SCHEMA
from engine.metrics import compute_metrics
from engine.trades import Trade


def weekdays(n: int, start=date(2023, 1, 2)) -> list[date]:
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def days(n: int, seed: int) -> c.Days:
    rng = np.random.default_rng(seed)
    close = 20_000 * np.exp(np.cumsum(rng.normal(0, 0.008, n)))
    open_ = np.r_[close[0], close[:-1]] * (1 + rng.normal(0, 0.004, n))
    high = np.maximum(open_, close) * (1 + rng.uniform(0, 0.006, n))
    low = np.minimum(open_, close) * (1 - rng.uniform(0, 0.006, n))
    return c.Days(weekdays(n), open_, high, low, close, open_ * (1 + rng.normal(0, 0.001, n)))


def cut(d: c.Days, n: int) -> c.Days:
    return c.Days(d.date[:n], d.open[:n], d.high[:n], d.low[:n], d.close[:n], d.early[:n])


def test_days_of_reads_open_range_close_and_the_0930_price():
    ts = [datetime(2024, 1, 2, 3, 45, tzinfo=timezone.utc) + timedelta(minutes=i) for i in range(30)]
    price = [100.0 + i for i in range(30)]
    t = pa.table({"ts": ts, "session_date": [date(2024, 1, 2)] * 30, "open": price, "high": [p + 1 for p in price],
                  "low": [p - 1 for p in price], "close": [p + 0.5 for p in price], "volume": [1.0] * 30,
                  "open_interest": [None] * 30}, schema=BARS_SCHEMA)
    d = c.days_of(t)
    assert (d.open[0], d.high[0], d.low[0], d.close[0]) == (100, 130, 99, 129.5)
    assert d.early[0] == 114.5          # the bar that opens 09:29


def test_later_days_change_no_earlier_state():
    own, other, vix = days(320, 1), days(320, 2), days(320, 3)
    full = c.states(own, other, vix)
    for n in (260, 300):
        part = c.states(cut(own, n), cut(other, n), cut(vix, n))
        for key, flags in part.items():
            assert np.array_equal(flags, full[key][:n]), key


def test_todays_range_and_close_change_no_state_of_today():
    own, other, vix = days(320, 1), days(320, 2), days(320, 3)
    full = c.states(own, other, vix)
    changed = cut(own, 320)
    changed.high, changed.low, changed.close = own.high.copy(), own.low.copy(), own.close.copy()
    changed.high[-1] *= 2
    changed.low[-1] /= 2
    changed.close[-1] *= 1.5
    for key, flags in c.states(changed, other, vix).items():
        assert flags[-1] == full[key][-1], key


def test_the_states_of_one_condition_never_overlap_and_every_one_occurs():
    vix = days(400, 3)
    vix.close = 15 + np.random.default_rng(4).normal(0, 2, 400)     # it swings around a level, as VIX does
    s = c.states(days(400, 1), days(400, 2), vix)
    for name, (ss, _) in c.CONDITIONS.items():
        together = sum(s[(name, x)].astype(int) for x in ss)
        assert together.max() == 1
        assert all(s[(name, x)].any() for x in ss), name
    assert not any(s[("vix", x)][:250].any() for x in ("low", "mid", "high"))


def test_the_number_of_mixes():
    assert len(c.mixes(0)) == 1
    assert len(c.mixes(2)) == 177
    assert len(c.mixes(3)) == 914
    assert len(set(c.mixes(2))) == 177


def made_up_trades(dates: list[date], seed: int, per_day: int):
    rng = np.random.default_rng(seed)
    out = []
    for d in dates:
        if rng.random() < 0.3:
            continue
        for minute in sorted(rng.choice(np.arange(555, 900), size=rng.integers(1, per_day + 1), replace=False)):
            utc = int(minute) - 330
            ts = f"{d.isoformat()}T{utc // 60:02d}:{utc % 60:02d}:00+00:00"
            t = Trade(day=d, ts=ts, pnl=float(rng.normal(3, 100)), idx=len(out))
            out.append((t, {"session": d.isoformat(), "entry_ts": ts}))
    return out


@pytest.mark.parametrize("per_day", [1, 4])
def test_scoring_every_mix_matches_the_site_metrics(per_day):
    own = days(320, 1)
    f = c.Filter(own.date, c.states(own, days(320, 2), days(320, 3)), c.mixes(2))
    trades = made_up_trades(own.date, 5, per_day)
    window = (own.date[0], own.date[-1])
    got = f.score(trades, 1_000_000, window, block=50)
    for i in range(len(f.mixes)):
        kept = [t for t, _ in f.keep(trades, i)]
        assert got["total_trades"][i] == len(kept), f.mixes[i]
        if not kept:
            assert np.isnan(got["return_pct"][i])
            continue
        m = compute_metrics(kept, 1_000_000, window=window)
        for key in ("win_rate", "profit_factor", "sharpe", "return_pct", "max_drawdown_pct", "trades_per_day",
                    "days", "skew", "kurtosis"):
            assert got[key][i] == pytest.approx(getattr(m, key), rel=1e-8, abs=1e-12, nan_ok=True), (key, f.mixes[i])


def test_a_condition_from_the_open_drops_the_opening_bar_entry():
    own = days(60, 1)
    f = c.Filter(own.date, c.states(own, days(60, 2), days(60, 3)), [(), (("gap", "flat"),), (("first_15m", "up"),)])
    trades = []
    for d in own.date:
        for hhmm in ("03:45", "03:50", "04:00"):        # 09:15, 09:20, 09:30 IST
            ts = f"{d.isoformat()}T{hhmm}:00+00:00"
            trades.append((Trade(day=d, ts=ts, pnl=1.0), {"session": d.isoformat(), "entry_ts": ts}))
    assert len(f.keep(trades, 0)) == len(trades)
    assert {i["entry_ts"][11:16] for _, i in f.keep(trades, 1)} == {"03:50", "04:00"}
    assert {i["entry_ts"][11:16] for _, i in f.keep(trades, 2)} == {"04:00"}
