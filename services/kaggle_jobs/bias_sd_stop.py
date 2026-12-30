"""The 1 SD strangle from 12:30 with the owner's stop (buy back the side whose line breaks), as one Kaggle run.
The rules are in services/engine/engine/bias_sd_stop.py.

In a PRIVATE Kaggle notebook with Internet on and the four stored data secrets attached, run this file in one cell.
It prints the summaries and the results of each expiry (no price rows), and saves them in the notebook's output.
"""
import os
import shutil
import subprocess
import sys

from kaggle_secrets import UserSecretsClient

REPO = "https://github.com/SadamAnjaneyulu/Trading-Labs.git"
BRANCH = "claude/project-thread-eo2q6v"     # "main" once merged
SECRETS = ("HF_NAMESPACE", "HF_BUCKET", "HF_S3_ACCESS_KEY_ID", "HF_S3_SECRET_ACCESS_KEY")
CODE = "/tmp/trading-labs-bias-sd-stop"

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

# Line by line, so progress shows in the cell and in the saved log while the run goes.
p = subprocess.Popen([sys.executable, "-m", "engine.bias_sd_stop", "/kaggle/working"], cwd=engine, env=env,
                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
for line in p.stdout:
    print(line, end="", flush=True)
if p.wait():
    raise SystemExit(f"The run failed with code {p.returncode}.")
