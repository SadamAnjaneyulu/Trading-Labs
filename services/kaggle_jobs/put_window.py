"""The Nifty put selling test as one Kaggle run. The rules are in services/engine/engine/put_window_study.py.

Paste this whole file into one cell of a PRIVATE Kaggle notebook with Internet on, attach the secrets named in
SECRETS (the same four the daily search uses) and run it once. It reads the stored bars only, prints the skipped
days and the results, and saves them with every trade in the notebook's output. It reads to 31 December 2024,
including the held back days from 18 November 2024, as chosen on 28 December 2026.
"""
import os
import shutil
import subprocess
import sys

from kaggle_secrets import UserSecretsClient

REPO = "https://github.com/SadamAnjaneyulu/Trading-Labs.git"
BRANCH = "claude/project-thread-sppqld"     # "main" once merged
SECRETS = ("HF_NAMESPACE", "HF_BUCKET", "HF_S3_ACCESS_KEY_ID", "HF_S3_SECRET_ACCESS_KEY")
CODE = "/tmp/trading-labs-put"
# runpy.run_path(..., init_globals={"FLAGS": [...]}) picks the other rule: add "--close-straddle".
FLAGS = globals().get("FLAGS", ["--held-back"])

client = UserSecretsClient()
s = {name: client.get_secret(name).strip() for name in SECRETS}

shutil.rmtree(CODE, ignore_errors=True)    # a copy left by an earlier run in this session would be old code
subprocess.run(["git", "clone", "--depth", "1", "--branch", BRANCH, REPO, CODE], check=True)
engine = f"{CODE}/services/engine"
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-r", f"{engine}/requirements.txt"], check=True)

env = dict(os.environ, PYTHONPATH=engine, PYTHONUNBUFFERED="1",
           LAKE_ROOT=f"s3://{s['HF_BUCKET']}/lake", S3_ENDPOINT=f"https://{s['HF_NAMESPACE']}.s3.hf.co",
           S3_REGION="us-east-1", S3_ACCESS_KEY_ID=s["HF_S3_ACCESS_KEY_ID"],
           S3_SECRET_ACCESS_KEY=s["HF_S3_SECRET_ACCESS_KEY"])

subprocess.run([sys.executable, "-m", "engine.put_window_study", "/kaggle/working", *FLAGS], cwd=engine, env=env, check=True)
