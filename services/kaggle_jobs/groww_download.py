"""The Groww download as a daily Kaggle notebook. See docs/GROWW_HISTORY.md.

Paste this whole file into one cell of a PRIVATE Kaggle notebook with Internet on, attach the secrets named in
SECRETS, and schedule it daily. Approve the Groww key after 06:00 IST, before the run starts.
"""
import os
import subprocess
import sys
from datetime import datetime, timezone

from kaggle_secrets import UserSecretsClient

REPO = "https://github.com/SadamAnjaneyulu/Trading-Labs.git"
DATASETS = "vix,options"
SECRETS = ("HF_NAMESPACE", "HF_BUCKET", "HF_S3_ACCESS_KEY_ID", "HF_S3_SECRET_ACCESS_KEY",
           "GROWW_API_KEY", "GROWW_API_SECRET")
CODE = "/tmp/trading-labs"      # outside /kaggle/working, which Kaggle keeps as the run's output

client = UserSecretsClient()
s = {name: client.get_secret(name).strip() for name in SECRETS}

if not os.path.isdir(CODE):
    subprocess.run(["git", "clone", "--depth", "1", REPO, CODE], check=True)
engine = f"{CODE}/services/engine"
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-r", f"{engine}/requirements.txt"], check=True)

env = dict(os.environ, PYTHONPATH=engine, PYTHONUNBUFFERED="1",
           LAKE_ROOT=f"s3://{s['HF_BUCKET']}/lake", S3_ENDPOINT=f"https://{s['HF_NAMESPACE']}.s3.hf.co",
           S3_REGION="us-east-1", S3_ACCESS_KEY_ID=s["HF_S3_ACCESS_KEY_ID"],
           S3_SECRET_ACCESS_KEY=s["HF_S3_SECRET_ACCESS_KEY"],
           GROWW_API_KEY=s["GROWW_API_KEY"], GROWW_API_SECRET=s["GROWW_API_SECRET"])

sys.path.insert(0, engine)
from engine.groww_window import minutes_left  # noqa: E402

minutes = minutes_left(datetime.now(timezone.utc))
if not minutes:
    print("Groww's login is about to end; nothing started")
else:
    run = [sys.executable, "-m", "engine.groww_history"]
    subprocess.run([*run, "check-storage"], cwd=engine, env=env, check=True)
    subprocess.run([*run, "download", "--datasets", DATASETS, "--max-minutes", str(minutes)],
                   cwd=engine, env=env, check=True)
