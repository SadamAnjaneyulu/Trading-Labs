"""The next-day study on NSE files, on made-up days: rows line up with the next session and nothing later is read."""
import io
import math
from datetime import date, timedelta

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine import nse_ml_study as study
from engine.lake import Lake


def weekdays(first: date, n: int) -> list[date]:
    out, d = [], first
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def made_up(n: int = 1100, seed: int = 3):
    """Days where FII's change in futures on one evening sets which way the next session goes."""
    rng = np.random.default_rng(seed)
    days = weekdays(date(2015, 1, 1), n)
    expiries = [date(2015, m, 27) for m in range(1, 13)]
    expiries = [date(y, m, 27) for y in range(2015, 2021) for m in range(1, 13)]
    people, fo, price, fii_long, last_change = [], [], 10_000.0, 50_000.0, 0.0
    for day in days:
        open_ = price
        move = (0.006 if last_change > 0 else -0.006) + rng.normal(0, 0.002) if last_change else rng.normal(0, 0.006)
        price = open_ * (1 + move)
        high, low = max(open_, price) * (1 + abs(rng.normal(0, 0.002))), min(open_, price) * (1 - abs(rng.normal(0, 0.002)))
        before = fii_long
        fii_long = float(rng.uniform(30_000, 70_000))
        last_change = fii_long - before
        for who in ("CLIENT", "DII", "FII", "PRO", "TOTAL"):
            row = {"session_date": day, "report": "oi", "client_type": who}
            for k in ("future_index_long", "future_index_short", "option_index_call_long", "option_index_call_short",
                      "option_index_put_long", "option_index_put_short"):
                row[k] = float(rng.uniform(30_000, 70_000))
            if who == "FII":
                row["future_index_long"], row["future_index_short"] = fii_long, 50_000.0
            people.append(row)
        live = [e for e in expiries if e >= day][:2]
        for e in live:
            fo.append({"session_date": day, "instrument": "future", "symbol": "NIFTY", "expiry": e, "option_type": "",
                       "strike": None, "open": open_, "high": high, "low": low, "close": price,
                       "open_interest": float(rng.uniform(1e6, 2e6))})
        for e in [x for x in expiries if x >= day][:2]:
            for k in range(-3, 4):
                for right in ("CE", "PE"):
                    fo.append({"session_date": day, "instrument": "option", "symbol": "NIFTY", "expiry": e,
                               "option_type": right, "strike": round(price / 100) * 100.0 + 100 * k, "open": 1.0,
                               "high": 1.0, "low": 1.0, "close": 1.0, "open_interest": float(rng.uniform(1e5, 2e5))})
    return people, fo


def store(tmp_path, people, fo) -> Lake:
    lake = Lake(str(tmp_path))
    def put(key, rows):
        sink = io.BytesIO()
        pq.write_table(pa.Table.from_pylist(rows), sink)
        lake.store.put(key, sink.getvalue())
    put("nse/participant/data.parquet", people)
    for year in range(2014, 2025):
        rows = [r for r in fo if r["session_date"].year == year]
        put(f"nse/fo_index/year={year}/data.parquet", rows or [fo[0] | {"session_date": date(2000, 1, 1)}])
    return lake


@pytest.fixture(scope="module")
def made():
    return made_up()


def test_each_row_is_judged_on_the_next_session_and_finds_a_planted_signal(tmp_path, made):
    lake = store(tmp_path, *made)
    loaded = study.load(lake)
    rows, left = study.table(*loaded)
    assert left["share dropped"] < 0.05
    first = rows[0]
    after = min(d for d in loaded[1] if d > first["date"])
    open_, _, _, close, _ = study.near(after, loaded[1][after])[1]
    assert (first["open"], first["move"]) == (open_, close - open_)
    out = study.learn(rows, shuffles=200)
    assert out["forecast"] == len(rows) - study.TRAIN
    line = out["direction line"]
    assert line["right"] > 0.8 and line["passes"]
    assert line["trades"] == out["forecast"]
    assert set(out) >= {"direction trees", "size line", "size trees", "always_buy"}


def test_inputs_do_not_change_when_later_days_do(tmp_path, made):
    people, fo = made
    cut = sorted({r["session_date"] for r in people})[600]
    whole = study.table(*study.load(store(tmp_path / "a", people, fo)))[0]
    less = [r for r in people if r["session_date"] <= cut], [r for r in fo if r["session_date"] <= cut]
    early = study.table(*study.load(store(tmp_path / "b", *less)))[0]
    same = {r["date"]: r for r in whole}
    assert len(early) > 500
    for r in early:
        assert r["x"] == same[r["date"]]["x"] and r["plain"] == same[r["date"]]["plain"]
        assert r["move"] == same[r["date"]]["move"]


def test_locked_days_are_never_read(tmp_path, made):
    people, fo = made
    late = date(2024, 11, 14)
    lake = store(tmp_path, people + [dict(people[0], session_date=late)], fo + [dict(fo[0], session_date=late)])
    seen_people, seen_fo = study.load(lake)
    assert late not in seen_people and late not in seen_fo
    with pytest.raises(SystemExit):
        study.load(lake, last=late)


def test_walls_and_shares():
    day = date(2020, 1, 6)
    fo = {"futures": {date(2020, 1, 30): (100.0, 103.0, 99.0, 102.0, 10.0)},
          "options": {date(2020, 1, 9): {("CE", 101.0): 50.0, ("CE", 103.0): 5.0, ("CE", 105.0): 20.0,
                                         ("PE", 100.0): 30.0, ("PE", 98.0): 40.0}}}
    before = {"futures": {date(2020, 1, 30): (99.0, 101.0, 98.0, 100.0, 8.0)},
              "options": {date(2020, 1, 9): {("CE", 101.0): 50.0, ("PE", 100.0): 20.0}}}
    out = study.market(day, fo, before)
    assert out["return today"] == pytest.approx(0.02)
    assert out["futures oi change signed"] == pytest.approx(0.25)
    assert out["call wall distance"] == pytest.approx(105 / 102 - 1)     # 101 is under the price
    assert out["put wall distance"] == pytest.approx(1 - 98 / 102)
    assert out["puts less calls oi change"] == pytest.approx((50 - 25) / 70)
    assert out["range today"] == pytest.approx(math.log(4 / 100))


def test_the_retry_learns_only_from_earlier_rows_and_keeps_to_its_window(tmp_path, made):
    from engine import nse_ml_retry as retry

    rows = study.table(*study.load(store(tmp_path, *made)))[0]
    X = np.array([r["x"] for r in rows])
    y = np.array([np.sign(r["move"]) for r in rows])
    # With no window it is the first study's walk.
    assert np.allclose(retry.walk(X, y, None), study.walk(X, y, study.ridge), equal_nan=True)
    # Rows older than the window, and the row just before a block, change nothing in that block.
    changed = y.copy()
    changed[:100] = -changed[:100]
    changed[study.TRAIN - 1] = -changed[study.TRAIN - 1]
    block = slice(study.TRAIN, study.TRAIN + study.STEP)
    assert np.array_equal(retry.walk(X, y, 400)[block], retry.walk(X, changed, 400)[block])
    out = retry.retry(rows, shuffles=200)
    assert [out[name]["trades"] for name in retry.VARIANTS] == [out["forecast"]] * 3
    assert out["target"]["right"] > 0.8 and out["target"]["passes"] and out["tries"] == 7
