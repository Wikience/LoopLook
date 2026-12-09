"""Outside timed region: independent GEOS validity, support equality and summaries."""
import collections
import hashlib
import json
import pathlib
import statistics
from shapely.geometry import Polygon
from shapely.validation import explain_validity

HERE = pathlib.Path(__file__).resolve().parent
data = json.loads((HERE / 'results.json').read_text())
assert data['complete'] and data['repetitions'] == 5 and data['warmups'] == 1
runs = data['results']
assert len(runs) == 72

def edge(a, b):
    return tuple(sorted((tuple(a), tuple(b))))

def source(row):
    return {edge((s['p1']['lon'], s['p1']['lat']), (s['p2']['lon'], s['p2']['lat'])) for s in row['sourceSegments']}

def canonical(ring):
    vertices = [tuple(p) for p in ring[:-1]]
    if not vertices:
        return ()
    minimum = min(vertices)
    return min(tuple(d[i:] + d[:i]) for d in (vertices, vertices[::-1]) for i in range(len(d)) if d[i] == minimum)

def decomposition(row):
    rings, lines = [], []
    for f in row['features']:
        g = f['geometry']
        if g['type'] == 'Polygon':
            rings.extend(canonical(r) for r in g['coordinates'])
        elif g['type'] == 'LineString':
            line = tuple(tuple(p) for p in g['coordinates'])
            lines.append(min(line, line[::-1]))
        else:
            raise AssertionError(g['type'])
    return tuple(sorted(rings)), tuple(sorted(lines))

records = {}
invalid_examples = []
appearances = collections.Counter()
source_mismatches = []
direction_mismatches = []
edge_failures = []
validation_disagreements = []
validity = collections.Counter()
for line in (HERE / 'results-geometry.ndjson').open():
    row = json.loads(line)
    key = (row['case'], row['order'], row['step'])
    method = row['method']
    records.setdefault(key, {})[method] = row
    source_edges = source(row)
    published = set()
    invalid = 0
    for f in row['features']:
        g = f['geometry']
        if g['type'] == 'Polygon':
            poly = Polygon(g['coordinates'][0], g['coordinates'][1:])
            appearances[method] += 1
            if not poly.is_valid:
                invalid += 1
                invalid_examples.append({'case': row['case'], 'order': row['order'], 'step': row['step'], 'method': method, 'reason': explain_validity(poly)})
            lines = g['coordinates']
        else:
            lines = [g['coordinates']]
        for points in lines:
            published.update(edge(a, b) for a, b in zip(points, points[1:]))
    validity[method] += bool(invalid)
    if published != source_edges:
        edge_failures.append({'key': key, 'method': method, 'missing': len(source_edges - published), 'invented': len(published - source_edges)})
    recorded = next(r for r in runs if (r['case'], r['order'], r['method']) == (*key[:2], method))['states'][key[2]-1]
    if invalid != recorded['invalid']:
        validation_disagreements.append({'key': key, 'method': method, 'geosInvalid': invalid, 'jstsInvalid': recorded['invalid']})

differences = collections.Counter()
for key, group in records.items():
    assert len(group) == 3
    baseline = group['looplook']
    # Check exact native edges and the side evidence supplied to each adapter.
    def directed(row):
        return sorted(json.dumps(s, sort_keys=True) for s in row['sourceSegments'])
    for method, row in group.items():
        if source(row) != source(baseline):
            source_mismatches.append({'key': key, 'method': method})
        if directed(row) != directed(baseline):
            direction_mismatches.append({'key': key, 'method': method})
        if decomposition(row) != decomposition(baseline):
            differences[method] += 1

def stats(values):
    return {'median': statistics.median(values), 'min': min(values), 'max': max(values), 'n': len(values)}

summary = {}
methods = sorted({r['method'] for r in runs})
for method in methods:
    chosen = [r for r in runs if r['method'] == method]
    states = [s for r in chosen for s in r['states']]
    trials = [t for r in chosen for t in r['trials']]
    summary[method] = {
        'sequenceOrders': len(chosen), 'states': len(states), 'measuredSequenceRuns': len(trials),
        'measuredUpdates': sum(len(t['steps']) for t in trials),
        'invalidStates': validity[method], 'polygonAppearances': appearances[method],
        'differentDecompositionFromLoopLook': differences[method],
        'resourceLimitedStates': sum(bool(s['resourceLimited']) for s in states),
        'unorientableStates': sum(bool(s.get('unorientableInputEdges')) for s in states),
        'restorationExact': sum(r['restorationExact'] for r in chosen),
        'identicalReplacementExact': sum(r['identicalReplacementExact'] for r in chosen),
        'arrivalMatchesFirstOrder': sum(r['arrivalMatchesFirstOrder'] for r in chosen if r['order'] != 'row-major'),
        'repeatDifferences': sum(len(r.get('repeatDifferences', [])) for r in chosen),
        'accountingFailedStates': sum(any(s['accounting'][k] for k in ('omittedFromAllOutput','inventedInAllOutput')) for s in states),
        'timingByCase': {},
        'totalCorpusUpdateMsByRep': stats([sum(t['totalUpdateToSerializationMs'] for r in chosen for t in r['trials'] if t['rep'] == rep) for rep in range(5)]),
    }
    for case in sorted({r['case'] for r in chosen}):
        ts = [t for r in chosen if r['case'] == case for t in r['trials']]
        row = {'updateMs': stats([t['totalUpdateToSerializationMs'] for t in ts]),
               'lifecycleMs': stats([t['setupMs']+t['totalUpdateToSerializationMs']+t['teardownMs'] for t in ts]),
               'snapshotMs': stats([sum(s['snapshotMs'] for s in t['steps']) for t in ts])}
        if method == 'gdal-merger-split':
            row['nativeInsertionMs'] = stats([sum(s['nativeInsertionMs'] for s in t['steps']) for t in ts])
            row['bridgeRequestMs'] = stats([sum(s['bridgeRequestMs'] for s in t['steps']) for t in ts])
            row['bridgeMinusInsertionMs'] = stats([sum(s['bridgeRequestMs']-s['nativeInsertionMs'] for s in t['steps']) for t in ts])
        summary[method]['timingByCase'][case] = row

report = {'inputSha256': hashlib.sha256((HERE/'cases.json').read_bytes()).hexdigest(),
          'matchedStates': len(records), 'supportMismatches': source_mismatches,
          'sideEvidenceMismatches': direction_mismatches,
          'edgeAccountingFailures': edge_failures, 'geosJstsDisagreements': validation_disagreements,
          'invalidExamples': invalid_examples, 'methods': summary}
(HERE/'summary.json').write_text(json.dumps(report, indent=2)+'\n')
print(json.dumps({k: {p:v for p,v in x.items() if p != 'timingByCase'} for k,x in summary.items()}, indent=2))
print('Support mismatches:', len(source_mismatches), 'evidence mismatches:', len(direction_mismatches), 'edge failures:', len(edge_failures), 'GEOS/JSTS disagreements:', len(validation_disagreements))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
