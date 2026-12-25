"""Reports to the Trading Labs site and obeys its Run and Stop buttons.

This computer always does the calling. The site holds no platform login and cannot send an order: its answer only
says whether Run is on, which tested strategy, and how many times Stop has been pressed. The account, the size and
the loss limit come from the settings file here and nothing from the site changes them.
"""
from __future__ import annotations

import json
import logging
import os
import queue
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from .app import App, recent_fills
from .config import Config, ConfigError, with_strategy
from .topstepx import TopstepError

log = logging.getLogger("connector")

SETTLE_US = 5_000_000        # after Stop, wait this long for a fill that was already on its way
CONFIRM_US = 30_000_000      # not flat this long after Stop: say so
EVERY_S = 5


class Supervisor:
    """One strategy at a time on one account. `make_platform(cfg)` builds a fresh platform connection."""

    def __init__(self, cfg: Config, make_platform, folder: str | Path):
        self.cfg, self.make_platform, self.folder = cfg, make_platform, Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.file = self.folder / "site.json"
        saved = json.loads(self.file.read_text(encoding="utf-8")) if self.file.exists() else {}
        self.stops = saved.get("stops")             # Stop presses already obeyed
        self.acted = saved.get("acted", "")         # the Run press already obeyed, "id:revision"
        self.live = saved.get("live", False)        # it was running when the program last stopped answering
        self.spec = saved.get("spec")
        self.app: App | None = None
        self.platform = None
        self.stopping: int | None = None
        self.error = ""
        self.ended = False
        self.recent = recent_fills(self.folder / "fills.csv")
        if not cfg.run_from_site:
            self._start(cfg)
        elif self.live and self.spec:               # died while running: carry on looking after it
            self._run(self.spec)

    def _save(self) -> None:
        tmp = self.file.with_suffix(".tmp")
        tmp.write_text(json.dumps({"stops": self.stops, "acted": self.acted, "live": self.live, "spec": self.spec}),
                       encoding="utf-8")
        os.replace(tmp, self.file)

    def _start(self, cfg: Config) -> None:
        platform = self.make_platform(cfg)
        app = App(cfg, platform, self.folder)
        platform.start()
        self.app, self.platform, self.recent = app, platform, app.recent

    def _run(self, spec: dict | None) -> None:
        self.error, self.live = "", False
        try:
            if (self.folder / "STOP").exists():
                raise ConfigError("there is a STOP file on the computer. Delete it, then press Run again")
            if not spec:
                raise ConfigError("no strategy was chosen")
            self._start(with_strategy(self.cfg, spec))
            self.spec, self.live = spec, True
            log.info("running %s from the site", spec["template"])
        except (ConfigError, TopstepError, OSError, RuntimeError) as e:
            self.error = str(e)
            log.error("could not start: %s", e)
        self._save()

    def _stop(self, why: str, now: int) -> None:
        self.live = False
        if self.app:
            log.warning(why)
            self.app.request_stop(why)
            if self.stopping is None:
                self.stopping = now

    def apply(self, reply: dict, now: int) -> None:
        """The site's answer to a check in."""
        if self.stops is None:
            self.stops = reply["stops"]
        elif reply["stops"] != self.stops:
            self.stops = reply["stops"]
            self._stop("Stop was pressed on the site", now)
        press = f"{reply['id']}:{reply['revision']}"
        if self.cfg.run_from_site and reply["running"] and press != self.acted:
            if self.app is None:
                self.acted = press
                self._run(reply["strategy"])
            elif self.stopping is None:             # a new Run after it halted itself: clear the old one first
                self._stop("starting again", now)
        self._save()

    def handle(self, event: tuple, now: int) -> None:
        if self.app:
            self.app.handle(event, now)

    def tick(self, now: int) -> None:
        app = self.app
        if not app:
            return
        app.tick(now)
        if app.runner.halted and self.live:         # a restart must not trade again by itself
            self.live = False
            self._save()
        if self.stopping is None:
            return
        if app.flat() and now - self.stopping >= SETTLE_US:
            app.disarm()
            self.stopping, self.error = None, ""
            if self.cfg.run_from_site:
                self.platform.close()
                self.app = self.platform = None
        elif now - self.stopping > CONFIRM_US and not self.error:
            self.error = "Could not confirm that the account is flat. CHECK THE ACCOUNT NOW."
            log.error(self.error)

    def status(self) -> dict:
        """The body of a check in."""
        app, cfg = self.app, self.cfg
        state, detail = "waiting", ""
        if self.ended:
            state = "ended"
        elif self.error:
            state, detail = "error", self.error
        elif app and self.stopping is not None:
            state = "stopping"
        elif app and app.runner.halted:
            state, detail = "halted", app.runner.halted
        elif app and not app.ready:
            state, detail = "starting", "waiting for the platform"
        elif app:
            state = "running"
            if app.runner.day_stop and app.runner.day_stop == app.runner.day:
                detail = "daily loss limit reached: no more entries today"
        name = cfg.site_name or f"{cfg.platform} {cfg.account} {cfg.instrument}"
        tested = {"market": cfg.market} if cfg.market else {}      # a MetaTrader symbol does not name its market
        return {"name": name[:80], "platform": cfg.platform, "account": cfg.account, "instrument": cfg.instrument,
                "status": {**tested, "state": state, "detail": detail[:300],
                           "strategy": f"{app.cfg.template}, {app.cfg.bar_minutes} minute bars" if app else "",
                           "revision": int(self.acted.rsplit(":", 1)[-1] or 0),
                           "contracts": cfg.limits.contracts, "daily_loss": cfg.limits.daily_loss,
                           "run_from_site": cfg.run_from_site,
                           "position": app.runner.position() if app else 0,
                           "day_pnl": app.day_pnl if app else None,
                           "fills": [{k: f[k] for k in ("ts", "role", "side", "qty", "price", "model")}
                                     for f in self.recent]}}

    def shutdown(self) -> None:
        """Ctrl+C: close what was opened, and leave Run switched off."""
        self.live, self.ended = False, True
        if self.app:
            self.app.shutdown()
        self._save()


def post_check_in(url: str, key: str, body: dict) -> dict:
    req = urllib.request.Request(url + "/api/v1/connector", data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            why = json.loads(e.read()).get("error")
        except (ValueError, AttributeError):
            why = None
        raise OSError(why or f"the site answered {e.code}") from None


class Reporter:
    """Checks in from its own thread, so a slow site never delays an order or the flat-by time."""

    def __init__(self, url: str, key: str, first: dict, post=post_check_in, every: float = EVERY_S):
        self.url, self.key, self.post, self.every = url, key, post, every
        self.latest = first
        self.replies: queue.Queue = queue.Queue()
        self._done = threading.Event()
        self._failing = False

    def send(self) -> None:
        try:
            self.replies.put(self.post(self.url, self.key, self.latest))
            if self._failing:
                log.info("the site is reachable again")
            self._failing = False
        except (OSError, ValueError) as e:
            if not self._failing:
                log.warning("cannot reach the site (%s). Stop from the site will not arrive until it is back; "
                            "Ctrl+C or a STOP file here still works.", e)
            self._failing = True

    def start(self) -> None:
        def loop():
            while not self._done.is_set():
                self.send()
                self._done.wait(self.every)
        threading.Thread(target=loop, daemon=True).start()

    def close(self) -> None:
        self._done.set()


def serve(sup: Supervisor, reporter: Reporter) -> None:
    """Until Ctrl+C."""
    now = lambda: time.time_ns() // 1000

    def pump(wait: float) -> None:
        platform = sup.platform
        if not platform:
            time.sleep(wait)
            return
        try:
            sup.handle(platform.events.get(timeout=wait), now())
            while True:
                sup.handle(platform.events.get_nowait(), now())
        except queue.Empty:
            pass

    reporter.start()
    try:
        while True:
            while not reporter.replies.empty():
                sup.apply(reporter.replies.get(), now())
            pump(1)
            sup.tick(now())
            reporter.latest = sup.status()
    except KeyboardInterrupt:
        reporter.close()
        sup.shutdown()
        end = time.time() + 3
        while time.time() < end:            # record the closing fills
            pump(0.2)
        if sup.app:
            sup.app.disarm()
        reporter.latest = sup.status()
        reporter.send()
    finally:
        if sup.platform:
            sup.platform.close()
