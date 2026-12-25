"""Talks to the bridge inside NinjaTrader 8 (an add-on) or Quantower (a strategy), over this computer only.

One message per line, fields separated by "|". Times on the wire are UTC milliseconds.
"""
from __future__ import annotations

import logging
import queue
import socket
import threading
import time
from pathlib import Path

from .runner import Order

log = logging.getLogger("connector")


def parse(line: str) -> tuple | None:
    f = line.rstrip("\r\n").split("|")
    k = f[0]
    if k == "BAR":
        return ("bar", int(f[1]) * 1000, *map(float, f[2:6]))
    if k == "OPEN":
        return ("open", int(f[1]) * 1000, float(f[2]))
    if k == "FILL":      # FILL|execution id|order name|price|qty|time|replay
        return ("fill", f[1], f[2], float(f[3]), int(f[4]), int(f[5]) * 1000, f[6] == "1")
    if k == "WORKING":
        return ("working", [t for t in f[1:] if t])
    if k == "REJECT":
        return ("reject", f[1], f[2])
    if k == "ACCOUNT":
        return ("account", int(f[1]), float(f[2]))
    if k == "SYNCED":
        return ("synced",)
    if k in ("STATUS", "ERROR"):
        return ("status", f[1])
    return None


class NinjaTrader:
    def __init__(self, host: str, port: int, token_file: Path, account: str, instrument: str, history_days: int,
                 label: str = "NinjaTrader"):
        self.label = label
        self.addr = (host, port)
        self.token_file = token_file
        self.account, self.instrument, self.days = account, instrument, history_days
        self.events: queue.Queue = queue.Queue()
        self._sock: socket.socket | None = None
        self._lock = threading.Lock()
        self._deadline_ms = 0
        self._stop = False

    def start(self) -> None:
        threading.Thread(target=self._run, daemon=True).start()
        threading.Thread(target=self._ping, daemon=True).start()

    def close(self) -> None:
        self._stop = True
        self._drop()

    # ------------------------------------------------------------ orders
    def submit(self, o: Order) -> None:
        price = "" if o.price is None else repr(float(o.price))
        if not self._write(f"ORDER|{o.tag}|{o.side}|{o.qty}|{o.kind}|{price}|{o.oco or ''}"):
            self.events.put(("reject", o.tag, f"not connected to {self.label}"))

    def cancel(self, tag: str) -> None:
        self._write(f"CANCEL|{tag}")

    def flat_deadline(self, us: int) -> None:
        self._deadline_ms = us // 1000
        self._write(f"FLATAT|{self._deadline_ms}")

    # ------------------------------------------------------------ socket
    def _write(self, line: str) -> bool:
        with self._lock:
            if not self._sock:
                return False
            try:
                self._sock.sendall((line + "\n").encode())
                return True
            except OSError:
                return False

    def _drop(self) -> None:
        with self._lock:
            sock, self._sock = self._sock, None
        if sock:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            sock.close()

    def _ping(self) -> None:
        while not self._stop:
            self._write("PING")
            time.sleep(1)

    def _run(self) -> None:
        warned = False
        while not self._stop:
            try:
                token = self.token_file.read_text(encoding="utf-8").strip()
                sock = socket.create_connection(self.addr, timeout=10)
            except OSError as e:
                if not warned:
                    log.warning("waiting for %s and its bridge (%s)", self.label, e)
                    warned = True
                time.sleep(3)
                continue
            warned = False
            sock.settimeout(None)
            with self._lock:
                self._sock = sock
            self._write(f"HELLO|{token}|{self.account}|{self.instrument}|{self.days}")
            if self._deadline_ms:
                self._write(f"FLATAT|{self._deadline_ms}")
            try:
                with sock.makefile("r", encoding="utf-8") as lines:
                    for line in lines:
                        try:
                            event = parse(line)
                        except (ValueError, IndexError):
                            log.error("unreadable message from the bridge: %r", line[:200])
                            continue
                        if event:
                            self.events.put(event)
            except OSError:
                pass
            self._drop()
            if not self._stop:
                self.events.put(("disconnected",))
                time.sleep(3)
