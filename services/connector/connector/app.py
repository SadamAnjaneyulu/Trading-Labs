"""The running program: platform events go in, orders come out, and everything is written down."""
from __future__ import annotations

import csv
import json
import logging
import os
from pathlib import Path

from .config import Config
from .runner import Runner
from .session import BarBuilder

log = logging.getLogger("connector")

FILL_FIELDS = ["ts", "tag", "role", "side", "qty", "price", "model"]


class App:
    """`platform` needs submit(order), cancel(tag) and flat_deadline(us). Events are tuples, see `handle`."""

    def __init__(self, cfg: Config, platform, folder: str | Path):
        self.cfg, self.platform = cfg, platform
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.state_file = self.folder / "state.json"
        self.fills_file = self.folder / "fills.csv"
        self.stop_file = self.folder / "STOP"
        self.builder = BarBuilder(cfg.session, cfg.bar_minutes)
        self.runner = Runner(cfg.template, cfg.params, cfg.session, cfg.limits, platform, tick=cfg.tick_size,
                             save=self.save, on_fill_log=self.write_fill)
        if self.state_file.exists():
            saved = json.loads(self.state_file.read_text(encoding="utf-8"))
            if (saved["account"], saved["instrument"]) != (cfg.account, cfg.instrument):
                raise RuntimeError(f"{self.state_file} belongs to {saved['account']} {saved['instrument']}. "
                                   "Use a different folder for each account and instrument.")
            self.runner.restore(saved["runner"])
        self.ready = False              # False until the platform has sent history and its fills
        self._deadline = None
        self._resumed = False

    def save(self, state: dict) -> None:
        tmp = self.state_file.with_suffix(".tmp")
        tmp.write_text(json.dumps({"account": self.cfg.account, "instrument": self.cfg.instrument, "runner": state}),
                       encoding="utf-8")
        os.replace(tmp, self.state_file)

    def write_fill(self, row: dict) -> None:
        new = not self.fills_file.exists()
        with self.fills_file.open("a", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, FILL_FIELDS)
            if new:
                w.writeheader()
            w.writerow(row)
        log.info("fill %(role)s side %(side)+d x%(qty)d at %(price)s (backtest assumes %(model)s)", row)

    def handle(self, event: tuple, now: int) -> None:
        """("bar", ts, o, h, l, c) a closed minute, ("open", ts, price), ("fill", exec_id, tag, price, qty, ts,
        replay), ("working", tags), ("reject", tag, why), ("account", position, day_pnl), ("synced",),
        ("disconnected",), ("status", text)."""
        kind, r = event[0], self.runner
        if kind == "bar":
            self.builder.add(*event[1:])
        elif kind == "open":
            new = self.builder.opened(event[1], event[2])
            if new and self.ready and not self.stop_file.exists():
                r.on_bar(self.builder.bars, new, now, self.builder.starts_at_open(new.day))
                self._set_deadline(new.day)
                self.save(r.state())
        elif kind == "fill":
            exec_id, tag, price, qty, ts, replay = event[1:]
            r.on_fill(tag, price, qty, ts, exec_id, replay)
        elif kind == "working":
            r.on_working(set(event[1]))
        elif kind == "synced":
            if not self._resumed:       # after a restart, take back entry orders from a bar that has passed
                self._resumed = True
                r.resume()
            self.ready = True
            log.info("connected: %d bars of history", len(self.builder.bars))
        elif kind == "disconnected":
            self.ready = False
            log.warning("lost the platform. Stops and targets already there stay in place.")
        elif kind == "reject":
            r.on_reject(event[1], event[2])
        elif kind == "account":
            if self.ready:
                r.on_account(event[1], event[2])
        elif kind == "status":
            log.info("platform: %s", event[1])

    def tick(self, now: int) -> None:
        """Call about once a second."""
        if not self.ready:
            return
        if self.stop_file.exists() and not self.runner.halted:
            self.runner.halt("STOP file found")
        self.runner.on_clock(now)

    def shutdown(self) -> None:
        """Ctrl+C: take back resting entries and close what this program opened."""
        self.runner.halt("the program was stopped")

    def _set_deadline(self, day) -> None:
        """Tell the platform when to be flat even if this program dies."""
        s, li = self.cfg.session, self.cfg.limits
        end = s.close_us(day)
        if li.flat_by:
            end = min(end, s.at_us(day, li.flat_by))
        deadline = end - li.close_buffer_s * 1_000_000
        if deadline != self._deadline:
            self._deadline = deadline
            self.platform.flat_deadline(deadline)
