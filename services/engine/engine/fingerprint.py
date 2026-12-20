"""Fingerprints that make a research run reproducible.

A run is only as trustworthy as the ability to get the same numbers again. Every engine result carries:

* ``engine``: the git commit of the engine build (``VERCEL_GIT_COMMIT_SHA`` on Vercel, ``local`` otherwise).
* ``data``: SHA-256 over the exact bars the run read, column by column in name order, plus the row
  count and the first and last bar time. Any change to the bars (a re-ingest, a corrected price, a
  different date range or resampling) changes the hash.

The hash covers values, not storage: the same bars read from a different Parquet layout hash the same.
"""
from __future__ import annotations

import hashlib
import os

import numpy as np

ENGINE_COMMIT = (os.environ.get("VERCEL_GIT_COMMIT_SHA") or "local")[:40]


def _column_bytes(values) -> bytes:
    a = np.asarray(values)
    if a.dtype.kind in "Mm":
        return a.astype("datetime64[ns]").view("int64").tobytes()
    if a.dtype.kind in "biuf":
        return a.astype("float64").tobytes()
    # Text, dates as objects, or mixed: a stable text form, one value per line.
    out = []
    for x in a.tolist():
        out.append("" if x is None else (x.isoformat() if hasattr(x, "isoformat") else str(x)))
    return "\n".join(out).encode()


def _edge(values) -> str | None:
    a = np.asarray(values)
    if not len(a):
        return None
    x = a[0]
    if a.dtype.kind == "M":
        return str(np.datetime_as_string(x, unit="s", timezone="UTC"))
    return x.isoformat() if hasattr(x, "isoformat") else str(x)


def columns_fingerprint(columns: dict) -> dict:
    """Fingerprint of bars given as {column name: array}. The bars must already be in time order."""
    h = hashlib.sha256()
    rows = 0
    for name in sorted(columns):
        b = _column_bytes(columns[name])
        h.update(name.encode() + b"\0" + len(b).to_bytes(8, "little") + b)
        rows = max(rows, len(np.asarray(columns[name])))
    ts = columns.get("ts")
    first = last = None
    if ts is not None and len(np.asarray(ts)):
        a = np.asarray(ts)
        first, last = _edge(a[:1]), _edge(a[-1:])
    return {"sha256": h.hexdigest(), "rows": rows, "first": first, "last": last}


def table_fingerprint(t) -> dict:
    """Fingerprint of a pyarrow table of bars."""
    return columns_fingerprint({n: t.column(n).to_numpy(zero_copy_only=False) for n in t.column_names})


def run_fingerprint(t) -> dict:
    return {"engine": ENGINE_COMMIT, "data": table_fingerprint(t)}
