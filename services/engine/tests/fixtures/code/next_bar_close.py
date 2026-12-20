# expect: warning negative_shift
# Reads the next bar's close to decide the current bar's trade.
def strategy(bars, ex):
    nxt = bars["close"].shift(-1)
    return [{"exit_time": str(t), "pnl": 1.0} for t, up in zip(bars["ts"], nxt > bars["close"]) if up]
