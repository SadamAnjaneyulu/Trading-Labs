"""Finished sessions the stored data does not have yet, as ICICI sends them to the site.

The stored history grows only when a download is run, so on its own a live page would forecast from days ago. The
site sends the latest finished India sessions with a request; they are used for that one answer and are never written
to the stored data, so backtests and research read only what was downloaded.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

import pyarrow as pa
from pydantic import Field

from .api import Strict
from .lake import BARS_SCHEMA

IST_SECONDS = 19_800
OPEN_MINUTE, CLOSE_MINUTE = 9 * 60 + 15, 15 * 60 + 30
EPOCH = date(1970, 1, 1)


class RecentBar(Strict):
    at: int                          # when the minute began, epoch milliseconds
    open: float = Field(gt=0, le=1_000_000)
    high: float = Field(gt=0, le=1_000_000)
    low: float = Field(gt=0, le=1_000_000)
    close: float = Field(gt=0, le=1_000_000)
    volume: float = Field(0, ge=0)


Bars = list[RecentBar]
MOST = 8000                          # about 20 sessions of one minute bars


def added(table: pa.Table, recent: Bars | None, before: date) -> pa.Table:
    """The regular hours bars of `recent` that `table` does not have, for days before `before`.

    Nothing is added unless the last stored day is among the recent ones: otherwise sessions could be missing in
    between, and yesterday's move or last week's would silently be worked out across a hole."""
    if not recent or not table.num_rows:
        return BARS_SCHEMA.empty_table()
    days: dict[date, dict[int, RecentBar]] = defaultdict(dict)
    for bar in recent:
        day, second = divmod(bar.at // 1000 + IST_SECONDS, 86_400)
        day = EPOCH + timedelta(days=day)
        if (day < before and OPEN_MINUTE <= second // 60 < CLOSE_MINUTE and bar.at % 60_000 == 0
                and bar.high >= max(bar.open, bar.close) and bar.low <= min(bar.open, bar.close)):
            days[day][bar.at] = bar
    stored = table["session_date"].to_pylist()
    last = max(stored)
    if last not in days:
        return BARS_SCHEMA.empty_table()
    new = [d for d in sorted(days) if d > last]
    if len(days[last]) > stored.count(last):        # the last stored day was downloaded before it ended
        new = [last] + new
    rows = [(datetime.fromtimestamp(at / 1000, timezone.utc), d, b) for d in new for at, b in sorted(days[d].items())]
    return pa.table({
        "ts": [r[0] for r in rows], "session_date": [r[1] for r in rows],
        **{k: [getattr(r[2], k) for r in rows] for k in ("open", "high", "low", "close", "volume")},
        "open_interest": [None] * len(rows),
    }, schema=BARS_SCHEMA)


def topped(table: pa.Table, recent: Bars | None, before: date) -> pa.Table:
    """`table` with the recent sessions it lacks. A stored day that is replaced by a fuller one is left out."""
    extra = added(table, recent, before)
    if not extra.num_rows:
        return table
    replaced = set(extra["session_date"].to_pylist())
    keep = pa.array([d not in replaced for d in table["session_date"].to_pylist()])
    return pa.concat_tables([table.filter(keep).cast(BARS_SCHEMA), extra])
