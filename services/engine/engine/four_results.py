"""Reassemble aggregate runner output, apply the preregistered multiplicity adjustment and export tables.
Run python -m engine.four_results PATH_TO_LOGS_ZIP DIRECTORY. No private data needed.
"""
from pathlib import Path
import sys,zipfile,json,csv
from .four_markets import COST


def adjust(tests):
    ordered=sorted(tests.values(),key=lambda x:x["p"])
    q=0
    for j,z in enumerate(ordered):
        q=max(q,min(1.,z["p"]*(len(ordered)-j)))
        z["holm"]=q


def read(path):
    data={name:{"IS":{},"OOS":{}} for name in COST}
    with zipfile.ZipFile(path) as z:
        for line in z.read("0_study.txt").decode("utf-8-sig").splitlines():
            if " SUMMARY " not in line: continue
            name,part,section,label,value=line.split(" SUMMARY ")[1].split(" ",4)
            rows=data[name][part].setdefault(section,{})
            assert label not in rows
            rows[label]=json.loads(value)
    sets={}
    for part in ("IS","OOS"):
        tests={}
        for name,periods in data.items():
            result=periods[part]
            us=name in ("NQ","ES")
            assert len(result["slots"])==(500 if us else 481)
            assert len(result["bounds"])==(26 if us else 25)
            assert len(result["rules"])==10 and len(result["breaks"])==6
            for slot,z in result["slots"].items():
                for key in ("direction","excess"):
                    tests[name,"slots",slot,key]=z[key]
            tests[name,"candles","difference","rate"]=result["candles"]["difference"]
            for group in ("breaks","rules"):
                for label,z in result[group].items():
                    for key in ("gross","net","fade"):
                        tests[name,group,label,key]=z if key=="gross" else z[key]
        assert len(tests)==4120
        adjust(tests)
        sets[part]=tests
    assert sets["IS"].keys()==sets["OOS"].keys()
    trial=[]
    for k,a in sets["IS"].items():
        b=sets["OOS"][k]
        passed=a["holm"]<=.05 and b["holm"]<=.05 and a["mean"]*b["mean"]>0
        if k[-1] in ("net","fade"):
            passed=passed and a["mean"]>0
        a["confirmed"]=b["confirmed"]=passed
        trial.append(dict(zip(["market","group","label","metric"],k)) |
                     {p+"_"+m:v[m] for p,v in (("IS",a),("OOS",b)) for m in ["n","mean","se","p","holm"]} |
                     {"confirmed":passed})
    return data,trial


def write(data,trial,dest):
    dest=Path(dest)
    dest.mkdir(exist_ok=True,parents=True)
    (dest/"aggregates.json").write_text(json.dumps(data,separators=(",",":"),allow_nan=False))
    rows={"tests":trial}
    for name,periods in data.items():
        for part,d in periods.items():
            meta={"market":name,"period":part}
            rows.setdefault("sessions",[]).append(meta|d["stats"])
            for group in ("bounds","slots","breaks","rules","candles","coverage"):
                for label,x in d[group].items():
                    fields={}
                    for key,val in x.items():
                        if isinstance(val,dict):
                            fields.update({key+"_"+k:v for k,v in val.items()})
                        else:
                            fields[key]=val
                    if group=="slots":
                        fields["minutes"],fields["clock"]=label.split("/")
                    if group in ("slots","candles") and "up" in fields:
                        n=d["stats"]["days"] if group=="slots" else x["n"]
                        fields.update(count=n,flat=n-x["up"]-x["down"],green_rate=x["up"]/n,red_rate=x["down"]/n)
                    rows.setdefault(group,[]).append(meta|{"label":label}|fields)
    for table,values in rows.items():
        with (dest/(table+".csv")).open("w",newline="") as f:
            w=csv.DictWriter(f,fieldnames=list(dict.fromkeys(k for row in values for k in row)))
            w.writeheader()
            w.writerows(values)


if __name__=="__main__":
    data,trial=read(sys.argv[1])
    write(data,trial,sys.argv[2])
    print(len(trial),"tests.",sum(t["confirmed"] for t in trial),"confirmed.")
