#!/usr/bin/env python3
"""Independent GEOS checks; no output repair or altered inputs."""
import ast
import collections
import hashlib
import json
import math
from pathlib import Path
import shapely
from shapely.geometry import Polygon, LineString, box
from shapely.ops import unary_union, transform
from shapely.validation import explain_validity
HERE = Path(__file__).resolve().parent
BROAD = HERE.parent / 'broader'
old = HERE.parent / 'pipeline/audit.py'
tree = ast.parse(old.read_text())
names = {'polygons', 'diamond', 'expected_boundaries'}
exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names], type_ignores=[]), str(old), 'exec'), globals())
cases = {c['id']: c for c in json.loads((BROAD / 'cases.json').read_text())['cases']}
result = json.loads((HERE / 'results.json').read_text())
assert result['complete']
source = {(r['case'], r['order'], r['step']): r for r in result['sourceStates']}
aggregate = collections.defaultdict(collections.Counter)
checks, failures, invalids = [], [], []
current = None
baseline_ps = None
for line in (HERE / 'geometry.ndjson').open():
    r = json.loads(line)
    c = cases[r['case']]
    ps = polygons(r['features'])
    key = r['case'], r['order'], r['step']
    ss = source[key]
    if r['method'] == 'looplook-bounded-reused':
        current, baseline_ps = key, ps
    assert current == key
    reasons = [explain_validity(p) for p in ps if not p.is_valid]
    assert len(reasons) == r['invalid']
    if reasons:
        invalids.append({k: r[k] for k in ('case', 'order', 'step', 'method')} | {'reasons': reasons})
    a = unary_union([p.boundary for p in ps])
    b = unary_union([p.boundary for p in baseline_ps])
    distance = a.hausdorff_distance(b) if not a.is_empty and not b.is_empty else 0 if a.is_empty and b.is_empty else None
    # Shape equality is separate from a ring partition and from exact vertices.
    shape_match = len(ps) == len(baseline_ps) and all(any(p.is_valid and q.is_valid and p.equals(q) for q in baseline_ps) for p in ps) and all(any(p.is_valid and q.is_valid and p.equals(q) for p in ps) for q in baseline_ps)
    stats = aggregate[r['method']]
    stats.update(states=1, polygonAppearances=len(ps), invalidStates=bool(reasons),
                 exactBoundaryDisagreements=not r['matchesLoopLookBoundary'],
                 geometricPartitionDisagreements=not shape_match,
                 significantBoundaryDisagreements=distance is None or distance > 1e-9,
                 sourceBranchStates=ss['branchNodes'] > 0,
                 resourceLimited=bool(r.get('resourceLimited')))
    row = {k: r[k] for k in ('case', 'order', 'step', 'action', 'method', 'complete')}
    row |= {'kind': c['kind'], 'sourceBranchNodes': ss['branchNodes'], 'polygons': len(ps),
            'invalid': len(reasons), 'boundaryHausdorffVsLoopLook': distance,
            'sameGeometricRingPartitionAsLoopLook': shape_match,
            'sourceMatchesOwned': r.get('sourceMatchesOwned'),
            'repairs': r.get('repair')}
    if c['kind'] == 'analytic-control' and r['complete'] and r['action'] in ('arrival', 'restore', 'identical-replacement'):
        oracle = c.get('oracle')
        expected = expected_boundaries({'id': oracle['base']}) if oracle and not oracle.get('delta', 0) else None
        if expected is not None and oracle.get('transpose'):
            expected = [(transform(lambda x,y:(y,x), p), above) for p, above in expected]
        count = c['expected'].get('rings')
        corrected = bool(oracle and oracle.get('base') == 'touching-positive' and oracle.get('delta', 0) < 0)
        if corrected:
            count = 0  # previously documented frame intersection, not a new fitted expectation
        row['countExpected'] = count
        row['usesPreviouslyDocumentedFrameCorrection'] = corrected
        row['countMatches'] = len(ps) == count if count is not None else None
        if expected is not None:
            row['analyticBoundaryMatches'] = len(ps) == len(expected) and all(any(p.is_valid and p.equals(q) for q,_ in expected) for p in ps) and all(any(p.is_valid and p.equals(q) for p in ps) for q,_ in expected)
            stats.update(analyticBoundaryChecks=1, analyticBoundaryFailures=not row['analyticBoundaryMatches'])
        stats.update(analyticCountChecks=1, analyticCountFailures=row['countMatches'] is False)
        if row['countMatches'] is False or row.get('analyticBoundaryMatches') is False:
            failures.append(row)
    checks.append(row)
report = {'geos': shapely.geos_version_string, 'shapely': shapely.__version__,
          'geometrySha256': hashlib.sha256((HERE / 'geometry.ndjson').read_bytes()).hexdigest(),
          'aggregate': {k:dict(v) for k,v in aggregate.items()}, 'checks':checks, 'invalids':invalids,
          'analyticFailures': failures,
          'scope': 'Original complete analytic controls plus independent GEOS individual validity and ring-partition comparison. Same real-data output is not truth; differing ring partitions are not automatically errors. Legacy whole pipeline changes extraction and permits labelled guarded repair; same-input graph lanes do not. Exact vertex differences and geometric differences are separate.'}
(HERE / 'audit.json').write_text(json.dumps(report, indent=2)+'\n')
print(json.dumps(report['aggregate'], indent=2))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
