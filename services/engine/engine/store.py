"""Object storage behind the market data lake: a local folder or any S3 compatible bucket.

LAKE_ROOT picks the backend:
  /data/lake                      a local folder (development, docker compose)
  s3://bucket/optional/prefix     Hugging Face, or any S3 compatible service

For a bucket set S3_ENDPOINT (for Hugging Face https://<username>.s3.hf.co), S3_REGION (us-east-1),
S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY. Keys are always relative to the root, with forward slashes.
"""
from __future__ import annotations

import os
import tempfile
import time
import threading
from dataclasses import dataclass
from pathlib import Path


class StoreError(RuntimeError):
    pass


class Store:
    remote = False

    def list(self, prefix: str) -> list[tuple[str, int]]:
        """(key, size) of every object under prefix, sorted by key."""
        raise NotImplementedError

    def get(self, key: str) -> bytes | None:
        """The object's bytes, or None when it does not exist."""
        raise NotImplementedError

    def put(self, key: str, data: bytes) -> None:
        raise NotImplementedError

    def delete(self, key: str) -> None:
        raise NotImplementedError

    def size(self, key: str) -> int | None:
        raise NotImplementedError


@dataclass
class LocalStore(Store):
    root: str

    def _p(self, key: str) -> Path:
        p = (Path(self.root) / key).resolve()
        if Path(self.root).resolve() not in p.parents and p != Path(self.root).resolve():
            raise StoreError("key escapes the lake root")
        return p

    def list(self, prefix: str) -> list[tuple[str, int]]:
        base = Path(self.root)
        start = self._p(prefix) if prefix else base.resolve()
        if not start.exists():
            return []
        out = []
        for f in start.rglob("*"):
            if f.is_file() and not f.name.startswith("."):
                out.append((f.resolve().relative_to(base.resolve()).as_posix(), f.stat().st_size))
        return sorted(out)

    def get(self, key: str) -> bytes | None:
        p = self._p(key)
        return p.read_bytes() if p.exists() else None

    def put(self, key: str, data: bytes) -> None:
        p = self._p(key)
        p.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=p.parent, suffix=".tmp")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            os.replace(tmp, p)          # atomic on one filesystem
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)

    def delete(self, key: str) -> None:
        p = self._p(key)
        if p.exists():
            p.unlink()

    def size(self, key: str) -> int | None:
        p = self._p(key)
        return p.stat().st_size if p.exists() else None


class S3Store(Store):
    """S3 API store. A single PUT replaces an object atomically, so readers never see half a file."""

    remote = True

    def __init__(self, bucket: str, prefix: str = ""):
        try:
            from botocore.exceptions import BotoCoreError, ClientError
        except ImportError as e:   # pragma: no cover
            raise StoreError("boto3 is needed for an s3:// lake root") from e
        self.bucket = bucket
        self.prefix = prefix.strip("/")
        self.s3 = _client()
        self._client_error = ClientError
        self._errors = (ClientError, BotoCoreError)

    def _missing(self, e) -> bool:
        return isinstance(e, self._client_error) and e.response.get("Error", {}).get("Code") in ("NoSuchKey", "404", "NotFound")

    def _k(self, key: str) -> str:
        if ".." in key.split("/"):
            raise StoreError("key escapes the lake root")
        return f"{self.prefix}/{key}" if self.prefix else key

    def _rel(self, full: str) -> str:
        return full[len(self.prefix) + 1:] if self.prefix else full

    def list(self, prefix: str) -> list[tuple[str, int]]:
        out, token = [], None
        while True:
            kw = {"Bucket": self.bucket, "Prefix": self._k(prefix)}
            if token:
                kw["ContinuationToken"] = token
            try:
                r = self.s3.list_objects_v2(**kw)
            except self._errors as e:
                raise StoreError(f"list failed: {_short(e)}") from e
            out += [(self._rel(o["Key"]), int(o["Size"])) for o in r.get("Contents", [])]
            if not r.get("IsTruncated"):
                return sorted(out)
            token = r["NextContinuationToken"]

    def get(self, key: str) -> bytes | None:
        try:
            return self.s3.get_object(Bucket=self.bucket, Key=self._k(key))["Body"].read()
        except self._errors as e:
            if self._missing(e):
                return None
            raise StoreError(f"read failed: {_short(e)}") from e

    def put(self, key: str, data: bytes) -> None:
        for wait in (*BUSY_WAITS, None):        # a bulk job can outrun the bucket's limit on writes
            try:
                self.s3.put_object(Bucket=self.bucket, Key=self._k(key), Body=data)
                return
            except self._errors as e:
                if wait is None or _short(e) != "SlowDown":
                    raise StoreError(f"write failed: {_short(e)}") from e
                time.sleep(wait)

    def delete(self, key: str) -> None:
        try:
            self.s3.delete_object(Bucket=self.bucket, Key=self._k(key))
        except self._errors as e:
            raise StoreError(f"delete failed: {_short(e)}") from e

    def size(self, key: str) -> int | None:
        try:
            return int(self.s3.head_object(Bucket=self.bucket, Key=self._k(key))["ContentLength"])
        except self._errors as e:
            if self._missing(e):
                return None
            raise StoreError(f"read failed: {_short(e)}") from e


_lock = threading.Lock()
_cached: dict[tuple, object] = {}


def _client():
    """One boto3 client per settings, built once: creating clients is slow and not thread safe."""
    import boto3
    from botocore.config import Config
    endpoint = os.environ.get("S3_ENDPOINT") or None
    region = os.environ.get("S3_REGION") or ""
    if not region:
        if endpoint and "r2.cloudflarestorage.com" in endpoint:
            region = "auto"
        else:
            raise StoreError("set S3_REGION (us-east-1 for Hugging Face)")
    sig = (endpoint, region, os.environ.get("S3_ACCESS_KEY_ID"), os.environ.get("S3_SECRET_ACCESS_KEY"))
    with _lock:
        if sig not in _cached:
            # Only send checksums when an operation requires them: some S3 compatible services (Hugging
            # Face, MinIO) reject the newer default checksum headers.
            cfg = Config(signature_version="s3v4", s3={"addressing_style": "path"},
                         request_checksum_calculation="when_required", response_checksum_validation="when_required",
                         retries={"max_attempts": 4, "mode": "standard"}, connect_timeout=10, read_timeout=120,
                         max_pool_connections=20)
            _cached[sig] = boto3.session.Session().client(
                "s3", endpoint_url=endpoint, region_name=region, aws_access_key_id=sig[2],
                aws_secret_access_key=sig[3], config=cfg)
        return _cached[sig]


BUSY_WAITS = (5, 10, 20, 40, 80, 160)     # seconds, when the bucket answers SlowDown


def _short(e: Exception) -> str:
    """The error code only: never echo request details back to the user."""
    code = getattr(e, "response", {}).get("Error", {}).get("Code") if hasattr(e, "response") else None
    return code or type(e).__name__


def store_for(root: str) -> Store:
    if root.startswith("s3://"):
        rest = root[5:]
        bucket, _, prefix = rest.partition("/")
        if not bucket:
            raise StoreError("LAKE_ROOT s3:// needs a bucket name")
        return S3Store(bucket, prefix)
    return LocalStore(root)
