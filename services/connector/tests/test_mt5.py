"""The MetaTrader adapter against a stand in for MetaQuotes' package, using the names its documentation gives."""
from datetime import datetime, timezone
from types import SimpleNamespace as N

import pytest

import test_runner  # noqa: F401
from test_app import settings

from connector.app import App
from connector.config import ConfigError, load, with_strategy
from connector.mt5 import MAGIC, MT5, MT5Error
from connector.runner import Order
from connector.session import MINUTE, to_us

NOW = to_us(datetime(2025, 1, 8, 15, 0, 1, tzinfo=timezone.utc))       # 09:00:01 Chicago
T0 = NOW - 1_000_000
SHIFT = 2                                                              # the broker's clock: UTC+2 in January
SERVER = {"tz": "UTC", "plus_hours": SHIFT}


class Terminal:
    TRADE_ACTION_DEAL, TRADE_ACTION_PENDING, TRADE_ACTION_SLTP, TRADE_ACTION_REMOVE, TRADE_ACTION_CLOSE_BY = 1, 5, 6, 8, 10
    TIMEFRAME_M1 = 1

    def __init__(self):
        self.now, self.shift = NOW, SHIFT
        self.login, self.trade_mode, self.algo = 123456, 0, True
        self.bid, self.ask, self.ticks = 101.0, 101.0, 0
        self.bars = [(T0 - MINUTE * 1381, 100, 101, 99, 100)]
        self.positions, self.pending, self.deals, self.history, self.requests = [], [], [], {}, []
        self.next = 100
        self.refuse = None

    def server(self, us):
        return us / 1e6 + self.shift * 3600

    # reading
    def initialize(self):
        return True

    def last_error(self):
        return (1, "stand in")

    def account_info(self):
        return N(login=self.login, trade_mode=self.trade_mode, trade_allowed=True, trade_expert=True)

    def terminal_info(self):
        return N(trade_allowed=self.algo)

    def symbol_select(self, symbol, on):
        return symbol == "NAS100"

    def symbol_info(self, symbol):
        return N(trade_tick_size=0.25, volume_min=0.1, volume_step=0.1, filling_mode=1, digits=2)

    def symbol_info_tick(self, symbol):
        self.ticks += 1
        return N(bid=self.bid, ask=self.ask, time_msc=int(self.server(self.now) * 1000) + self.ticks)

    def copy_rates_from_pos(self, symbol, frame, start, count):
        return [dict(time=self.server(t), open=o, high=h, low=l, close=c) for t, o, h, l, c in self.bars[-count:]]

    def positions_get(self, symbol=None):
        return list(self.positions)

    def orders_get(self, symbol=None):
        return list(self.pending)

    def history_orders_get(self, ticket):
        return [self.history[ticket]] if ticket in self.history else []

    def history_deals_get(self, date_from, date_to):
        return list(self.deals)

    # writing
    def _ticket(self):
        self.next += 1
        return self.next

    def _deal(self, order, position, side, volume, price, reason=3, entry=0, profit=0.0):
        self.deals.append(N(ticket=self._ticket(), order=order, position_id=position, type=0 if side > 0 else 1,
                            volume=volume, price=price, reason=reason, entry=entry, profit=profit, commission=-0.5,
                            swap=0.0, fee=0.0, symbol="NAS100", time_msc=int(self.server(self.now) * 1000)))

    def open(self, order, side, volume, price):
        self.positions.append(N(ticket=order, type=0 if side > 0 else 1, volume=volume, sl=0.0, tp=0.0, magic=MAGIC,
                                profit=0.0, swap=0.0, price_open=price))
        self._deal(order, order, side, volume, price)

    def shut(self, position, volume, price, order, reason=3, profit=0.0):
        position.volume = round(position.volume - volume, 8)
        if position.volume <= 0:
            self.positions.remove(position)
        self._deal(order, position.ticket, -1 if position.type == 0 else 1, volume, price, reason, 1, profit)

    def order_send(self, r):
        self.requests.append(r)
        done = N(retcode=10009, order=0, comment="done")
        kind = r["action"]
        if kind == self.refuse:
            return N(retcode=10016, order=0, comment="Invalid stops")
        if kind == self.TRADE_ACTION_DEAL:
            done.order = self._ticket()
            side = 1 if r["type"] == 0 else -1
            self.history[done.order] = N(magic=r["magic"], comment=r["comment"])
            if "position" in r:
                p = next(p for p in self.positions if p.ticket == r["position"])
                self.shut(p, r["volume"], r["price"], done.order)
            else:
                self.open(done.order, side, r["volume"], r["price"])
        elif kind == self.TRADE_ACTION_PENDING:
            done.order = self._ticket()
            self.history[done.order] = N(magic=r["magic"], comment=r["comment"])
            self.pending.append(N(ticket=done.order, magic=r["magic"], comment=r["comment"], type=r["type"],
                                  volume=r["volume"], price=r["price"]))
        elif kind == self.TRADE_ACTION_REMOVE:
            self.pending = [o for o in self.pending if o.ticket != r["order"]]
        elif kind == self.TRADE_ACTION_SLTP:
            p = next(p for p in self.positions if p.ticket == r["position"])
            p.sl, p.tp = r["sl"], r["tp"]
        elif kind == self.TRADE_ACTION_CLOSE_BY:
            a = next(p for p in self.positions if p.ticket == r["position"])
            b = next(p for p in self.positions if p.ticket == r["position_by"])
            for p in (a, b):
                self.positions.remove(p)
                self._deal(self._ticket(), p.ticket, -1 if p.type == 0 else 1, p.volume, 100, 3, 3)
        return done

    def fill_pending(self, order):
        self.pending.remove(order)
        self.open(order.ticket, 1 if order.type == 2 else -1, order.volume, order.price)


def mt5_settings(tmp_path, **changes):
    base = dict(platform="mt5", account="123456", armed=True, instrument="NAS100", market="NQ", lots_per_contract=0.2,
                server_time=SERVER,
                strategy={"template": "gap", "bar_minutes": 1, "params": {
                    "gap_pct": 0.1, "mode": "follow", "direction": "both", "stop_type": "points", "stop_value": 10,
                    "target_type": "points", "target_value": 20, "intraday": True}},
                session={"tz": "America/Chicago", "open": "09:00", "close": "15:00"})
    base.update(changes)
    return settings(tmp_path, **base)


def build(tmp_path, api):
    return MT5("123456", "NAS100", 0.25, 0.2, SERVER, 2, tmp_path / "links.json", api=api, now=lambda: api.now)


def running(tmp_path):
    api = Terminal()
    cfg = load(mt5_settings(tmp_path))
    platform = build(tmp_path, api)
    platform.connect()
    app = App(cfg, platform, tmp_path / "run")
    turn(app, api, platform), turn(app, api, platform)      # the first price only starts the clock check
    return api, app, platform


def turn(app, api, platform):
    platform.step()
    while not platform.events.empty():
        app.handle(platform.events.get(), api.now)


def events(platform):
    return [platform.events.get() for _ in range(platform.events.qsize())]


def test_an_entry_is_protected_by_the_positions_own_stop_and_target(tmp_path):
    api, app, platform = running(tmp_path)
    assert app.ready and not api.requests

    api.bars.append((T0, 101, 101.25, 100.75, 101))                 # the session opens 1% higher
    turn(app, api, platform)
    entry = api.requests[0]
    assert (entry["action"], entry["type"], entry["volume"]) == (api.TRADE_ACTION_DEAL, 0, 0.2)

    turn(app, api, platform)                                         # the fill comes back
    assert app.runner.position() == 1
    assert (api.positions[0].sl, api.positions[0].tp) == (91.0, 121.0)

    api.shut(api.positions[0], 0.2, 121.0, api._ticket(), reason=5, profit=40.0)        # the target is hit
    turn(app, api, platform), turn(app, api, platform)
    assert app.runner.position() == 0 and not app.runner.halted and not api.positions
    assert [f["role"] for f in app.recent] == ["entry", "target"]


def test_a_restart_finds_its_position_and_protection_again(tmp_path):
    api, app, platform = running(tmp_path)
    api.bars.append((T0, 101, 101.25, 100.75, 101))
    turn(app, api, platform), turn(app, api, platform)
    sent = len(api.requests)

    again = build(tmp_path, api)
    again.connect()
    app2 = App(app.cfg, again, tmp_path / "run")
    turn(app2, api, again), turn(app2, api, again), turn(app2, api, again)
    assert app2.ready and app2.runner.position() == 1 and not app2.runner.halted
    assert len(api.requests) == sent                                  # nothing is sent a second time

    api.shut(api.positions[0], 0.2, 91.0, api._ticket(), reason=4)     # the stop, placed before the restart
    turn(app2, api, again)
    assert app2.runner.position() == 0 and not app2.runner.halted


def test_an_exit_only_closes_and_a_refused_stop_flattens(tmp_path):
    api, app, platform = running(tmp_path)
    api.bars.append((T0, 101, 101.25, 100.75, 101))
    turn(app, api, platform)
    api.refuse = api.TRADE_ACTION_SLTP
    turn(app, api, platform)                                         # fill arrives, the stop is refused
    assert app.runner.halted and "stop order was rejected" in app.runner.halted
    assert not api.positions                                         # so the position was closed
    events(platform)
    platform.submit(Order("tl-1-10-exit", -1, 1, "market"))           # nothing left: nothing is opened
    assert not api.positions and events(platform)[-1][:2] == ("reject", "tl-1-10-exit")


def test_a_limit_waits_unless_the_price_is_already_through_it(tmp_path):
    api = Terminal()
    platform = build(tmp_path, api)
    platform.connect()
    platform.submit(Order("tl-1-1-entry", 1, 1, "limit", 100.0))
    assert api.requests[-1]["action"] == api.TRADE_ACTION_PENDING
    platform.cancel("tl-1-1-entry")
    assert not api.pending
    platform.submit(Order("tl-1-2-entry", 1, 1, "limit", 102.0))
    assert api.requests[-1]["action"] == api.TRADE_ACTION_DEAL


def test_both_resting_entries_filling_is_netted_off(tmp_path):
    api = Terminal()
    platform = build(tmp_path, api)
    platform.connect()
    platform.submit(Order("tl-1-1-entry", 1, 1, "limit", 100.0))
    platform.submit(Order("tl-1-2-entry", -1, 1, "limit", 103.0))
    for o in list(api.pending):
        api.fill_pending(o)
    platform.poll_account()
    got = events(platform)
    assert not api.positions
    assert [e[2] for e in got if e[0] == "fill"] == ["tl-1-1-entry", "tl-1-2-entry"]
    assert got[-1][:2] == ("account", 0)


def test_the_daily_loss_counts_open_and_closed_results(tmp_path):
    api = Terminal()
    platform = build(tmp_path, api)
    platform.connect()
    api.open(api._ticket(), -1, 0.4, 100)
    api.positions[0].profit = -30.0
    platform.poll_account()
    assert events(platform)[-1] == ("account", -2, -30.5)


def test_anything_but_the_named_demo_account_is_refused(tmp_path):
    api = Terminal()
    for change, message in (({"trade_mode": 2}, "not a demo"), ({"login": 9}, "logged in to 9"),
                            ({"algo": False}, "Algo Trading")):
        t = Terminal()
        t.__dict__.update(change)
        with pytest.raises(MT5Error, match=message):
            build(tmp_path, t).connect()

    platform = build(tmp_path, api)                                  # the account is switched while running
    platform.connect()
    platform.step(), platform.step()
    events(platform)
    api.trade_mode = 2
    platform.submit(Order("tl-1-1-entry", 1, 1, "market"))
    platform.step()
    got = events(platform)
    assert not api.requests and got[0][:2] == ("reject", "tl-1-1-entry") and got[-1] == ("disconnected",)


def test_nothing_happens_until_the_server_time_is_confirmed(tmp_path):
    api = Terminal()
    api.shift = 3                                                    # settings say 2
    platform = build(tmp_path, api)
    platform.connect()
    platform.step(), platform.step(), platform.step()
    assert not events(platform)
    with pytest.raises(MT5Error, match=r"\+1\.00 hours"):
        platform.check_clock()
    api.shift = 2
    platform.step()
    assert events(platform)[-1] == ("synced",)


@pytest.mark.parametrize("change,message", [
    ({"armed": False}, "armed"),
    ({"account": "my-demo"}, "login number"),
    ({"lots_per_contract": 0}, "lots_per_contract"),
    ({"server_time": {"tz": "Mars/Base", "plus_hours": 0}}, "time zone"),
])
def test_incomplete_metatrader_settings_are_refused(tmp_path, change, message):
    with pytest.raises(ConfigError, match=message):
        load(mt5_settings(tmp_path, **change))


@pytest.mark.parametrize("missing", ["market", "lots_per_contract", "server_time"])
def test_metatrader_settings_have_no_defaults(tmp_path, missing):
    p = mt5_settings(tmp_path)
    p.write_text(p.read_text().replace(f'"{missing}"', f'"{missing}_"'))
    with pytest.raises(ConfigError, match=missing):
        load(p)


def test_the_site_strategy_is_matched_on_the_named_market(tmp_path):
    cfg = load(mt5_settings(tmp_path))
    spec = {"template": "gap", "symbol": "NQ", "params": cfg.params, "bar_minutes": 1,
            "session": {"tz": "America/Chicago", "open": "09:00", "close": "15:00"}}
    assert with_strategy(cfg, spec).template == "gap"
    with pytest.raises(ConfigError, match="tested on ES"):
        with_strategy(cfg, {**spec, "symbol": "ES"})


def test_quantower_runs_on_its_simulator_only(tmp_path):
    cfg = load(settings(tmp_path, platform="quantower", account="Account (USD)", instrument="MNQH7"))
    assert cfg.port == 36988
    for account in ("LFE0506000000", "Sim101"):
        with pytest.raises(ConfigError, match="Simulator"):
            load(settings(tmp_path, platform="quantower", account=account, armed=True))
