"""The skew study on made up sessions: what each try reads, and that the tests tell a real link from none."""
import io
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from engine import skew_study as ss
from engine.options import IST, SECONDS_PER_YEAR, black76

TIMES = [9 * 60 + 20, 9 * 60 + 30, *range(9 * 60 + 45, 15 * 60 + 30 + 1, 15)]
MINUTES = np.arange(375) + ss.OPEN


def weekdays(n, first=date(2023, 7, 3)):
    out, d = [], first
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def world(n=260, link=0.0, seed=1):
    """Sessions whose 15:15 skew is noise. With `link`, a high skew pushes Nifty up the next session."""
    rng = np.random.default_rng(seed)
    days, price, pushed = [], 20000.0, 0.0
    for d in weekdays(n):
        skew = {m: float(rng.normal(0.08, 0.02)) for m in TIMES}
        steps = rng.normal(pushed / 375, 0.0004, 375)
        close = price * np.cumprod(1 + steps)
        days.append({"date": d.isoformat(), "minute": MINUTES, "close": close, "high": close * 1.0002,
                     "low": close * 0.9998, "skew": skew, "atm": {m: float(rng.normal(0.12, 0.01)) for m in TIMES}})
        price = close[-1]
        pushed = link * (skew[ss.M1515] - 0.08)
    return days


def test_a_price_is_the_last_bar_that_had_closed():
    d = {"minute": np.array([555, 556, 570]), "close": np.array([1.0, 2.0, 3.0]),
         "high": np.array([1.0, 5.0, 3.0]), "low": np.array([1.0, 1.5, 3.0])}
    assert np.isnan(ss.price(d, 555)) and ss.price(d, 557) == 2 and ss.price(d, 561) == 2
    assert np.isnan(ss.price(d, 562)) and ss.price(d, 571) == 3
    assert np.isnan(ss.span(d, 555, 930))                     # stops long before the end asked for
    assert ss.span({k: v[:2] for k, v in d.items()}, 555, 557) == 4


def test_no_try_starts_before_sixty_sessions_of_history():
    obs = ss.observations(world(80))
    assert min(r[0] for rows in obs.values() for r in rows) == 60
    assert max(r[0] for r in obs[1] if np.isfinite(r[4])) == 78                      # the future has to exist
    assert max(r[0] for r in obs[3] if np.isfinite(r[4])) == 74
    assert len({r[1] for r in obs[7]}) == len(ss.SLOTS)


def test_a_hole_in_the_days_is_not_a_next_session():
    days = world(80)
    del days[70:76]
    obs = ss.observations(days)
    assert 69 not in {r[0] for r in obs[1] if np.isfinite(r[4])}
    assert not any(np.isfinite(r[4]) for r in obs[3] if 65 <= r[0] <= 69)


def test_a_planted_link_passes_and_noise_does_not():
    found = {r["try"]: r for r in ss.study(world(330, link=0.3), "2023-07-01", shuffles=400)}
    assert found[1]["passes"] and found[1]["link"] > 0.3 and found[1]["covers_cost"]
    assert found[1]["top_fifth_points"] > found[1]["bottom_fifth_points"]
    # The next day carries it; so do the five days that hold that day, and the day's change, which shares the level.
    passed = {n for n, r in found.items() if r["passes"]}
    assert {1, 4} <= passed <= {1, 3, 4, 6}
    quiet = ss.study(world(330, seed=2), "2023-07-01", shuffles=400)
    assert not any(r["passes"] for r in quiet)
    assert all(r["luck_adjusted"] >= r["luck"] for r in quiet)


def test_confirm_looks_only_at_the_tries_named_and_from_its_first_day():
    days = world(200, link=0.3)
    start = days[120]["date"]
    out = ss.study(days, start, only=[1], shuffles=200)
    assert [r["try"] for r in out] == [1] and out[0]["readings"] == 79
    assert out[0]["luck_adjusted"] == out[0]["luck"]


def test_coverage_counts_readings_and_says_when_too_few():
    days = world(10)
    assert ss.coverage(days)["enough"] and ss.coverage(days)["with_skew"]["09:20"] == 10
    for d in days[:3]:
        del d["skew"][ss.M920]
    found = ss.coverage(days)
    assert not found["enough"] and found["share"] == 0.7 and "close" not in str(found)


class Fake:
    """Just what `sessions` asks of the lake."""

    def __init__(self, bars, files):
        self.bars, self.files = bars, files
        self.store = self

    def read_bars(self, *args, **kwargs):
        return self.bars

    def list(self, prefix):
        return [(k, len(v)) for k, v in self.files.items() if k.startswith(prefix)]

    def get(self, key):
        return self.files[key]


def test_stored_bars_become_the_readings_of_the_two_next_expiries():
    day, near, far = date(2023, 7, 3), date(2023, 7, 6), date(2023, 7, 13)        # a Monday
    stamp = [datetime.combine(day, datetime.min.time(), IST) + timedelta(minutes=int(m)) for m in MINUTES]
    ts = pa.array(stamp, pa.timestamp("us", tz="UTC"))
    bars = pa.table({"ts": ts, "high": [19010.0] * 375, "low": [18990.0] * 375, "close": [19000.0] * 375})
    K = np.arange(17000.0, 21001.0, 50.0)
    iv = 0.12 - 0.6 * np.log(K / 19000.0)
    files = {}
    for expiry in (near, far):
        rows = {"ts": [], "strike": [], "right": [], "close": []}
        end = datetime.combine(expiry, datetime.min.time(), IST) + timedelta(hours=15, minutes=30)
        for m, at in zip(MINUTES, stamp):
            T = (end - at - timedelta(minutes=1)).total_seconds() / SECONDS_PER_YEAR
            for right in "CP":
                px = black76(19000.0, K, T, iv, ss.RATE, np.full(K.shape, right == "C"))
                rows["ts"] += [at] * len(K)
                rows["strike"] += K.tolist()
                rows["right"] += [right] * len(K)
                rows["close"] += np.maximum(px, 0.05).tolist()
        buffer = io.BytesIO()
        pq.write_table(pa.table({"ts": pa.array(rows["ts"], pa.timestamp("us", tz="UTC")),
                                 **{k: rows[k] for k in ("strike", "right", "close")}}), buffer)
        files[f"options/market=nse/underlying=NIFTY/expiry={expiry.isoformat()}/data.parquet"] = buffer.getvalue()
    days, dropped = ss.sessions(Fake(bars, files), day, day)
    assert [d["date"] for d in days] == ["2023-07-03"] and not any(dropped.values())
    skew = days[0]["skew"]
    assert sorted(skew) == TIMES and all(v > 0 for v in skew.values())
    assert abs(days[0]["atm"][ss.M1515] - 0.12) < 2e-3
    assert days[0]["minute"][0] == ss.OPEN and ss.price(days[0], ss.M920) == 19000.0
    alone, dropped = ss.sessions(Fake(bars, {}), day, day)
    assert alone[0]["skew"] == {} and dropped["no option file"] == 1
