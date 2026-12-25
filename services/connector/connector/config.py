"""The settings file. Money and size have no defaults: a missing one stops the program."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, replace
from pathlib import Path
from zoneinfo import ZoneInfo

from engine.backtest import expand_grid

from .runner import Limits
from .session import Session, clock

PRACTICE_ACCOUNT = "Sim101"         # NinjaTrader's own simulator: the only account that runs without arming
SIMULATOR = re.compile(r"Account \([A-Z]{3,5}\)")        # Quantower Trading Simulator account names
DEFAULT_PORT = {"quantower": 36988}
MICROS = {"MES": "ES", "MNQ": "NQ", "MYM": "YM", "M2K": "RTY", "MCL": "CL", "MGC": "GC"}   # same prices


class ConfigError(ValueError):
    pass


@dataclass(frozen=True)
class Config:
    platform: str
    account: str
    armed: bool
    instrument: str
    tick_size: float
    template: str                   # empty until the site names a strategy, when run_from_site is on
    params: dict
    bar_minutes: int
    session: Session | None
    limits: Limits
    history_days: int
    host: str
    port: int
    token_file: Path
    username: str                   # TopstepX login name; the API key comes from TOPSTEPX_API_KEY, never a file
    site_url: str = ""              # the Trading Labs site to report to; its key is TRADINGLABS_API_KEY
    site_name: str = ""
    run_from_site: bool = False     # the site's Run button chooses the strategy and starts it
    market: str = ""                # MetaTrader only: the tested market the symbol stands for, e.g. NQ
    lots_per_contract: float = 0.0  # MetaTrader only
    server_time: dict | None = None # MetaTrader only: {"tz": ..., "plus_hours": ...}


def _strategy(template: str, params: dict, bar_minutes, session: dict) -> dict:
    combos = expand_grid(template, {k: [v] for k, v in params.items()})
    if len(combos) != 1:
        raise ConfigError("every strategy setting must be a single value")
    if not combos[0]["intraday"]:
        raise ConfigError("live running needs intraday = true")
    if int(bar_minutes) < 1:
        raise ConfigError("bar_minutes must be positive")
    return {"template": template, "params": combos[0], "bar_minutes": int(bar_minutes),
            "session": Session(session["tz"], clock(session["open"]), clock(session["close"]))}


def _mt5(raw: dict) -> dict:
    """What MetaTrader needs and nothing else can tell: none of it has a default."""
    if raw.get("platform") != "mt5":
        return {}
    lots, st = float(raw["lots_per_contract"]), raw["server_time"]
    if not lots > 0:
        raise ConfigError("lots_per_contract must be positive")
    server = {"tz": str(st["tz"]), "plus_hours": float(st["plus_hours"])}
    try:
        ZoneInfo(server["tz"])
    except Exception:
        raise ConfigError(f"server_time: no time zone called {server['tz']!r}") from None
    return {"market": str(raw["market"]), "lots_per_contract": lots, "server_time": server}


def root(instrument: str) -> str:
    """The market behind a contract name: "MNQ 03-27" and "MNQH7" are both NQ."""
    head = instrument.split()[0]
    m = re.fullmatch(r"([A-Z0-9]+?)[FGHJKMNQUVXZ]\d{1,2}", head)
    head = m.group(1) if m else head
    return MICROS.get(head, head)


def with_strategy(cfg: Config, spec: dict) -> Config:
    """The settings with the strategy the site named. Account, size and limits stay the computer's own."""
    try:
        symbol = spec["symbol"].removesuffix("_RAW")
        if root(cfg.market or cfg.instrument) != MICROS.get(symbol, symbol):
            raise ConfigError(f"the strategy was tested on {symbol}, but these settings trade {cfg.instrument}")
        return replace(cfg, **_strategy(spec["template"], spec["params"], spec["bar_minutes"], spec["session"]))
    except ConfigError:
        raise
    except (KeyError, ValueError, TypeError, AttributeError) as e:
        raise ConfigError(f"the strategy from the site cannot be read ({e!r})") from None


def load(path: str | Path) -> Config:
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        site = raw.get("site") or {}
        from_site = site.get("run_from_site", False) is True
        url = str(site["url"]).rstrip("/") if site else ""
        if from_site:                       # the site names the strategy; anything here is not used
            strategy = {"template": "", "params": {}, "bar_minutes": 0, "session": None}
        else:
            st = raw["strategy"]
            strategy = _strategy(st["template"], st["params"], st["bar_minutes"], raw["session"])
        li = raw["limits"]
        limits = Limits(contracts=int(li["contracts"]), max_contracts=int(li["max_contracts"]),
                        daily_loss=float(li["daily_loss"]),
                        flat_by=clock(li["flat_by"]) if li.get("flat_by") else None)
        cfg = Config(
            platform=raw["platform"], account=raw["account"], armed=raw.get("armed", False) is True,
            instrument=raw["instrument"], tick_size=float(raw["tick_size"]), **strategy, limits=limits,
            history_days=int(raw.get("history_days", 15)), host=raw.get("host", "127.0.0.1"),
            port=int(raw.get("port", DEFAULT_PORT.get(raw["platform"], 36987))),
            token_file=Path(raw.get("token_file") or Path.home() / "Documents" / (
                "TradingLabs-Quantower.token" if raw["platform"] == "quantower" else "NinjaTrader 8/TradingLabs.token")),
            username=raw.get("username", ""), site_url=url, site_name=str(site.get("name", "")),
            run_from_site=from_site, **_mt5(raw))
    except KeyError as e:
        raise ConfigError(f"{path}: the setting {e} is missing") from None
    except (ValueError, TypeError, AttributeError) as e:
        raise ConfigError(f"{path}: {e}") from None
    if cfg.tick_size <= 0:
        raise ConfigError("tick_size must be positive")
    if cfg.site_url and not re.match(r"https://|http://(localhost|127\.0\.0\.1)(:|/|$)", cfg.site_url):
        raise ConfigError("the site url must start with https://, so that the key is not sent in the open")
    if cfg.platform not in ("ninjatrader", "topstepx", "quantower", "mt5"):
        raise ConfigError(f"platform {cfg.platform!r} is not supported")
    if cfg.platform == "topstepx":
        if not cfg.username:
            raise ConfigError("the setting 'username' is missing (your TopstepX login name)")
        if "api_key" in raw:
            raise ConfigError("do not put the API key in the settings file; set TOPSTEPX_API_KEY instead")
        if not cfg.armed:
            raise ConfigError('every TopstepX account needs "armed": true, the practice account too')
    elif cfg.platform == "mt5":
        if not re.fullmatch(r"\d+", cfg.account):
            raise ConfigError("account must be the MetaTrader login number")
        if not cfg.armed:
            raise ConfigError('MetaTrader needs "armed": true. It runs on demo logins only, but some prop firm '
                              "accounts report as demo too.")
    elif cfg.platform == "quantower":
        if not SIMULATOR.fullmatch(cfg.account):
            raise ConfigError(f"Quantower runs on its Trading Simulator only, whose accounts are named like "
                              f"'Account (USD)', not {cfg.account!r}")
    elif cfg.account != PRACTICE_ACCOUNT and not cfg.armed:
        raise ConfigError(f"account {cfg.account!r} is not the practice account {PRACTICE_ACCOUNT}. "
                          'It can place real orders, so set "armed": true to allow it.')
    return cfg
