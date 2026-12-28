"""The Time windows study, on made up bars with answers worked by hand."""
import io
from datetime import date

import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from fastapi.testclient import TestClient

from engine import window_study as study
from engine.api import app
from engine.lake import Lake, read_bars_csv


def bars(rows: list[tuple[str, float, float]]) -> bytes:
    head = "datetime,open,high,low,close,volume\n"
    return (head + "".join(f"{t},{o},{max(o, c)},{min(o, c)},{c},0\n" for t, o, c in rows)).encode()


@pytest.fixture
def lake(tmp_path):
    lk = Lake(str(tmp_path / "lake"))
    lk.write_bars(read_bars_csv(bars([
        # Tuesday: two full 5 minute windows, and a third with no last minute, which is left out.
        ("2022-01-04 09:30", 4000, 4001), ("2022-01-04 09:34", 4001, 4006), ("2022-01-04 09:35", 4006, 4006),
        ("2022-01-04 09:39", 4005, 4002), ("2022-01-04 09:40", 4002, 4002), ("2022-01-04 16:00", 1, 1),
        ("2022-01-17 09:30", 1, 1), ("2022-01-17 09:34", 1, 1),                      # the exchange was closed
        ("2022-11-25 12:55", 100, 100), ("2022-11-25 12:59", 100, 101),              # a half day
        ("2022-11-25 13:00", 1, 1), ("2022-11-25 13:04", 1, 1),
    ]), "America/New_York"), "cme", "ES_RAW", "1m")
    lk.write_bars(read_bars_csv(bars([
        ("2025-01-06 09:15", 100, 101), ("2025-01-06 09:29", 102, 103),
        ("2025-01-07 09:15", 200, 201), ("2025-01-07 09:29", 198, 197),
    ]), "Asia/Kolkata"), "nse", "NIFTY", "1m")
    return lk


def us(lake, **kw):
    args = dict(symbol="ES", instrument="future", side="buy", step=5, first="09:30", last="16:00",
                start=date(2021, 12, 28), end=date(2024, 12, 27)) | kw
    return study.run(lake, **args)


def row(result, day, window):
    return next(r for r in result["rows"] if r["day"] == day and r["window"] == window)


def test_us_entry_exit_costs_days_and_second_count(lake):
    out = us(lake)
    cost = 2 * 0.5 + 5.14 / 50
    assert study.us_cost_points("ES") == pytest.approx(cost) and study.us_cost_points("NQ") == pytest.approx(1 + 5.14 / 20)
    assert (out["sessions"], out["first_day"], out["last_day"]) == (2, "2022-01-04", "2022-11-25")
    assert {r["window"] for r in out["rows"]} == {"09:30-09:35", "09:35-09:40", "12:55-13:00"}
    tue = row(out, "Tuesday", "09:30-09:35")
    assert (tue["trades"], tue["win"], tue["trades_per_day"]) == (1, 100.0, 1.0)
    assert tue["return"] == pytest.approx((6 - cost) / 4000 * 100) and tue["gross_return"] == pytest.approx(6 / 4000 * 100)
    every = row(out, "All days", "09:35-09:40")
    assert (every["trades"], every["win"], every["trades_per_day"]) == (1, 0.0, 0.5)
    assert every["gross_return"] == pytest.approx(-4 / 4006 * 100)
    assert row(out, "Monday", "09:30-09:35")["trades"] == 0
    assert any("no differences" in n for n in out["notes"])
    assert row(us(lake, side="sell"), "All days", "09:30-09:35")["gross_return"] == pytest.approx(-6 / 4000 * 100)


def test_second_count_catches_a_wrong_row(lake):
    b = lake.read_bars("cme", "ES_RAW", "1m").select(["ts", "open", "close"]).to_pandas()
    args = ("ES", "buy", 5, 570, 960, date(2021, 12, 28), date(2024, 12, 27))
    rows = us(lake)["rows"]
    assert study.us_check(b, rows, *args) == 0
    rows[0]["trades"] += 1
    assert study.us_check(b, rows, *args) == 1


def test_held_back_days_are_never_read(lake):
    held = [{"market": "cme", "symbol": "ES", "start": "2022-06-01"}]
    out = us(lake, held=held)
    assert out["last_day"] == "2022-01-04" and any("held back" in n for n in out["notes"])
    with pytest.raises(study.StudyError, match="held back"):
        us(lake, held=held, start=date(2022, 7, 1))


def test_india_index_and_both_option_legs(lake):
    args = dict(symbol="NIFTY", side="sell", step=15, first="09:15", last="09:30", start=date(2025, 1, 1),
                end=date(2025, 1, 10))
    out = study.run(lake, instrument="index", **args)
    every = row(out, "All days", "09:15-09:30")
    assert every["trades"] == 2 and every["return"] == pytest.approx((-3 / 100 + 3 / 200) * 100)
    assert "No costs" in out["what"]

    chain = [(d, hm, k, r, o, c) for d, k in (("2025-01-06", 100.0), ("2025-01-07", 200.0)) for r in ("C", "P")
             for hm, o, c in (("09:15", 10.0, 10.0), ("09:29", 9.0, 8.0))]
    t = pa.table({"ts": pa.array([pd.Timestamp(f"{d} {hm}", tz="Asia/Kolkata").tz_convert("UTC") for d, hm, *_ in chain],
                                 pa.timestamp("us", tz="UTC")),
                  "strike": [x[2] for x in chain], "right": [x[3] for x in chain],
                  "open": [x[4] for x in chain], "close": [x[5] for x in chain]})
    buf = io.BytesIO()
    pq.write_table(t, buf)
    lake.store.put("options/market=nse/underlying=NIFTY/expiry=2025-01-07/data.parquet", buf.getvalue())
    both = row(study.run(lake, instrument="call_put", **args), "All days", "09:15-09:30")
    assert both["trades"] == 2                                              # one position a day, two legs
    assert both["gross_return"] == pytest.approx(4 / 100 * 100 + 4 / 200 * 100)      # 2 points a leg, sold
    assert both["return"] < both["gross_return"]                            # charges and slippage


@pytest.mark.parametrize("change, message", [
    (dict(instrument="index"), "futures"), (dict(first="09:00"), "inside"), (dict(step=400), "longer"),
    (dict(end=date(2027, 6, 1)), "calendar"), (dict(symbol="GOLD"), "Pick one"),
])
def test_refusals_say_why(lake, change, message):
    with pytest.raises(study.StudyError, match=message):
        us(lake, **change)


def test_the_endpoint_runs_and_explains_a_refusal(lake, monkeypatch):
    monkeypatch.setattr(Lake, "from_env", classmethod(lambda cls: lake))
    body = {"symbol": "ES", "instrument": "future", "side": "buy", "step": 5, "first": "09:30", "last": "16:00",
            "start": "2021-12-28", "end": "2024-12-27", "held": []}
    client = TestClient(app)
    ok = client.post("/study/windows", json=body)
    assert ok.status_code == 200 and ok.json()["sessions"] == 2
    bad = client.post("/study/windows", json=body | {"first": "09:00"})
    assert bad.status_code == 422 and "inside" in bad.json()["detail"]
