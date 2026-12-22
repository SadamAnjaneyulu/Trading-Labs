"""What followed a condition: hand worked returns, a matched normal, and no double counting."""
from datetime import date, datetime, timedelta, timezone

import pyarrow as pa
import pytest

from engine.backtest import BacktestError
from engine.events import event_study


def bars(days: int, per: int, price):
    ts, day, o, c = [], [], [], []
    for d in range(days):
        start = datetime(2024, 1, 1, 4, tzinfo=timezone.utc) + timedelta(days=d)
        for k in range(per):
            a, b = price(d, k)
            ts.append(start + timedelta(minutes=5 * k))
            day.append(start.date())
            o.append(a)
            c.append(b)
    return pa.table({"ts": pa.array(ts, pa.timestamp("us", tz="UTC")), "session_date": pa.array(day, pa.date32()), "open": o, "close": c}), ts


def test_the_return_starts_at_the_next_open_and_is_set_against_the_same_time_of_day():
    # Every day bar 3 rises 1% (a time of day pattern). On even days bar 7 rises 2% more than usual.
    def price(d, k):
        if k == 3:
            return 100.0, 101.0
        if k == 7:
            return 100.0, 102.0 + (d % 4) * 0.01 if d % 2 == 0 else 100.0
        return 100.0, 100.0

    t, ts = bars(20, 12, price)
    at = lambda d, k: ts[d * 12 + k]
    r = event_study(t, [at(d, 2) for d in range(20)], [1], False, 1)["rows"][0]
    # A pure time of day move is normal for that slot, so there is nothing extra.
    assert r["events"] == 20 and r["mean_pct"] == pytest.approx(1.0) and r["excess_pct"] == pytest.approx(0.0)
    assert r["lead"] is False

    r = event_study(t, [at(d, 6) for d in range(0, 20, 2)], [1], False, 1)["rows"][0]
    got = [2.0 + (d % 4) * 0.01 for d in range(0, 20, 2)]
    assert r["mean_pct"] == pytest.approx(sum(got) / 10)
    assert r["normal_pct"] == pytest.approx(sum(got) / 20)          # half the days have it, half have nothing
    assert r["excess_pct"] == pytest.approx(sum(got) / 20)
    assert r["up_pct"] == 100 and r["lead"] is True and r["years"][0]["year"] == 2024


def test_overlaps_session_ends_and_the_count_of_tries():
    t, ts = bars(10, 12, lambda d, k: (100.0, 100.0 + (k % 3) * 0.1 + (d * d % 7) * 0.01))
    every = ts
    out = event_study(t, every, [4], True, 50)
    four, close = out["rows"]
    # Twelve bars hold two windows of four bars each that stay inside the day (events at bars 0 and 4).
    assert out["events_flagged"] == 120 and four["events"] == 20 and four["sessions"] == 10
    assert close["horizon"] == "close" and close["events"] == 10
    few = event_study(t, [ts[0], ts[13], ts[27]], [1], False, 1)["rows"][0]
    many = event_study(t, [ts[0], ts[13], ts[27]], [1], False, 50)["rows"][0]
    assert many["p_adjusted"] == pytest.approx(min(1, few["p"] * 50))
    # The last bar of a day has nothing after it that day.
    assert event_study(t, [ts[11]], [1], True, 1)["rows"][0]["events"] == 0
    with pytest.raises(BacktestError, match="not in the data"):
        event_study(t, [ts[0] + timedelta(minutes=1)], [1], False, 1)


def test_daily_bars_look_across_days():
    start = date(2024, 1, 1)
    days = [start + timedelta(days=i) for i in range(40)]
    price = [100.0 + i for i in range(40)]
    t = pa.table({"ts": pa.array([datetime(d.year, d.month, d.day, tzinfo=timezone.utc) for d in days], pa.timestamp("us", tz="UTC")),
                  "session_date": pa.array(days, pa.date32()), "open": price, "close": [p + 0.5 for p in price]})
    out = event_study(t, [t["ts"].to_pylist()[5]], [3], True, 1)
    assert out["intraday"] is False and [r["horizon"] for r in out["rows"]] == [3]
    assert out["rows"][0]["mean_pct"] == pytest.approx((108.5 / 106.0 - 1) * 100)
