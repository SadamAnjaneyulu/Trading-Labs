"""Process the rule audit and apply validation-only selection."""

import csv
import json
import sys
from pathlib import Path
from zipfile import ZipFile


def read_audit(lines):
    results, paired = {}, {}
    for line in lines:
        if " ESRULE " not in line:
            continue
        phase, env, cap, name, raw = line.split(" ESRULE ", 1)[1].split(" ", 4)
        row = json.loads(raw)
        if phase == "paired":
            paired[name] = row
            continue
        if row["passes"] + row["breaches"] >= row["sessions"]:
            raise ValueError("Too many attempts")
        if cap != "100" and (row["day1"] or row["passes"] > row["pairs"]):
            raise ValueError("Inconsistent two-day count")
        results[phase, env, cap, name] = row
    if len(results) != 552 or len(paired) != 5:
        raise ValueError("Incomplete output")
    return results, paired


def select(results, cap):
    pool = []
    for (phase, env, rule, name), row in results.items():
        if (phase, env, rule) != ("validation", "base", cap):
            continue
        stressed = results[phase, "double", cap, name]
        if min(row["mean"], stressed["mean"]) >= 0 and row["deep"] <= 0.15 * (
            row["sessions"] - 1
        ):
            pool.append((-row["passes"], row["deep"], -stressed["mean"], name))
    return min(pool)[-1] if pool else None


if __name__ == "__main__":
    with ZipFile(sys.argv[1]) as archive:
        data, paired = read_audit(
            archive.read("0_study.txt").decode("utf-8-sig").splitlines()
        )
    folder = Path(sys.argv[2])
    folder.mkdir(exist_ok=True, parents=True)
    decisions = {cap: select(data, cap) for cap in ("100", "55", "50")}
    (folder / "audit.json").write_text(
        json.dumps(dict(selections=decisions, paired=paired), indent=2)
    )
    with (folder / "audit.csv").open("w", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(
            ["phase", "cost", "consistency", "strategy", *next(iter(data.values()))]
        )
        for fields, row in data.items():
            writer.writerow([*fields, *row.values()])
