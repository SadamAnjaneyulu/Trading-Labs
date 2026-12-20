# expect: warning backward_fill
def strategy(bars, ex):
    v = bars["volume"].replace(0, None).bfill()
    return [{"exit_time": str(t), "pnl": 1.0} for t, x in zip(bars["ts"], v) if x > 100]
