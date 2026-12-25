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
from .mt5 import MT5, MT5Error
from .ninjatrader import NinjaTrader
from .site import Reporter, Supervisor, serve
from .topstepx import TopstepError, TopstepX

log = logging.getLogger("connector")


def main() -> None:
    ap = argparse.ArgumentParser(prog="connector", description="Run a Trading Labs strategy on NinjaTrader, TopstepX, Quantower or MetaTrader 5.")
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
    topstep_key = os.environ.get("TOPSTEPX_API_KEY", "")
    if cfg.platform == "topstepx" and not topstep_key:
        raise SystemExit("Set the TOPSTEPX_API_KEY environment variable to your TopstepX API key.")

    def make_platform(c):
        if c.platform == "topstepx":
            return TopstepX(c.username, topstep_key, c.account, c.instrument, c.tick_size, c.history_days)
        if c.platform == "mt5":
            return MT5(c.account, c.instrument, c.tick_size, c.lots_per_contract, c.server_time, c.history_days,
                       folder / "mt5-orders.json")
        return NinjaTrader(c.host, c.port, c.token_file, c.account, c.instrument, c.history_days,
                           label="Quantower" if c.platform == "quantower" else "NinjaTrader")

    if cfg.site_url:
        key = os.environ.get("TRADINGLABS_API_KEY", "")
        if not key:
            raise SystemExit("Set the TRADINGLABS_API_KEY environment variable to a key made in the site's Settings.")
        if (folder / "STOP").exists():
            raise SystemExit(f"{folder / 'STOP'} exists. Delete it to run again.")
        try:
            sup = Supervisor(cfg, make_platform, folder)
        except (RuntimeError, OSError) as e:
            raise SystemExit(str(e))
        log.info("%s on %s %s, %d contract(s), daily loss limit %.2f. Reporting to %s. %s",
                 "Waiting for Run on the site" if cfg.run_from_site else cfg.template, cfg.account, cfg.instrument,
                 cfg.limits.contracts, cfg.limits.daily_loss, cfg.site_url,
                 f"To stop: Stop on the site, Ctrl+C, or create {folder / 'STOP'}")
        serve(sup, Reporter(cfg.site_url, key, sup.status()))
        return

    platform = make_platform(cfg)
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
    except (TopstepError, MT5Error, OSError) as e:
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
        app.disarm()
    finally:
        platform.close()


if __name__ == "__main__":
    main()
