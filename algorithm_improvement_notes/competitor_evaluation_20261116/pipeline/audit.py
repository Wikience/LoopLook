#!/usr/bin/env python3
"""Independent GEOS and analytic checks. Never modifies measured output."""
import collections
import hashlib
import json
import math
from pathlib import Path

import shapely
from shapely.geometry import Polygon, LineString, box, shape
from shapely.ops import unary_union
from shapely.validation import explain_validity

HERE = Path(__file__).resolve().parent
protocol = json.loads((HERE.parent / 'cases.json').read_text())
results = json.loads((HERE / 'results.json').read_text())
assert results['complete']
cases = {c['id']: c for c in protocol['cases']}
lookup = {(r['case'], r['order'], r['method'], s['step']): s
          for r in results['results'] for s in r['states']}
aggregate = collections.defaultdict(collections.Counter)
errors, controls, pixel_checks, support_checks = [], [], [], []


def polygons(features):
    return [Polygon(p[0], p[1:]) for f in features
            for p in ([f['geometry']['coordinates']] if f['geometry']['type'] == 'Polygon'
                      else f['geometry']['coordinates'] if f['geometry']['type'] == 'MultiPolygon'
                      else [])]


def current_grid(c, row):
    grid = [v[:] for v in c['grid']]
    z = c['tileSize']
    pairs = [(y // z, x // z) for y in range(0, len(grid), z)
             for x in range(0, len(grid[0]), z)]
    if row['action'] == 'replace':
        i, j = pairs[len(pairs) // 2]
        span = max(map(max, grid)) - min(map(min, grid))
        for y in range(i * z, min((i + 1) * z, len(grid))):
            for x in range(j * z, min((j + 1) * z, len(grid[0]))):
                grid[y][x] += span * .3 or 1
    for key in row['metadata']['coverage']['missingTileKeys']:
        i, j = map(int, key.split(','))
        for y in range(i * z, min((i + 1) * z, len(grid))):
            for x in range(j * z, min((j + 1) * z, len(grid[0]))):
                grid[y][x] = None
    return grid


def scalar_at(grid, point):
    # Barycentric evaluation of four triangles, independent of CONREC extraction
    # and LoopLook's stored aboveLeft evidence. Same explicitly declared model.
    x, y = point
    r, c = math.floor(y), math.floor(x)
    if r < 0 or c < 0 or r + 1 >= len(grid) or c + 1 >= len(grid[0]):
        return None
    z = [grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]]
    if None in z:
        return None
    corners = [(c, r), (c + 1, r), (c + 1, r + 1), (c, r + 1)]
    d = (c + .5, r + .5)
    mean = sum(z) / 4
    for i, a in enumerate(corners):
        b = corners[(i + 1) % 4]
        denominator = (b[1] - d[1]) * (a[0] - d[0]) + (d[0] - b[0]) * (a[1] - d[1])
        u = ((b[1] - d[1]) * (x - d[0]) + (d[0] - b[0]) * (y - d[1])) / denominator
        v = ((d[1] - a[1]) * (x - d[0]) + (a[0] - d[0]) * (y - d[1])) / denominator
        w = 1 - u - v
        if min(u, v, w) >= -1e-12:
            return u * z[i] + v * z[(i + 1) % 4] + w * mean
    raise AssertionError('No triangle contains point')


def diamond(x, y, radius):
    return Polygon([(x - radius, y), (x, y - radius),
                    (x + radius, y), (x, y + radius)])


def expected_boundaries(c):
    name = c['id']
    if name in ('touching-positive', 'touching-negative', 'shifted-positive'):
        shift = 1 if name == 'shifted-positive' else 0
        return [(diamond(x + shift, 4, 2), name != 'touching-negative') for x in (2, 6)]
    if name in ('nested-annulus', 'inverted-annulus'):
        inverted = name == 'inverted-annulus'
        return [(diamond(6, 6, 5), not inverted), (diamond(6, 6, 3), inverted)]
    return None


def side_check(ring, grid, level):
    area2 = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:]))
    signs, unknown, mismatch, zero_error = set(), 0, 0, 0
    tolerance = max(1, abs(level), *(abs(v) for line in grid for v in line if v is not None)) * 1e-9
    for a, b in zip(ring, ring[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy)
        if length == 0:
            continue
        orientation = 1 if area2 > 0 else -1
        nx, ny = -dy / length * orientation, dx / length * orientation
        for t in (.25, .5, .75):
            mid = (a[0] + t * dx, a[1] + t * dy)
            value = scalar_at(grid, mid)
            if value is None:
                unknown += 1
                continue
            zero_error += abs(value - level) > tolerance
            inside = scalar_at(grid, (mid[0] + nx * 1e-5, mid[1] + ny * 1e-5))
            outside = scalar_at(grid, (mid[0] - nx * 1e-5, mid[1] - ny * 1e-5))
            if inside is None or outside is None or abs(inside - level) < tolerance or abs(outside - level) < tolerance:
                unknown += 1
            elif (inside > level) == (outside > level):
                mismatch += 1
            else:
                signs.add(inside > level)
    return {'interiorAbove': next(iter(signs)) if len(signs) == 1 else None,
            'sideConflicts': mismatch, 'mixedInteriorSigns': len(signs) > 1,
            'unknownProbes': unknown, 'offLevelProbes': zero_error}


def triangle_lines(grid, level):
    output = []
    for r in range(len(grid) - 1):
        for c in range(len(grid[0]) - 1):
            z = [grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]]
            if None in z:
                continue
            corners = [(c, r), (c + 1, r), (c + 1, r + 1), (c, r + 1)]
            for i in range(4):
                values = [z[i], z[(i + 1) % 4], sum(z) / 4]
                points = [corners[i], corners[(i + 1) % 4], (c + .5, r + .5)]
                if all(v == level for v in values):
                    continue
                hits = []
                for j in range(3):
                    k = (j + 1) % 3
                    if values[j] == level and points[j] not in hits:
                        hits.append(points[j])
                    if (values[j] < level < values[k]) or (values[k] < level < values[j]):
                        t = (level - values[j]) / (values[k] - values[j])
                        p = tuple(points[j][d] + t * (points[k][d] - points[j][d]) for d in (0, 1))
                        if p not in hits:
                            hits.append(p)
                assert len(hits) <= 2
                if len(hits) == 2:
                    output.append(LineString(hits))
    return unary_union(output)


def pixel_region(grid, level):
    # Independent horizontal runs of selected unit squares, not Contrek traces.
    rectangles = []
    for y, row in enumerate(grid):
        start = None
        for x in range(len(row) + 1):
            selected = x < len(row) and row[x] is not None and row[x] >= level
            if selected and start is None:
                start = x
            if start is not None and not selected:
                rectangles.append(box(start, y, x, y + 1))
                start = None
    return unary_union(rectangles)


for line in (HERE / 'results-geometry.ndjson').open():
    row = json.loads(line)
    c = cases[row['case']]
    method = row['method']
    ps = polygons(row['features'])
    invalid = [explain_validity(p) for p in ps if not p.is_valid]
    target = lookup[(row['case'], row['order'], method, row['step'])]
    assert len(invalid) == target['invalid'], (row['case'], method, row['step'], 'JSTS/GEOS disagreement')
    aggregate[method].update(states=1, polygons=len(ps), invalidPolygons=len(invalid), statesWithInvalid=bool(invalid))
    if invalid:
        errors.append({k: row[k] for k in ('case', 'order', 'step', 'method')} | {'errors': invalid})
    grid = current_grid(c, row)
    if method == 'contrek-native':
        expected = pixel_region(grid, c['level'])
        union = unary_union(ps)
        difference = union.symmetric_difference(expected).area
        matches = union.equals(expected)
        pixel_checks.append({k: row[k] for k in ('case', 'order', 'step')} | {'matches': matches, 'symmetricDifferenceArea': difference})
        assert matches, (row['case'], row['order'], row['step'], 'native pixel region disagrees')
    if method == 'looplook' and c['kind'] == 'analytic-control':
        actual_lines = []
        for feature in row['features']:
            g = feature['geometry']
            actual_lines.extend([LineString(g['coordinates'])] if g['type'] == 'LineString'
                                else [LineString(r) for r in g['coordinates']])
        actual = unary_union(actual_lines)
        expected = triangle_lines(grid, c['level'])
        empty_match = actual.is_empty == expected.is_empty
        # Floating arithmetic may differ; tolerance is only an independent audit,
        # never applied to the stored geometry or used to join source endpoints.
        distance = actual.hausdorff_distance(expected) if not actual.is_empty and not expected.is_empty else 0 if empty_match else None
        length_error = abs(actual.length - expected.length)
        match = empty_match and (distance is not None and distance < 1e-9) and length_error < 1e-9
        support_checks.append({k: row[k] for k in ('case', 'order', 'step')} | {'matches': match, 'hausdorff': distance, 'lengthError': length_error})
        assert match, (row['case'], row['order'], row['step'], 'owned-cell extraction disagrees with independent triangles')
    original_complete = row['metadata']['coverage']['contextComplete'] and row['action'] in ('arrival', 'restore', 'identical-replacement')
    if c['kind'] == 'analytic-control' and original_complete and not method.endswith('-native'):
        expected = expected_boundaries(c)
        probes = [side_check(list(p.exterior.coords), grid, c['level']) for p in ps if p.is_valid]
        known_count = c['expected'].get('rings')
        ring_count_matches = len(ps) == known_count if known_count is not None else None
        matches = None
        side_matches = None
        if expected is not None:
            matched = [[i for i, (oracle, above) in enumerate(expected) if p.is_valid and p.equals(oracle)] for p in ps]
            matches = len(ps) == len(expected) and sorted(i for ids in matched for i in ids) == list(range(len(expected)))
            side_matches = matches and all(side_check(list(p.exterior.coords), grid, c['level'])['interiorAbove'] == expected[ids[0]][1] for p, ids in zip(ps, matched))
        controls.append({k: row[k] for k in ('case', 'order', 'step', 'method')} | {
            'ringCountMatchesDeclaredModel': ring_count_matches, 'exactAnalyticBoundariesMatch': matches,
            'expectedBoundedScalarSideMatches': side_matches, 'scalarProbes': probes,
            'plateauCaveat': 'No unique one-dimensional boundary' if c['id'] == 'flat-on-level' else None})
        if method == 'looplook':
            assert not invalid
            if known_count is not None:
                assert ring_count_matches, (c['id'], 'bounded ring count')
            if expected is not None:
                assert matches and side_matches, (c['id'], 'independent geometry/side oracle')
            assert all(not p['offLevelProbes'] and not p['sideConflicts'] and not p['mixedInteriorSigns'] for p in probes)

summary = {'createdBy': 'Shapely ' + shapely.__version__, 'geos': shapely.geos_version_string,
           'geometrySha256': hashlib.sha256((HERE / 'results-geometry.ndjson').read_bytes()).hexdigest(),
           'aggregate': dict(aggregate), 'invalidOutputs': errors, 'analyticControls': controls,
           'independentAnalyticSupport': support_checks, 'independentPixelRegions': pixel_checks,
           'scope': 'Individual polygon validity; analytic source extraction, exact diamond boundaries and independent bounded scalar-side probes; native Contrek pixel-union oracle at every state. Native extractor conventions are not judged against CONREC as if the interpolation models were identical. Real ERA5 connectivity is NOT independently certified. Boolean union is used only as an additional pixel-region comparison, never to conceal invalid native rings or repair stored output.'}
(HERE / 'audit.json').write_text(json.dumps(summary, indent=2) + '\n')
print(json.dumps({'aggregate': dict(aggregate), 'analyticChecks': len(controls),
                  'supportChecks': len(support_checks), 'pixelChecks': len(pixel_checks)}, indent=2))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
