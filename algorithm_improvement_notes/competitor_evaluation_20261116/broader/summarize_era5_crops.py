#!/usr/bin/env python3
"""Re-audit frozen ERA5 crop boundaries; do not rerun or overwrite experiments."""
import hashlib
import json
from collections import Counter
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
METHODS = ("looplook", "gdal-merger", "gdal-merger-split", "d3-stitch", "d3-stitch-split")


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def ring_key(points):
    points = [tuple(p) for p in points]
    assert len(points) >= 4 and points[0] == points[-1]
    points.pop()
    smallest = min(points)
    # Retain the full vertex sequence, including repeated vertices, not an edge union.
    rotations = []
    for direction in (points, points[::-1]):
        for i, point in enumerate(direction):
            if point == smallest:
                rotations.append(tuple(direction[i:] + direction[:i]))
    return min(rotations)


def boundaries(features):
    rings = []
    for feature in features:
        geometry = feature["geometry"]
        if geometry["type"] == "Polygon":
            rings.extend(geometry["coordinates"])
        elif geometry["type"] == "MultiPolygon":
            rings.extend(r for polygon in geometry["coordinates"] for r in polygon)
    return tuple(sorted(ring_key(r) for r in rings))


def main(output):
    manifest = json.loads((HERE / "cases.json").read_text())
    results = json.loads((HERE / "results.json").read_text())
    audit = json.loads((HERE / "audit.json").read_text())
    assert results["complete"] and results["casesSha256"] == sha(HERE / "cases.json")
    assert audit["geometrySha256"] == sha(HERE / "results-geometry.ndjson")
    assert audit["validityDisagreements"] == []
    cases = {c["id"]: c for c in manifest["cases"]
             if c["family"] == "additional-original-resolution-real-data"}
    assert len(cases) == 8
    summaries = {(r["case"], r["order"], s["step"], r["method"]): s
                 for r in results["results"] if r["case"] in cases and r["method"] in METHODS
                 for s in r["states"]}
    geometry = {}
    with (HERE / "results-geometry.ndjson").open() as stream:
        for line in stream:
            row = json.loads(line)
            if row["case"] not in cases or row["method"] not in METHODS:
                continue
            key = (row["case"], row["order"], row["step"], row["method"])
            assert key not in geometry
            geometry[key] = boundaries(row["features"])
    assert set(geometry) == set(summaries)
    rows = []
    for field in ("msl", "sp"):
        for method in METHODS:
            keys = [k for k in geometry if k[0].startswith(field + "-") and k[3] == method]
            assert len(keys) == 156
            equal = sum(geometry[k] == geometry[(*k[:3], "looplook")] for k in keys)
            assert equal == sum(summaries[k]["boundaryHash"] ==
                                summaries[(*k[:3], "looplook")]["boundaryHash"] for k in keys)
            rows.append({"field": field, "method": method, "states": len(keys),
                         "exactBoundaryMatches": equal,
                         "invalidStates": sum(summaries[k]["invalid"] > 0 for k in keys),
                         "actions": dict(Counter(summaries[k]["action"] for k in keys))})
    report = {"scope": "Historical frozen segment-input adapters; exact native closed boundaries including holes. No new algorithm run, native residual observation, full-global comparator or scientific-truth claim.",
              "cases": [{"id": c["id"], "input": c["input"]} for c in cases.values()],
              "sourceHashes": results["sourceHashes"],
              "evidenceHashes": {name: sha(HERE / name) for name in
                                 ("cases.json", "results.json", "results-geometry.ndjson", "audit.json")},
              "scriptSHA256": sha(Path(__file__)), "rows": rows}
    with Path(output).open("x") as stream:
        json.dump(report, stream, indent=2)
        stream.write("\n")
    print(json.dumps(rows, indent=2))


if __name__ == "__main__":
    main(sys.argv[1])

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
