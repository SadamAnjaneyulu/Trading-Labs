"""Export the aggregate ES study results from an Actions log archive."""

import csv
import json
import sys
from pathlib import Path
from zipfile import ZipFile


def parse(lines):
    data = {}
    for line in lines:
        if " ESMETA " not in line:
            continue
        phase, section, key, payload = line.split(" ESMETA ", 1)[1].split(" ", 3)
        group = data.setdefault(phase, {}).setdefault(section, {})
        if key in group:
            raise ValueError("Duplicate metric")
        group[key] = json.loads(payload)
    if set(data) != {
        "validation",
        "evaluation",
        "night_validation",
        "night_evaluation",
        "decisions",
    }:
        raise ValueError("Missing study output")
    policies = set(data["evaluation"]["policies"])
    for phase, part in data.items():
        if phase == "decisions":
            continue
        if set(part["policies"]) != policies:
            raise ValueError("Mismatched policies")
        for policy in part["policies"].values():
            for horizon, row in enumerate(policy["rows"]):
                if row["all"]["n"] != part["info"]["sessions"] - horizon:
                    raise ValueError("Unexpected denominator")
                for obs in row.values():
                    if obs["passes"] + obs["breaches"] + obs["open"] != obs["n"]:
                        raise ValueError("Outcome counts disagree")
                    if not 0 <= obs["deep"] <= obs["down"] <= obs["n"]:
                        raise ValueError("Invalid loss counts")
    return data


def export(data, dest):
    dest.mkdir(exist_ok=True, parents=True)
    (dest / "results.json").write_text(
        json.dumps(data, separators=(",", ":"), allow_nan=False)
    )
    rows = {"models": [], "signals": [], "policies": []}
    for phase, part in data.items():
        if phase == "decisions":
            continue
        for section in ("models", "signals"):
            for name, stats in part[section].items():
                rows[section].append(dict(phase=phase, name=name, **stats))
        for key, stats in part["policies"].items():
            cost, rule, policy = key.split(".")
            for horizon, groups in enumerate(stats["rows"], 1):
                for group, obs in groups.items():
                    rows["policies"].append(
                        dict(
                            phase=phase,
                            cost=cost,
                            rule=rule,
                            policy=policy,
                            days=horizon,
                            group=group,
                            avg_size=stats["avg_size"],
                            max_size=stats["max_size"],
                            **obs
                        )
                    )
    for name, records in rows.items():
        fields = dict.fromkeys(k for row in records for k in row)
        with (dest / (name + ".csv")).open("w", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=fields)
            writer.writeheader()
            writer.writerows(records)


if __name__ == "__main__":
    with ZipFile(sys.argv[1]) as archive:
        report = parse(archive.read("0_study.txt").decode("utf-8-sig").splitlines())
    export(report, Path(sys.argv[2]))
