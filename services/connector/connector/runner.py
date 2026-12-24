"""Turns live bars into orders, inside the user's safety limits.

The rules come from `engine.live.decide`. This file only manages orders: it sends what the rules ask for,
rests the stop and target after each fill, flattens on time, and stops trading when something is off.
"""
from __future__ import annotations

import logging
import math
from dataclasses import asdict, dataclass, field
from datetime import date, time
from typing import Protocol

import numpy as np

from engine.backtest import Bars
from engine.live import Entry, decide, warmup_bars

from .session import MINUTE, Bar, NewBar, Session

log = logging.getLogger("connector")


@dataclass(frozen=True)
class Order:
    tag: str                        # unique per account
    side: int                       # +1 buy, -1 sell
    qty: int
    kind: str                       # market | limit | stop
    price: float | None = None
    oco: str | None = None          # orders sharing this cancel each other at the platform


class Broker(Protocol):
    def submit(self, order: Order) -> None: ...
    def cancel(self, tag: str) -> None: ...


@dataclass(frozen=True)
class Limits:
    contracts: int                  # size of every entry
    max_contracts: int              # never hold more than this
    daily_loss: float               # money; flatten and stop for the day when the day's loss reaches it
    flat_by: time | None = None     # local session time to be flat, when the firm's cut off is before the close
    close_buffer_s: int = 30        # send the session end exit this long before the close
    late_s: int = 15                # no entries if the bar opened longer ago than this

    def __post_init__(self):
        if not 0 < self.contracts <= self.max_contracts:
            raise ValueError("contracts must be at least 1 and no more than max_contracts")
        if not self.daily_loss > 0:
            raise ValueError("daily_loss must be a positive amount")


@dataclass
class Sent:
    role: str                       # entry | stop | target | exit
    side: int
    qty: int
    trade: str                      # the trade this order belongs to
    model: float | None = None      # the price the backtest would assume
    filled: int = 0
    done: bool = False


@dataclass
class Trade:
    side: int
    qty: int = 0                    # open contracts
    stop: float | None = None
    target: float | None = None


class Runner:
    def __init__(self, template: str, params: dict, session: Session, limits: Limits, broker: Broker, *,
                 tick: float, name: str = "tl", on_fill_log=None, save=None):
        self.template, self.p, self.session, self.limits, self.broker = template, params, session, limits, broker
        self.tick, self.name = tick, name
        self.on_fill_log, self.save = on_fill_log or (lambda row: None), save or (lambda state: None)
        self.orders: dict[str, Sent] = {}
        self.trades: dict[str, Trade] = {}
        self.entries: dict[str, Entry] = {}     # unfilled entry orders, by tag
        self.day: date | None = None
        self.halted: str | None = None          # until a person restarts
        self.day_stop: date | None = None       # no more trading on this date
        self.last_bar_ts = -1                   # newest bar already acted on, so a restart cannot send twice
        self.flatten_at: int | None = None
        self.last_price = math.nan
        self._seq = 0
        self._mismatches = 0
        self.seen: set[str] = set()             # execution ids already counted

    # ------------------------------------------------------------ state
    def position(self) -> int:
        return sum(t.side * t.qty for t in self.trades.values())

    def state(self) -> dict:
        return {"last_bar_ts": self.last_bar_ts, "seq": self._seq, "seen": sorted(self.seen),
                "day_stop": self.day_stop.isoformat() if self.day_stop else None,
                "day": self.day.isoformat() if self.day else None, "flatten_at": self.flatten_at,
                "orders": {k: asdict(v) for k, v in self.orders.items() if not v.done},
                "trades": {k: asdict(v) for k, v in self.trades.items()}}

    def restore(self, s: dict) -> None:
        self.last_bar_ts, self._seq = s["last_bar_ts"], s["seq"]
        self.day_stop = date.fromisoformat(s["day_stop"]) if s["day_stop"] else None
        self.day = date.fromisoformat(s["day"]) if s["day"] else None
        self.flatten_at = s["flatten_at"]
        self.seen = set(s["seen"])
        self.orders = {k: Sent(**v) for k, v in s["orders"].items()}
        self.trades = {k: Trade(**v) for k, v in s["trades"].items()}

    def resume(self) -> None:
        """After a restart: entry orders still resting belong to a bar that has passed, so take them back."""
        for tag, o in list(self.orders.items()):
            if o.role == "entry":
                self._cancel(tag)

    # ------------------------------------------------------------ orders
    def _send(self, role: str, trade: str, side: int, qty: int, kind: str, price=None, oco=None, model=None) -> str:
        self._seq += 1
        tag = f"{self.name}-{self.last_bar_ts // 1_000_000}-{self._seq}-{role}"
        self.orders[tag] = Sent(role, side, qty, trade, model)
        self.save(self.state())                 # written before sending: after a crash the order is known
        self.broker.submit(Order(tag, side, qty, kind, price, oco))
        return tag

    def _cancel(self, tag: str) -> None:
        o = self.orders.get(tag)
        if o and not o.done:
            o.done = True
            self.broker.cancel(tag)

    def _cancel_entries(self) -> None:
        for tag in list(self.entries):
            self._cancel(tag)
        self.entries.clear()

    def _exit(self, trade_id: str, model: float | None, why: str) -> None:
        t = self.trades[trade_id]
        pending = sum(o.qty - o.filled for o in self.orders.values()
                      if o.trade == trade_id and o.role == "exit" and not o.done)
        for tag, o in list(self.orders.items()):
            if o.trade == trade_id and o.role in ("stop", "target"):
                self._cancel(tag)
        if t.qty > pending:
            log.info("exit %s: %s", trade_id, why)
            self._send("exit", trade_id, -t.side, t.qty - pending, "market", model=model)

    def flatten(self, why: str) -> None:
        self._cancel_entries()
        for trade_id in list(self.trades):
            self._exit(trade_id, None, why)

    def halt(self, why: str, flatten: bool = True) -> None:
        if not self.halted:
            log.error("STOPPED: %s", why)
        self.halted = why
        if flatten:
            self.flatten(why)
        else:
            self._cancel_entries()

    # ------------------------------------------------------------ events
    def on_bar(self, history: list[Bar], new: NewBar, now: int, history_ok: bool = True) -> None:
        """A new strategy bar has opened. history: closed bars, oldest first."""
        if new.ts <= self.last_bar_ts:
            return
        self.last_bar_ts, self.last_price = new.ts, new.open
        self._cancel_entries()                  # resting entries lasted one bar
        if self.day is not None and self.day != new.day and self.trades:
            self.flatten("held over the session end")
        self.day = new.day
        if len(history) < max(warmup_bars(self.template, self.p), 1):
            log.info("waiting for history: %d bars", len(history))
            return
        intent = decide(self.template, self.p, _as_bars(history), next_ts=new.ts, next_open=new.open,
                        session_date=new.day, bars_after=new.bars_after)

        closing = [k for k, t in self.trades.items()
                   if t.qty and (intent.close_long if t.side > 0 else intent.close_short)]
        for k in closing:
            self._exit(k, new.open, "signal")

        flat_by = self.session.at_us(new.day, self.limits.flat_by) if self.limits.flat_by else None
        if intent.last_bar:
            self.flatten_at = new.end_us - self.limits.close_buffer_s * 1_000_000
        elif flat_by is not None and flat_by <= new.end_us:
            self.flatten_at = flat_by
        else:
            self.flatten_at = None

        held = sum(t.qty for k, t in self.trades.items() if k not in closing)
        if not intent.entries or held or self.halted or self.day_stop == new.day:
            return
        if now - new.ts > self.limits.late_s * 1_000_000:
            log.warning("bar is %.0f s old: no entry", (now - new.ts) / 1e6)
            return
        if flat_by is not None and new.ts >= flat_by:
            return
        if not history_ok:
            log.warning("today's history does not start at the session open: no entry")
            return

        group = f"{self.name}-{new.ts // 1_000_000}-entry" if len(intent.entries) > 1 else None
        for e in intent.entries:
            trade_id = f"{new.ts // 1_000_000}{'b' if e.side > 0 else 's'}"
            if e.limit is None:
                tag = self._send("entry", trade_id, e.side, self.limits.contracts, "market", model=new.open)
            else:
                # The backtest fills at the band, or at the open when the bar opens past it.
                model = max(new.open, e.limit) if e.side < 0 else min(new.open, e.limit)
                tag = self._send("entry", trade_id, e.side, self.limits.contracts, "limit",
                                 self._round(e.limit, up=e.side < 0), group, model)
            self.entries[tag] = e

    def on_fill(self, tag: str, price: float, qty: int, ts: int, exec_id: str | None = None,
                replay: bool = False) -> None:
        """replay: the platform is repeating today's fills after a (re)connect."""
        if exec_id is not None:
            if exec_id in self.seen:
                return
            self.seen.add(exec_id)
        o = self.orders.get(tag)
        if o is None and replay:                # finished orders are not kept, so there is nothing to do
            return
        if o is None:
            self.halt(f"a fill arrived for an order this connector did not send ({tag})", flatten=False)
            return
        o.filled += qty
        o.done = o.done or o.filled >= o.qty
        self.on_fill_log({"ts": ts, "tag": tag, "role": o.role, "side": o.side, "qty": qty, "price": price,
                          "model": o.model})
        if o.role == "entry":
            self._entry_filled(tag, o, price, qty)
        elif o.role != "undo":
            self._exit_filled(tag, o, qty)
        self.save(self.state())

    def _entry_filled(self, tag: str, o: Sent, price: float, qty: int) -> None:
        e = self.entries.get(tag)
        other_side = [k for k, t in self.trades.items() if t.side != o.side and t.qty
                      and not any(x.trade == k and x.role == "exit" and not x.done for x in self.orders.values())]
        for k in [k for k, v in self.entries.items() if v is not e]:   # one position at a time
            self._cancel(k)
            del self.entries[k]
        if other_side:                          # both resting entries filled: the account is back to flat
            for k in other_side:
                for t2, x in list(self.orders.items()):
                    if x.trade == k and x.role in ("stop", "target"):
                        self._cancel(t2)
                del self.trades[k]
            self.halt("both resting entry orders filled")
            return
        if o.filled >= o.qty:
            self.entries.pop(tag, None)
        t = self.trades.setdefault(o.trade, Trade(o.side))
        t.qty += qty
        if e is None:                           # filled after it was cancelled, or after a restart
            self.halt("an entry filled after it was cancelled")
            return
        if t.qty > self.limits.max_contracts:
            self.halt("position is larger than max_contracts")
            return
        # Stop and target are set from the price the backtest assumes, so the levels are the tested ones.
        stop, target = e.bracket(self.p, o.model)
        t.stop = None if stop is None else self._round(stop, up=t.side < 0)
        t.target = None if target is None else self._round(target, up=t.side > 0)
        if self.halted:
            self._exit(o.trade, None, self.halted)
        elif t.stop is not None and min((price - t.stop) * t.side, (o.model - t.stop) * t.side) <= 0:
            self._exit(o.trade, price, "filled beyond the stop")
        else:
            group = f"{tag}-oco" if t.stop is not None and t.target is not None else None
            if t.stop is not None:
                self._send("stop", o.trade, -t.side, qty, "stop", t.stop, group, t.stop)
            if t.target is not None:
                self._send("target", o.trade, -t.side, qty, "limit", t.target, group, t.target)

    def _exit_filled(self, tag: str, o: Sent, qty: int) -> None:
        t = self.trades.get(o.trade)
        extra = qty - (t.qty if t else 0)
        if t:
            t.qty = max(t.qty - qty, 0)
        if o.role in ("stop", "target"):        # the platform cancels its pair; make sure
            for k, x in list(self.orders.items()):
                if x.trade == o.trade and x.role != o.role and x.role in ("stop", "target") and x.qty == o.qty:
                    self._cancel(k)
                    break
        if t and not t.qty:
            for k, x in list(self.orders.items()):
                if x.trade == o.trade and x.role in ("stop", "target"):
                    self._cancel(k)
            del self.trades[o.trade]
        if extra > 0:                           # two exits raced and turned the position round: undo it
            log.error("exit filled twice on %s, sending %d back", o.trade, extra)
            self._send("undo", o.trade, -o.side, extra, "market")
            self.halt("an exit filled twice")

    def on_reject(self, tag: str, why: str) -> None:
        o = self.orders.get(tag)
        if o is None or o.done:
            return
        o.done = True
        log.error("order %s rejected: %s", tag, why)
        if o.role == "entry":
            self.entries.pop(tag, None)
        elif o.role == "stop":                  # a position without a stop is not allowed to stay open
            self.halt(f"the stop order was rejected: {why}")
        elif o.role in ("exit", "undo"):
            self.halt(f"an exit order was rejected ({why}): CHECK THE ACCOUNT NOW", flatten=False)

    def on_working(self, tags: set[str], position: int) -> None:
        """The orders resting at the platform after a (re)connect, and the contracts the account holds.
        Puts back a stop or target that has gone missing, but only while the account still holds the trade:
        on a flat account that order would open a new position."""
        held = self.position()
        if held and not (position * held > 0 and abs(position) >= abs(held)):
            self._not_held(position)
            return
        for trade_id, t in list(self.trades.items()):
            if not t.qty or any(o.trade == trade_id and o.role in ("exit", "undo") and not o.done
                                for o in self.orders.values()):
                continue
            for role, level, kind in (("stop", t.stop, "stop"), ("target", t.target, "limit")):
                live = [k for k, o in self.orders.items() if o.trade == trade_id and o.role == role and not o.done]
                if level is None or any(k in tags for k in live):
                    continue
                for k in live:
                    self.orders[k].done = True
                log.warning("%s of %s is not resting at the platform: sending it again", role, trade_id)
                price = self.last_price
                if role == "stop" and not math.isnan(price) and (price - level) * t.side <= 0:
                    self._exit(trade_id, None, "price is already past the stop")
                    break
                self._send(role, trade_id, -t.side, t.qty, kind, level, None, level)

    def on_account(self, position: int, day_pnl: float) -> None:
        """The platform's own view: net contracts in this instrument, and today's profit or loss."""
        if day_pnl <= -self.limits.daily_loss and self.day_stop != self.day:
            log.error("daily loss limit reached (%.2f): flat until tomorrow", day_pnl)
            self.day_stop = self.day
            self.flatten("daily loss limit")
        busy = any(not o.done and o.role in ("exit", "undo", "entry") for o in self.orders.values())
        self._mismatches = 0 if busy or position == self.position() else self._mismatches + 1
        if self._mismatches >= 3:
            self._not_held(position)

    def _not_held(self, position: int) -> None:
        """The account and this program disagree. Nothing is bought or sold: it may be a trade placed by hand."""
        if not self.halted:
            self.halt(f"the account holds {position} contracts but the connector expects {self.position()}",
                      flatten=False)
        if position == 0 and self.trades:       # closed elsewhere: our stop and target could only open a new one
            for tag, o in list(self.orders.items()):
                if o.role in ("stop", "target"):
                    self._cancel(tag)
            self.trades.clear()
            self.save(self.state())

    def on_clock(self, now: int) -> None:
        if self.flatten_at is not None and now >= self.flatten_at:
            self.flatten_at = None
            self.flatten("flat by the close")

    def _round(self, price: float, *, up: bool) -> float:
        steps = price / self.tick
        n = math.ceil(steps - 1e-7) if up else math.floor(steps + 1e-7)
        return round(n * self.tick, 10)


def _as_bars(history: list[Bar]) -> Bars:
    days, session = [], np.empty(len(history), dtype=np.int32)
    for i, b in enumerate(history):
        if not days or days[-1] != b.day:
            days.append(b.day)
        session[i] = len(days) - 1
    a = lambda f: np.array([getattr(b, f) for b in history], dtype=float)
    return Bars(np.array([b.ts for b in history], dtype=np.int64), session, days, a("o"), a("h"), a("l"), a("c"))
