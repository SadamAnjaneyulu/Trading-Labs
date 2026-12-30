"""engine.bse_sensex: does Groww hold every contract BSE says traded? If so, a missing minute had no trade."""
from datetime import date

import pytest

from engine import bse_sensex as bs
from tests.test_groww_history import lake  # noqa: F401  (fixture)
from tests.test_groww_sensex import DAY, _bars, setup

HEAD = "TradDt,FinInstrmTp,TckrSymb,XpryDt,TtlTradgVol,TtlNbOfTxsExctd,NewBrdLotQty\n"


def bhav(*rows):
    return (HEAD + "".join(f"{DAY},{kind},{symbol},{expiry},{vol},{trades},20\n"
                           for kind, symbol, expiry, vol, trades in rows)).encode()


def test_only_sensex_futures_are_read():
    data = bhav(("IDF", "SENSEX", "2026-01-29", 5, 4), ("IDF", "SENSEX50", "2026-01-29", 9, 9),
                ("IDO", "SENSEX", "2026-01-29", 7, 7))
    assert bs.parse(data) == {date(2026, 1, 29): (5.0, 4, 20.0)}


@pytest.mark.parametrize("bse_volume,expected", [(370, "all_volume_held"), (740, "volume_short")])
def test_each_contract_day_is_sorted_by_whether_groww_holds_the_traded_volume(lake, bse_volume, expected):
    setup(lake)
    _bars(lake, "SENSEX_FUT_2026-01-29", DAY, 370)          # one unit a minute, so 370 units
    files = {DAY: bs.parse(bhav(("IDF", "SENSEX", "2026-01-29", bse_volume, 300)))}
    got = bs.compare(lake, files, date(2026, 1, 9), 2026)
    assert got["near"][expected] == {"contract_days": 1, "minutes_missing": 5}
    assert got["near"]["fewer_trades_than_minutes"] == 1


def test_a_contract_bse_traded_and_groww_lacks_is_named_by_day(lake):
    setup(lake)
    files = {DAY: bs.parse(bhav(("IDF", "SENSEX", "2026-01-29", 100, 80)))}
    got = bs.compare(lake, files, date(2026, 1, 9), 2026)
    assert got["near"]["groww_has_nothing"] == {"contract_days": 1, "minutes_missing": 375}
    assert got["traded_but_absent_days"] == [str(DAY)]


def test_volume_in_lots_is_recognised(lake):
    setup(lake)
    _bars(lake, "SENSEX_FUT_2026-01-29", DAY, 360)
    files = {DAY: bs.parse(bhav(("IDF", "SENSEX", "2026-01-29", 18, 300)))}       # 18 lots of 20 = 360 units
    got = bs.compare(lake, files, date(2026, 1, 9), 2026)
    assert got["bse_volume_unit"] == 20.0 and got["near"]["all_volume_held"]["contract_days"] == 1


def test_a_contract_nobody_traded_has_nothing_to_miss(lake):
    setup(lake)
    files = {DAY: bs.parse(bhav(("IDF", "SENSEX", "2026-01-29", 0, 0)))}
    assert bs.compare(lake, files, date(2026, 1, 9), 2026)["near"]["not_traded"]["contract_days"] == 1


def test_a_stored_file_is_not_downloaded_again(lake):
    asked = []
    get = lambda url: asked.append(url) or bhav(("IDF", "SENSEX", "2026-01-29", 1, 1))
    for _ in range(2):
        files = bs.files_for(lake, [DAY], get=get, pause=0, log=lambda *_: None)
    assert len(asked) == 1 and files[DAY]
