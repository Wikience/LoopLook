#!/usr/bin/env python3
"""GEOS cross-check of recorded raster discovery results. No output repairs."""
import collections
import hashlib
import json
from pathlib import Path
import shapely
from shapely.geometry import Polygon
HERE = Path(__file__).resolve().parent
p = HERE / 'raster_results.json'
r = json.loads(p.read_text())
assert r['complete']
summary = collections.defaultdict(collections.Counter)
checks = []
snapshot_summary = collections.defaultdict(collections.Counter)
for run in r['runs']:
    for snap in run['snapshots']:
        for name, fc in snap['outputs'].items():
            ps = [Polygon(ring) for f in fc['features'] if f['geometry']['type'] == 'Polygon' for ring in f['geometry']['coordinates']]
            stats = snapshot_summary[name]
            stats['states'] += 1
            stats['polygonAppearances'] += len(ps)
            stats['invalidStates'] += any(not p.is_valid for p in ps)
    expected = [Polygon(v) for v in run['expected']]
    assert all(v.is_valid and v.area > 0 for v in expected)
    for name, out in run['outputs'].items():
        stats = summary[name]
        stats['traces'] += 1
        if out.get('unsupportedUnknownDirection'):
            stats['unsupported'] += 1
            continue
        actual = [Polygon(v) for v in out['rings']]
        invalid = sum(not v.is_valid for v in actual)
        assert invalid == out['invalid'], (run['case'], name)
        equal = len(expected) == len(actual) and all(any(v.equals(e) for e in expected) for v in actual) and all(any(e.equals(v) for v in actual) for e in expected)
        assert equal == out['exactGraphCyclePartition'], (run['case'], name, 'GEOS and edge partition disagree')
        stats['match'] += equal
        stats['invalidStates'] += bool(invalid)
        if run['family'].endswith('cycle-with-tail'):
            stats['cycleTailTraces'] += 1
            stats['cycleTailMatches'] += equal
        d = out.get('diagnostics')
        if d:
            assert not d['exploration']['resourceLimited']
        checks.append({'case': run['case'], 'order': run['order'], 'method': name, 'matchesGraphCycles': equal, 'invalid': invalid})
audit = {'geos': shapely.geos_version_string, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest(), 'scope': 'Exact finite graph cycle boundaries only; not independent physical plateau regions. Independent rational support/oracle provenance in independent_oracles.json.', 'summary': {k: dict(v) for k,v in summary.items()}, 'tileSnapshotValidity': {k: dict(v) for k,v in snapshot_summary.items()}, 'checks': checks}
(HERE / 'raster_audit.json').write_text(json.dumps(audit, indent=2)+'\n')
print(json.dumps(audit['summary'], indent=2))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
