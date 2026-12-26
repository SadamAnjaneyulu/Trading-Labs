"""Extract and audit challenge-target screen results from the aggregated study log."""
from pathlib import Path
import sys,csv,json,zipfile


def process(log,root):
    root=Path(root)
    with zipfile.ZipFile(log) as z:
        rows=[json.loads(x.split(" DOLLARS ",1)[1]) for x in z.read("0_study.txt").decode("utf-8-sig").splitlines() if " DOLLARS " in x]
    assert len(rows)==168
    for period in ("validation","evaluation"):
        arm=sorted([x for x in rows if x["period"]==period],key=lambda x:x["p"])
        assert len(arm)==84
        q=0.
        for i,x in enumerate(arm):
            q=max(q,min(1.,x["p"]*(len(arm)-i)))
            x["holm"]=q
            for horizon in ("1","2"):
                for prefix,den in (("","starts"),("active_","active")):
                    assert sum(x[prefix+k+horizon] for k in ("pass","breach","unresolved"))==x[den+horizon]
            assert x["hit_n"]<=x["n"]<=x["cap"]*x["days"]
        print(period,"minimum Holm p",arm[0]["holm"])
    with (root/"barriers.csv").open("w",newline="") as f:
        w=csv.DictWriter(f,fieldnames=list(dict.fromkeys(k for x in rows for k in x)))
        w.writeheader()
        w.writerows(rows)
    (root/"barriers.json").write_text(json.dumps(rows,separators=(",",":")))


if __name__=="__main__":
    process(*sys.argv[1:])
