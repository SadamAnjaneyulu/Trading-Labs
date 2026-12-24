"""The settings file. Money and size have no defaults: a missing one stops the program."""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from engine.backtest import expand_grid

from .runner import Limits
from .session import Session, clock

PRACTICE_ACCOUNT = "Sim101"         # NinjaTrader's own simulator: the only account that runs without arming


class ConfigError(ValueError):
    pass


@dataclass(frozen=True)
class Config:
    platform: str
    account: str
    armed: bool
    instrument: str
    tick_size: float
    template: str
    params: dict
    bar_minutes: int
    session: Session
    limits: Limits
    history_days: int
    host: str
    port: int
    token_file: Path
    username: str                   # TopstepX login name; the API key comes from TOPSTEPX_API_KEY, never a file


def load(path: str | Path) -> Config:
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        st, se, li = raw["strategy"], raw["session"], raw["limits"]
        combos = expand_grid(st["template"], {k: [v] for k, v in st["params"].items()})
        limits = Limits(contracts=int(li["contracts"]), max_contracts=int(li["max_contracts"]),
                        daily_loss=float(li["daily_loss"]),
                        flat_by=clock(li["flat_by"]) if li.get("flat_by") else None)
        cfg = Config(
            platform=raw["platform"], account=raw["account"], armed=raw.get("armed", False) is True,
            instrument=raw["instrument"], tick_size=float(raw["tick_size"]), template=st["template"],
            params=combos[0], bar_minutes=int(st["bar_minutes"]),
            session=Session(se["tz"], clock(se["open"]), clock(se["close"])), limits=limits,
            history_days=int(raw.get("history_days", 15)), host=raw.get("host", "127.0.0.1"),
            port=int(raw.get("port", 36987)),
            token_file=Path(raw.get("token_file") or Path.home() / "Documents" / "NinjaTrader 8" / "TradingLabs.token"),
            username=raw.get("username", ""))
    except KeyError as e:
        raise ConfigError(f"{path}: the setting {e} is missing") from None
    except (ValueError, TypeError) as e:
        raise ConfigError(f"{path}: {e}") from None
    if len(combos) != 1:
        raise ConfigError("every strategy setting must be a single value")
    if not cfg.params["intraday"]:
        raise ConfigError("live running needs intraday = true")
    if cfg.bar_minutes < 1 or cfg.tick_size <= 0:
        raise ConfigError("bar_minutes and tick_size must be positive")
    if cfg.platform not in ("ninjatrader", "topstepx"):
        raise ConfigError(f"platform {cfg.platform!r} is not supported")
    if cfg.platform == "topstepx":
        if not cfg.username:
            raise ConfigError("the setting 'username' is missing (your TopstepX login name)")
        if "api_key" in raw:
            raise ConfigError("do not put the API key in the settings file; set TOPSTEPX_API_KEY instead")
        if not cfg.armed:
            raise ConfigError('every TopstepX account needs "armed": true, the practice account too')
    elif cfg.account != PRACTICE_ACCOUNT and not cfg.armed:
        raise ConfigError(f"account {cfg.account!r} is not the practice account {PRACTICE_ACCOUNT}. "
                          'It can place real orders, so set "armed": true to allow it.')
    return cfg
