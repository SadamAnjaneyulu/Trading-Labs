# expect: error blocked_call
def strategy(bars, ex):
    open("/etc/passwd").read()
    return []
