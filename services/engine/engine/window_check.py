"""A second pricing of window_sweep.py's trades in plain pandas, and a copy of how the site's agent priced them.

`Check` shares no pricing code with window_sweep: it finds the strike, the entry and the exit on its own, and
compare() counts the trades where the two differ.

`site_method` repeats what the site's agent did on 28 December 2026 (qa_agent.load_option_prices and the code its
model wrote): the strike is fixed at 09:15 for the whole day, both fills are the open of the exact minute (so the
last window needs a bar stamped 15:30), and there are no costs. It is here to explain those numbers, not to use.
"""
from __future__ import annotations

from datetime import date

import numpy as np
import pandas as pd

OPEN_AT = 9 * 60 + 15
CLOSE_AT = 15 * 60 + 30
STARTS = list(range(OPEN_AT, CLOSE_AT, 15))
LATE = 2


def _clock(t: int) -> str:
    return f"{t // 60:02d}:{t % 60:02d}"


def _frame(table, columns: list[str]) -> pd.DataFrame:
    f = table.select(["ts", *columns]).to_pandas()
    local = pd.to_datetime(f["ts"], utc=True).dt.tz_convert("Asia/Kolkata")
    f["day"], f["t"] = local.dt.date, local.dt.hour * 60 + local.dt.minute
    return f


class Check:
    def __init__(self, index):
        f = _frame(index, ["open"])
        self.spot = f.drop_duplicates(["day", "t"]).set_index(["day", "t"])["open"].to_dict()
        self.gross: dict = {}
        self.site: list = []          # (window start, right, day, profit in points)

    def add(self, table, days: list[date]) -> None:
        wanted = {s + k for s in STARTS for k in range(LATE + 1)} | set(range(CLOSE_AT - 1 - LATE, CLOSE_AT + 1))
        f = _frame(table, ["strike", "right", "open", "close"])
        f = f[f["t"].isin(wanted) & f["day"].isin(set(days))]
        for day, g in f.groupby("day"):
            legs = {key: leg.sort_values("t") for key, leg in g.groupby(["strike", "right"])}
            self._price(day, legs)
            self._site(day, g, legs)

    def _price(self, day, legs: dict) -> None:
        for start in STARTS:
            spot = self.spot.get((day, start))
            if spot is None:
                continue
            strike = 50.0 * int(spot / 50.0 + 0.5)
            for right in ("C", "P"):
                leg = legs.get((strike, right))
                if leg is None:
                    continue
                traded = leg[(leg["open"] > 0) & (leg["t"] < CLOSE_AT)]
                sold = traded[traded["t"].between(start, start + LATE)]
                end = start + 15
                if end < CLOSE_AT:
                    bought = traded[traded["t"].between(end, end + LATE)]
                    price = bought["open"].iloc[0] if len(bought) else None
                else:
                    bought = traded[traded["t"] >= CLOSE_AT - 1 - LATE]
                    price = bought["close"].iloc[-1] if len(bought) else None
                if len(sold) and price is not None:
                    self.gross[(day.isoformat(), _clock(start), right)] = float(sold["open"].iloc[0] - price)

    def _site(self, day, g: pd.DataFrame, legs: dict) -> None:
        spot = self.spot.get((day, OPEN_AT))
        listed = sorted(g.loc[g["t"] == OPEN_AT, "strike"].unique())
        if spot is None or not listed:
            return
        strike = min(listed, key=lambda k: abs(k - spot))
        for right in ("C", "P"):
            leg = legs.get((strike, right))
            if leg is None:
                continue
            opens = dict(zip(leg["t"], leg["open"]))
            for start in STARTS:
                a, b = opens.get(start), opens.get(start + 15)
                if a is not None and b is not None and not np.isnan(a) and not np.isnan(b):
                    self.site.append((start, right, day, float(a - b)))

    def compare(self, rows: list[dict]) -> str:
        first = {(x["day"], x["window"], x["leg"]): x["gross"] for x in rows}
        only_first, only_second = len(first.keys() - self.gross.keys()), len(self.gross.keys() - first.keys())
        differ = sum(1 for k in first.keys() & self.gross.keys() if abs(first[k] - self.gross[k]) > 1e-6)
        return (f"{len(first)} leg trades against {len(self.gross)}; only in the first {only_first}, "
                f"only in the second {only_second}, different price {differ}")

    def site_method(self) -> list[str]:
        f = pd.DataFrame(self.site, columns=["start", "right", "day", "pnl"])
        if f.empty:
            return []
        every = sorted(f["day"].unique())
        out = []
        for right, name in (("C", "Call"), ("P", "Put")):
            for start in STARTS:
                p = f[(f["start"] == start) & (f["right"] == right)].set_index("day")["pnl"]
                if p.empty:
                    continue
                daily = p.reindex(every, fill_value=0.0)
                lost = -p[p < 0].sum()
                pf = p[p > 0].sum() / lost if lost > 0 else float("nan")
                sharpe = daily.mean() / daily.std() * 252 ** 0.5 if daily.std() > 0 else 0.0
                out.append(f"{name},{_clock(start)}-{_clock(start + 15)},{len(p)},{100 * (p > 0).mean():.2f},"
                           f"{pf:.2f},{sharpe:.2f}")
        return out
