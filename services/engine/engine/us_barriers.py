"""Exploratory challenge-target learning on the same NQ/ES holdout."""
import json
import numpy as np
from .us_selective import (load,trailing,pos,pack,bars,ml_fit,clean,mean_test,
                           START,SPLIT,END,CPI_DATES)


def exits(grid,at,side,usd,cost,target,risk):
    # shape: session, decision, minute. Mark after round trip cost.
    o,h,l,c=grid
    i=at[:,None]+np.arange(60)
    entry=o[:,at,None]
    def marks(x): return (x[:,i]-entry)*side
    best,worst,opened=[marks(x) for x in ((h if side==1 else l),(l if side==1 else h),o)]
    upper=np.ceil((target/usd+cost)*4)/4
    lower=np.ceil((cost-risk/usd)*4)/4
    up=best>=upper
    dn=worst<=lower
    hit=up|dn
    first=hit.argmax(2)[:,:,None]
    def choose(x): return np.take_along_axis(x,first,axis=2)[:,:,0]
    start=choose(opened)
    profit=hit.any(2)&choose(up)&(~choose(dn)|(start>=upper))
    stopped=hit.any(2)&~profit
    ambiguous=hit.any(2)&choose(up)&choose(dn)&(start>lower)&(start<upper)
    gross=np.where(profit,upper,np.where(stopped,np.minimum(start,lower),side*(c[:,at+59]-entry[:,:,0])))
    # Largest executable favorable mark before stopping. For same-minute ambiguity
    # count only the open on a stop bar, plus completed earlier minutes.
    k=np.arange(60)[None,None,:]
    reached=np.maximum(np.where((k<first)|~hit.any(2)[:,:,None],best,-np.inf).max(2),start)
    reached=np.where(profit,upper,np.minimum(upper,reached))
    return (gross-cost)*usd,profit,ambiguous,(reached-cost)*usd


def attempts(dates,trades,hits,unknown,peaks,choices,cap,confidence=None):
    mask=(choices!=0)&((choices!=0).cumsum(1)<=cap)
    raw=np.where(choices==1,trades[0],trades[1])
    hit=np.where(choices==1,hits[0],hits[1])
    amb=np.where(choices==1,unknown[0],unknown[1])
    # Entry limits keep a normal day above the daily floor. Stop after gap breaches.
    used=np.zeros_like(mask)
    daily=np.zeros(len(dates))
    for j in range(mask.shape[1]):
        take=mask[:,j]&(daily>-1000)&(daily<3000)
        used[:,j]=take
        daily[take]+=raw[take,j]
    peak=np.where(choices==1,peaks[0],peaks[1])
    realized=np.where(used,raw,0.)
    peak_day=np.where(used,realized.cumsum(1)-realized+peak,-np.inf).max(1)
    vals=raw[used]
    active=used.any(1)
    se,p=mean_test(dates,np.arange(len(dates)),daily)
    if np.unique((dates[active].astype(int)+3)//7).size<30: p=1.
    out=dict(n=len(vals),days=int(active.sum()),p=p,daily_net=daily.mean(),daily_se=se,
             hit_n=int(hit[used].sum()),ambiguous=int(amb[used].sum()))
    if len(vals):
        out.update(win=(vals>0).mean(),hit=hit[used].mean(),net=vals.mean())
        if confidence is not None: out.update(predicted=confidence[used].mean())
    for horizon in [1,2]:
        size=len(daily)-horizon+1
        pnl=np.zeros(size)
        fail=np.zeros(size,bool)
        passed=fail.copy()
        for day in range(horizon):
            d=daily[day:day+size]
            ongoing=~(fail|passed)
            passed|=ongoing&(pnl+peak_day[day:day+size]>=3000)
            fail|=ongoing&~passed&(d<=-1000)
            pnl+=d*ongoing
        out[f"starts{horizon}"]=size
        out[f"active{horizon}"]=int(active[:size].sum())
        for key,condition in [("pass",passed),("breach",fail),("unresolved",~(passed|fail))]:
            out[f"{key}{horizon}"]=int(condition.sum())
            out[f"active_{key}{horizon}"]=int((condition&active[:size]).sum())
    return out


def run(symbol,source=None):
    days,full,nh,nl,prev=source if source is not None else load(symbol)
    usd=2 if symbol=="NQ" else 5
    cost=1+1.5/usd
    o,h,l,c,v=full
    op,hi,lo,cl=bars(full[:4],15)
    rng=h.max(1)-l.min(1)
    adr=trailing(rng,20)
    regime=trailing(rng,5)/trailing(rng,60)
    gap=(o[:,0]-prev[0])/adr
    loc=(o[:,0]-nl)/(nh-nl)
    vol=pack(v,15).sum(2)
    rel=vol/np.maximum(1,trailing(vol,20,True))
    at=np.arange(15,331,60)
    j=at//15-1
    top=np.maximum.accumulate(hi,axis=1)
    bot=np.minimum.accumulate(lo,axis=1)
    vw=pack((h+l+c)/3*v,15).sum(2).cumsum(1)/np.maximum(1,vol.cumsum(1))
    feat=[adr,regime,gap,loc,(nh-nl)/adr,hi[:,0]-lo[:,0],rel[:,0],np.isin(days.astype(str),list(CPI_DATES))]
    x=np.stack([np.tile(a[:,None],(1,len(j))) for a in feat]+[np.tile(j,(len(days),1))]+
        [a[:,j] for a in (cl-op,hi-lo,cl-vw,cl-o[:,0,None],top-cl,cl-bot,rel,
                          (cl-lo)/np.maximum(hi-lo,.25),np.sqrt(np.cumsum((cl-op)**2,1)))],axis=-1)
    valid=np.isfinite(x).all((1,2))
    for size in (10,20,40):
        for cap in (1,2):
            trades,hits,amb,peaks=map(np.stack,zip(*(exits(full[:4],at,side,usd*size,cost,3000/cap,900/cap)
                                              for side in (1,-1))))
            for period,low,high in (("validation",START,SPLIT),("evaluation",SPLIT,END)):
                training=valid&(days<np.datetime64(low))
                test=valid&(days>=np.datetime64(low))&(days<np.datetime64(high))
                p=ml_fit(x,hits,training,test,"trees")
                conf=p.max(0)
                choose=np.where(p[0]>=p[1],1,-1)
                rules={"momentum":np.sign(cl-op)[test][:,j],
                       "third":np.tile(pos(loc[test])[:,None],(1,len(j)))}
                for k,threshold in (("base",3/13),("plus5",3/13+.05),("50",.50),("70",.70),("80",.80)):
                    rules["ml_"+k]=choose*(conf>=threshold)
                for name,signals in rules.items():
                    z=attempts(days[test],trades[:,test],hits[:,test],amb[:,test],peaks[:,test],signals,cap,
                               conf if name.startswith("ml_") else None)
                    yield dict(market=symbol,period=period,size=size,cap=cap,rule=name,**z)


if __name__=="__main__":
    for symbol in ("NQ","ES"):
        try:
            for row in run(symbol): print("DOLLARS",json.dumps(row,default=clean,allow_nan=False,separators=(",",":")))
        except Exception as exc:
            import traceback
            print("Failure",symbol,type(exc).__name__,[(a.name,a.lineno) for a in traceback.extract_tb(exc.__traceback__)])
            raise SystemExit(1)
