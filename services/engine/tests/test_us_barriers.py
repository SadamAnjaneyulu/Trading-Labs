import numpy as np
import pytest
pytest.importorskip("sklearn")
from engine.us_barriers import exits, attempts


def test_target_loss_and_ambiguous():
    o,h,l,c=[np.full((4,60),100.) for _ in range(4)]
    h[0,2]=132
    l[1,1]=89
    h[2,5]=140
    l[2,5]=85
    h[2,4]=110
    h[3,1]=120
    c[3,-1]=102
    p,w,a,m=exits((o,h,l,c),np.array([0]),1,100,1.75,3000,900)
    assert p[:,0].tolist()==[3000,-900,-900,25]
    assert w[:,0].tolist()==[True,False,False,False]
    assert a[:,0].tolist()==[False,False,True,False]
    assert m[:,0].tolist()==[3000,-175,825,1825]


def test_attempt_hits_before_day_two_reversal():
    d=np.array(["2025-01-02","2025-01-03"],dtype="datetime64[D]")
    trades=np.array([[[1500.],[-900.]]]*2)
    z=np.zeros_like(trades,bool)
    r=attempts(d,trades,z,z,np.array([[[1500.],[1750.]]]*2),np.ones((2,1)),1)
    assert r["pass1"]==0 and r["pass2"]==1
