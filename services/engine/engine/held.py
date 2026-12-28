"""Which days of a series are held back for the final exam. The web app sends the list from the user's locks."""
from __future__ import annotations

from datetime import date


def first_held(held: list[dict], market: str, symbol: str) -> date | None:
    """The first held back day of a series, or None. "*" stands for every share of the market; `dated` for every
    expiry of a future."""
    market, symbol = market.lower(), symbol.upper()
    found = []
    for h in held:
        if h["market"] != market:
            continue
        if h["symbol"] == "*":
            hit = symbol not in h.get("but_not", []) and "_FUT_" not in symbol
        else:
            hit = symbol.startswith(h["symbol"]) if h.get("dated") else symbol == h["symbol"]
        if hit:
            found.append(date.fromisoformat(h["start"]))
    return min(found) if found else None
