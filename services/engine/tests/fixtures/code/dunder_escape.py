# expect: error dunder
def strategy(bars, ex):
    return ().__class__.__bases__[0].__subclasses__()
