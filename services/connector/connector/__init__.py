"""Trading Labs connector: runs a tested strategy on a futures platform from the user's own computer.

It imports the engine from the repository, so live running uses the same rule code as the backtest.
"""
import sys
from pathlib import Path

_engine = Path(__file__).resolve().parents[2] / "engine"
if str(_engine) not in sys.path:
    sys.path.insert(0, str(_engine))
