"""The daily edge search as a daily Kaggle notebook. See docs/DAILY_SEARCH.md.

Paste this whole file into one cell of a PRIVATE Kaggle notebook with Internet on, attach the secrets named in
SECRETS, and schedule it daily. It reads the stored bars only: no broker login and nothing to approve.
"""
import os
import shutil
import subprocess
import sys

from kaggle_secrets import UserSecretsClient

REPO = "https://github.com/SadamAnjaneyulu/Trading-Labs.git"
PLAN = "searches/daily.json"
MINUTES = 600               # of Kaggle's 12 hours; what is left is for the checks on survivors and the report
SECRETS = ("HF_NAMESPACE", "HF_BUCKET", "HF_S3_ACCESS_KEY_ID", "HF_S3_SECRET_ACCESS_KEY")
CODE = "/tmp/trading-labs"      # outside /kaggle/working, which Kaggle keeps as the run's output

client = UserSecretsClient()
s = {name: client.get_secret(name).strip() for name in SECRETS}

shutil.rmtree(CODE, ignore_errors=True)    # a copy left by an earlier run in this session would be old code
subprocess.run(["git", "clone", "--depth", "1", REPO, CODE], check=True)
engine = f"{CODE}/services/engine"
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-r", f"{engine}/requirements.txt"], check=True)

env = dict(os.environ, PYTHONPATH=engine, PYTHONUNBUFFERED="1",
           LAKE_ROOT=f"s3://{s['HF_BUCKET']}/lake", S3_ENDPOINT=f"https://{s['HF_NAMESPACE']}.s3.hf.co",
           S3_REGION="us-east-1", S3_ACCESS_KEY_ID=s["HF_S3_ACCESS_KEY_ID"],
           S3_SECRET_ACCESS_KEY=s["HF_S3_SECRET_ACCESS_KEY"])

subprocess.run([sys.executable, "-m", "engine.search", "run", "--plan", PLAN,
                "--workers", str(os.cpu_count() or 1), "--max-minutes", str(MINUTES)], cwd=engine, env=env, check=True)
