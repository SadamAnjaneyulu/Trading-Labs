"""The 15 minute windows as one Kaggle run. The rules are in services/engine/engine/window_sweep.py.

In a PRIVATE Kaggle notebook with Internet on and the four stored data secrets attached, run this file in one cell.
It prints the summary tables only, and saves them with every trade in the notebook's output. It reads to
31 December 2024.
"""
import os
import shutil
import subprocess
import sys

from kaggle_secrets import UserSecretsClient

REPO = "https://github.com/SadamAnjaneyulu/Trading-Labs.git"
BRANCH = "claude/project-thread-sppqld"     # "main" once merged
SECRETS = ("HF_NAMESPACE", "HF_BUCKET", "HF_S3_ACCESS_KEY_ID", "HF_S3_SECRET_ACCESS_KEY")
CODE = "/tmp/trading-labs-sweep"

client = UserSecretsClient()
s = {name: client.get_secret(name).strip() for name in SECRETS}

shutil.rmtree(CODE, ignore_errors=True)
subprocess.run(["git", "clone", "-q", "--depth", "1", "--branch", BRANCH, REPO, CODE], check=True)
engine = f"{CODE}/services/engine"
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-r", f"{engine}/requirements.txt"], check=True)

env = dict(os.environ, PYTHONPATH=engine, PYTHONUNBUFFERED="1",
           LAKE_ROOT=f"s3://{s['HF_BUCKET']}/lake", S3_ENDPOINT=f"https://{s['HF_NAMESPACE']}.s3.hf.co",
           S3_REGION="us-east-1", S3_ACCESS_KEY_ID=s["HF_S3_ACCESS_KEY_ID"],
           S3_SECRET_ACCESS_KEY=s["HF_S3_SECRET_ACCESS_KEY"])

r = subprocess.run([sys.executable, "-m", "engine.window_sweep", "/kaggle/working"], cwd=engine, env=env,
                   capture_output=True, text=True)
print(r.stdout)
print(r.stderr[-3000:] if r.returncode else "")
r.check_returncode()
