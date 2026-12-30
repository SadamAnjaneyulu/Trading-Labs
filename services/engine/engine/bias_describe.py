"""What every combination of the bulk bias test says, winners and losers alike (engine.bias_sweep's rows).

Days     the choosing days only (India to 17 November 2024, ES and NQ to 25 June 2025). Nothing later is read.
Rows     every symbol x strategy x window x view (all days, each weekday), as the sweep has them.
Groups   by market, then by side and legs, strike distance, window length, start time, weekday, and for the US
         the buy or sell side. Each group: rows, the median Sharpe after costs and before, the share of rows above 0
         and above 1, and the mean result a trade, before and after costs, in basis points (0.01%) of the index level or futures price.
Caveat   windows of different lengths overlap in time and the weekday rows reuse the same days, so rows are not
         independent. Read the groups as a map, not as tests. Nothing here is a p-value.
Run: python -m engine.bias_describe OUTPUT_DIR
"""
from __future__ import annotations

import os
import re
import sys

import numpy as np
import pandas as pd

from . import bias_sweep as bias
from . import window_study as ws
from .lake import Lake


def rows(part: dict) -> pd.DataFrame:
    """One line a row: net and gross numbers on all days and on each weekday."""
    sessions = part["sessions"]
    with np.errstate(invalid="ignore"):
        net = part["net"] / part["base"] * 100
        gross = part["gross"] / part["base"] * 100
    head = pd.DataFrame(part["cells"], columns=["symbol", "strategy", "minutes", "window"])
    start = head["window"].map(lambda w: ws.minute_of(w[:5])).to_numpy()
    out = []
    for view, mask in zip(bias.VIEWS, bias.view_masks(sessions)):
        n = np.where(mask[:, None], net, np.nan)
        g = np.where(mask[:, None], gross, np.nan)
        a, b = bias.grid_metrics(n), bias.grid_metrics(g)
        count = a["trades"]
        with np.errstate(invalid="ignore", divide="ignore"):
            out.append(head.assign(day=view, start=start, trades=count, sharpe=a["sharpe"], gross_sharpe=b["sharpe"],
                                   mean_net=np.where(count > 0, a["return"] / count, np.nan),
                                   mean_gross=np.where(count > 0, b["return"] / count, np.nan)))
    return pd.concat(out, ignore_index=True)


def kind(strategy: str) -> pd.Series:
    """Side and legs, and the strike distance, from a strategy name."""
    m = re.match(r"Sell (ATM|OTM(\d)) (call and put|call|put)$", strategy)
    if m:
        return pd.Series({"what": m.group(3), "strike": 0 if m.group(1) == "ATM" else int(m.group(2))})
    return pd.Series({"what": strategy.split()[0].lower(), "strike": np.nan})


def group(df: pd.DataFrame, by: list[str]) -> pd.DataFrame:
    d = df[(df["trades"] > 0) & np.isfinite(df["sharpe"])]
    g = d.groupby(by, sort=True)
    return pd.DataFrame({
        "rows": g.size(), "trades": g["trades"].median(),
        "net_sharpe": g["sharpe"].median(), "gross_sharpe": g["gross_sharpe"].median(),
        "net_above_0": g["sharpe"].apply(lambda s: (s > 0).mean() * 100),
        "net_above_1": g["sharpe"].apply(lambda s: (s > bias.BAR).mean() * 100),
        "gross_above_0": g["gross_sharpe"].apply(lambda s: (s > 0).mean() * 100),
        "gross_bp": g["mean_gross"].mean() * 100, "net_bp": g["mean_net"].mean() * 100,
    }).reset_index()


def hour(start: int) -> str:
    return ws.clock(start // 60 * 60)


def lines(df: pd.DataFrame) -> str:
    df = df.join(df["strategy"].apply(kind))
    df["hour"] = df["start"].map(hour)
    out = []

    def emit(name: str, t: pd.DataFrame) -> None:
        out.append(f"g|{name}|" + "|".join(t.columns))
        for r in t.itertuples(index=False):
            out.append(f"g|{name}|" + "|".join(f"{v:.2f}" if isinstance(v, (float, np.floating)) else str(v) for v in r))

    for symbol, d in df.groupby("symbol", sort=False):
        every = d[d["day"] == "All days"]
        emit(f"{symbol} by strategy", group(every, ["what", "strike"] if d["strike"].notna().any() else ["what"]))
        emit(f"{symbol} by minutes", group(every, ["what", "minutes"]))
        emit(f"{symbol} by start hour", group(every, ["what", "hour"]))
        emit(f"{symbol} by weekday", group(d[d["day"] != "All days"], ["what", "day"]))
        emit(f"{symbol} by minutes and hour", group(every, ["minutes", "hour"]))
    return "\n".join(out)


def main(out_dir: str) -> None:
    lake = Lake.from_env()
    os.makedirs(out_dir, exist_ok=True)
    frames = []
    for symbol in (*bias.INDIA, *bias.US):
        part = bias.india(lake, symbol) if symbol in bias.INDIA else bias.us(lake, symbol)
        frames.append(rows(part))
        print(f"{symbol} done: {len(frames[-1])} rows", flush=True)
    df = pd.concat(frames, ignore_index=True)
    df.to_csv(os.path.join(out_dir, "bias_describe_rows.csv.gz"), index=False, float_format="%.4f")
    print(lines(df))


if __name__ == "__main__":
    main(sys.argv[1])
