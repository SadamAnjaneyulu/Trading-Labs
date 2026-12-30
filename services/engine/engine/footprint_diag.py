"""Checks the prices writer_footprint.py rests on, against the futures in the same files. Prints medians only.

For each monthly cycle (a future with the same expiry exists): the parity forward at entry against that future's
close, and the parity final price on expiry day against that future's settle and close on expiry day. Also the
share of cycles where each measure of the expiry price is above each measure of the entry price.
Run: python -m engine.footprint_diag
"""
from __future__ import annotations

import json
import math

import numpy as np

from . import option_selling as os_
from .lake import Lake


def check(book: os_.Book) -> dict:
    sessions = sorted(book.fut)
    s = np.array(sessions)
    cyc = os_.cycles(book, sessions)["monthly"]
    rows = []
    for entry, expiry in cyc:
        if expiry not in book.fut or entry not in book.fut or expiry not in book.fut[entry] or expiry not in book.fut[expiry]:
            continue
        chain = book.chain(entry, expiry)
        fw = os_.forward(chain) if chain else None
        S = os_.final_price(book.chain(expiry, expiry))
        if fw is None or S is None:
            continue
        fut_in = book.fut[entry][expiry][3]
        fut_out = book.fut[expiry][expiry][3]
        exp_chain = book.chain(expiry, expiry)
        settles = [k + v["C"][1] - v["P"][1] for k, v in exp_chain.items() if "C" in v and "P" in v]
        closes = [k + v["C"][0] - v["P"][0] for k, v in exp_chain.items() if "C" in v and "P" in v
                  and v["C"][0] > 0 and v["P"][0] > 0]
        rows.append({"F_vs_fut": math.log(fw[0] / fut_in), "S_vs_fut": math.log(S / fut_out),
                     "S_close_parity_vs_fut": math.log(np.median(closes) / fut_out) if closes else math.nan,
                     "settle_spread": float(np.max(settles) - np.min(settles)) / S if settles else math.nan,
                     "up_parity": S > fw[0], "up_fut": fut_out > fut_in, "up_mixed": S > fut_in})
    med = lambda k: float(np.nanmedian([r[k] for r in rows])) * 1e4
    return {"cycles": len(rows), "F_over_future_bp": med("F_vs_fut"), "S_over_future_close_bp": med("S_vs_fut"),
            "S_from_closes_over_future_bp": med("S_close_parity_vs_fut"),
            "expiry_parity_spread_bp_median": med("settle_spread"),
            "up_share_parity": float(np.mean([r["up_parity"] for r in rows])),
            "up_share_futures": float(np.mean([r["up_fut"] for r in rows])),
            "up_share_parity_S_vs_future_F": float(np.mean([r["up_mixed"] for r in rows]))}


if __name__ == "__main__":
    lake = Lake.from_env()
    print(json.dumps({sym: check(os_.load(lake, sym)) for sym in os_.SYMBOLS}), flush=True)
