"""The lake on an S3 compatible bucket (moto stands in for the Hugging Face bucket)."""
import io

import pytest

moto = pytest.importorskip("moto")
boto3 = pytest.importorskip("boto3")

from engine.lake import Lake, LakeError, read_bars_csv  # noqa: E402

HDR = "datetime,open,high,low,close,volume\n"


def _csv(day: str, n: int, start_hour: int = 9) -> str:
    rows = []
    for i in range(n):
        h, m = divmod(start_hour * 60 + 15 + i, 60)
        rows.append(f"{day} {h:02d}:{m:02d}:00,{100 + i},{101 + i},{99 + i},{100.5 + i},{10 + i}")
    return HDR + "\n".join(rows) + "\n"


@pytest.fixture()
def s3lake(monkeypatch):
    with moto.mock_aws():
        monkeypatch.setenv("S3_REGION", "us-east-1")
        monkeypatch.setenv("S3_ACCESS_KEY_ID", "test")
        monkeypatch.setenv("S3_SECRET_ACCESS_KEY", "test")
        monkeypatch.delenv("S3_ENDPOINT", raising=False)
        boto3.client("s3", region_name="us-east-1").create_bucket(Bucket="tl-lake")
        yield Lake("s3://tl-lake/lake")


def test_write_read_merge_and_coverage_on_bucket(s3lake):
    t = read_bars_csv(io.BytesIO(_csv("2025-01-02", 60).encode()), "Asia/Kolkata")
    out = s3lake.write_bars(t, "nse", "NIFTYFUT", "1m")
    assert out["rows_by_year"] == {2025: 60}
    # re-ingest overlapping rows plus new ones: dedupe keeps one row per ts
    t2 = read_bars_csv(io.BytesIO(_csv("2025-01-02", 90).encode()), "Asia/Kolkata")
    assert s3lake.write_bars(t2, "nse", "NIFTYFUT", "1m")["rows_by_year"] == {2025: 90}
    got = s3lake.read_bars("nse", "NIFTYFUT", "1m")
    assert got.num_rows == 90
    assert got["ts"][0].as_py().isoformat() == "2025-01-02T03:45:00+00:00"
    assert s3lake.read_bars("nse", "NIFTYFUT", "1m", start="2025-01-02 04:00:00").num_rows == 75
    cov = s3lake.coverage()
    assert len(cov) == 1 and cov[0]["rows"] == 90 and cov[0]["sessions"] == 1 and cov[0]["bytes"] > 0
    assert s3lake.resample_bars("nse", "NIFTYFUT", "1m", 5).num_rows == 18
    keys = [k for k, _ in s3lake.store.list("")]
    assert keys == ["bars/market=nse/symbol=NIFTYFUT/timeframe=1m/year=2025/data.parquet",
                    "bars/market=nse/symbol=NIFTYFUT/timeframe=1m/year=2025/stats.json"]


def test_coverage_reads_stats_not_data(s3lake, monkeypatch):
    t = read_bars_csv(io.BytesIO(_csv("2025-01-02", 60).encode()), "Asia/Kolkata")
    s3lake.write_bars(t, "nse", "A", "1m")
    t = read_bars_csv(io.BytesIO(_csv("2024-06-03", 30).encode()), "Asia/Kolkata")
    s3lake.write_bars(t, "nse", "A", "1m")
    seen = []
    real = s3lake.store.get
    monkeypatch.setattr(s3lake.store, "get", lambda k: (seen.append(k), real(k))[1])
    cov = s3lake.coverage()
    assert cov[0]["rows"] == 90 and cov[0]["sessions"] == 2 and cov[0]["first"].startswith("2024-06-03 03:45")
    assert all(k.endswith("stats.json") for k in seen)
    # a partition without stats (older writes) is still counted, by reading it
    s3lake.store.delete("bars/market=nse/symbol=A/timeframe=1m/year=2024/stats.json")
    assert s3lake.coverage()[0]["rows"] == 90


def test_limit_without_start_stops_reading_early(s3lake, monkeypatch):
    for y in (2021, 2022, 2023, 2024):
        s3lake.write_bars(read_bars_csv(io.BytesIO(_csv(f"{y}-03-01", 50).encode()), "UTC"), "x", "B", "1m")
    seen = []
    real = s3lake.store.get
    monkeypatch.setattr(s3lake.store, "get", lambda k: (seen.append(k), real(k))[1])
    got = s3lake.read_bars("x", "B", "1m", limit=10)
    assert got.num_rows == 10 and got["ts"][0].as_py().year == 2021
    assert len(seen) == 2      # 2021 and the safety year 2022, not 2023 or 2024


def test_ingest_object_reads_inbox_and_deletes_it(s3lake):
    s3lake.store.put("inbox/user1/abc.csv", _csv("2025-03-03", 30).encode())
    out = s3lake.ingest_object("inbox/user1/abc.csv", "nse", "BANKNIFTY", "1m", "Asia/Kolkata")
    assert out["rows_by_year"] == {2025: 30}
    assert s3lake.store.get("inbox/user1/abc.csv") is None


def test_ingest_object_deletes_inbox_even_when_csv_is_bad(s3lake):
    s3lake.store.put("inbox/user1/bad.csv", b"datetime,open,high,low,close,volume\n2025-03-03 09:15:00,1,0.5,2,1,1\n")
    with pytest.raises(LakeError):
        s3lake.ingest_object("inbox/user1/bad.csv", "nse", "X", "1m", "UTC")
    assert s3lake.store.get("inbox/user1/bad.csv") is None


@pytest.mark.parametrize("key", ["bars/market=nse/x.csv", "inbox/../bars/a.csv", "inbox/u/a.parquet", "inbox/u/v/a.csv"])
def test_ingest_object_only_takes_inbox_csv_keys(s3lake, key):
    with pytest.raises(LakeError):
        s3lake.ingest_object(key, "nse", "X", "1m", "UTC")


def test_empty_bucket_reads_are_empty(s3lake):
    assert s3lake.coverage() == []
    assert s3lake.read_bars("nse", "NONE", "1m").num_rows == 0


def test_engine_fails_closed_without_token_on_vercel(monkeypatch):
    from fastapi.testclient import TestClient

    import engine.api as api
    monkeypatch.setattr(api, "ENGINE_TOKEN", "")
    monkeypatch.setattr(api, "REQUIRE_TOKEN", True)
    c = TestClient(api.app)
    assert c.get("/health").status_code == 200
    assert c.get("/lake/coverage").status_code == 503


def test_a_busy_bucket_is_waited_for(s3lake, monkeypatch):
    from botocore.exceptions import ClientError

    from engine import store as module
    real, calls, waits = s3lake.store.s3.put_object, [], []

    def busy_twice(**kw):
        calls.append(1)
        if len(calls) < 3:
            raise ClientError({"Error": {"Code": "SlowDown"}}, "PutObject")
        return real(**kw)

    monkeypatch.setattr(s3lake.store.s3, "put_object", busy_twice)
    monkeypatch.setattr(module.time, "sleep", waits.append)
    s3lake.store.put("a.json", b"{}")
    assert s3lake.store.get("a.json") == b"{}" and len(calls) == 3 and waits == [5, 10]
