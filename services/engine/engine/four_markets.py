"""Frozen intraday screens. No orders, lake writes, raw prices or session-level results.
US dates use the desk's previous development / assessment boundary. Indian dates leave
the reserved interval untouched. These periods have been studied for other hypotheses.
Returns in points, excursions in basis points. Use exchange-local session clocks.
"""
from datetime import date
from concurrent.futures import ThreadPoolExecutor
import json
import numpy as np
import pyarrow as pa

from .lake import Lake
from .research import student_t_p

# Entry / exit slippage and fees in points per round trip, following next15_markets.py.
# India's underlying is a spot index, so the cost deduction is only illustrative.
COST = dict(NQ=1.26, ES=1.10, NIFTY=15.4, BANKNIFTY=38.3)
US = (("2021-12-24","2025-07-01"),("2025-07-01","2026-12-24"))
IN = (("2020-01-01","2024-11-15"),("2025-07-10","2026-12-24"))


def load(name, interval):
    us = name in ("NQ","ES")
    width, bell = (390,570) if us else (375,555)
    hours = "09:30-16:00 America/New_York" if us else "09:15-15:30 Asia/Kolkata"
    t = Lake.from_env().read_bars("cme" if us else "nse", name+"_RAW" if us else name,
                                  "1m", *interval, hours=hours)
    if not t.num_rows:
        raise ValueError("Empty series for " + name)
    dates = np.asarray(t["session_date"].to_numpy(), dtype="datetime64[D]")
    days, starts, counts = np.unique(dates,return_index=True,return_counts=True)
    us_time = t["ts"].cast(pa.timestamp("us",tz="UTC")).cast(pa.int64()).to_numpy()
    which = np.where(counts == width)[0]
    idx = starts[which,None] + np.arange(width)
    valid = (np.diff(us_time[idx], axis=1) == 60000000).all(1) & (us_time[idx[:,0]] % 60000000 == 0)
    valid &= (dates[idx] == days[which,None]).all(1)
    o,h,l,c = [np.asarray(t[k].to_numpy(),float)[idx] for k in ("open","high","low","close")]
    valid &= (np.isfinite(o+h+l+c) & (l>0) & (h>=np.maximum(o,c)) & (l<=np.minimum(o,c))).all(1)
    good = days[which[valid]]
    if len(good)<100 or str(good[0])<interval[0] or str(good[-1])>=interval[1]:
        raise ValueError("Insufficient or out-of-window sessions for "+name)
    return good, bell, tuple(x[valid] for x in (o,h,l,c)), len(days)-len(good)


def pack(x, n):
    return x[:,:x.shape[1]//n*n].reshape(len(x),-1,n)


def bars(grid,n):
    o,h,l,c = (pack(x,n) for x in grid)
    return o[:,:,0], h.max(2), l.min(2), c[:,:,-1]


def clock(m):
    return f"{m//60:02}:{m%60:02}"


def test(days, gain, keep):
    """Student t approximation on weekly clusters of centered trade totals."""
    gain,keep = np.broadcast_arrays(gain,keep)
    count = int(keep.sum())
    if not count:
        return dict(n=0,days=0,weeks=0,mean=None,se=None,p=1.)
    mean = gain[keep].mean()
    numbers = days.astype(int)
    week = (numbers+3)//7
    g = np.unique(week,return_inverse=True)[1]
    daily = np.where(keep,gain-mean,0.).reshape(len(days),-1).sum(1)
    active = keep.reshape(len(days),-1).any(1)
    w = len(np.unique(week[active]))
    se = np.linalg.norm(np.bincount(g,weights=daily)) / count * np.sqrt(w/max(1,w-1))
    p = student_t_p(float(mean/se),w-1) if w>=30 and se>0 else 1.
    return dict(n=count,days=int(active.sum()),weeks=w,mean=mean,se=se,p=p)


def excursions(grid):
    o,h,l,c = bars(grid,15)
    return (h/o-1)*1e4,(1-l/o)*1e4


def breaks(grid):
    """First minute close beyond preceding block. Must leave at least one minute to trade."""
    o,h,l,c = bars(grid,15)
    probe = pack(grid[3],15)[:,1:,:-1]
    signs = (probe>h[:,:-1,None]).astype(int) - (probe<l[:,:-1,None]).astype(int)
    i = np.argmax(abs(signs),axis=2)[:,:,None]
    side = np.take_along_axis(signs,i,axis=2)[:,:,0]
    entry = np.take_along_axis(pack(grid[0],15)[:,1:],i+1,axis=2)[:,:,0]
    return side, c[:,1:]-entry


def extras(grid):
    o,h,l,c = bars(grid,15)
    size = h-l
    s = np.sign(c-o)
    prev = s[:,:-1]
    body = abs(c-o)
    # Each signal is known by block close. Enter next block open, exit its close.
    rules = {
        "follow": prev,
        "strong_body": np.where(body[:,:-1]>=.75*size[:,:-1],prev,0),
        "wick_reversal": ((np.minimum(o,c)-l > .6*size).astype(int) -
                          (h-np.maximum(o,c) > .6*size).astype(int))[:,:-1],
        "two_same": np.where(s[:,1:-1]==s[:,:-2],s[:,1:-1],0),
        "inside": np.where((h[:,1:-1]<h[:,:-2]) & (l[:,1:-1]>l[:,:-2]),s[:,1:-1],0),
        "outside": np.where((h[:,1:-1]>h[:,:-2]) & (l[:,1:-1]<l[:,:-2]),s[:,1:-1],0),
        "failed_break": np.where((h[:,1:-1]>h[:,:-2]) & (l[:,1:-1]>=l[:,:-2]) & (c[:,1:-1]<h[:,:-2]),-1,
                        np.where((l[:,1:-1]<l[:,:-2]) & (h[:,1:-1]<=h[:,:-2]) & (c[:,1:-1]>l[:,:-2]),1,0)),
        "close_break": (c[:,1:-1]>h[:,:-2]).astype(int)-(c[:,1:-1]<l[:,:-2]).astype(int),
        "narrow4": np.where(size[:,3:-1]<np.minimum.reduce([size[:,k:k+size.shape[1]-4] for k in range(3)]),s[:,3:-1],0),
        "wide4": np.where(size[:,3:-1]>np.maximum.reduce([size[:,k:k+size.shape[1]-4] for k in range(3)]),s[:,3:-1],0),
    }
    return {key:(signal,(c-o)[:,-signal.shape[1]:]) for key,signal in rules.items()}


def assess(name, data, train):
    days, bell, grid, dropped = data
    stats = dict(first=str(days[0]),last=str(days[-1]),days=len(days),excluded=int(dropped))
    out = dict(stats=stats, slots={}, candles={}, breaks={}, rules={}, bounds={})
    cost = COST[name]
    for n in (1,5,15,60):
        o,_,_,c = bars(grid,n)
        moves = c-o
        rates = np.sign(moves)
        for j in range(moves.shape[1]):
            k = f"{n}/{clock(bell+j*n)}"
            x = moves[:,j]
            out["slots"][k] = dict(up=int((x>0).sum()),down=int((x<0).sum()),mean=x.mean(),
                direction=test(days,rates[:,j]-rates.mean(1),np.ones(len(days),bool)),
                excess=test(days,x-moves.mean(1),np.ones(len(days),bool)))
    a,_,_,b = bars(grid,5)
    first,third = np.sign(b[:,0]-a[:,0]),b[:,2]-a[:,2]
    for q,label in ((1,"green"),(-1,"red"),(0,"all")):
        keep = first==q if q else np.ones(len(days),bool)
        out["candles"][label]=dict(up=int((keep & (third>0)).sum()),down=int((keep & (third<0)).sum()),
            **test(days,third,keep))
    # Conditional green-rate difference, first green vs first red. Ties in the third count as non-green.
    a1,a2=first>0,first<0
    y=(third>0).astype(float)
    if a1.sum() and a2.sum():
        m1,m2=y[a1].mean(),y[a2].mean()
        influence=a1*(y-m1)/a1.mean()-a2*(y-m2)/a2.mean()
        out["candles"]["difference"]=test(days,influence+m1-m2,np.ones(len(days),bool))
    def score(side,move):
        mask=side!=0
        ans=test(days,side*move,mask)
        return dict(**ans,win=int(((side*move)>0).sum()),loss=int(((side*move)<0).sum()),
                    net=test(days,side*move-cost,mask),fade=test(days,-side*move-cost,mask))
    side,move=breaks(grid)
    weekdays=(days.astype(int)+3)%7
    for i,label in enumerate(("Mon","Tue","Wed","Thu","Fri","All")):
        out["breaks"][label]=score(side if i==5 else side*(weekdays==i)[:,None],move)
    for key,(side,move) in extras(grid).items():
        out["rules"][key]=score(side,move)
    up,dn=excursions(grid)
    # Frozen same-time percentiles, separately calibrated each way. Also score a simultaneous band.
    tu,td=excursions(train)
    qu,qd,qboth=[np.quantile(vals,.90,axis=0) for vals in (tu,td,np.maximum(tu,td))]
    for j in range(up.shape[1]):
        x,y=up[:,j],dn[:,j]
        out["bounds"][clock(bell+15*j)] = dict(up90=qu[j],dn90=qd[j],both90=qboth[j],
            upHeld=(x<=qu[j]).mean(),dnHeld=(y<=qd[j]).mean(),joint=((x<=qu[j])&(y<=qd[j])).mean(),
            bothHeld=(np.maximum(x,y)<=qboth[j]).mean(),maxUp=x.max(),maxDown=y.max(),
            largerUp=(x>y).mean(),largerDown=(x<y).mean())
    out["coverage"] = {k:test(days,hit.astype(float),np.ones_like(hit,bool)) for k,hit in
        dict(up=up<=qu,down=dn<=qd,joint=(up<=qu)&(dn<=qd),symmetric=np.maximum(up,dn)<=qboth).items()}
    return out


def study(name):
    train,exam = (load(name,p) for p in (US if name in ("NQ","ES") else IN))
    return {k:assess(name,d,train[2]) for k,d in (("IS",train),("OOS",exam))}


if __name__ == "__main__":
    # Emit only aggregated statistics, never a raw bar, credential, or bucket path.
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = {nm:pool.submit(study,nm) for nm in COST}
        failed=[]
        for nm,job in jobs.items():
            try:
                results=job.result()
                for part,d in results.items():
                    for key,values in d.items():
                        for label,value in values.items():
                            print("SUMMARY",nm,part,key,label,json.dumps(value,allow_nan=False,separators=(",",":")))
            except Exception as exc:
                print("FAIL",nm,type(exc).__name__)
                failed.append(nm)
        if failed:
            raise SystemExit("Check inputs for "+", ".join(failed))
