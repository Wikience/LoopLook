#!/usr/bin/env python3
"""Independent broader correctness audit; never alters measured geometry."""
import ast
import collections
import hashlib
import json
import math
from pathlib import Path

import shapely
from shapely.geometry import Polygon, LineString, box, shape
from shapely.ops import unary_union, transform
from shapely.validation import explain_validity

HERE = Path(__file__).resolve().parent
# Reuse the exact independent barycentric/triangle/pixel oracle definitions from
# the prior audit, without executing that audit or overwriting its results.
reference = HERE.parent / 'pipeline/audit.py'
tree = ast.parse(reference.read_text())
names = {'polygons', 'current_grid', 'scalar_at', 'diamond', 'expected_boundaries', 'side_check', 'triangle_lines', 'pixel_region'}
# Preserve the original fixed-distance probe as a recorded diagnostic. Its
# offset can cross a second boundary near a critical level; the local probe
# below additionally bounds displacement by the tested edge length.
functions = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in names]
assert len(functions) == len(names)
exec(compile(ast.Module(body=functions, type_ignores=[]), str(reference), 'exec'), globals())
protocol = json.loads((HERE / 'cases.json').read_text())
result = json.loads((HERE / 'results.json').read_text())
assert result['complete']
cases = {c['id']: c for c in protocol['cases']}
lookup = {(r['case'], r['order'], r['method'], s['step']): s for r in result['results'] for s in r['states']}
methods = sorted({r['method'] for r in result['results']})
aggregate = {m: collections.Counter() for m in methods}
controls, support, pixel_checks, invalids, validity_disagreements = [], [], [], [], []
full_boundaries, full_shapes = {}, {}
fixed_side_check = side_check
local_probe = next(node for node in functions if node.name == 'side_check')
probe_source = ast.get_source_segment(reference.read_text(), local_probe)
probe_source = probe_source.replace('nx * 1e-5', 'nx * min(1e-5, length * 1e-3)').replace('ny * 1e-5', 'ny * min(1e-5, length * 1e-3)')
probe_source = probe_source.replace('max(1, abs(level), *(abs(v) for line in grid for v in line if v is not None)) * 1e-9', '32 * math.ulp(max(abs(level), *(abs(v) for line in grid for v in line if v is not None)))')
exec(compile(probe_source, 'independent-local-side-probe', 'exec'), globals())
# The frozen prediction overlooked that the left lobe touches x=0 at level 1.
# Below 1, its expansion meets the raster frame and joins the right lobe: the
# contour is open, not a bounded ring. Keep the manifest and raw check unchanged.
expectation_corrections = {c['id']: {'frozenRings': 1, 'correctedRings': 0,
    'reason': 'Negative delta expands the joined lobes across x=0. The level set has domain endpoints at (0, 4-abs(delta)) and (0, 4+abs(delta)), so there is no bounded loop.'}
    for c in cases.values() if c['family'] == 'critical-level-neighborhood' and c['oracle']['base'] == 'touching-positive' and c['oracle']['delta'] < 0}


def expected_for(c):
    oracle = c.get('oracle')
    if not oracle or oracle.get('delta', 0):
        return None
    expected = expected_boundaries({'id': oracle['base']})
    if expected is None:
        return None
    return [(transform(lambda x, y: (y, x), polygon) if oracle['transpose'] else polygon,
             above if oracle['scale'] > 0 else not above) for polygon, above in expected]


def boundary_check(polygons, expected):
    if expected is None:
        return None
    matched = [[i for i, (oracle, _) in enumerate(expected) if p.is_valid and p.equals(oracle)] for p in polygons]
    return len(polygons) == len(expected) and sorted(i for ids in matched for i in ids) == list(range(len(expected)))


# Mutation controls: the evaluator must distinguish equal area/edge union from
# the expected decomposition, missing boundaries, and wrong scalar-side claims.
expected = [(diamond(2, 4, 2), True), (diamond(6, 4, 2), True)]
a, b = [list(p.exterior.coords) for p, _ in expected]
figure8 = Polygon(a[:-1] + [a[0]] + b)
assert boundary_check([p for p, _ in expected], expected)
assert not boundary_check([figure8], expected)
assert not boundary_check([expected[0][0]], expected)
base = cases['touching-positive']
probe = side_check(a, base['grid'], base['level'])
assert probe['interiorAbove'] is True and probe['interiorAbove'] is not False

for line in (HERE / 'results-geometry.ndjson').open():
    row = json.loads(line)
    c, method = cases[row['case']], row['method']
    ps = polygons(row['features'])
    reasons = [explain_validity(p) for p in ps if not p.is_valid]
    target = lookup[(row['case'], row['order'], method, row['step'])]
    aggregate[method].update(states=1, polygonAppearances=len(ps), invalidPolygons=len(reasons), invalidStates=bool(reasons))
    if len(reasons) != target['invalid']:
        validity_disagreements.append({k: row[k] for k in ('case', 'order', 'method', 'step')} | {'jsts': target['invalid'], 'geos': len(reasons)})
    if reasons:
        invalids.append({k: row[k] for k in ('case', 'order', 'method', 'step')} | {'reasons': reasons})
    grid = current_grid(c, row)
    if method == 'contrek-native':
        expected_pixels = pixel_region(grid, c['level'])
        try:
            union = unary_union(ps)
            matches = union.equals(expected_pixels)
            difference = union.symmetric_difference(expected_pixels).area
            error = None
        except Exception as e:
            matches, difference, error = False, None, str(e)
        pixel_checks.append({k: row[k] for k in ('case', 'order', 'step')} | {'matches': matches, 'differenceArea': difference, 'error': error})
    if method == 'looplook' and c['kind'] == 'analytic-control':
        source = unary_union([LineString([(s['p1']['lon'], s['p1']['lat']), (s['p2']['lon'], s['p2']['lat'])]) for s in row['sourceSegments']])
        expected_lines = triangle_lines(grid, c['level'])
        empty_match = source.is_empty == expected_lines.is_empty
        distance = source.hausdorff_distance(expected_lines) if not source.is_empty and not expected_lines.is_empty else 0 if empty_match else None
        length_error = abs(source.length - expected_lines.length)
        match = empty_match and distance is not None and distance < 1e-9 and length_error < 1e-9
        support.append({k: row[k] for k in ('case', 'order', 'step')} | {'matches': match, 'hausdorff': distance, 'lengthError': length_error})
    complete_original = row['metadata']['coverage']['contextComplete'] and row['action'] in ('arrival', 'restore', 'identical-replacement')
    if complete_original:
        full_key = c['id'], row['order'], method, row['action']
        full_boundaries[full_key] = target['boundaryHash']
        full_shapes[full_key] = unary_union([p.boundary for p in ps])
    if c['kind'] == 'analytic-control' and complete_original and not method.endswith('-native'):
        expected = expected_for(c)
        count = c['expected'].get('rings')
        matches = boundary_check(ps, expected)
        probes = [side_check(list(p.exterior.coords), grid, c['level']) for p in ps if p.is_valid]
        side_matches = None
        if expected is not None:
            side_matches = bool(matches) and all(
                side_check(list(p.exterior.coords), grid, c['level'])['interiorAbove'] ==
                next(above for oracle, above in expected if p.equals(oracle)) for p in ps)
        controls.append({k: row[k] for k in ('case', 'order', 'step', 'method')} | {
            'family': c['family'], 'rings': len(ps), 'invalid': len(reasons),
            'frozenRingCountMatches': len(ps) == count if count is not None else None,
            'expectationCorrection': expectation_corrections.get(c['id']),
            'ringCountMatches': len(ps) == expectation_corrections.get(c['id'], {}).get('correctedRings', count) if count is not None else None,
            'fixedDistanceProbeViolations': sum(bool(p['offLevelProbes'] or p['sideConflicts'] or p['mixedInteriorSigns']) for p in [fixed_side_check(list(p.exterior.coords), grid, c['level']) for p in ps if p.is_valid]),
            'analyticBoundaryMatches': matches, 'boundaryAndBoundedSideMatches': side_matches,
            'scalarProbeViolations': sum(bool(p['offLevelProbes'] or p['sideConflicts'] or p['mixedInteriorSigns']) for p in probes),
            'unknownProbeRings': sum(p['unknownProbes'] > 0 for p in probes),
            'probes': probes})

metamorphic = []
for c in protocol['cases']:
    if c['family'] not in ('affine-scalar-metamorphism', 'tile-boundary-placement'):
        continue
    for method in methods:
        # Negative scaling exchanges upper/lower regions and domain closure;
        # native-region boundary equality is not the correct oracle there.
        if c.get('oracle', {}).get('scale', 1) < 0 and method.endswith('-native'):
            continue
        for order in protocol['orders']:
            base_key = c['oracle']['base'], order, method, 'arrival'
            key = c['id'], order, method, 'arrival'
            if base_key in full_boundaries and key in full_boundaries:
                a, b = full_shapes[key], full_shapes[base_key]
                distance = a.hausdorff_distance(b) if not a.is_empty and not b.is_empty else 0 if a.is_empty and b.is_empty else None
                metamorphic.append({'case': c['id'], 'base': c['oracle']['base'], 'method': method, 'order': order,
                                    'boundaryInvariant': full_boundaries[key] == full_boundaries[base_key],
                                    'boundaryHausdorff': distance, 'boundaryLengthError': abs(a.length - b.length)})

summary = {'geos': shapely.geos_version_string, 'shapely': shapely.__version__,
 'geometrySha256': hashlib.sha256((HERE / 'results-geometry.ndjson').read_bytes()).hexdigest(),
 'oracleSourceSha256': hashlib.sha256(reference.read_bytes()).hexdigest(),
 'mutationControls': {'rejectFigureEightInsteadOfTwoDiamonds': True, 'rejectMissingBoundary': True, 'distinguishBoundedScalarSide': True},
 'expectationCorrections': expectation_corrections,
 'probeCorrection': 'Fixed 1e-5 displacement crosses neighboring boundaries at tiny critical offsets. Keep those diagnostics; use min(1e-5, edgeLength*1e-3) for local probes and 32 scalar ULPs for uncertainty, including binary scale transforms. This does not certify all unsampled positions.',
 'aggregate': {k: dict(v) for k, v in aggregate.items()}, 'validityDisagreements': validity_disagreements,
 'invalidOutputs': invalids, 'analyticControls': controls, 'independentTriangleSupport': support,
 'independentPixelRegions': pixel_checks, 'metamorphic': metamorphic,
 'scope': 'Individual validity plus independent declared-model controls and exact positive-scalar/tile metamorphisms. No repair of stored output. Native region conventions are not identical to CONREC. Negative scaling changes native selected regions, so native boundary invariance is not asserted there. Real-data physical connectivity is unverified. Performance excluded.'}
(HERE / 'audit.json').write_text(json.dumps(summary, indent=2) + '\n')
print(json.dumps({'aggregate': summary['aggregate'], 'validityDisagreements': len(validity_disagreements),
 'analyticChecks': len(controls), 'analyticFailures': {m: sum(r['ringCountMatches'] is False or r['analyticBoundaryMatches'] is False or r['scalarProbeViolations'] > 0 for r in controls if r['method'] == m) for m in methods},
 'supportChecks': len(support), 'supportFailures': sum(not r['matches'] for r in support),
 'pixelChecks': len(pixel_checks), 'pixelFailures': sum(not r['matches'] for r in pixel_checks),
 'metamorphicChecks': len(metamorphic), 'metamorphicFailures': sum(not r['boundaryInvariant'] for r in metamorphic)}, indent=2))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
