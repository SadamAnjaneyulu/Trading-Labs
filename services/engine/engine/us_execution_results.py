"""Cross-check overlapping experiments and export sensitivity measurements."""
import json,zipfile,sys,csv
from pathlib import Path


def process(archive,root):
    root=Path(root)
    base=json.loads((root/"results.json").read_text())
    with zipfile.ZipFile(archive) as z:
        records=[json.loads(line.split(" SENSITIVITY ",1)[1]) for line in z.read("0_study.txt").decode("utf-8-sig").splitlines() if " SENSITIVITY " in line]
    assert len(records) in (112,144)
    keys={"prior_high_active":"armed_prior_third/high_active","gap_narrow_active":"armed_gap/narrow_active","third":"armed_third/all","third_active":"armed_third/active_open","third_high":"armed_third/vol_high",
          "orb_active":"orb/active_open","wick_wide_active":"wick_reversal_reverse/wide_active"}
    checks=0
    totals=[]
    trade=[]
    for r in records:
        meta={k:v for k,v in r.items() if k not in ("score","prop")}
        if r["cost_factor"]==1 and r["delay"]==0 and (r["rule"]!="wick_wide_active" or r["cap"]==25):
            prev=base[r["symbol"]][r["period"]]["scores"][keys[r["rule"]]]
            for k in ("net","n","p","win","stress"):
                assert abs(prev[k]-r["score"][k])<1e-8,(meta,k)
                checks+=1
        totals.append(meta|r["score"])
        for x in r.get("prop",[]):
            assert x["starts"]==x["passes"]+x["failures"]+x["unresolved"]
            assert x["active"]==x["active_passes"]+x["active_failures"]+x["active_unresolved"]
            trade.append(meta|x)
    print("Matched",checks,"statistics against initial run")
    for filename,values in (("sensitivity",totals),("challenge_sensitivity",trade)):
        with (root/(filename+".csv")).open("w",newline="") as fh:
            w=csv.DictWriter(fh,fieldnames=list(dict.fromkeys(k for v in values for k in v)))
            w.writeheader()
            w.writerows(values)
    (root/"sensitivity.json").write_text(json.dumps(records,separators=(",",":")))


if __name__=="__main__":
    process(*sys.argv[1:])
