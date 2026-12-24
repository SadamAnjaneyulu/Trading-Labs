"""The TopstepX client against a stand in for the Gateway API, shaped like the examples in its documentation."""
from datetime import datetime, timezone

import pytest

import test_runner  # noqa: F401
from test_app import settings

from connector.app import App
from connector.config import ConfigError, load
from connector.session import MINUTE, to_us
from connector.topstepx import TopstepError, TopstepX

NOW = to_us(datetime(2025, 1, 8, 15, 0, 1, tzinfo=timezone.utc))       # 09:00:01 Chicago
T0 = NOW - 1_000_000


def iso(us):
    return datetime.fromtimestamp(us / 1e6, tz=timezone.utc).isoformat()


class Gateway:
    def __init__(self):
        self.now = NOW
        self.bars = [(T0 - MINUTE * 1381, 100, 101, 99, 100)]        # yesterday's last minute
        self.orders, self.trades, self.positions, self.calls = [], [], [], []
        self.fail = False
        self.next_id = 100

    def __call__(self, path, body, token):
        self.calls.append((path, body))
        if self.fail:
            raise OSError("down")
        ok = {"success": True, "errorCode": 0, "errorMessage": None}
        if path == "/api/Auth/loginKey":
            return {**ok, "token": "t"}
        if path == "/api/Account/search":
            return {**ok, "accounts": [{"id": 7, "name": "PRACTICE1", "balance": 50000, "canTrade": True}]}
        if path == "/api/Contract/search":
            return {**ok, "contracts": [{"id": "CON.F.US.MNQ.H25", "name": "MNQH5", "tickSize": 0.25,
                                         "tickValue": 0.5, "activeContract": True}]}
        if path == "/api/History/retrieveBars":
            return {**ok, "bars": [{"t": iso(t), "o": o, "h": h, "l": l, "c": c, "v": 1}
                                   for t, o, h, l, c in reversed(self.bars)]}
        if path == "/api/Order/place":
            self.next_id += 1
            self.orders.append({**body, "id": self.next_id, "status": 1})
            return {**ok, "orderId": self.next_id}
        if path == "/api/Order/cancel":
            next(o for o in self.orders if o["id"] == body["orderId"])["status"] = 3
            return ok
        if path == "/api/Order/search":
            return {**ok, "orders": self.orders}
        if path == "/api/Trade/search":
            return {**ok, "trades": self.trades}
        if path == "/api/Position/searchOpen":
            return {**ok, "positions": self.positions}
        raise AssertionError(path)

    def fill(self, order, price, pnl=None):
        order["status"] = 2
        self.trades.append({"id": 500 + len(self.trades), "orderId": order["id"], "contractId": order["contractId"],
                            "price": price, "size": order["size"], "profitAndLoss": pnl, "fees": 0.7,
                            "voided": False, "creationTimestamp": iso(self.now)})


def cfg_for(tmp_path):
    params = {"gap_pct": 0.1, "mode": "follow", "direction": "both", "stop_type": "points", "stop_value": 10,
              "target_type": "points", "target_value": 20, "intraday": True}
    return load(settings(tmp_path, platform="topstepx", account="PRACTICE1", armed=True, username="me",
                         instrument="MNQH5", strategy={"template": "gap", "bar_minutes": 1, "params": params},
                         session={"tz": "America/Chicago", "open": "09:00", "close": "15:00"}))


def drain(app, api, platform):
    while not platform.events.empty():
        app.handle(platform.events.get(), api.now)


def test_an_entry_gets_its_stop_and_target_and_one_cancels_the_other(tmp_path):
    cfg, api = cfg_for(tmp_path), Gateway()
    platform = TopstepX("me", "key", cfg.account, cfg.instrument, cfg.tick_size, cfg.history_days,
                        post=api, now=lambda: api.now)
    platform.connect()
    app = App(cfg, platform, tmp_path / "run")
    platform.step()
    drain(app, api, platform)
    assert app.ready and not api.orders

    api.bars.append((T0, 101, 101.25, 100.75, 101))                 # the session opens 1% higher
    platform.step()
    drain(app, api, platform)
    entry = api.orders[0]
    assert (entry["type"], entry["side"], entry["size"], entry["contractId"]) == (2, 0, 1, "CON.F.US.MNQ.H25")

    api.fill(entry, 101.25)
    api.positions = [{"contractId": "CON.F.US.MNQ.H25", "type": 1, "size": 1, "averagePrice": 101.25}]
    platform.step()
    drain(app, api, platform)
    stop, target = api.orders[1], api.orders[2]
    assert (stop["type"], stop["side"], stop["stopPrice"]) == (4, 1, 91.0)
    assert (target["type"], target["side"], target["limitPrice"]) == (1, 1, 121.0)
    assert app.runner.position() == 1

    api.fill(target, 121.0, pnl=39.5)
    api.positions = []
    platform.step(), platform.step()
    drain(app, api, platform)
    assert app.runner.position() == 0 and stop["status"] == 3 and not app.runner.halted


def test_the_daily_loss_counts_the_open_position(tmp_path):
    api = Gateway()
    platform = TopstepX("me", "key", "PRACTICE1", "MNQH5", 0.25, 2, post=api, now=lambda: api.now)
    platform.connect()
    api.positions = [{"contractId": "CON.F.US.MNQ.H25", "type": 2, "size": 2, "averagePrice": 100.0}]
    api.bars.append((T0, 110, 110, 110, 110))
    platform.poll_bars()
    platform.poll_account()
    events = [platform.events.get() for _ in range(platform.events.qsize())]
    # short 2, price 10 points against: 2 x 40 ticks x 0.50
    assert events[-1] == ("account", -2, -40.0)


def test_five_failures_report_a_lost_connection_and_it_syncs_again(tmp_path):
    api = Gateway()
    platform = TopstepX("me", "key", "PRACTICE1", "MNQH5", 0.25, 2, post=api, now=lambda: api.now)
    platform.connect()
    platform.step()
    api.fail = True
    for _ in range(5):
        platform.step()
    api.fail = False
    platform.step()
    kinds = [platform.events.get()[0] for _ in range(platform.events.qsize())]
    assert kinds.index("disconnected") < len(kinds) - 1 and kinds[-1] == "synced"


def test_bars_stamped_in_the_future_are_refused():
    api = Gateway()
    platform = TopstepX("me", "key", "PRACTICE1", "MNQH5", 0.25, 2, post=api, now=lambda: api.now)
    platform.connect()
    api.bars.append((NOW + MINUTE, 1, 1, 1, 1))
    with pytest.raises(TopstepError, match="ahead of the clock"):
        platform.poll_bars()


def test_the_wrong_account_or_tick_size_is_refused():
    api = Gateway()
    with pytest.raises(TopstepError, match="PRACTICE1"):
        TopstepX("me", "key", "OTHER", "MNQH5", 0.25, 2, post=api).connect()
    with pytest.raises(TopstepError, match="tick_size"):
        TopstepX("me", "key", "PRACTICE1", "MNQH5", 0.5, 2, post=api).connect()


def test_topstep_accounts_need_arming_and_no_key_in_the_file(tmp_path):
    for change, message in (({}, "armed"), ({"armed": True, "api_key": "x"}, "API key")):
        with pytest.raises(ConfigError, match=message):
            load(settings(tmp_path, platform="topstepx", account="PRACTICE1", username="me", **change))
