"""Post-screen robustness checks for execution timing, cost and daily limits."""
import json
import numpy as np
from .us_selective import load, trailing, bars, pack, armed, pos, first_k, row_stats, simulate, clean, START, SPLIT, END


def candidates(full,nh,nl,prior):
    o,h,l,c,v=full
    op,hi,lo,cl=bars(full[:4],15)
    vol=pack(v,15).sum(2)
    rng=h.max(1)-l.min(1)
    regime=trailing(rng,5)/trailing(rng,60)
    width=hi[:,0]-lo[:,0]
    wide=width>=trailing(width,20,True)
    highvolume=vol>=trailing(vol,20,True)
    valid=np.isfinite(regime)
    location=pos((o[:,0]-nl)/(nh-nl))
    probe=c[:,15:150]
    signal=(probe>hi[:,0,None]).astype(int)-(probe<lo[:,0,None]).astype(int)
    side,i=armed(signal*(signal==location[:,None]))
    out={}
    for key,mask in [("third",valid),("third_active",highvolume[:,0]),("third_high",regime>=1)]:
        out[key]=(side*mask,i+16,i+75)
    first,j=armed(signal)
    out["orb_active"]=(first*highvolume[:,0],j+16,j+75)
    body=hi-lo
    wick=(hi-np.maximum(cl,op)>.6*body).astype(int)-(np.minimum(cl,op)-lo>.6*body).astype(int)
    seq=np.arange(1,26)*15
    out["wick_wide_active"]=((wick*highvolume*wide[:,None])[:,:-1],seq,seq+14)
    # Exploratory second batch picked after the screen. Volume of the last
    # completed 15-minute block at the first qualifying break.
    ythird=pos((o[:,0]-prior[2])/np.maximum(prior[1]-prior[2],.25))
    signgap=np.sign(o[:,0]-prior[0])
    for label,gate,mask in (("prior_high_active",ythird,regime>=1),("gap_narrow_active",signgap,~wide)):
        direct,k=armed(signal*(signal==gate[:,None]))
        busy=highvolume[np.arange(len(days)),(k+16)//15-1]
        out[label]=(direct*mask*busy,k+16,k+75)
    return valid,out


def run(symbol,source=None):
    days,full,nh,nl,prior=source if source is not None else load(symbol)
    usd=2 if symbol=="NQ" else 5
    valid,cands=candidates(full,nh,nl,prior)
    for period,low,high in (("validation",START,SPLIT),("evaluation",SPLIT,END)):
        keep=valid&(days>=np.datetime64(low))&(days<np.datetime64(high))
        d=days[keep]
        g=tuple(a[keep] for a in full[:4])
        for name,(side,entry,end) in cands.items():
            s,e,z=[a[keep] for a in np.broadcast_arrays(side,entry,end)]
            i=np.nonzero(s)
            side,e,z=s[i],e[i],z[i]
            ids=i[0]
            for cap in ([1,2,25] if name=="wick_wide_active" else [1]):
                ok=first_k(ids,cap)
                idx=ids[ok]
                for delay in (0,1):
                    entry=e[ok]+delay
                    exit_=z[ok]
                    assert (entry<=exit_).all()
                    gain=side[ok]*(g[3][idx,exit_]-g[0][idx,entry])
                    for factor in (1,2):
                        cost=(1+1.5/usd)*factor
                        stat=row_stats(d,idx,gain,cost)
                        result=dict(symbol=symbol,period=period,rule=name,cap=cap,delay=delay,cost_factor=factor,
                                    score=stat)
                        if period=="evaluation" and cap<=2:
                            trades=list(zip(idx.tolist(),entry.tolist(),exit_.tolist(),side[ok].tolist()))
                            result["prop"]=simulate(g,trades,usd,cost)
                        yield result


if __name__=="__main__":
    for market in ("NQ","ES"):
        try:
            for record in run(market):
                print("SENSITIVITY",json.dumps(record,default=clean,allow_nan=False,separators=(",",":")))
        except Exception as exc:
            print("Failed",market,type(exc).__name__)
            raise SystemExit(1)
