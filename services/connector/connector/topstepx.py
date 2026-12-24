"""TopstepX through the ProjectX Gateway API (https://gateway.docs.projectx.com), from this computer.

Topstep allows API orders only from the trader's own device, so never run this on a server or VPS.
It asks the platform for news about once a second instead of holding a live stream, so an entry reaches the
market a second or two after the bar opens.

Unlike NinjaTrader there is no add-on left behind if this program dies: resting stops and targets stay at
Topstep, and Topstep's own end of day flatten is the backstop.
"""
from __future__ import annotations

import json
import logging
import queue
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

from .runner import Order
from .session import MINUTE, Session, clock, to_us

log = logging.getLogger("connector")

BASE = "https://api.topstepx.com"
TRADING_DAY = Session("America/Chicago", clock("17:00"), clock("16:00"))
ORDER_TYPE = {"limit": 1, "market": 2, "stop": 4}
OPEN, FILLED, CANCELLED, EXPIRED, REJECTED, PENDING = 1, 2, 3, 4, 5, 6


class TopstepError(RuntimeError):
    pass


def http_post(path: str, body: dict, token: str | None) -> dict:
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "Accept": "application/json",
                                          **({"Authorization": f"Bearer {token}"} if token else {})})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())


def _iso(us: int) -> str:
    return datetime.fromtimestamp(us / 1e6, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _us(text: str) -> int:
    return to_us(datetime.fromisoformat(text.replace("Z", "+00:00")))


class TopstepX:
    def __init__(self, username: str, api_key: str, account: str, instrument: str, tick_size: float,
                 history_days: int, *, post=http_post, now=lambda: time.time_ns() // 1000):
        self.username, self.api_key = username, api_key
        self.account_name, self.instrument, self.tick_size, self.days = account, instrument, tick_size, history_days
        self._post, self.now = post, now
        self.events: queue.Queue = queue.Queue()
        self.token: str | None = None
        self.account_id: int | None = None
        self.contract: str | None = None
        self.tick_value = 0.0
        self._tags: dict[int, str] = {}         # order id -> our tag
        self._ids: dict[str, int] = {}
        self._seen_trades: set[int] = set()
        self._rejected: set[int] = set()
        self._last_closed = -1
        self._last_open = -1
        self._price = 0.0
        self._failures = 0
        self._synced = False
        self._stop = False
        self._turn = 0
        self._hot = 0                           # turns left of looking for a fill every second

    # ------------------------------------------------------------ plumbing
    def call(self, path: str, body: dict) -> dict:
        for attempt in (1, 2):
            if not self.token:
                self.login()
            try:
                return self._post(path, body, self.token)
            except urllib.error.HTTPError as e:
                if e.code != 401 or attempt == 2:
                    raise
                self.token = None               # tokens last a day
        raise AssertionError("unreachable")

    def login(self) -> None:
        r = self._post("/api/Auth/loginKey", {"userName": self.username, "apiKey": self.api_key}, None)
        if not r.get("success") or not r.get("token"):
            raise TopstepError(f"TopstepX login failed (error code {r.get('errorCode')}): {r.get('errorMessage') or 'check the username, the API key and that the API subscription is active'}")
        self.token = r["token"]

    def _ok(self, path: str, body: dict) -> dict:
        r = self.call(path, body)
        if not r.get("success"):
            raise TopstepError(f"{path}: error {r.get('errorCode')} {r.get('errorMessage') or ''}")
        return r

    def connect(self) -> None:
        """Find the account and the contract. Raises with a plain reason when something does not match."""
        accounts = self._ok("/api/Account/search", {"onlyActiveAccounts": True})["accounts"]
        found = [a for a in accounts if a["name"] == self.account_name]
        if not found:
            raise TopstepError(f"no active account named {self.account_name}. Accounts: {', '.join(a['name'] for a in accounts) or 'none'}")
        if not found[0].get("canTrade"):
            raise TopstepError(f"account {self.account_name} is not allowed to trade")
        self.account_id = found[0]["id"]
        contracts = self._ok("/api/Contract/search", {"live": False, "searchText": self.instrument})["contracts"]
        match = [c for c in contracts if self.instrument in (c["name"], c["id"])]
        if len(match) != 1:
            raise TopstepError(f"no single contract called {self.instrument}. Found: {', '.join(c['name'] for c in contracts) or 'none'}")
        if not match[0].get("activeContract"):
            raise TopstepError(f"{self.instrument} is not the active contract any more")
        if abs(match[0]["tickSize"] - self.tick_size) > 1e-9:
            raise TopstepError(f"tick_size is {match[0]['tickSize']} for {self.instrument}, not {self.tick_size}")
        self.contract, self.tick_value = match[0]["id"], match[0]["tickValue"]

    def start(self) -> None:
        self.connect()
        threading.Thread(target=self._run, daemon=True).start()

    def close(self) -> None:
        self._stop = True

    # ------------------------------------------------------------ orders
    def submit(self, o: Order) -> None:
        body = {"accountId": self.account_id, "contractId": self.contract, "type": ORDER_TYPE[o.kind],
                "side": 0 if o.side > 0 else 1, "size": o.qty, "customTag": o.tag,
                "limitPrice": o.price if o.kind == "limit" else None,
                "stopPrice": o.price if o.kind == "stop" else None}
        try:
            r = self.call("/api/Order/place", body)
        except (OSError, TopstepError, ValueError) as e:
            # The order may or may not have arrived. The position check will catch it if it did.
            self.events.put(("reject", o.tag, f"could not send: {e}"))
            return
        if r.get("success"):
            if o.kind == "market":              # it fills at once, and the stop can only follow the fill
                self._hot = 5
            self._tags[r["orderId"]] = o.tag
            self._ids[o.tag] = r["orderId"]
        else:
            self.events.put(("reject", o.tag, r.get("errorMessage") or f"error code {r.get('errorCode')}"))

    def cancel(self, tag: str) -> None:
        order_id = self._ids.get(tag)
        if order_id is None:
            return
        try:
            r = self.call("/api/Order/cancel", {"accountId": self.account_id, "orderId": order_id})
            if not r.get("success"):
                log.info("cancel of %s: %s", tag, r.get("errorMessage") or r.get("errorCode"))
        except (OSError, TopstepError, ValueError) as e:
            log.warning("cancel of %s failed: %s", tag, e)

    def flat_deadline(self, us: int) -> None:
        pass                                    # nothing runs on Topstep's side to hand this to

    # ------------------------------------------------------------ news
    def _day_start(self) -> int:
        now = self.now()
        day = TRADING_DAY.date_of(now) or TRADING_DAY.date_of(now - 3600 * 1_000_000)
        return TRADING_DAY.open_us(day) if day else now - 24 * 3600 * 1_000_000

    def poll_bars(self, history: bool = False) -> None:
        now = self.now()
        start = now - (self.days * 24 * 3600 * 1_000_000 if history else 10 * MINUTE)
        rows = self._ok("/api/History/retrieveBars", {
            "contractId": self.contract, "live": False, "startTime": _iso(start), "endTime": _iso(now + MINUTE),
            "unit": 2, "unitNumber": 1, "limit": 20000, "includePartialBar": True})["bars"]
        if history and len(rows) >= 20000:
            raise TopstepError("history_days is too large for one request; lower it")
        rows = sorted(((_us(r["t"]), r["o"], r["h"], r["l"], r["c"]) for r in rows))
        if not rows:
            return
        newest = rows[-1][0]
        if newest > now + 5_000_000:
            raise TopstepError("bar times are ahead of the clock. Check the computer's time; if it is right, the "
                               "bars are not stamped with their open time and this program must not trade on them.")
        for ts, o, h, l, c in rows:
            closed = ts < newest or ts + MINUTE + 2_000_000 <= now
            if closed and ts > self._last_closed:
                self._last_closed = ts
                self.events.put(("bar", ts, o, h, l, c))
            elif not closed and ts > self._last_open:
                self._last_open = ts
                self.events.put(("open", ts, o))
        self._price = rows[-1][4]

    def _tag_of(self, order_id: int, orders: list[dict]) -> str:
        if order_id not in self._tags:
            for o in orders:
                if o.get("customTag"):
                    self._tags[o["id"]] = o["customTag"]
                    self._ids[o["customTag"]] = o["id"]
        return self._tags.get(order_id) or f"manual-{order_id}"

    def _orders(self) -> list[dict]:
        return self._ok("/api/Order/search", {"accountId": self.account_id,
                                              "startTimestamp": _iso(self._day_start())})["orders"]

    def poll_account(self, replay: bool = False) -> None:
        """Fills, rejections, position and today's profit or loss."""
        trades = self._ok("/api/Trade/search", {"accountId": self.account_id,
                                                "startTimestamp": _iso(self._day_start())})["trades"]
        trades = [t for t in trades if not t.get("voided")]
        new = sorted((t for t in trades if t["id"] not in self._seen_trades and t["contractId"] == self.contract),
                     key=lambda t: t["id"])
        orders = self._orders() if replay or any(t["orderId"] not in self._tags for t in new) else []
        for t in new:
            self._seen_trades.add(t["id"])
            self.events.put(("fill", str(t["id"]), self._tag_of(t["orderId"], orders), float(t["price"]),
                             int(t["size"]), _us(t["creationTimestamp"]), replay))
        positions = self._ok("/api/Position/searchOpen", {"accountId": self.account_id})["positions"]
        signed, open_pnl = 0, 0.0
        for p in positions:
            if p["contractId"] == self.contract:
                side = 1 if p["type"] == 1 else -1
                signed += side * p["size"]
                if self._price:
                    open_pnl += side * p["size"] * (self._price - p["averagePrice"]) / self.tick_size * self.tick_value
        day = sum((t.get("profitAndLoss") or 0) - (t.get("fees") or 0) for t in trades) + open_pnl
        self.events.put(("account", signed, round(day, 2)))

    def poll_rejections(self) -> None:
        for o in self._orders():
            tag = o.get("customTag")
            if tag and o["status"] == REJECTED and o["id"] not in self._rejected:
                self._rejected.add(o["id"])
                self.events.put(("reject", tag, "rejected by TopstepX"))

    def sync(self) -> None:
        """Everything a fresh or reconnected program needs, ending with ("synced",)."""
        self.poll_account(replay=True)
        working = [o["customTag"] for o in self._orders()
                   if o.get("customTag") and o["status"] in (OPEN, PENDING) and o["contractId"] == self.contract]
        for o in self._orders():
            if o.get("customTag"):
                self._tags[o["id"]] = o["customTag"]
                self._ids[o["customTag"]] = o["id"]
        self.events.put(("working", working))
        self.poll_bars(history=True)
        self.events.put(("synced",))
        self._synced = True

    def step(self) -> None:
        """One turn of the loop, about a second apart. Keeps well inside the published rate limits."""
        try:
            if not self._synced:
                self.sync()
            else:
                self._turn += 1
                self.poll_bars()
                if self._hot or self._turn % 2 == 0:
                    self._hot = max(self._hot - 1, 0)
                    self.poll_account()
                if self._turn % 5 == 0:
                    self.poll_rejections()
            self._failures = 0
        except (OSError, TopstepError, ValueError, KeyError) as e:
            self._failures += 1
            if self._failures in (1, 5):
                log.warning("TopstepX: %s", e)
            if self._failures == 5 and self._synced:
                self._synced = False
                self.events.put(("disconnected",))

    def _run(self) -> None:
        while not self._stop:
            started = time.time()
            self.step()
            wait = 1.0 if not self._failures else min(2 ** self._failures, 30)
            time.sleep(max(wait - (time.time() - started), 0.2))
