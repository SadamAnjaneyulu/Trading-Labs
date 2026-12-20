"""Run fingerprints (engine/fingerprint.py)."""
import numpy as np
import pytest

from engine.fingerprint import ENGINE_COMMIT, columns_fingerprint


def bars(n=5, shift=0.0):
    ts = np.array("2025-01-02T14:30", dtype="datetime64[ns]") + np.arange(n) * np.timedelta64(1, "m")
    c = np.linspace(100, 101, n) + shift
    return {"ts": ts, "open": c, "high": c + 1, "low": c - 1, "close": c, "volume": np.arange(n)}


def test_same_bars_same_hash_and_edges():
    a, b = columns_fingerprint(bars()), columns_fingerprint(bars())
    assert a == b and len(a["sha256"]) == 64
    assert a["rows"] == 5 and a["first"] == "2025-01-02T14:30:00Z" and a["last"] == "2025-01-02T14:34:00Z"


def test_any_change_changes_hash():
    base = columns_fingerprint(bars())["sha256"]
    assert columns_fingerprint(bars(shift=1e-9))["sha256"] != base
    assert columns_fingerprint(bars(n=6))["sha256"] != base
    renamed = bars()
    renamed["vol"] = renamed.pop("volume")
    assert columns_fingerprint(renamed)["sha256"] != base


def test_column_order_does_not_matter():
    d = bars()
    assert columns_fingerprint(dict(reversed(list(d.items())))) == columns_fingerprint(d)


def test_values_not_dtypes_are_hashed():
    a, b = bars(), bars()
    b["volume"] = b["volume"].astype("float64")
    assert columns_fingerprint(a) == columns_fingerprint(b)


def test_engine_commit_has_a_value():
    assert ENGINE_COMMIT


def test_arrow_table_matches_its_columns():
    pa = pytest.importorskip("pyarrow")
    from engine.fingerprint import table_fingerprint
    d = bars()
    t = pa.table({k: pa.array(v) for k, v in d.items()})
    assert table_fingerprint(t) == columns_fingerprint(d)


def test_api_returns_fingerprint_and_checks_code():
    pytest.importorskip("fastapi")
    pytest.importorskip("duckdb")
    from fastapi.testclient import TestClient
    from engine.api import app
    c = TestClient(app)
    assert c.get("/health").json()["commit"] == ENGINE_COMMIT
    r = c.post("/code/check", json={"code": "import os\ndef strategy(bars, ex):\n    return []\n"})
    assert r.status_code == 200 and r.json()["ok"] is False
