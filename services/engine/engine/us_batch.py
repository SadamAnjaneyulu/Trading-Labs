"""Databento batch zips (1 second OHLCV) that were put in the bucket by hand. See docs/US_FUTURES.md.

A zip holds every ES.FUT or NQ.FUT instrument, calendar spreads included, keyed by instrument id. Only the
outright contracts are kept, under the same names the downloader uses, so the same roll rules apply.
"""
from __future__ import annotations

import json
import zipfile
from datetime import date, datetime, timezone
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

SCHEMA = "ohlcv-1s"
CHUNK = 5_000_000                       # records decoded at a time
DAY_NS = 86_400 * 1_000_000_000
NO_PRICE = np.iinfo(np.int64).max       # Databento's "undefined price"
PRICES = ("open", "high", "low", "close")


def batch_keys(store, raw: str) -> list[str]:
    """The zips at the top of the lake (where the upload page puts them) and under <raw>/batch/."""
    top = [k for k, _ in store.list("") if "/" not in k and k.lower().endswith(".zip")]
    return sorted(top + [k for k, _ in store.list(f"{raw}/batch/") if k.lower().endswith(".zip")])


def _date(ns: int) -> date:
    return datetime.fromtimestamp(ns // 1_000_000_000, timezone.utc).date()


def _open(store, keys: list[str], roots, dataset: str, work: Path, log) -> list[dict]:
    """Download each zip, keep the ones this module understands, oldest first."""
    found = []
    for n, key in enumerate(keys):
        path = work / f"{n}.zip"
        path.write_bytes(store.get(key))
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            query = json.loads(z.read("metadata.json"))["query"] if "metadata.json" in names else {}
            have = [r for r in roots if f"{r}.FUT" in (query.get("symbols") or [])]
            wanted = (query.get("dataset"), query.get("schema"), query.get("stype_in"), query.get("stype_out"))
            if not have:
                continue
            if wanted != (dataset, SCHEMA, "parent", "instrument_id"):
                log(f"skipped {key}: not a {dataset} {SCHEMA} batch of whole products")
                continue
            condition = json.loads(z.read("condition.json")) if "condition.json" in names else []
        found.append({"key": key, "path": path, "roots": have, "start": query["start"], "end": query["end"],
                      "members": sorted(x for x in names if x.endswith((".dbn", ".dbn.zst"))),
                      "condition": condition})
    return sorted(found, key=lambda f: (f["start"], f["key"]))


def _decode(path: Path, roots, since: dict[str, int], out: dict[str, list[str]], work: Path, label) -> None:
    """Write one DBN file's outright bars to Parquet parts, per root. `since` skips what an earlier zip held."""
    import databento

    data = databento.DBNStore.from_file(path)
    epoch = date(1970, 1, 1)
    spans = sorted((int(s["symbol"]), (s["start_date"] - epoch).days, (s["end_date"] - epoch).days, raw, s["start_date"])
                   for raw, intervals in data.mappings.items() for s in intervals if s["symbol"])
    if not spans:
        raise ValueError("the file maps no instruments")
    ids, first, last = (np.array([s[i] for s in spans], np.int64) for i in (0, 1, 2))
    keys = ids * 100_000 + first
    names, codes = {}, {}
    for root in roots:                                  # spreads and other products get no name
        labels = [label(root, raw, seen) for *_, raw, seen in spans]
        names[root] = sorted({x for x in labels if x})
        codes[root] = np.array([names[root].index(x) if x else -1 for x in labels], np.int32)

    for chunk in data.to_ndarray(count=CHUNK):
        ts = chunk["ts_event"].astype(np.int64)
        ident = chunk["instrument_id"].astype(np.int64)
        day = ts // DAY_NS
        at = np.searchsorted(keys, ident * 100_000 + day, side="right") - 1
        known = (at >= 0) & (ids[at] == ident) & (day < last[at])
        if not known.all():
            raise ValueError(f"{int((~known).sum())} records have an instrument with no name on that day")
        for root in roots:
            code = codes[root][at]
            keep = (code >= 0) & (ts >= since[root])
            if not keep.any():
                continue
            px = {c: chunk[c][keep] for c in PRICES}
            if any((v == NO_PRICE).any() for v in px.values()):
                raise ValueError("a bar has an undefined price")
            table = pa.table({
                "contract": pa.array(names[root], pa.string()).take(pa.array(code[keep])),
                "ts": pa.array(ts[keep] // 1000, pa.timestamp("us", tz="UTC")),
                **{c: v / 1e9 for c, v in px.items()},
                "volume": chunk["volume"][keep].astype(np.float64)})
            part = work / f"{root}_{len(out[root]):04d}.parquet"
            pq.write_table(table, part, compression="zstd")
            out[root].append(str(part))


def read(store, roots, raw: str, dataset: str, work: Path, label, log=print) -> dict[str, dict]:
    """{root: {files, edges, zips, flagged_days}} for the roots that have at least one usable zip.

    Where two zips cover the same time, the one that starts first is used for it.
    """
    zips = _open(store, batch_keys(store, raw), roots, dataset, work, log)
    since = {r: 0 for r in roots}
    files: dict[str, list[str]] = {r: [] for r in roots}
    out: dict[str, dict] = {}
    for z in zips:
        for n, member in enumerate(z["members"]):
            target = work / (f"member_{n}.dbn.zst" if member.endswith(".zst") else f"member_{n}.dbn")
            with zipfile.ZipFile(z["path"]) as archive, archive.open(member) as src, target.open("wb") as dst:
                while block := src.read(1 << 22):
                    dst.write(block)
            _decode(target, z["roots"], since, files, work, label)
            target.unlink()
        for root in z["roots"]:
            since[root] = max(since[root], z["end"])
            entry = out.setdefault(root, {"files": files[root], "edges": [], "zips": [], "flagged_days": {}})
            entry["edges"].append((_date(z["start"]), _date(z["end"])))
            entry["zips"].append(z["key"])
            entry["flagged_days"].update({d["date"]: d["condition"] for d in z["condition"]
                                          if d.get("condition") != "available"})
        z["path"].unlink()
        log(f"read {z['key']}")
    return out
