"""The all stocks opening range test: clock based range, next bar entry, pooled sums, held back split."""
from datetime import date, datetime, timedelta, timezone

import pyarrow as pa

from engine import universe
from engine.lake import BARS_SCHEMA, Lake


def day_bars(day: date, path):
    """1 minute bars from 09:15 IST. path is (minute, price) pairs; each bar is flat at its price."""
    open_utc = datetime(day.year, day.month, day.day, 3, 45, tzinfo=timezone.utc)
    return [{"ts": open_utc + timedelta(minutes=m), "session_date": day, "open": p, "high": p, "low": p,
             "close": p, "volume": 1.0, "open_interest": None} for m, p in path]


def table(rows):
    return pa.Table.from_pylist(rows, schema=BARS_SCHEMA)


SPEC = {"run_id": "u1", "direction": "both", "bar_minutes": 5, "range_minutes": 15, "target_r": 2.0, "fee_pct": 0.0, "slippage_pct": 0.0,
        "oos_share": 0.3, "intrabar": "stop_first", "prior_trials": 0, "locks": {}}
# range 99..101 in the first 15 minutes, a 5 minute close above it at 09:30, entry 102 at 09:35, stop 99, target 108
# (the 09:40 bar trades past the target, which is what fills it; a touch would not)
WIN = [(0, 99.0), (5, 101.0), (10, 100.0), (15, 102.0), (20, 102.0), (25, 108.0), (26, 108.5), (30, 100.0)]


def test_range_is_by_the_clock_and_entry_is_the_next_bar():
    r = universe.trade_stock(universe.load_spec(dict(SPEC)), table(day_bars(date(2024, 1, 2), WIN)))
    [[_, net, gross]] = r["trades"]
    assert abs(net - 6 / 102) < 1e-7 and net == gross
    assert r["reasons"] == {"target": 1}


def test_costs_come_off_both_fills():
    s = universe.load_spec(SPEC | {"fee_pct": 0.053, "slippage_pct": 0.01})
    [[_, net, gross]] = universe.trade_stock(s, table(day_bars(date(2024, 1, 2), WIN)))["trades"]
    assert abs((gross - net) - (102 + 108) * 0.00063 / 102) < 1e-7


def test_a_day_without_a_first_five_minutes_is_skipped():
    r = universe.trade_stock(universe.load_spec(dict(SPEC)), table(day_bars(date(2024, 1, 2), WIN[1:])))
    assert r["trades"] == [] and r["skipped_days"] == 1


def test_pooled_sectors_and_split(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path / "lake"))
    lake = Lake.from_env()
    days = [date(2024, 1, 1) + timedelta(days=i) for i in range(20)]
    days = [d for d in days if d.weekday() < 5]
    for sym in ("AAA", "BBB"):
        lake.write_bars(table([x for d in days for x in day_bars(d, WIN)]), "nse", sym, "1m")
    cut = days[10]
    s = universe.load_spec(dict(SPEC, locks={"BBB": days[8].isoformat()}))
    plan = {"stocks": ["AAA", "BBB"], "first": days[0].isoformat(), "cut": cut.isoformat(), "end": days[-1].isoformat(),
            "sectors": {"AAA": "Energy", "BBB": "Banks"}, "sector_source": "test"}
    out = universe.reduce(s, plan, [universe.run_shard(s, lake, plan, i, 2) for i in range(2)])
    pooled = out["pooled"]
    n_oos = len(days) - 10
    assert pooled["in_sample"]["total_trades"] == 10 + 8          # BBB's already held back days stay out
    assert pooled["out_of_sample"]["total_trades"] == 2 * n_oos
    assert abs(pooled["out_of_sample"]["return_pct"] - n_oos * 6 / 102 * 100) < 1e-6   # the average stock's total
    assert [x["sector"] for x in out["sectors"]] == ["Banks", "Energy"]
    assert out["failed"] == [] and len(out["rows"]) == 2


def test_sector_file():
    rows = "Company Name,Industry,Symbol,Series,ISIN Code\n" + "".join(f"N{i},Chemicals,S{i},EQ,X\n" for i in range(120))
    assert universe.parse_sectors(rows.encode())["S5"] == "Chemicals"


def test_drawdown_is_read_at_each_days_close():
    d = date(2024, 1, 2).toordinal()
    trades = [[d, -0.5, -0.5], [d, 0.6, 0.6], [d + 1, -0.1, -0.1]]
    m = universe._measure(trades, 1, (date(2024, 1, 2), date(2024, 1, 3)), 1)
    assert abs(m["max_drawdown_pct"] - 0.1 / 1.1 * 100) < 1e-9          # the loss within day one never showed
