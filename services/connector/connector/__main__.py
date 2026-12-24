"""python -m connector settings.json"""
from __future__ import annotations

import argparse
import logging
import os
import queue
import time
from pathlib import Path

from .app import App
from .config import ConfigError, load
from .ninjatrader import NinjaTrader
from .topstepx import TopstepError, TopstepX

log = logging.getLogger("connector")


def main() -> None:
    ap = argparse.ArgumentParser(prog="connector", description="Run a Trading Labs strategy on NinjaTrader or TopstepX.")
    ap.add_argument("settings", help="settings file, see settings.example.json")
    ap.add_argument("--folder", help="where state, fills and the log are kept (default: next to the settings)")
    args = ap.parse_args()
    try:
        cfg = load(args.settings)
    except (ConfigError, OSError) as e:
        raise SystemExit(f"Settings problem: {e}")
    folder = Path(args.folder or Path(args.settings).resolve().with_suffix("").as_posix() + "-run")
    folder.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s",
                        handlers=[logging.StreamHandler(), logging.FileHandler(folder / "connector.log")])
    if cfg.platform == "topstepx":
        key = os.environ.get("TOPSTEPX_API_KEY", "")
        if not key:
            raise SystemExit("Set the TOPSTEPX_API_KEY environment variable to your TopstepX API key.")
        platform = TopstepX(cfg.username, key, cfg.account, cfg.instrument, cfg.tick_size, cfg.history_days)
    else:
        platform = NinjaTrader(cfg.host, cfg.port, cfg.token_file, cfg.account, cfg.instrument, cfg.history_days)
    try:
        app = App(cfg, platform, folder)
    except RuntimeError as e:
        raise SystemExit(str(e))
    if app.stop_file.exists():
        raise SystemExit(f"{app.stop_file} exists. Delete it to run again.")
    log.info("%s on %s %s, %d contract(s), daily loss limit %.2f. To stop: Ctrl+C, or create %s",
             cfg.template, cfg.account, cfg.instrument, cfg.limits.contracts, cfg.limits.daily_loss, app.stop_file)
    try:
        platform.start()
    except (TopstepError, OSError) as e:
        raise SystemExit(str(e))
    try:
        while True:
            try:
                app.handle(platform.events.get(timeout=1), time.time_ns() // 1000)
            except queue.Empty:
                pass
            app.tick(time.time_ns() // 1000)
    except KeyboardInterrupt:
        app.shutdown()
        end = time.time() + 3
        while time.time() < end:            # record the closing fills
            try:
                app.handle(platform.events.get(timeout=0.2), time.time_ns() // 1000)
            except queue.Empty:
                pass
    finally:
        platform.close()


if __name__ == "__main__":
    main()
