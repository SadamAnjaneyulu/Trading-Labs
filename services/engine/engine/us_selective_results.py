"""Parse aggregate GitHub run logs. No bucket credentials required."""
import csv
import json
from pathlib import Path
import sys
import zipfile


def parse(path):
    with zipfile.ZipFile(path) as z:
        txt=z.read("0_study.txt").decode("utf-8-sig")
    data={sym:{period:{} for period in ["validation","evaluation"]} for sym in ["NQ","ES"]}
    for line in txt.splitlines():
        if ' SCREEN ' not in line: continue
        market,period,table,key,val=line.split(' SCREEN ',1)[1].split(" ",4)
        records=data[market][period].setdefault(table,{})
        assert key not in records
        records[key]=json.loads(val)
    for period in ("validation","evaluation"):
        tests=[r for d in data.values() for r in d[period]["scores"].values()]
        q=0.
        for i,r in enumerate(sorted(tests,key=lambda r:r["p"])):
            q=max(q,min(1.,r["p"]*(len(tests)-i)))
            r["holm"]=q
        print(period,len(tests),"tests",sum(r["holm"]<=.05 for r in tests),"adjusted passes")
    for market,d in data.items():
        a=d["validation"]["scores"]
        b=d["evaluation"]["scores"]
        assert set(a)<=set(b) and len(b)==len(a)+4
        assert len(d["evaluation"]["prop"])==71
        for k,r in b.items():
            r["confirmed"]=k in a and all(z["holm"]<=.05 and z["stress"]>0 and z["weeks"]>=30 for z in [r,a.get(k)])
            if r["confirmed"]: print("Confirmed",market,k)
    return data


def export(data,dest):
    dest=Path(dest)
    dest.mkdir(exist_ok=True,parents=True)
    (dest/"results.json").write_text(json.dumps(data,separators=(",",":"),allow_nan=False))
    tables={}
    for market,periods in data.items():
        for period,d in periods.items():
            base={"market":market,"period":period}
            for table,values in d.items():
                rows=tables.setdefault(table,[])
                if table=="meta":
                    rows.append(base|values)
                    continue
                for key,v in values.items():
                    for row in v if isinstance(v,list) else [v]:
                        item=base|{"strategy":key}|row
                        if table=="prop":
                            assert row["passes"]+row["failures"]+row["unresolved"]==row["starts"]
                            assert row["active_passes"]+row["active_failures"]+row["active_unresolved"]==row["active"]
                            for group in ("passes","failures","unresolved"):
                                item[group+"_rate"]=row[group]/row["starts"]
                                item["active_"+group+"_rate"]=row["active_"+group]/row["active"] if row["active"] else None
                        rows.append(item)
    for table,rows in tables.items():
        with (dest/(table+".csv")).open("w",newline="") as f:
            w=csv.DictWriter(f,fieldnames=list(dict.fromkeys(k for row in rows for k in row)))
            w.writeheader()
            w.writerows(rows)


if __name__=="__main__":
    export(parse(sys.argv[1]),sys.argv[2])
