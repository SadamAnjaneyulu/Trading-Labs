"""MetaTrader 5 through MetaQuotes' own Python package (Windows, with the terminal open). Demo accounts only.

It refuses any account the terminal does not report as a demo, checked before every order and on every turn.
Prop firms often hand out MT5 logins that report as demo even when money rides on them, so the settings file
also needs "armed": true.

MetaTrader firms offer CFDs, not futures. The symbol's prices are the broker's own, so a strategy tested on
futures is only approximated here. The settings file says which tested market the symbol stands for and how
many lots make one contract; neither is guessed.

How orders map: entries are market or pending limit orders. The stop and target are the position's own SL and
TP, which stay at the broker if this program dies. A resting entry order has no SL, so cancel it by hand then.
"""
from __future__ import annotations

import json
import logging
import queue
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from .runner import Order
from .session import MINUTE, Session, clock, to_us

log = logging.getLogger("connector")

MAGIC = 774411                          # marks this program's orders
TRADING_DAY = Session("America/Chicago", clock("17:00"), clock("16:00"))
DEMO = 0                                # ACCOUNT_TRADE_MODE_DEMO
DONE = (10008, 10009, 10010, 10025)     # placed, done, done in part, nothing to change
DEVIATION = 10_000                      # points; a market order takes the price there is
CLOCK_SLACK = 120 * 1_000_000


class MT5Error(RuntimeError):
    pass


class WrongAccount(MT5Error):
    pass


class MT5:
    def __init__(self, account: str, symbol: str, tick_size: float, lots_per_contract: float, server_time: dict,
                 history_days: int, links_file: str | Path, *, api=None, now=lambda: time.time_ns() // 1000):
        self.account, self.symbol, self.tick_size = str(account), symbol, tick_size
        self.lots, self.days = float(lots_per_contract), history_days
        self.zone, self.shift = ZoneInfo(server_time["tz"]), timedelta(hours=server_time["plus_hours"])
        self.links_file = Path(links_file)
        self.api, self.now = api, now
        self.events: queue.Queue = queue.Queue()
        self.filling = 2
        self.digits = 2
        self._links: dict[str, dict[str, str]] = {}   # position -> the tags of its stop and target
        self._tags: dict[int, str] = {}               # order ticket -> our tag
        self._pending: dict[str, int] = {}            # tag -> resting entry order ticket
        self._seen: set[int] = set()
        self._volume: dict[str, float] = {}           # tag -> lots filled so far
        self._last_closed = -1
        self._last_open = -1
        self._tick_msc = None
        self._clock_ok = False
        self._synced = False
        self._failures = 0
        self._stop = False
        self._lock = threading.RLock()

    # ------------------------------------------------------------ time
    def utc_us(self, server_seconds: float) -> int:
        """MetaTrader stamps bars and deals with the broker's own clock."""
        wall = datetime(1970, 1, 1) + timedelta(seconds=server_seconds) - self.shift
        return to_us(wall.replace(tzinfo=self.zone))

    def check_clock(self) -> None:
        """Compare a price that has just moved with this computer's clock. Trading waits until they agree."""
        tick = self.api.symbol_info_tick(self.symbol)
        if tick is None:
            raise MT5Error(f"no price for {self.symbol}: {self.api.last_error()}")
        previous, self._tick_msc = self._tick_msc, tick.time_msc
        if previous is None or previous == tick.time_msc:
            return
        off = self.utc_us(tick.time_msc / 1000) - self.now()
        self._clock_ok = abs(off) <= CLOCK_SLACK
        if not self._clock_ok:
            raise MT5Error(f'"server_time" is out by {off / 3.6e9:+.2f} hours against this computer\'s clock. '
                           "Fix server_time (or the computer's clock) before this can trade.")

    # ------------------------------------------------------------ account
    def guard(self):
        """The one account named in the settings, and only while it is a demo."""
        info = self.api.account_info()
        if info is None:
            raise MT5Error(f"MetaTrader gave no account: {self.api.last_error()}")
        if str(info.login) != self.account:
            raise WrongAccount(f"the terminal is logged in to {info.login}, not {self.account}")
        if info.trade_mode != DEMO:
            raise WrongAccount(f"account {info.login} is not a demo account. MetaTrader is demo only here.")
        return info

    def connect(self) -> None:
        if self.api is None:
            try:
                import MetaTrader5 as api
            except ImportError:
                raise MT5Error("install MetaTrader's package first: pip install MetaTrader5 (Windows only)") from None
            self.api = api
        if not self.api.initialize():
            raise MT5Error(f"could not reach the MetaTrader 5 terminal: {self.api.last_error()}")
        info = self.guard()
        terminal = self.api.terminal_info()
        if not (info.trade_allowed and info.trade_expert and terminal and terminal.trade_allowed):
            raise MT5Error("trading by programs is off. Switch on 'Algo Trading' in the terminal.")
        if not self.api.symbol_select(self.symbol, True):
            raise MT5Error(f"no symbol called {self.symbol} on this account")
        s = self.api.symbol_info(self.symbol)
        if abs(s.trade_tick_size - self.tick_size) > 1e-9:
            raise MT5Error(f"tick_size is {s.trade_tick_size} for {self.symbol}, not {self.tick_size}")
        steps = self.lots / s.volume_step
        if self.lots < s.volume_min - 1e-9 or abs(steps - round(steps)) > 1e-6:
            raise MT5Error(f"lots_per_contract must be at least {s.volume_min} and a multiple of {s.volume_step}")
        self.filling = 0 if s.filling_mode & 1 else 1 if s.filling_mode & 2 else 2
        self.digits = s.digits
        if self.links_file.exists():
            self._links = json.loads(self.links_file.read_text(encoding="utf-8"))

    def start(self) -> None:
        self.connect()
        threading.Thread(target=self._run, daemon=True).start()

    def close(self) -> None:
        self._stop = True

    def flat_deadline(self, us: int) -> None:
        pass                                    # nothing runs in the terminal to hand this to

    # ------------------------------------------------------------ orders
    def _positions(self, *, mine: bool = True) -> list:
        rows = self.api.positions_get(symbol=self.symbol)
        if rows is None:
            raise MT5Error(f"could not read positions: {self.api.last_error()}")
        return [p for p in rows if not mine or p.magic == MAGIC]

    def _send(self, request: dict, tag: str | None = None):
        r = self.api.order_send(request)
        if r is None:
            raise MT5Error(f"not sent: {self.api.last_error()}")
        if r.retcode not in DONE:
            raise MT5Error(f"{r.comment or 'refused'} (code {r.retcode})")
        if tag and r.order:
            self._tags[r.order] = tag
        return r

    def _market(self, tag: str, side: int, lots: float, position: int | None = None) -> None:
        tick = self.api.symbol_info_tick(self.symbol)
        request = {"action": self.api.TRADE_ACTION_DEAL, "symbol": self.symbol, "volume": round(lots, 8),
                   "type": 0 if side > 0 else 1, "price": tick.ask if side > 0 else tick.bid,
                   "deviation": DEVIATION, "magic": MAGIC, "comment": tag, "type_filling": self.filling}
        if position is not None:
            request["position"] = position
        self._send(request, tag)

    def _close_against(self, tag: str, side: int, lots: float) -> float:
        """Close positions on the other side. Returns the lots that found nothing to close."""
        for p in self._positions():
            if lots <= 1e-9:
                break
            if (1 if p.type == 0 else -1) != -side:
                continue
            part = min(lots, p.volume)
            self._market(tag, side, part, p.ticket)
            lots -= part
        return lots

    def _protect(self, tag: str, role: str, side: int, price: float) -> None:
        held = [p for p in self._positions() if (1 if p.type == 0 else -1) == -side]
        if not held:
            raise MT5Error("there is no open position to protect")
        for p in held:
            levels = {"stop": p.sl, "target": p.tp, role: price}
            self._link(p.ticket, role, tag)
            self._send({"action": self.api.TRADE_ACTION_SLTP, "symbol": self.symbol, "position": p.ticket,
                        "sl": round(levels["stop"], self.digits), "tp": round(levels["target"], self.digits),
                        "magic": MAGIC})

    def _link(self, position: int, role: str, tag: str) -> None:
        self._links.setdefault(str(position), {})[role] = tag
        self._links = dict(list(self._links.items())[-200:])
        self.links_file.write_text(json.dumps(self._links), encoding="utf-8")

    def submit(self, o: Order) -> None:
        role = o.tag.rsplit("-", 1)[-1]
        lots = o.qty * self.lots
        with self._lock:
            try:
                self.guard()
                if role in ("stop", "target"):
                    self._protect(o.tag, role, o.side, o.price)
                elif role == "exit":            # only ever closes
                    if self._close_against(o.tag, o.side, lots) > 1e-9:
                        raise MT5Error("the position is already closed")
                elif role == "undo":
                    left = self._close_against(o.tag, o.side, lots)
                    if left > 1e-9:
                        self._market(o.tag, o.side, left)
                else:
                    self._entry(o, lots)
            except (MT5Error, OSError, AttributeError) as e:
                self.events.put(("reject", o.tag, str(e)))

    def _entry(self, o: Order, lots: float) -> None:
        tick = self.api.symbol_info_tick(self.symbol)
        marketable = o.kind == "limit" and (tick.ask <= o.price if o.side > 0 else tick.bid >= o.price)
        if o.kind == "market" or marketable:    # MetaTrader refuses a limit the price is already through
            self._market(o.tag, o.side, lots)
            return
        if o.kind != "limit":
            raise MT5Error(f"entry orders of kind {o.kind} are not supported")
        r = self._send({"action": self.api.TRADE_ACTION_PENDING, "symbol": self.symbol, "volume": round(lots, 8),
                        "type": 2 if o.side > 0 else 3, "price": round(o.price, self.digits), "magic": MAGIC,
                        "comment": o.tag, "type_filling": 2, "type_time": 0}, o.tag)
        self._pending[o.tag] = r.order

    def cancel(self, tag: str) -> None:
        role = tag.rsplit("-", 1)[-1]
        with self._lock:
            try:
                self.guard()
                if role in ("stop", "target"):
                    for p in self._positions():
                        if self._links.get(str(p.ticket), {}).get(role) != tag:
                            continue
                        levels = {"stop": p.sl, "target": p.tp, role: 0.0}
                        self._send({"action": self.api.TRADE_ACTION_SLTP, "symbol": self.symbol, "position": p.ticket,
                                    "sl": levels["stop"], "tp": levels["target"], "magic": MAGIC})
                elif tag in self._pending:
                    self._send({"action": self.api.TRADE_ACTION_REMOVE, "order": self._pending.pop(tag)})
            except (MT5Error, OSError, AttributeError) as e:
                log.info("cancel of %s: %s", tag, e)

    # ------------------------------------------------------------ news
    def poll_bars(self, history: bool = False) -> None:
        count = self.days * 1440 if history else 10
        rows = self.api.copy_rates_from_pos(self.symbol, self.api.TIMEFRAME_M1, 0, count)
        if rows is None:
            raise MT5Error(f"no bars for {self.symbol}: {self.api.last_error()}. In the terminal, raise "
                           "Tools > Options > Charts > Max bars in chart if history_days is large.")
        now = self.now()
        rows = sorted((self.utc_us(float(r["time"])), float(r["open"]), float(r["high"]), float(r["low"]),
                       float(r["close"])) for r in rows)
        if not rows:
            return
        newest = rows[-1][0]
        for ts, o, h, l, c in rows:
            closed = ts < newest or ts + MINUTE + 2_000_000 <= now
            if closed and ts > self._last_closed:
                self._last_closed = ts
                self.events.put(("bar", ts, o, h, l, c))
            elif not closed and ts > self._last_open:
                self._last_open = ts
                self.events.put(("open", ts, o))

    def _day_start(self) -> int:
        now = self.now()
        day = TRADING_DAY.date_of(now) or TRADING_DAY.date_of(now - 3600 * 1_000_000)
        return TRADING_DAY.open_us(day) if day else now - 24 * 3600 * 1_000_000

    def _deals(self) -> list:
        """Today's buys and sells on the whole account. The window is wide because it is in server time."""
        now = datetime.fromtimestamp(self.now() / 1e6, tz=timezone.utc)
        rows = self.api.history_deals_get(now - timedelta(days=4), now + timedelta(days=2))
        if rows is None:
            raise MT5Error(f"could not read deals: {self.api.last_error()}")
        start = self._day_start()
        return sorted((d for d in rows if d.type in (0, 1) and self.utc_us(d.time_msc / 1000) >= start),
                      key=lambda d: (d.time_msc, d.ticket))

    def _tag_of(self, deal) -> str:
        if deal.reason in (4, 5):               # the position's own SL or TP
            tag = self._links.get(str(deal.position_id), {}).get("stop" if deal.reason == 4 else "target")
            return tag or f"manual-{deal.ticket}"
        if deal.order not in self._tags:
            found = self.api.history_orders_get(ticket=deal.order) or []
            for o in found:
                if o.magic == MAGIC and o.comment.startswith("tl-"):
                    self._tags[deal.order] = o.comment
        return self._tags.get(deal.order) or f"manual-{deal.order}"

    def poll_account(self, replay: bool = False) -> None:
        """Fills, the position and today's profit or loss."""
        sides = {p.type: p for p in self._positions()}
        if len(sides) == 2:                     # both resting entries filled on a hedging account: net them off
            log.error("a long and a short are both open: closing one against the other")
            self._send({"action": self.api.TRADE_ACTION_CLOSE_BY, "position": sides[0].ticket,
                        "position_by": sides[1].ticket, "magic": MAGIC})
        deals = self._deals()
        for d in deals:
            if d.ticket in self._seen or d.symbol != self.symbol or d.entry == 3:   # 3: closed against another
                continue
            tag = self._tag_of(d)
            self._seen.add(d.ticket)
            before = int(self._volume.get(tag, 0.0) / self.lots + 1e-6)
            self._volume[tag] = self._volume.get(tag, 0.0) + d.volume
            qty = int(self._volume[tag] / self.lots + 1e-6) - before
            if qty:
                self.events.put(("fill", str(d.ticket), tag, float(d.price), qty, self.utc_us(d.time_msc / 1000),
                                 replay))
        open_now = self._positions(mine=False)
        net = sum(p.volume if p.type == 0 else -p.volume for p in open_now) / self.lots
        held = round(net)
        if abs(net - held) > 1e-6:              # part of a contract: report more, so that it is noticed
            held = int(net) + (1 if net > 0 else -1)
        everywhere = self.api.positions_get()
        if everywhere is None:
            raise MT5Error(f"could not read positions: {self.api.last_error()}")
        day = sum(d.profit + d.commission + d.swap + getattr(d, "fee", 0.0) for d in deals)
        day += sum(p.profit + p.swap for p in everywhere)
        self.events.put(("account", held, round(day, 2)))

    def _working(self) -> list[str]:
        orders = self.api.orders_get(symbol=self.symbol)
        if orders is None:
            raise MT5Error(f"could not read orders: {self.api.last_error()}")
        tags = []
        for o in orders:
            if o.magic == MAGIC and o.comment.startswith("tl-"):
                self._pending[o.comment] = o.ticket
                self._tags[o.ticket] = o.comment
                tags.append(o.comment)
        for p in self._positions():
            link = self._links.get(str(p.ticket), {})
            tags += [link[role] for role, level in (("stop", p.sl), ("target", p.tp)) if level and role in link]
        return tags

    def sync(self) -> None:
        """Everything a fresh or reconnected program needs, ending with ("synced",)."""
        self.poll_account(replay=True)
        self.events.put(("working", self._working()))
        self.poll_bars(history=True)
        self.events.put(("synced",))
        self._synced = True

    def step(self) -> None:
        """One turn of the loop, about half a second apart. These are calls to the terminal on this computer."""
        with self._lock:
            try:
                self.guard()
                self.check_clock()
                if not self._clock_ok:          # waiting for a price to move, to check the server time
                    pass
                elif not self._synced:
                    self.sync()
                else:
                    self.poll_account()
                    self.poll_bars()
                self._failures = 0
            except (MT5Error, OSError, ValueError, KeyError, AttributeError) as e:
                self._failures += 1
                if self._failures in (1, 5):
                    log.warning("MetaTrader: %s", e)
                if self._synced and (self._failures == 5 or isinstance(e, WrongAccount)):
                    self._synced = False
                    self.events.put(("disconnected",))

    def _run(self) -> None:
        waiting = 0
        while not self._stop:
            self.step()
            waiting = 0 if self._clock_ok or self._failures else waiting + 1
            if waiting == 20:
                self.events.put(("status", "waiting for a price to move, to check the server time"))
            time.sleep(0.5 if not self._failures else min(2 ** self._failures, 30))
