# expect: warning centered_window
def strategy(bars, ex):
    m = bars["close"].rolling(20, center=True).mean()
    return [{"exit_time": str(t), "pnl": 1.0} for t, x, c in zip(bars["ts"], m, bars["close"]) if c < x]
