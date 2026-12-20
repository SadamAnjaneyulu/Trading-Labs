# expect: ok
# A trailing mean of earlier closes only: no errors and no warnings.
PARAMS = {"n": 20}


def strategy(bars, ex):
    m = bars["close"].rolling(int(ex["params"]["n"])).mean().shift(1)
    return [{"exit_time": str(t), "pnl": 1.0} for t, c, x in zip(bars["ts"], bars["close"], m) if c < x]
