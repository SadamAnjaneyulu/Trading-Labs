import numpy as np
import pytest
pytest.importorskip("sklearn")
from engine.us_selective import armed, block_break, first_k, trailing, pos, CPI_DATES


def test_preopen_trailing_values_never_include_today():
    x=np.arange(100.)[:,None]
    assert trailing(x,20,True)[20,0]==9.5
    assert trailing(x,5)[6,0]==3
    assert np.isnan(trailing(x,60)[59,0])


def test_armed_break_skips_opposite_and_ties():
    signals=np.array([[1,0,-1],[-1,0,0],[1,1,-1]])
    gate=pos(np.array([.2,.5,.9]))
    sides,when=armed(signals*(signals==gate[:,None]))
    assert sides.tolist()==[-1,0,1] and when.tolist()==[2,0,0]


def test_first_two_and_no_daily_hindsight():
    assert first_k(np.array([0,0,0,1,3,3,3,3]),2).tolist()==[True,True,False,True,True,True,False,False]
    assert not first_k(np.array([],int),2).size


def test_break_is_known_before_entry():
    x=np.full((1,390),100.)
    x[0,15]=102
    x[0,43]=98
    x[0,59]=103
    side,entry,end=block_break([x]*4,np.full((1,25),101.),np.full((1,25),99.),1)
    assert side[0,:3].tolist()==[1,-1,0]
    assert entry[0,:2].tolist()==[16,44]
    assert end[:2].tolist()==[29,44]


def test_cpi_lapse():
    assert len(CPI_DATES)==59 and '2025-10-24' in CPI_DATES
    assert not any(d.startswith('2025-11') for d in CPI_DATES)
