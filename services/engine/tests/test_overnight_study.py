"""Hand checked cases for buying Nifty at 15:20 and selling the next morning."""
import io
from datetime import date

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine.lake import Lake
from engine.option_orb import Day, charges
from engine.overnight_study import Rule, from_lake, futures_charges, options_night, run, table
from engine.put_window_study import minute_of

EPOCH = date(1970, 1, 1)
THU, FRI, MON = date(2024, 1, 4), date(2024, 1, 5), date(2024, 1, 8)
IN, OUT = minute_of("15:20"), minute_of("09:20")
ONE = Rule(exits=("09:20",))


def n(d):
    return (d - EPOCH).days


def day(d, morning, evening):
    """`morning` until 15:00, `evening` from then on."""
    m = np.arange(375)
    p = np.where(m < 345, morning, evening).astype(float)
    return Day(n(d), m, p, p, p, p)


def leg(morning, evening):
    m = np.arange(375)
    o = np.where(m < 345, morning, evening).astype(float)
    return (m, o, o.copy(), o.copy())


def chains(by_day, seen=None):
    def load(expiry):
        if seen is not None:
            seen.append(expiry)
        return {n(d): legs for d, legs in by_day.items()}
    return load


def both(call_in, call_out, put_in, put_out, strike=21_700.0):
    return chains({THU: {(strike, "C"): leg(1, call_in), (strike, "P"): leg(1, put_in)},
                   FRI: {(strike, "C"): leg(call_out, 1), (strike, "P"): leg(put_out, 1)}})


INDEX = [day(THU, 21_000, 21_724), day(FRI, 21_774, 21_800)]
FUTURES = {date(2024, 1, 25): {n(THU): day(THU, 21_050, 21_800), n(FRI): day(FRI, 21_855, 21_900)}}


def result(load, rule=ONE, index=INDEX, futures=FUTURES, expiries=(THU, FRI, date(2024, 1, 11))):
    return run(rule, index, futures, list(expiries), load)


def only(r, kind, slip):
    return next(x for x in r["results"] if x["instrument"] == kind and x["slippage"] == slip)


def test_minutes():
    assert (IN, OUT) == (365, 5)


def test_futures_charges_by_hand():
    # Rs 20 an order on 65 units, STT on the sale, stamp on the buy
    want = (40 / 65 + 0.0000193 * 43_000) * 1.18 + 0.0005 * 21_500 + 0.00002 * 21_500
    assert futures_charges(21_500, 21_500, 65) == pytest.approx(want)


def test_options_night_by_hand():
    x = options_night((100.0, 130.0), (90.0, 70.0), 0.5, 65)
    assert x["gross"] == 50 and x["slippage"] == pytest.approx(2.0)
    fees = charges(100.5, 129.5, 65) + charges(70.5, 89.5, 65)
    assert x["charges"] == pytest.approx(fees) and x["net"] == pytest.approx(48 - fees)


def test_both_instruments_over_one_night():
    r = result(both(150, 190, 120, 100))
    o = only(r, "options", 0.5)
    fees = charges(150.5, 189.5, 65) + charges(100.5, 119.5, 65)
    assert o["all"]["total_trades"] == 1
    assert o["all"]["return_pct"] == pytest.approx((60 - 2 - fees) * 65 / 2000)
    f = only(r, "futures", 1.0)
    cost = futures_charges(21_801, 21_854, 65)
    assert f["all"]["return_pct"] == pytest.approx((53 - cost) * 65 / 2000)
    assert only(r, "futures", 2.0)["all"]["return_pct"] < f["all"]["return_pct"]
    assert "options, exit 09:20" in table(r)


def test_expiry_is_after_the_exit_day():
    seen = []
    result(chains({}, seen))
    assert seen == [date(2024, 1, 11)]          # neither the buy day's expiry nor the sell day's


def test_near_month_is_the_contract_still_trading_on_the_exit_day():
    days = FUTURES[date(2024, 1, 25)]
    far = {k: day(EPOCH, 1, 1) for k in days}
    r = result(chains({}), futures={FRI: days, date(2024, 2, 1): far})
    assert only(r, "futures", 1.0)["points"] is None and only(r, "futures", 1.0)["all"]["total_trades"] == 1
    assert only(r, "futures", 1.0)["all"]["return_pct"] > 0
    r = result(chains({}), futures={date(2024, 3, 28): days})
    assert r["skipped"]["futures", "09:20"][0][1] == "near month not stored"


def test_a_missing_index_day_does_not_join_two_nights():
    futures = {date(2024, 1, 25): {n(d): day(d, 21_800, 21_800) for d in (THU, FRI, MON)}}
    r = result(chains({}), index=[day(THU, 21_700, 21_724), day(MON, 21_700, 21_724)], futures=futures)
    assert r["nights"] == 2                      # Thursday to Friday and Friday to Monday, not Thursday to Monday
    assert [x[1] for x in r["skipped"]["options", "09:20"]] == ["no option price at the entry",
                                                               "no index price at the entry"]


def test_missing_exit_price_is_listed_with_the_index_move():
    load = chains({THU: {(21_700.0, "C"): leg(1, 150), (21_700.0, "P"): leg(1, 120)}})
    r = result(load)
    assert r["skipped"]["options", "09:20"] == [("2024-01-04", "no option price at the exit", 50.0)]
    assert "index moved +50.0" in table(r)


def test_days_after_the_end_are_not_used():
    r = result(both(150, 190, 120, 100), rule=Rule(exits=("09:20",), end=THU.isoformat()))
    assert r["sessions"] == 1 and r["nights"] == 0


def bars(d, price):
    ts = [(n(d) * 86_400 + 3 * 3600 + 45 * 60 + 60 * i) * 1_000_000 for i in range(375)]
    cols = {"ts": pa.array(ts, pa.timestamp("us", tz="UTC")), "session_date": pa.array([d] * 375, pa.date32())}
    for k in ("open", "high", "low", "close"):
        cols[k] = pa.array([float(price)] * 375)
    cols["volume"] = pa.array([1.0] * 375)
    return pa.table(cols)


def test_read_from_a_stored_lake(tmp_path):
    lake = Lake(str(tmp_path))
    for d, price in ((THU, 21_724), (FRI, 21_774)):
        lake.write_bars(bars(d, price), "nse", "NIFTY", "1m")
        lake.write_bars(bars(d, price + 60), "nse", "NIFTY_FUT_2024-01-25", "1m")
    rows = [(d, right, p) for d, c, p_ in ((THU, 150, 120), (FRI, 190, 100), (MON, 999, 999))
            for right, p in (("C", c), ("P", p_))]
    ts = [(n(d) * 86_400 + 3 * 3600 + 45 * 60 + 60 * i) * 1_000_000 for d, _, _ in rows for i in range(375)]
    lake.store.put("options/market=nse/underlying=NIFTY/expiry=2024-01-11/data.parquet", parquet(pa.table({
        "ts": pa.array(ts, pa.timestamp("us", tz="UTC")),
        "strike": [21_700.0] * len(ts),
        "right": [r for _, r, _ in rows for _ in range(375)],
        "open": [float(p) for _, _, p in rows for _ in range(375)],
        "high": [float(p) for _, _, p in rows for _ in range(375)],
        "close": [float(p) for _, _, p in rows for _ in range(375)],
    })))
    r = from_lake(lake, Rule(exits=("09:20",), end=FRI.isoformat()))
    assert r["nights"] == 1
    # calls 150 to 190, puts 120 to 100: the two legs make 60; the future is 50 higher
    assert only(r, "options", 0.5)["all"]["return_pct"] == pytest.approx(
        (58 - charges(150.5, 189.5, 65) - charges(100.5, 119.5, 65)) * 65 / 2000)
    assert only(r, "futures", 1.0)["all"]["return_pct"] == pytest.approx(
        (48 - futures_charges(21_785, 21_833, 65)) * 65 / 2000)


def parquet(t):
    out = io.BytesIO()
    pq.write_table(t, out)
    return out.getvalue()
