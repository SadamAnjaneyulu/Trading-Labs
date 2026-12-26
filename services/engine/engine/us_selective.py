"""Predeclared, read-only NQ/ES conditional screens. Print only aggregate results."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from zoneinfo import ZoneInfo
import json
import numpy as np
import pyarrow as pa
from scipy.stats import t as student
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import HistGradientBoostingClassifier
from .four_markets import bars, extras, pack, clock
from .lake import Lake
from .us_cpi_dates import CPI_DATES
from .us_prop_paths import simulate

ET=ZoneInfo("America/New_York")
START="2024-01-01"
SPLIT="2025-07-01"
END="2026-12-24"
MODELS=("logit","trees")


def load(symbol):
    lake=Lake.from_env()
    raw,adj=[lake.read_bars("cme",code,"1m","2021-12-01",END) for code in (symbol+"_RAW",symbol)]
    if not raw.num_rows or not raw["ts"].equals(adj["ts"]):
        raise ValueError("US timestamps differ")
    d=raw["session_date"].to_numpy().astype("datetime64[D]")
    minute=raw["ts"].cast(pa.timestamp("us",tz="UTC")).cast(pa.int64()).to_numpy()//60_000_000
    x=np.stack([raw[k].to_numpy() for k in ("open","high","low","close","volume")]).astype(float)
    shift=adj["close"].to_numpy()-x[3]
    days,starts,counts=np.unique(d,return_index=True,return_counts=True)
    rows=[]
    prev=None
    for day,a,n in zip(days,starts,counts):
        if str(day)>=END: continue
        local=int(datetime.fromisoformat(str(day)+"T09:30:00").replace(tzinfo=ET).timestamp()//60)
        tm=minute[a:a+n]-local
        night=(tm>=-930)&(tm<0)
        inside=(tm>=0)&(tm<390)
        if not inside.any(): continue
        r=x[:,a:a+n][:,inside]
        sh=shift[a:a+n][inside]
        if (prev is not None and np.array_equal(tm[inside],np.arange(390))
            and np.all(np.isfinite(r)) and (r[4]>=0).all() and (r[2]>0).all()
            and (r[1]>=np.maximum(r[0],r[3])).all() and (r[2]<=np.minimum(r[0],r[3])).all()
            and night.sum()>=600 and tm[night][-1]==-1):
            h=x[1,a:a+n][night].max()
            l=x[2,a:a+n][night].min()
            if h>l:
                rows.append((day,r,h,l,prev-sh[0]))
        # Use the last regular print on shortened sessions, too.
        prev=np.array([r[3,-1],r[1].max(),r[2].min()])+sh[-1]
    days,r,h,l,prior=zip(*rows)
    return np.array(days),tuple(np.stack(r,axis=1)),np.array(h),np.array(l),np.stack(prior).T


def trailing(x,n,median=False):
    w=np.lib.stride_tricks.sliding_window_view(x,n,axis=0)
    y=np.full(x.shape,np.nan,dtype=float)
    y[n:]=(np.median if median else np.mean)(w[:-1],axis=-1)
    return y


def armed(side):
    """One signal per day. Index safe even when there is no break."""
    idx=(side!=0).argmax(1)
    return side[np.arange(len(idx)),idx],idx


def pos(x):
    return (x>=2/3).astype(int)-(x<=1/3).astype(int)


def block_break(grid, upper, lower, first):
    probe=pack(grid[3],15)[:,first:,:-1]
    signs=(probe>upper[:,:,None]).astype(int)-(probe<lower[:,:,None]).astype(int)
    i=(signs!=0).argmax(2)
    direction=np.take_along_axis(signs,i[:,:,None],axis=2)[:,:,0]
    end=np.arange(first+1,27)*15-1
    return direction,end-13+i,end


def ml_fit(x,y,train,evaluate,algo):
    trainx=x[train].reshape(-1,x.shape[-1])
    seq=x[evaluate].reshape(-1,x.shape[-1])
    probs=[]
    for label in y:
        z=label[train].ravel().astype(int)
        model=(make_pipeline(StandardScaler(),LogisticRegression(C=.1,max_iter=400)) if algo=="logit"
               else HistGradientBoostingClassifier(max_iter=60,max_leaf_nodes=7,learning_rate=.05,
                    min_samples_leaf=200,l2_regularization=5,early_stopping=False,random_state=31))
        probs.append(model.fit(trainx,z).predict_proba(seq)[:,1].reshape(len(x[evaluate]),-1))
    return np.stack(probs)


def mean_test(days,ids,net):
    if not len(ids): return 0.,1.
    wk=np.unique((days.astype(int)+3)//7,return_inverse=True)[1][ids]
    n=len(np.unique(wk))
    se=float(np.linalg.norm(np.bincount(wk,weights=net-net.mean()))/len(net)*np.sqrt(n/max(1,n-1)))
    return se,float(student.sf(net.mean()/se,n-1)) if n>=30 and se>0 else 1.


def first_k(ids,k):
    return np.r_[np.ones(min(k,len(ids)),bool), ids[k:]!=ids[:-k]]


def row_stats(days,ids,pnl,cost,confidence=None):
    n=len(ids)
    if not n: return dict(n=0,days=0,p=1.)
    net=pnl-cost
    se,p=mean_test(days,ids,net)
    wse,_=mean_test(days,ids,(net>0).astype(float))
    result=dict(n=n,days=len(np.unique(ids)),weeks=len(np.unique((days[ids].astype(int)+3)//7)),
        gross=pnl.mean(),net=net.mean(),stress=net.mean()-cost,win=(net>0).mean(),se=se,win_se=wse,p=p,
        avg_win=net[net>0].mean() if np.any(net>0) else None,avg_loss=net[net<0].mean() if np.any(net<0) else None,
        first_half=net[ids<len(days)//2].mean() if (ids<len(days)//2).any() else None,
        last_half=net[ids>=len(days)//2].mean() if (ids>=len(days)//2).any() else None)
    if confidence is not None: result.update(predicted=confidence.mean())
    return result


def study(symbol,source=None):
    days,full,nh,nl,prior=source if source is not None else load(symbol)
    usd=2 if symbol=="NQ" else 5
    cost=1+1.5/usd
    o,h,l,c,v=full
    grid=full[:4]
    op,hi,lo,cl=bars(grid,15)
    vol=pack(v,15).sum(2)
    rng=h.max(1)-l.min(1)
    adr=trailing(rng,20)
    regime=trailing(rng,5)/trailing(rng,60)
    gap=(o[:,0]-prior[0])/adr
    loc=(o[:,0]-nl)/(nh-nl)
    yloc=(o[:,0]-prior[2])/np.maximum(prior[1]-prior[2],.25)
    width=hi[:,0]-lo[:,0]
    width_rel=width/np.maximum(.25,trailing(width,20,True))
    rv=vol/np.maximum(1,trailing(vol,20,True))
    cpi=np.array([str(d) in CPI_DATES for d in days])
    wd=(days.astype(int)+3)%7
    valid=np.isfinite(regime+gap+width_rel+rv[:,0])
    before=valid & (days<np.datetime64(START))
    base=np.maximum(op,.25)
    scale=np.maximum(hi-lo,.25)
    last=cl[:,:-1]
    vw=pack((h+l+c)/3*v,15).sum(2).cumsum(1)/np.maximum(1,vol.cumsum(1))
    def col(x): return np.broadcast_to(x[:,None],last.shape)
    def norm(y): return (y/adr[:,None])[:,:-1]
    feats=np.stack([col(t) for t in (regime,gap,loc,yloc,width_rel,rv[:,0],cpi,(nh-nl)/adr)]
       +[col(wd==k) for k in range(4)]
       +[np.broadcast_to(np.arange(25)/24,last.shape),norm(cl-op),norm(hi-lo),norm(cl-o[:,0,None]),
        norm(cl-vw),norm(np.maximum.accumulate(hi,axis=1)-cl),
        norm(cl-np.minimum.accumulate(lo,axis=1)),((cl-lo)/scale)[:,:-1],rv[:,:-1],
        norm(cl-hi[:,0,None]),norm(cl-lo[:,0,None]),norm(cl-np.column_stack([op[:,0],op[:,0],op[:,:-2]])),
        norm(cl-np.column_stack([op[:,0],op[:,:-1]]))],axis=-1)
    target=(cl-op)[:,1:]
    assert np.isfinite(feats[valid]).all()
    def time_rule(n):
        a,_,_,b=bars(grid,n)
        gains=(b-a)[before]
        scores=gains.mean(0)/np.maximum(.01,gains.std(0))
        j=int(np.abs(scores).argmax())
        return j*n,int(np.sign(scores[j]))
    slots={n:time_rule(n) for n in (1,5,15,60)}
    q=np.quantile(np.maximum(hi/base-1,1-lo/base)[before],.90,axis=0)
    band=block_break(grid,base*(1+q),base*(1-q),0)
    rolling=block_break(grid,hi[:,:-1],lo[:,:-1],1)
    rules=extras(grid)
    probe=c[:,15:150]
    s=(probe>hi[:,0,None]).astype(int)-(probe<lo[:,0,None]).astype(int)
    choices={"either":s, "gap":s*(s==np.sign(gap[:,None])), "third":s*(s==pos(loc)[:,None]),
       "third_gap":s*(s==pos(loc)[:,None])*(s==np.sign(gap[:,None])), "prior_third":s*(s==pos(yloc)[:,None])}
    out={}
    cutoffs={}
    for phase,lower,upper in (("validation",START,SPLIT),("evaluation",SPLIT,END)):
        train=valid & (days<np.datetime64(lower))
        sel=valid & (days>=np.datetime64(lower)) & (days<np.datetime64(upper))
        local=days[sel]
        g=tuple(item[sel] for item in grid)
        info=dict(first=str(local[0]),last=str(local[-1]),sessions=len(local),cpi=int(cpi[sel].sum()),
                  eligible_total=len(days),train=int(train.sum()),cost=cost,slots=slots)
        rows={}; prop={}; quality={}
        def evaluate(label,direction,entry,end,filters=True,challenge=False,conf=None,weekdays=False):
            direction=np.asarray(direction)
            if direction.ndim==1: direction=direction[:,None]
            entry=np.asarray(entry)
            if entry.ndim==1 and direction.shape[1]==1: entry=entry[:,None]
            end=np.asarray(end)
            if end.ndim==1 and direction.shape[1]==1: end=end[:,None]
            side,entry,end=np.broadcast_arrays(direction,entry,end)
            i,j=np.nonzero(side)
            side,entry,end=side[i,j],entry[i,j],end[i,j]
            assert np.all((entry>=0)&(entry<=end)&(end<390))
            pnl=side*(g[3][i,end]-g[0][i,entry])
            if conf is not None: conf=conf[i,j]
            def add(f,mask,replay=False):
                k=label+"/"+f
                assert k not in rows
                ids=i[mask]
                rows[k]=row_stats(local,ids,pnl[mask],cost,conf[mask] if conf is not None else None)
                if replay and phase=="evaluation":
                    keep=first_k(ids,2)
                    trades=list(zip(ids[keep].tolist(),entry[mask][keep].tolist(),end[mask][keep].tolist(),side[mask][keep].astype(int).tolist()))
                    prop[k]=simulate(g,trades,usd,cost)
            add("all",np.ones(len(i),bool),challenge)
            if not filters: return
            own=np.flatnonzero(sel)[i]
            high=regime[own]>=1
            large=abs(gap[own])>=.25
            align=gap[own]*side>0
            thirds=pos(loc[own])==side
            priorok=pos(yloc[own])==side
            tests={"vol_high":high,"vol_low":~high,"gap_large":large,"gap_small":~large,"aligned":align,
                "opposed":gap[own]*side<0,"up_gap":gap[own]>0,"down_gap":gap[own]<0,"outer":thirds,"prior_outer":priorok,
                "aligned_outer":align&thirds,"CPI":cpi[own],"non_CPI":~cpi[own],
                "CPI_outer":cpi[own]&thirds,"CPI_outer_aligned":cpi[own]&thirds&align}
            if label=="orb" or label.startswith("armed_"):
                tests.update({"long":side==1,"short":side==-1,"bottom_short":thirds&(side==-1),
                              "top_long":thirds&(side==1),"CPI_short":cpi[own]&(side==-1),
                              "CPI_long":cpi[own]&(side==1)})
            if weekdays: tests.update({day:wd[own]==j for j,day in enumerate(("Mon","Tue","Wed","Thu","Fri"))})
            # Signals before 09:45 never receive completed opening features.
            if label!="first_third" and not (label.startswith("clock") and slots[int(label.split("_")[1])][0]<15):
                ok=entry>=15
                wide=width_rel[own]>=1
                highvol=rv[own,0]>=1
                liquid=rv[own,np.maximum(0,entry//15-1)]>=1
                tests.update({"wide":ok&wide,"narrow":ok&~wide,"active_open":ok&highvol,
                   "quiet_open":ok&~highvol,"active":ok&liquid,"quiet":ok&~liquid,"high_active":ok&high&liquid,
                   "low_quiet":ok&~high&~liquid,"wide_active":ok&wide&liquid,"narrow_active":ok&~wide&liquid,
                   "aligned_active":ok&align&liquid,"outer_active":ok&thirds&liquid,
                   "trend_setup":ok&align&thirds&high&liquid})
            for f,m in tests.items(): add(f,m,challenge and ((label=="orb" and f in ("aligned","outer","aligned_outer","CPI","outer_active")) or (label in ("armed_third","armed_third_gap") and f in ("CPI","active_open","vol_high","gap_large"))))
        for key,x in choices.items():
            side,k=armed(x[sel])
            evaluate("orb" if key=="either" else "armed_"+key,side,k+16,k+75,challenge=True)
        evaluate("first_third",np.sign(g[3][:,4]-g[0][:,0]),10,14,challenge=True)
        for n,(at,sign) in slots.items():
            evaluate(f"clock_{n}",np.full(len(local),sign),at,at+n-1,challenge=True)
        for label,(side,entry,end) in (("block",rolling),("band",band)):
            for sign,suffix in ((1,""),(-1,"_fade")):
                evaluate(label+suffix,side[sel]*sign,entry[sel],end,challenge=True,weekdays=label=="block")
        for name,(direction,_) in rules.items():
            for sign,suffix in ((1,""),(-1,"_reverse")):
                evaluate(name+suffix,direction[sel]*sign,np.arange(26-direction.shape[1],26)*15,
                         np.arange(27-direction.shape[1],27)*15-1,challenge=True)
        for algo in MODELS:
            outcomes=(target>cost,target< -cost)
            p=ml_fit(feats,outcomes,train,sel,algo)
            conf=p.max(0)
            side=np.where(p[0]>=p[1],1,-1)
            for j in (0,1):
                truth=outcomes[j][sel]
                basep=outcomes[j][train].mean()
                quality[algo+("_long" if j==0 else "_short")]=dict(brier=((p[j]-truth)**2).mean(),constant=((basep-truth)**2).mean())
            for threshold in (50,55,60,70,80):
                use=conf>=threshold/100
                for cap in (1,2):
                    chosen=use&(use.cumsum(1)<=cap)
                    evaluate(f"{algo}_{threshold}_{cap}",side*chosen,np.arange(1,26)*15,np.arange(2,27)*15-1,
                             filters=False,challenge=True,conf=conf)
            if phase=="validation":
                cutoffs[algo]=np.quantile(conf,[.95,.99])
            else:
                for qtile,cut in zip((95,99),cutoffs[algo]):
                    use=conf>=cut
                    chosen=use&(use.cumsum(1)==1)
                    info[f"{algo}_q{qtile}"]=cut
                    evaluate(f"{algo}_q{qtile}",side*chosen,np.arange(1,26)*15,np.arange(2,27)*15-1,
                             filters=False,challenge=True,conf=conf)
        out[phase]=dict(meta=info,scores=rows,prop=prop,quality=quality)
    return out


def clean(x):
    if isinstance(x,(np.integer,np.floating,np.bool_)): return x.item()
    raise TypeError(str(type(x)))


if __name__=="__main__":
    with ThreadPoolExecutor(max_workers=2) as pool:
        tasks={s:pool.submit(study,s) for s in ("NQ","ES")}
        for name,f in tasks.items():
            try: result=f.result()
            except Exception as exc:
                import traceback
                print("Failure",name,type(exc).__name__,[(a.name,a.lineno) for a in traceback.extract_tb(exc.__traceback__)])
                raise SystemExit(1)
            for part,report in result.items():
                for table,rows in report.items():
                    for key,val in rows.items():
                        print("SCREEN",name,part,table,key,json.dumps(val,default=clean,allow_nan=False,separators=(",",":")))
