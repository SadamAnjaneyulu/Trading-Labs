"""Routes for the live options page. The page holds the quotes; the engine does every calculation."""
from __future__ import annotations

from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import Field

from .api import Strict, app
from .options import HESTON_BOUNDS, OptionsError, analyze_chain, forecast
from .skew import readings

Price = Annotated[float, Field(ge=0, le=1e10)]
Size = Annotated[float, Field(ge=0, le=1e13)]
Stamp = Annotated[str, Field(min_length=10, max_length=40)]


class QuoteIn(Strict):
    strike: float = Field(gt=0, le=1e9)
    right: Literal["C", "P"]
    bid: Price | None = None
    ask: Price | None = None
    bid_size: Size | None = None
    ask_size: Size | None = None
    ltp: Price | None = None
    oi: Size | None = None
    oi_change: float | None = Field(None, ge=-1e13, le=1e13)
    prev: Price | None = None          # the previous close
    volume: Size | None = None
    depth: list[Annotated[list[Size], Field(min_length=4, max_length=4)]] | None = Field(None, max_length=5)


class SliceIn(Strict):
    expiry: Stamp
    quotes: list[QuoteIn] = Field(max_length=500)


class HestonIn(Strict):
    v0: float = Field(ge=HESTON_BOUNDS["v0"][0], le=HESTON_BOUNDS["v0"][1])
    kappa: float = Field(ge=HESTON_BOUNDS["kappa"][0], le=HESTON_BOUNDS["kappa"][1])
    theta: float = Field(ge=HESTON_BOUNDS["theta"][0], le=HESTON_BOUNDS["theta"][1])
    xi: float = Field(ge=HESTON_BOUNDS["xi"][0], le=HESTON_BOUNDS["xi"][1])
    rho: float = Field(ge=HESTON_BOUNDS["rho"][0], le=HESTON_BOUNDS["rho"][1])


class AnalyzeIn(Strict):
    now: Stamp
    rate: float = Field(ge=-0.1, le=1)
    slices: list[SliceIn] = Field(min_length=1, max_length=6)
    heston: bool = True
    start: HestonIn | None = None
    fit: list[Stamp] | None = Field(None, max_length=6)
    prev_at: Stamp | None = None      # when the previous closes were struck


@app.post("/options/analyze")
def options_analyze(body: AnalyzeIn):
    try:
        return analyze_chain([s.model_dump(exclude_none=True) for s in body.slices], body.now, body.rate,
                             heston=body.heston, start=body.start.model_dump() if body.start else None, fit=body.fit,
                             prev_at=body.prev_at)
    except OptionsError as e:
        raise HTTPException(422, str(e))
    except ValueError as e:                                  # an unreadable timestamp
        raise HTTPException(422, f"Invalid option chain: {e}")


Minute = Annotated[int, Field(ge=0, le=1439)]
Level = tuple[Minute, Annotated[float, Field(gt=0, le=1e10)]]                 # start minute, close
Traded = tuple[Minute, Annotated[float, Field(gt=0, le=1e10)], Size | None]   # start minute, close, open interest
Day = Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")]


class ContractDayIn(Strict):
    strike: float = Field(gt=0, le=1e9)
    right: Literal["C", "P"]
    bars: list[Traded] = Field(max_length=500)


class ExpiryDayIn(Strict):
    expiry: Day
    contracts: list[ContractDayIn] = Field(max_length=200)


class DayIn(Strict):
    day: Day
    rate: float = Field(ge=-0.1, le=1)
    spot: list[Level] = Field(max_length=500)
    future: list[Level] = Field(max_length=500)
    expiries: list[ExpiryDayIn] = Field(min_length=1, max_length=2)


@app.post("/options/day")
def options_day(body: DayIn):
    try:
        return readings(body.day, body.rate, body.spot, body.future, [e.model_dump() for e in body.expiries])
    except ValueError as e:                                  # a day that is not in the calendar
        raise HTTPException(422, f"Invalid day: {e}")


class ForecastIn(Strict):
    closes: list[Annotated[float, Field(gt=0, le=1e10)]] = Field(min_length=2, max_length=5000)
    days_per_year: Literal[252, 365]
    now: Stamp
    expiry: Stamp
    forward: float = Field(gt=0, le=1e9)
    rate: float = Field(ge=-0.1, le=1)
    strikes: list[Annotated[float, Field(gt=0, le=1e9)]] = Field(min_length=1, max_length=200)
    heston: HestonIn | None = None
    paths: int = Field(20_000, ge=2000, le=50_000)


@app.post("/options/forecast")
def options_forecast(body: ForecastIn):
    try:
        return forecast(body.closes, body.days_per_year, body.now, body.expiry, body.forward, body.rate,
                        body.strikes, body.heston.model_dump() if body.heston else None, body.paths)
    except OptionsError as e:
        raise HTTPException(422, str(e))
    except ValueError as e:
        raise HTTPException(422, f"Invalid request: {e}")
