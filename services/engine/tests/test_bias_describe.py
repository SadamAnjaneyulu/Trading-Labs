"""The descriptive summary, on made up numbers."""
import numpy as np

from engine import bias_describe as desc
from engine import bias_sweep as bias

from test_bias_stress import made


def test_groups_count_rows_and_costs():
    p = made(60)
    p["cells"] = [("SENSEX", "Sell ATM call", n, bias.label(a, n, 555)) for n, a in [(60, 0), (60, 15), (60, 30)]]
    p["gross"] = p["net"] + 1.0                                               # costs are 1 point a trade
    df = desc.rows(p)
    assert len(df) == 3 * len(bias.VIEWS)
    every = df[df["day"] == "All days"]
    assert (every["trades"] == 60).all()
    assert np.allclose(every["mean_gross"] - every["mean_net"], 1.0, atol=1e-4)           # 1 point on a base of 100
    t = desc.group(every.join(every["strategy"].apply(desc.kind)), ["what"])
    assert t["rows"].iloc[0] == 3 and t["what"].iloc[0] == "call"
    assert (t["mean_gross"] > t["mean_net"]).all()
    text = desc.lines(df)
    assert "g|SENSEX by weekday|" in text and "g|SENSEX by start hour|" in text
