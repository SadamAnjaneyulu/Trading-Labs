"""Temporary: rebuild one stored run's trades from the 1 minute files, with code that shares nothing with the engine.
Prints counts and hashes only. No prices and no profit figures: these logs are public."""
import hashlib, io, os
from collections import defaultdict
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
import boto3
from botocore.config import Config
import pyarrow.parquet as pq

NY = ZoneInfo("America/New_York")
END = datetime(2025, 6, 25, 22, tzinfo=timezone.utc)  # built-on days only, so no held back day is read
# the Hugging Face S3 gateway refuses HEAD, so read whole objects, as the site does
s3 = boto3.client("s3", region_name="us-east-1", endpoint_url=f"https://{os.environ['NS']}.s3.hf.co",
                  aws_access_key_id=os.environ["KEY"], aws_secret_access_key=os.environ["SECRET"],
                  config=Config(signature_version="s3v4", s3={"addressing_style": "path"},
                                request_checksum_calculation="when_required", response_checksum_validation="when_required"))
days = defaultdict(dict)
for year in range(2021, 2026):
    key = f"lake/bars/market=cme/symbol=NQ/timeframe=1m/year={year}/data.parquet"
    body = io.BytesIO(s3.get_object(Bucket=os.environ["BUCKET"], Key=key)["Body"].read())
    t = pq.read_table(body, columns=["ts", "session_date", "open", "high", "low", "close"], filters=[("ts", "<", END)])
    for ts, d, o, h, l, c in zip(*(t[n].to_pylist() for n in t.column_names)):
        ny = ts.astimezone(NY)
        m = ny.hour * 60 + ny.minute - 570
        if 0 <= m < 390:
            days[d][ts] = (m, o, h, l, c)

lines, short = [], 0
for d in sorted(days):
    bars = {}
    for ts in sorted(days[d]):
        m, o, h, l, c = days[d][ts]
        b = bars.get(m // 5)
        if b is None:
            bars[m // 5] = [ts, o, h, l, c]
        else:
            b[2], b[3], b[4] = max(b[2], h), min(b[3], l), c
    short += len(bars) < 78
    x = [bars[k] for k in sorted(bars)]
    if len(x) <= 3:
        continue
    hi, lo = max(b[2] for b in x[:3]), min(b[3] for b in x[:3])
    side = 0
    for i in range(3, len(x) - 1):
        side = 1 if x[i][4] > hi else -1 if x[i][4] < lo else 0
        if side:
            break
    if not side:
        continue
    j = i + 1
    raw = x[j][1]
    entry = raw + side * 0.5
    stop = lo if side > 0 else hi
    risk = abs(raw - stop)
    target = raw + side * 2 * risk if risk > 0 else None
    out = None
    for k in range(j, len(x)):
        ts, o, h, l, c = x[k]
        if side * (o - stop) <= 0:
            out = o - side * 0.5
        elif target is not None and k > j and side * (o - target) > 0:
            out = o
        elif side * ((l if side > 0 else h) - stop) <= 0:
            out = stop - side * 0.5      # stop first when one bar holds both
        elif target is not None and side * ((h if side > 0 else l) - target) > 0:
            out = target                 # a limit order needs price to trade past it
        if out is not None:
            break
    if out is None:
        ts, out = x[-1][0], x[-1][4] - side * 0.5
    pnl = (out - entry) * side * 20 - 5.14
    lines.append((ts.astimezone(timezone.utc).isoformat(), f"{pnl:.2f}"))

md5 = lambda rows: hashlib.md5(";".join(f"{a}|{b}" for a, b in rows).encode()).hexdigest()
print("sessions", len(days), "trades", len(lines), "short_sessions", short)
print("all", md5(lines))
months = defaultdict(list)
for r in lines:
    months[r[0][:7]].append(r)
for k in sorted(months):
    print(k, len(months[k]), md5(months[k])[:8])
