"""Two harder questions about one version of a rule, on in sample sessions only.

nearby_settings   Do the settings one step either side also make money after costs? A rule that works at one
                  setting and not beside it was most likely picked by luck.
other_indices     Does the same rule, unchanged, make money after costs on the other indices?

"Makes money after costs" means net P&L above 0. Both return a step shaped like the ones in engine.checks: a check
that could not be measured is not a pass. Neither reads a session after is_end, so held back days stay unused.
The caller passes is_end no later than the lock of any instrument it hands in.
"""
from __future__ import annotations

from datetime import date

import numpy as np

from .backtest import TEMPLATES, BacktestError, Bars, Execution, _clock, expand_grid, head_bars
from .checks import _check, _limited, _step_status, _trades
from .research import MIN_SESSIONS

ONE_SIDED = 0.10        # a version tested alone moves by this share of its value, whole numbers by at least 1


def neighbours(template: str, params: dict, grid: dict | None = None, bar_minutes: int = 1) -> list[tuple[str, object, dict]]:
    """(setting, new value, params) for one step down and one step up of every number the rule uses, one at a time.

    With a grid that lists two or more values for a setting, a step is the next listed value, and past the edge the
    same spacing carries on. Values the engine would refuse are left out.
    """
    kinds = {k: t for k, t in TEMPLATES[template]["params"].items() if t in (int, float) or k == "entry_time"}
    if params["stop_type"] in ("points", "pct"):
        kinds["stop_value"] = float
    if params["target_type"] != "none":
        kinds["target_value"] = float
    out = []
    for key, kind in kinds.items():
        clock = key == "entry_time"
        read = _clock if clock else (lambda x: x)
        at = read(params[key])
        listed = (grid or {}).get(key)
        values = sorted({read(x) for x in listed}) if isinstance(listed, list) else []
        if len(values) >= 2 and at in values:
            i = values.index(at)
            down = values[i - 1] if i > 0 else at - (values[1] - values[0])
            up = values[i + 1] if i + 1 < len(values) else at + (values[-1] - values[-2])
        else:
            step = bar_minutes if clock else at * ONE_SIDED
            if kind is int:
                step = max(1, round(step))
            down, up = at - step, at + step
        for v in (down, up):
            if v == at or (clock and not 0 <= v < 24 * 60):
                continue
            value = f"{v // 60:02d}:{v % 60:02d}" if clock else int(v) if kind is int else round(float(v), 10)
            changed = params | {key: value}
            try:
                expand_grid(template, changed)
            except BacktestError:
                continue
            out.append((key, value, changed))
    return out


def _in_sample(b: Bars, is_end: date) -> Bars | None:
    keep = sum(d <= is_end for d in b.session_date)
    return head_bars(b, keep) if keep >= MIN_SESSIONS else None


def _net(template: str, params: dict, b: Bars, ex: Execution, cache: dict, limit_to=None) -> tuple[float, int]:
    trades = _limited(limit_to, _trades(template, params, b, ex, cache))
    return float(sum(t.pnl for t, _ in trades)), len(trades)


def _step(name: str, losing: int | None, note: str, rows: list[dict]) -> dict:
    checks = [_check(name, losing, "<=", 0)]
    return {"checks": checks, "status": _step_status(checks), "note": note, "rows": rows}


def nearby_settings(template: str, params: dict, b: Bars, ex: Execution, is_end: date, grid: dict | None = None,
                    limit_to=None) -> dict:
    dev = _in_sample(b, is_end)
    if dev is None:
        return _step("losing_neighbours", None, f"Fewer than {MIN_SESSIONS} sessions up to {is_end}.", [])
    minutes = max(1, int(np.median(np.diff(dev.ts)) // 60_000_000))
    cache: dict = {}
    rows = []
    for key, value, p in neighbours(template, params, grid, minutes):
        net, n = _net(template, p, dev, ex, cache, limit_to)
        if key == "entry_time" and not n:       # no bar starts then: not a setting of this session
            continue
        rows.append({"setting": key, "value": value, "net_pnl": net, "trades": n})
    if not rows:
        return _step("losing_neighbours", None, "This version has no setting that can be moved.", rows)
    return _step("losing_neighbours", sum(r["net_pnl"] <= 0 for r in rows),
                 f"{len(rows)} neighbouring settings, one changed at a time.", rows)


def other_indices(template: str, params: dict, others: dict[str, tuple[Bars, Execution]], is_end: date,
                  limit_to: dict | None = None) -> dict:
    """limit_to: per index, the same condition read from that index's own days."""
    rows = []
    for name, (b, ex) in others.items():
        dev = _in_sample(b, is_end)
        net, n = (None, 0) if dev is None else _net(template, params, dev, ex, {}, (limit_to or {}).get(name))
        rows.append({"index": name, "net_pnl": net, "trades": n})
    losing = sum(r["net_pnl"] is not None and r["net_pnl"] <= 0 for r in rows)
    missing = [r["index"] for r in rows if r["net_pnl"] is None]
    note = f"Not enough data for {', '.join(missing)}." if missing else f"Same rule on {len(rows)} other indices."
    if "points" in (params["stop_type"], params["target_type"]):
        note += " Stops and targets set in points are not scaled to each index's level."
    # One losing index is a fail whatever else is missing. Otherwise a missing one leaves the question open.
    return _step("losing_indices", losing if losing or (rows and not missing) else None, note, rows)
