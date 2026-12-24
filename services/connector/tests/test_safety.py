"""Each safety limit, one at a time, with the stand in platform from test_runner."""
from datetime import date, datetime, timezone

import pytest

from test_runner import CASES, LIMITS, Platform, run  # noqa: F401  (also sets the import paths)
from test_live import market

from connector.runner import Limits, Runner
from connector.session import MINUTE, BarBuilder, Session, clock, to_us

NY = Session("America/New_York", clock("09:30"), clock("10:30"))
GLOBEX = Session("America/Chicago", clock("17:00"), clock("16:00"))
CROSS = {"direction": "both", "stop_type": "points", "stop_value": 500.0, "target_type": "none", "target_value": 0.0,
         "intraday": True, "fast": 3, "slow": 8}


def us(*a):
    return to_us(datetime(*a, tzinfo=timezone.utc))


def started(template="ma_cross", p=CROSS, limits=None, tick=0.25):
    """A runner holding one position, taken from a replayed market."""
    b = market(1, sessions=3)
    seen = {}

    def grab(runner, platform, j):
        if not seen and j > 100 and runner.position() and platform.working:
            seen.update(runner=runner, platform=platform, j=j)
            raise StopIteration

    with pytest.raises(StopIteration):
        run(template, p, b, limits=limits, tick=tick, on_minute=grab)
    return seen["runner"], seen["platform"], b, seen["j"]


def test_a_stop_rests_at_the_platform_for_the_whole_position():
    r, p, _, _ = started()
    stops = [o for o in p.working.values() if o.kind == "stop"]
    assert len(stops) == 1 and stops[0].side == -r.position() and stops[0].qty == 1
    assert stops[0].price % 0.25 == 0


def test_daily_loss_limit_flattens_and_blocks_the_rest_of_the_day():
    r, p, _, _ = started(limits=Limits(**{**LIMITS, "daily_loss": 100.0}))
    before = len(p.sent)
    r.on_account(r.position(), -99.0)
    assert len(p.sent) == before
    r.on_account(r.position(), -100.0)
    p.deliver()
    assert r.position() == 0 and not p.working and r.day_stop == r.day


def test_no_entry_on_a_stopped_day():
    b = market(1, sessions=4)
    days = set()

    def lose(runner, platform, j):
        if runner.day and runner.day_stop != runner.day:
            runner.on_account(runner.position(), -1e9)
            platform.deliver()
            days.add(runner.day)

    runner, platform, _ = run("ma_cross", CROSS, b, limits=Limits(**{**LIMITS, "daily_loss": 100.0}), on_minute=lose)
    assert len(days) == 4 and not [o for o in platform.sent if o.tag.endswith("entry")]


def test_stop_switch_flattens_and_stays_stopped():
    r, p, _, _ = started()
    r.halt("kill switch")
    p.deliver()
    assert r.position() == 0 and not p.working and r.halted == "kill switch"


def test_an_unknown_position_stops_trading_but_is_not_closed():
    r, p, _, _ = started()
    sent, held = len(p.sent), r.position()
    for _ in range(3):
        r.on_account(held + 2, 0.0)
    assert r.halted and "expects" in r.halted and len(p.sent) == sent
    assert [o for o in p.working.values() if o.kind == "stop"], "our own stop stays in place"


def test_a_position_closed_elsewhere_takes_our_stop_with_it():
    r, p, _, _ = started()
    sent = len(p.sent)
    for _ in range(3):
        r.on_account(0, 0.0)
    assert r.halted and len(p.sent) == sent and not p.working and r.position() == 0


def test_a_missing_stop_is_only_sent_again_while_the_account_holds_the_trade():
    r, p, _, _ = started()
    sent, held = len(p.sent), r.position()
    r.on_working(set(), held)
    assert len(p.sent) > sent and not r.halted and p.sent[sent].kind == "stop"
    r, p, _, _ = started()
    sent = len(p.sent)
    r.on_working(set(), 0)          # closed by hand while the program was off
    assert r.halted and len(p.sent) == sent and r.position() == 0


def test_a_fill_for_an_order_it_never_sent_stops_trading():
    r, p, _, _ = started()
    r.on_fill("manual-order", 20000.0, 1, 0)
    assert r.halted


def test_two_exits_filling_is_undone():
    r, p, _, _ = started()
    stop = next(o for o in p.working.values() if o.kind == "stop")
    r.flatten("test")               # sends a market exit and asks to cancel the stop
    r.on_fill(stop.tag, stop.price, 1, 0)       # the stop had already filled at the platform
    p.deliver()
    assert r.position() == 0 and r.halted == "an exit filled twice"
    assert p.sent[-1].tag.endswith("undo")


def test_restart_keeps_the_position_and_sends_nothing_twice():
    r, p, _, _ = started()
    again = Runner(r.template, r.p, r.session, r.limits, p, tick=r.tick)
    again.restore(r.state())
    again.resume()
    assert again.position() == r.position() and again.last_bar_ts == r.last_bar_ts
    p.runner, sent = again, len(p.sent)
    from connector.session import NewBar
    again.on_bar([], NewBar(r.last_bar_ts, 20000.0, r.day, 5, r.last_bar_ts + MINUTE), r.last_bar_ts)
    assert len(p.sent) == sent
    stop = next(o for o in p.working.values() if o.kind == "stop")
    p.fill(stop, stop.price)
    p.deliver()
    assert again.position() == 0


def test_a_bar_seen_late_gets_no_entry():
    b = market(1, sessions=3)
    session, platform = NY, Platform()
    runner = Runner("ma_cross", CROSS, session, Limits(**LIMITS), platform, tick=0.25)
    platform.runner = runner
    builder = BarBuilder(session, 1)
    for j in range(b.n):
        new = builder.opened(int(b.ts[j]), float(b.o[j]))
        if new:
            runner.on_bar(builder.bars, new, int(b.ts[j]) + 60_000_000, True)
        builder.add(int(b.ts[j]), b.o[j], b.h[j], b.l[j], b.c[j])
    assert not platform.sent


def test_firm_cut_off_flattens_early_and_blocks_later_entries():
    b = market(1, sessions=6)
    cut = Limits(**{**LIMITS, "flat_by": clock("09:50")})
    _, platform, trades = run("ma_cross", CROSS, b, limits=cut)
    assert trades and not platform.working

    def minute(us_):
        return (us_ // MINUTE) % 1440

    assert all(minute(t[0]) < 14 * 60 + 50 and minute(t[1]) <= 14 * 60 + 50 for t in trades)


def test_sizes_outside_the_limit_are_refused():
    with pytest.raises(ValueError):
        Limits(contracts=2, max_contracts=1, daily_loss=100)
    with pytest.raises(ValueError):
        Limits(contracts=1, max_contracts=1, daily_loss=0)


def test_globex_session_takes_the_date_it_closes_on():
    # Sunday 5 January 2025, 17:00 Chicago is 23:00 UTC and belongs to Monday.
    assert GLOBEX.date_of(us(2025, 1, 5, 23, 0)) == date(2025, 1, 6)
    assert GLOBEX.date_of(us(2025, 1, 6, 21, 59)) == date(2025, 1, 6)
    assert GLOBEX.date_of(us(2025, 1, 6, 22, 0)) is None            # the daily pause
    assert GLOBEX.open_us(date(2025, 1, 6)) == us(2025, 1, 5, 23, 0)
    assert GLOBEX.close_us(date(2025, 1, 6)) == us(2025, 1, 6, 22, 0)


def test_five_minute_bars_are_the_same_as_the_data_the_backtest_reads(tmp_path):
    from engine.lake import BARS_SCHEMA, Lake
    import pyarrow as pa

    b = market(5, sessions=3)
    keep = [j for j in range(b.n) if j % 17 != 3]           # minutes with no trade have no bar
    table = pa.table({"ts": pa.array([int(b.ts[j]) for j in keep], pa.timestamp("us", tz="UTC")),
                      "session_date": pa.array([b.session_date[b.session[j]] for j in keep], pa.date32()),
                      "open": b.o[keep], "high": b.h[keep], "low": b.l[keep], "close": b.c[keep],
                      "volume": [1.0] * len(keep), "open_interest": pa.array([None] * len(keep), pa.float64())},
                     schema=BARS_SCHEMA)
    lake = Lake(str(tmp_path))
    lake.write_bars(table, "cme", "MNQ", "1m")
    want = lake.resample_bars("cme", "MNQ", "1m", 5).to_pylist()

    builder = BarBuilder(NY, 5)
    for j in keep:
        builder.opened(int(b.ts[j]), float(b.o[j]))
        builder.add(int(b.ts[j]), float(b.o[j]), float(b.h[j]), float(b.l[j]), float(b.c[j]))
    got = [(x.ts, x.day, x.o, x.h, x.l, x.c) for x in builder.bars]
    expected = [(to_us(r["ts"]), r["session_date"], r["open"], r["high"], r["low"], r["close"]) for r in want]
    assert got == expected[:len(got)] and len(got) == len(expected) - 1      # the last one is still forming
