/**
 * Worked strategy code for run_python_strategy: each one follows the code contract (decide from
 * earlier bars, fill at the next open, slippage, costs and the percentage fee from ex) and passes the code check with no
 * warnings. An engine test reads this file and checks every example, so keep each code block in
 * String.raw with no backticks and no dollar braces.
 *
 * These are templates to copy and change, not candidates: none has been tested for an edge.
 */
export type CodeExample = { name: string; title: string; about: string; code: string };

export const EXAMPLES: CodeExample[] = [
  {
    name: "opening_range_breakout",
    title: "Opening range breakout, long only",
    about: "High and low of the first range_bars bars of each session. A close above the high goes long at the next open, with the stop at the range low and the exit at the session's last close. One trade a session. No target, so the intrabar rule never applies.",
    code: String.raw`import pandas as pd

PARAMS = {"range_bars": 15}


def strategy(bars, ex):
    n = int(ex["params"]["range_bars"])
    mult = ex["point_value"] * ex["contracts"]
    cost = ex["cost_per_contract"] * ex["contracts"]
    fee = ex.get("fee_pct", 0) / 100 * mult
    slip = ex["slippage_points"]
    trades = []
    for _, s in bars.groupby("session_date", sort=True):
        if len(s) < n + 2:
            continue
        o, h, l, c = (s[k].to_numpy() for k in ("open", "high", "low", "close"))
        ts = list(s["ts"])
        hi, lo = h[:n].max(), l[:n].min()
        for i in range(n, len(s) - 1):
            if c[i] <= hi:
                continue
            entry = o[i + 1] + slip
            exit_px, exit_ts = c[-1] - slip, ts[-1]
            for j in range(i + 1, len(s)):
                if l[j] <= lo:
                    exit_px, exit_ts = min(o[j], lo) - slip, ts[j]
                    break
            trades.append({"entry_time": ts[i + 1].isoformat(), "exit_time": exit_ts.isoformat(), "pnl": (exit_px - entry) * mult - cost - fee * (entry + exit_px)})
            break
    return trades
`,
  },
  {
    name: "intraday_zscore_reversion",
    title: "Intraday z score mean reversion",
    about: "Z score of the close against its rolling mean and standard deviation over lookback bars, inside each session. Below minus entry_z goes long at the next open; the trade closes at the next open after the z score is back to zero, or at the session's last close.",
    code: String.raw`import numpy as np
import pandas as pd

PARAMS = {"lookback": 30, "entry_z": 2.0}


def strategy(bars, ex):
    p = ex["params"]
    n, z_in = int(p["lookback"]), float(p["entry_z"])
    mult = ex["point_value"] * ex["contracts"]
    cost = ex["cost_per_contract"] * ex["contracts"]
    fee = ex.get("fee_pct", 0) / 100 * mult
    slip = ex["slippage_points"]
    trades = []
    for _, s in bars.groupby("session_date", sort=True):
        close = s["close"]
        mean = close.rolling(n).mean()
        sd = close.rolling(n).std()
        z = ((close - mean) / sd).to_numpy()
        o, c = s["open"].to_numpy(), close.to_numpy()
        ts = list(s["ts"])
        i = n
        while i < len(s) - 1:
            if np.isfinite(z[i]) and z[i] < -z_in:
                entry = o[i + 1] + slip
                exit_px, exit_ts, nxt = c[-1] - slip, ts[-1], len(s)
                for j in range(i + 1, len(s) - 1):
                    if np.isfinite(z[j]) and z[j] >= 0:
                        exit_px, exit_ts, nxt = o[j + 1] - slip, ts[j + 1], j + 1
                        break
                trades.append({"entry_time": ts[i + 1].isoformat(), "exit_time": exit_ts.isoformat(), "pnl": (exit_px - entry) * mult - cost - fee * (entry + exit_px)})
                i = nxt
            else:
                i += 1
    return trades
`,
  },
  {
    name: "gap_fade",
    title: "Opening gap fade to the prior close",
    about: "Gap from the prior session's last close to this session's first open, in percent. A gap above gap_pct is faded at the second bar's open, with the prior close as the target (filled at a later bar's open when that bar opens through it) and the session's last close as the exit otherwise. No stop, so the intrabar rule never applies.",
    code: String.raw`import pandas as pd

PARAMS = {"gap_pct": 0.3}


def strategy(bars, ex):
    g = float(ex["params"]["gap_pct"]) / 100.0
    mult = ex["point_value"] * ex["contracts"]
    cost = ex["cost_per_contract"] * ex["contracts"]
    fee = ex.get("fee_pct", 0) / 100 * mult
    slip = ex["slippage_points"]
    trades = []
    prev_close = None
    for _, s in bars.groupby("session_date", sort=True):
        o, h, l, c = (s[k].to_numpy() for k in ("open", "high", "low", "close"))
        ts = list(s["ts"])
        if prev_close is not None and len(s) >= 3:
            gap = o[0] / prev_close - 1.0
            if abs(gap) > g:
                side = -1 if gap > 0 else 1
                entry = o[1] + side * slip
                target = prev_close
                if (o[1] - target) * side >= 0:
                    prev_close = c[-1]
                    continue
                exit_px, exit_ts = c[-1] - side * slip, ts[-1]
                for j in range(1, len(s)):
                    if j > 1 and (o[j] - target) * side > 0:
                        exit_px, exit_ts = o[j], ts[j]
                        break
                    hit = l[j] < target if side < 0 else h[j] > target   # a touch may not fill a limit order
                    if hit:
                        exit_px, exit_ts = target, ts[j]
                        break
                trades.append({"entry_time": ts[1].isoformat(), "exit_time": exit_ts.isoformat(), "pnl": (exit_px - entry) * side * mult - cost - fee * (entry + exit_px)})
        prev_close = c[-1]
    return trades
`,
  },
  {
    name: "overnight_thirds",
    title: "NQ overnight thirds and opening range",
    about: "Research hypothesis for continuous 15-minute bars stamped at the open. Chicago midnight to 08:30 defines the bias. The first 15 minutes set the breakout range. Use 15 complete earlier cash sessions for ATR. Last entry noon and exit by 14:30 Chicago time. Verify the session and cost assumptions on your series.",
    code: String.raw`import pandas as pd

PARAMS = {"stop_atr": 0.30, "target_r": 3.0}


def strategy(bars, ex):
    fraction = float(ex["params"]["stop_atr"])
    reward = float(ex["params"]["target_r"])
    if fraction <= 0 or reward <= 0:
        raise ValueError("Use positive stop and target multiples")
    mult = ex["point_value"] * ex["contracts"]
    cost = ex["cost_per_contract"] * ex["contracts"]
    fee = ex.get("fee_pct", 0) / 100 * mult
    slip = ex["slippage_points"]
    local = pd.to_datetime(bars["ts"], utc=True).dt.tz_convert("America/Chicago")
    minutes = local.dt.hour * 60 + local.dt.minute
    ranges, trades = [], []
    prior = None
    for day, s in bars.assign(minute=minutes).groupby(local.dt.date, sort=True):
        if day.weekday() >= 5:
            continue
        cash = s[(s.minute >= 510) & (s.minute < 900)]
        if list(cash.minute) != list(range(510, 900, 15)):
            if len(cash):
                raise ValueError("Expected complete 15-minute Chicago cash sessions. Review missing bars or early closes.")
            continue
        o, h, l, c = (cash[k].to_numpy() for k in ("open", "high", "low", "close"))
        ts = list(cash["ts"])
        overnight = s[s.minute < 510]
        if len(ranges) >= 15 and list(overnight.minute) == list(range(0, 510, 15)):
            low, high = overnight.low.min(), overnight.high.max()
            bias = (o[0] - low) / (high - low) if high > low else 0.5
            side = 1 if bias >= 0.67 else -1 if bias <= 0.33 else 0
            distance = fraction * sum(ranges[-15:]) / 15
            for i in range(1, 14):
                if not ((side == 1 and c[i] > h[0]) or (side == -1 and c[i] < l[0])) or distance <= 0:
                    continue
                entry = o[i + 1] + side * slip
                stop = c[i] - side * distance
                target = c[i] + side * distance * reward
                exit_px, exit_time = o[24] - side * slip, ts[24]
                for j in range(i + 1, 24):
                    stop_hit = l[j] <= stop if side > 0 else h[j] >= stop
                    target_hit = h[j] > target if side > 0 else l[j] < target   # a touch may not fill
                    if not (stop_hit or target_hit):
                        continue
                    exit_time = ts[j]
                    if (o[j] - stop) * side <= 0:
                        exit_px = o[j] - side * slip
                    elif (o[j] - target) * side > 0:
                        exit_px = o[j]
                    elif stop_hit and target_hit and ex["intrabar"] == "skip":
                        exit_px = None
                    elif stop_hit and (not target_hit or ex["intrabar"] == "stop_first"):
                        exit_px = stop - side * slip
                    else:
                        exit_px = target
                    break
                if exit_px is not None:
                    trades.append({"entry_time": ts[i + 1].isoformat(), "exit_time": exit_time.isoformat(), "pnl": (exit_px - entry) * side * mult - cost - fee * (entry + exit_px)})
                break
        # Today's cash range is available only to subsequent sessions.
        if prior is not None:
            ranges.append(max(h.max(), prior) - min(l.min(), prior))
        prior = c[-1]
    return trades
`,
  },
  {
    name: "session_drift",
    title: "Fixed hold from a bar of the session",
    about: "Long at the open of bar entry_bar of each session (counted from 0, so it is free of time zones and daylight saving) and out at the open hold_bars later, or at the session's last close. A plain test of whether one part of the session drifts.",
    code: String.raw`import pandas as pd

PARAMS = {"entry_bar": 0, "hold_bars": 30}


def strategy(bars, ex):
    p = ex["params"]
    e, hold = int(p["entry_bar"]), int(p["hold_bars"])
    mult = ex["point_value"] * ex["contracts"]
    cost = ex["cost_per_contract"] * ex["contracts"]
    fee = ex.get("fee_pct", 0) / 100 * mult
    slip = ex["slippage_points"]
    trades = []
    for _, s in bars.groupby("session_date", sort=True):
        if len(s) <= e + 1:
            continue
        o, c = s["open"].to_numpy(), s["close"].to_numpy()
        ts = list(s["ts"])
        entry = o[e] + slip
        k = e + hold
        if k < len(s):
            exit_px, exit_ts = o[k] - slip, ts[k]
        else:
            exit_px, exit_ts = c[-1] - slip, ts[-1]
        trades.append({"entry_time": ts[e].isoformat(), "exit_time": exit_ts.isoformat(), "pnl": (exit_px - entry) * mult - cost - fee * (entry + exit_px)})
    return trades
`,
  },
];

export const exampleByName = (name: string) => EXAMPLES.find((x) => x.name === name);
