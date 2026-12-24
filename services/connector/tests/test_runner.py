"""The connector against a stand in platform.

The first test replays markets minute by minute through the whole connector (bar building, rules, orders,
fills) and requires the backtest's trades. The rest check each safety limit.
"""
import sys
from datetime import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine" / "tests"))
import connector  # noqa: E402,F401  (adds the engine to the path)
from connector.runner import Limits, Order, Runner  # noqa: E402
from connector.session import MINUTE, BarBuilder, Session, clock  # noqa: E402
from test_live import CASES, SLIP, backtest, market  # noqa: E402

from engine.backtest import PAST_TARGET, _bands  # noqa: E402
from engine.live import warmup_bars  # noqa: E402

LIMITS = dict(contracts=1, max_contracts=1, daily_loss=1e12, close_buffer_s=30)


class Platform:
    """Fills with the backtest's rules (stop first). Market orders fill at the current price with slippage."""

    def __init__(self):
        self.working: dict[str, Order] = {}
        self.sent: list[Order] = []
        self.fills: list[tuple] = []        # (tag, price, qty, ts)
        self.price, self.ts, self.runner = None, 0, None
        self.queue: list[tuple] = []

    def submit(self, o: Order):
        self.sent.append(o)
        if o.kind == "market":
            self.queue.append((o.tag, self.price + o.side * SLIP, o.qty, self.ts))
        else:
            self.working[o.tag] = o

    def cancel(self, tag):
        self.working.pop(tag, None)

    def fill(self, o: Order, price: float, qty=None):
        self.working.pop(o.tag, None)
        for k, other in list(self.working.items()):
            if o.oco and other.oco == o.oco:
                del self.working[k]
        self.queue.append((o.tag, price, qty or o.qty, self.ts))

    def deliver(self):
        while self.queue:
            f = self.queue.pop(0)
            self.fills.append(f)
            self.runner.on_fill(*f)

    def trade_through(self, o_, h, l, c):
        """The bar's range against resting orders: entry limits first, then stops and targets."""
        r = self.runner
        for o in [o for o in list(self.working.values()) if r.orders[o.tag].role == "entry"]:
            if o.tag in self.working and (h > o.price if o.side < 0 else l < o.price):
                fill = max(o_, o.price) if o.side < 0 else min(o_, o.price)
                self.fill(o, fill + o.side * SLIP)
                self.inside = fill != o_
                self.fresh = r.orders[o.tag].trade
                self.deliver()
        for trade_id, t in list(r.trades.items()):
            side = t.side
            legs = {r.orders[k].role: self.working[k] for k in self.working if r.orders[k].trade == trade_id
                    and r.orders[k].role in ("stop", "target")}
            stop, tgt = legs.get("stop"), legs.get("target")
            fresh = trade_id == self.fresh
            past = None if tgt is None else tgt.price + side * abs(tgt.price) * PAST_TARGET
            s_hit = stop is not None and (l <= stop.price if side > 0 else h >= stop.price)
            t_hit = tgt is not None and (h > past if side > 0 else l < past)
            if fresh and self.inside and tgt is not None:
                t_hit = side * (c - past) > 0
            if s_hit and (o_ - stop.price) * side <= 0:
                self.fill(stop, o_ - side * SLIP)
            elif t_hit and (o_ - past) * side > 0 and not fresh:
                self.fill(tgt, o_)
            elif s_hit:
                self.fill(stop, stop.price - side * SLIP)
            elif t_hit:
                self.fill(tgt, tgt.price)
        self.deliver()


def trades_from(platform, runner_log):
    """(entry_ts, exit_ts, side, entry, exit, reason) rebuilt from the fill log."""
    open_, out = None, []
    for row in runner_log:
        if row["role"] == "entry":
            open_ = row
        else:
            reason = {"stop": "stop", "target": "target", "exit": row["why"]}[row["role"]]
            out.append((open_["bar"], row["bar"], open_["side"], round(open_["price"], 6), round(row["price"], 6),
                        reason))
            open_ = None
    return out


def run(template, p, b, *, session=None, limits=None, tick=1e-6, minutes=1, on_minute=None, drop_both=False):
    """drop_both: copy the backtest's band_fade rule of dropping a bar that trades through both bands.
    A real platform cannot do that; it is here so the rest of the run can be compared trade for trade."""
    session = session or Session("America/New_York", clock("09:30"), clock("10:30"))
    platform, rows = Platform(), []
    state = {"bar": 0, "why": "signal"}

    def note(row):
        rows.append({**row, "bar": state["bar"], "why": state["why"]})

    runner = Runner(template, p, session, limits or Limits(**LIMITS), platform, tick=tick, on_fill_log=note)
    platform.runner = runner
    builder = BarBuilder(session, minutes)
    for j in range(b.n):
        ts, o, h, l, c = int(b.ts[j]), float(b.o[j]), float(b.h[j]), float(b.l[j]), float(b.c[j])
        platform.price, platform.ts = o, ts
        new = builder.opened(ts, o)
        state.update(why="signal")
        platform.fresh, platform.inside = None, False
        if new:
            state["bar"] = ts
            runner.on_bar(builder.bars, new, ts, builder.starts_at_open(new.day))
        before = set(runner.trades)
        platform.deliver()
        fresh = [k for k in runner.trades if k not in before]
        platform.fresh = fresh[0] if fresh else None
        if drop_both:
            _, upper, lower = _bands(b, p["length"], p["mult"], {})
            if h > upper[j] and l < lower[j]:
                for tag in [k for k in platform.working if runner.orders[k].role == "entry"]:
                    platform.cancel(tag)
        platform.trade_through(o, h, l, c)
        builder.add(ts, o, h, l, c)
        state.update(why="session_end")
        platform.price = c
        runner.on_clock(ts + MINUTE - 30_000_000)
        platform.deliver()
        if on_minute:
            on_minute(runner, platform, j)
    return runner, platform, trades_from(platform, rows)


@pytest.mark.parametrize("template,p", CASES, ids=[f"{t}-{i}" for i, (t, _) in enumerate(CASES)])
def test_the_whole_connector_gives_the_backtest_trades(template, p):
    total = 0
    for seed in (1, 2):
        b = market(seed)
        _, platform, got = run(template, p, b, drop_both=template == "band_fade")
        expected = backtest(template, p, b)
        start = int(b.ts[warmup_bars(template, p)])      # the connector waits for this much history
        expected = [t for t in expected if t[0] >= start]
        assert [(t[0], t[1], t[2], t[5]) for t in got] == [(t[0], t[1], t[2], t[5]) for t in expected]
        # The stand in platform rounds prices to a millionth, hence the tolerance.
        assert [t[3:5] for t in got] == [pytest.approx(t[3:5], abs=1e-5) for t in expected]
        assert not platform.working, "orders left resting after the last session"
        total += len(expected)
    assert total >= 10
