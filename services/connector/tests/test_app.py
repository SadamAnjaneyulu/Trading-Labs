"""The program end to end, talking over a real local socket to a stand in for the NinjaTrader add-on."""
import json
import socket
import threading
import time
from pathlib import Path

import pytest

import test_runner  # noqa: F401  (sets the import paths)
from connector.app import App
from connector.config import ConfigError, load
from connector.ninjatrader import NinjaTrader, parse
from connector.runner import Order

ROOT = Path(__file__).resolve().parents[1]
T0 = 1736348400000          # 2025-01-08 15:00 UTC = 09:00 Chicago, in milliseconds


def settings(tmp_path, **changes):
    raw = json.loads((ROOT / "settings.example.json").read_text())
    raw.update(changes)
    raw["token_file"] = str(tmp_path / "token")
    p = tmp_path / "s.json"
    p.write_text(json.dumps(raw))
    return p


def test_the_example_settings_load_with_the_practice_account(tmp_path):
    cfg = load(settings(tmp_path))
    assert cfg.account == "Sim101" and not cfg.armed and cfg.limits.daily_loss == 200


@pytest.mark.parametrize("change,message", [
    ({"account": "APEX-123"}, "armed"),
    ({"account": "APEX-123", "armed": "yes"}, "armed"),
    ({"limits": {"contracts": 1, "max_contracts": 1}}, "daily_loss"),
    ({"platform": "rithmic"}, "not supported"),
])
def test_unsafe_or_incomplete_settings_are_refused(tmp_path, change, message):
    with pytest.raises(ConfigError, match=message):
        load(settings(tmp_path, **change))


def test_a_real_account_runs_only_when_armed(tmp_path):
    assert load(settings(tmp_path, account="APEX-123", armed=True)).armed


class AddOn:
    """Accepts one connection at a time and records what the connector says."""

    def __init__(self):
        self.srv = socket.create_server(("127.0.0.1", 0))
        self.port = self.srv.getsockname()[1]
        self.got: list[str] = []
        self.conn = None
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self):
        while True:
            try:
                conn, _ = self.srv.accept()
            except OSError:
                return
            self.conn = conn
            try:
                for line in conn.makefile("r"):
                    self.got.append(line.rstrip("\n"))
            except OSError:
                pass

    def send(self, *lines):
        self.conn.sendall("".join(x + "\n" for x in lines).encode())

    def wait(self, pred, what):
        end = time.time() + 10
        while time.time() < end:
            if pred():
                return
            time.sleep(0.02)
        raise AssertionError(f"timed out waiting for {what}: {self.got[-5:]}")

    def orders(self):
        return [x.split("|") for x in self.got if x.startswith("ORDER|")]


def pump(app, platform, now_ms, until=None, seconds=3):
    """Handle queued events with a chosen clock."""
    end = time.time() + seconds
    while time.time() < end:
        while not platform.events.empty():
            app.handle(platform.events.get(), now_ms * 1000)
        if until is None or until():
            return
        time.sleep(0.02)
    raise AssertionError("timed out")


def minute(k):
    return T0 + k * 60_000


def test_a_session_over_the_socket_with_restart(tmp_path):
    addon = AddOn()
    (tmp_path / "token").write_text("secret")
    params = {"gap_pct": 0.1, "mode": "follow", "direction": "both", "stop_type": "points", "stop_value": 10,
              "target_type": "points", "target_value": 20, "intraday": True}
    cfg = load(settings(tmp_path, port=addon.port, strategy={"template": "gap", "bar_minutes": 1, "params": params},
                        session={"tz": "America/Chicago", "open": "09:00", "close": "15:00"},
                        limits={"contracts": 1, "max_contracts": 1, "daily_loss": 200}))

    def connect():
        platform = NinjaTrader(cfg.host, cfg.port, cfg.token_file, cfg.account, cfg.instrument, cfg.history_days)
        app = App(cfg, platform, tmp_path / "run")
        addon.got.clear()
        platform.start()
        addon.wait(lambda: any(x.startswith("HELLO|secret|Sim101|MNQ 03-27|") for x in addon.got), "hello")
        return app, platform

    app, platform = connect()
    yesterday = minute(-1440 + 359)     # 14:59 the day before: the last minute, closing at 100
    addon.send("WORKING", f"BAR|{yesterday}|100|101|99|100", "SYNCED")
    pump(app, platform, minute(0), lambda: app.ready)

    addon.send(f"OPEN|{minute(0)}|101")                             # a 1% gap up: buy
    pump(app, platform, minute(0), lambda: addon.orders())
    _, tag, side, qty, kind, price, oco = addon.orders()[0]
    assert (side, qty, kind) == ("1", "1", "market") and tag.endswith("-entry")
    addon.wait(lambda: any(x.startswith("FLATAT|") for x in addon.got), "flat-by time")

    addon.send(f"FILL|e1|{tag}|101.25|1|{minute(0)}|0")
    pump(app, platform, minute(0), lambda: len(addon.orders()) == 3)
    stop, target = addon.orders()[1], addon.orders()[2]
    assert stop[2:6] == ["-1", "1", "stop", "91.0"] and target[2:6] == ["-1", "1", "limit", "121.0"]
    assert stop[6] == target[6] != ""                               # one cancels the other

    # The program dies and starts again. The add-on repeats the fill and lists only the stop: the target comes back.
    platform.close()
    app, platform = connect()
    addon.send(f"FILL|e1|{tag}|101.25|1|{minute(0)}|1", f"WORKING|{stop[1]}", "SYNCED", "ACCOUNT|1|0")
    pump(app, platform, minute(1), lambda: app.ready)
    addon.wait(lambda: len(addon.orders()) == 1, "the target sent again")
    assert app.runner.position() == 1 and addon.orders()[0][2:6] == ["-1", "1", "limit", "121.0"]

    (tmp_path / "run" / "STOP").write_text("")
    app.tick(minute(1) * 1000)
    addon.wait(lambda: any(o[4] == "market" for o in addon.orders()), "the closing order")
    close = next(o for o in addon.orders() if o[4] == "market")
    assert close[2:4] == ["-1", "1"]
    assert f"CANCEL|{stop[1]}" in addon.got
    addon.send(f"FILL|e2|{close[1]}|100.5|1|{minute(1)}|0", "ACCOUNT|0|-1.5")
    pump(app, platform, minute(1), lambda: app.runner.position() == 0)
    rows = (tmp_path / "run" / "fills.csv").read_text().splitlines()
    assert len(rows) == 3 and rows[1].split(",")[2] == "entry"
    platform.close()


def test_orders_without_a_connection_are_reported_as_rejected(tmp_path):
    platform = NinjaTrader("127.0.0.1", 1, tmp_path / "none", "Sim101", "MNQ 03-27", 5)
    platform.submit(Order("tl-1-1-entry", 1, 1, "market"))
    assert platform.events.get_nowait()[:2] == ("reject", "tl-1-1-entry")


def test_messages_are_read_with_times_in_microseconds():
    assert parse("BAR|1000|1|2|0.5|1.5") == ("bar", 1_000_000, 1.0, 2.0, 0.5, 1.5)
    assert parse("FILL|x|tl-1|2.5|3|7|1") == ("fill", "x", "tl-1", 2.5, 3, 7000, True)
    assert parse("NOPE") is None
