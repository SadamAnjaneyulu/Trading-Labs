"""Run and Stop from the site, with a stand in platform. The site is stood in for by the answers it would send."""
import json
import queue

import pytest

import test_runner  # noqa: F401  (sets the import paths)
from connector.config import ConfigError, load, root, with_strategy
from connector.site import CONFIRM_US, SETTLE_US, Reporter, Supervisor
from test_app import settings

NOW = 1_736_348_400_000_000         # 2025-01-08 09:00 Chicago
M5 = 300_000_000
SPEC = {"template": "gap", "symbol": "NQ", "bar_minutes": 5,
        "params": {"gap_pct": 0.1, "mode": "follow", "direction": "both", "stop_type": "points", "stop_value": 50,
                   "target_type": "none", "target_value": 0, "intraday": True},
        "session": {"tz": "America/Chicago", "open": "17:00", "close": "16:00"}}
SITE = {"url": "https://example.test", "run_from_site": True}


class Platform:
    def __init__(self, cfg):
        self.cfg, self.events = cfg, queue.Queue()
        self.sent, self.cancelled, self.deadlines = [], [], []
        self.closed = False

    def start(self): pass
    def close(self): self.closed = True
    def submit(self, o): self.sent.append(o)
    def cancel(self, tag): self.cancelled.append(tag)
    def flat_deadline(self, us): self.deadlines.append(us)


def supervisor(tmp_path, **site):
    made = []
    cfg = load(settings(tmp_path, site={**SITE, **site}))

    def make(c):
        made.append(Platform(c))
        return made[-1]

    return Supervisor(cfg, make, tmp_path / "run"), made


def reply(revision=0, running=False, stops=0, strategy=SPEC):
    return {"ok": True, "id": "r1", "revision": revision, "running": running, "stops": stops, "strategy": strategy}


def hold_a_trade(sup, platform):
    """A gap at today's open: buys at market, the platform fills it and a stop goes in."""
    day_one = NOW - 24 * 3600 * 1_000_000
    open_today = NOW - 16 * 3600 * 1_000_000            # 17:00 Chicago the evening before
    for ts in (day_one, day_one + 60_000_000):
        sup.handle(("bar", ts, 100.0, 101.0, 99.0, 100.0), ts)
    sup.handle(("synced",), open_today)
    sup.handle(("open", open_today, 120.0), open_today)
    entry = platform.sent[-1]
    assert entry.kind == "market" and entry.side == 1
    sup.handle(("fill", "e1", entry.tag, 120.0, 1, open_today, False), open_today)
    assert sup.app.runner.position() == 1 and platform.sent[-1].kind == "stop"
    return open_today


def test_nothing_starts_until_run_is_pressed(tmp_path):
    sup, made = supervisor(tmp_path)
    sup.apply(reply(), NOW)
    assert not made and sup.status()["status"]["state"] == "waiting"
    sup.apply(reply(revision=1, running=True), NOW)
    assert len(made) == 1 and made[0].cfg.template == "gap" and made[0].cfg.account == "Sim101"
    assert sup.status()["status"] | {"state": "starting", "revision": 1} == sup.status()["status"]
    sup.apply(reply(revision=1, running=True), NOW)     # the same press is obeyed once
    assert len(made) == 1


def test_stop_flattens_then_disconnects_and_takes_back_the_backup_flatten(tmp_path):
    sup, made = supervisor(tmp_path)
    sup.apply(reply(), NOW)
    sup.apply(reply(revision=1, running=True), NOW)
    t = hold_a_trade(sup, made[0])
    sup.apply(reply(revision=2, stops=1), t)
    exit_order = made[0].sent[-1]
    assert exit_order.kind == "market" and exit_order.side == -1 and sup.status()["status"]["state"] == "stopping"
    sup.tick(t + SETTLE_US)
    assert not made[0].closed                           # not flat yet
    sup.handle(("fill", "x1", exit_order.tag, 119.0, 1, t, False), t)
    sup.tick(t + SETTLE_US)
    assert made[0].closed and sup.app is None and made[0].deadlines[-1] == 0
    status = sup.status()["status"]
    assert status["state"] == "waiting" and [f["role"] for f in status["fills"]] == ["entry", "exit"]


def test_stop_that_cannot_be_confirmed_says_so(tmp_path):
    sup, made = supervisor(tmp_path)
    sup.apply(reply(), NOW)
    sup.apply(reply(revision=1, running=True), NOW)
    t = hold_a_trade(sup, made[0])
    sup.apply(reply(revision=2, stops=1), t)
    sup.tick(t + CONFIRM_US + 1)
    status = sup.status()["status"]
    assert status["state"] == "error" and "CHECK THE ACCOUNT" in status["detail"] and not made[0].closed


def test_after_a_crash_it_carries_on_and_a_stop_pressed_meanwhile_flattens(tmp_path):
    sup, made = supervisor(tmp_path)
    sup.apply(reply(), NOW)
    sup.apply(reply(revision=1, running=True), NOW)
    t = hold_a_trade(sup, made[0])

    again, made_again = supervisor(tmp_path)            # no Ctrl+C: it was still marked as running
    assert len(made_again) == 1 and again.app.runner.position() == 1
    again.apply(reply(revision=2, stops=1), t)          # Stop arrives before the platform has answered
    assert not made_again[0].sent
    again.handle(("synced",), t)
    assert made_again[0].sent[-1].kind == "market" and made_again[0].sent[-1].side == -1


def test_ctrl_c_leaves_run_off(tmp_path):
    sup, made = supervisor(tmp_path)
    sup.apply(reply(revision=1, running=True), NOW)
    sup.shutdown()
    assert sup.status()["status"]["state"] == "ended" and sup.status()["status"]["revision"] == 1
    again, made_again = supervisor(tmp_path)
    again.apply(reply(revision=1, running=True), NOW)   # an old press does not start it again
    assert not made_again


def test_a_halt_is_reported_and_needs_a_new_run(tmp_path):
    sup, made = supervisor(tmp_path)
    sup.apply(reply(revision=1, running=True), NOW)
    sup.app.runner.halt("test")
    sup.tick(NOW)
    assert sup.status()["status"]["state"] == "halted"
    again, made_again = supervisor(tmp_path)
    assert not made_again                               # a restart does not trade by itself
    sup.apply(reply(revision=3, running=True), NOW)     # pressed Run again
    sup.tick(NOW + SETTLE_US)
    sup.apply(reply(revision=3, running=True), NOW + SETTLE_US)
    assert len(made) == 2 and sup.status()["status"]["state"] == "starting"


def test_a_strategy_from_another_market_is_refused(tmp_path):
    sup, made = supervisor(tmp_path)
    sup.apply(reply(revision=1, running=True, strategy={**SPEC, "symbol": "ES"}), NOW)
    status = sup.status()["status"]
    assert not made and status["state"] == "error" and "tested on ES" in status["detail"]


def test_with_run_from_site_off_only_stop_is_obeyed(tmp_path):
    sup, made = supervisor(tmp_path, run_from_site=False)
    assert len(made) == 1 and made[0].cfg.template == "opening_range_breakout"
    sup.apply(reply(stops=4), NOW)                      # presses from before the program first listened
    sup.handle(("synced",), NOW)
    assert not sup.app.runner.halted
    sup.apply(reply(revision=9, running=True, stops=4), NOW)
    assert len(made) == 1
    sup.apply(reply(stops=5), NOW)
    assert sup.app.runner.halted == "Stop was pressed on the site"


def test_the_report_holds_no_secret_and_an_unreachable_site_is_not_fatal(tmp_path):
    sup, _ = supervisor(tmp_path)
    assert "key" not in json.dumps(sup.status())

    def down(*_):
        raise OSError("no route")

    reporter = Reporter("https://example.test", "tl_x", sup.status(), post=down)
    reporter.send()
    assert reporter.replies.empty()


@pytest.mark.parametrize("name,market", [("MNQ 03-27", "NQ"), ("MNQH7", "NQ"), ("M2KH7", "RTY"), ("ESZ6", "ES")])
def test_contract_names(name, market):
    assert root(name) == market


def test_site_settings(tmp_path):
    with pytest.raises(ConfigError, match="https"):
        load(settings(tmp_path, site={"url": "http://example.test"}))
    cfg = load(settings(tmp_path, site=SITE))
    assert cfg.run_from_site and cfg.template == ""
    with pytest.raises(ConfigError, match="intraday"):
        with_strategy(cfg, {**SPEC, "params": {**SPEC["params"], "intraday": False}})
