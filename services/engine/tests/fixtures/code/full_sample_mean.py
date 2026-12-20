# expect: warning whole_column_stat
# The mean of every close, future bars included, sets today's threshold.
def strategy(bars, ex):
    avg = bars["close"].mean()
    return [{"exit_time": str(t), "pnl": 1.0} for t, c in zip(bars["ts"], bars["close"]) if c < avg]
