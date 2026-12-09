#!/usr/bin/env python3
"""Independent GEOS geometry checks of the frozen DEM trial; no repairs."""
import collections
import gzip
import hashlib
import json
from pathlib import Path
import sys
import shapely
from shapely.geometry import Polygon

assert Polygon([(0, 0), (3, 0), (3, 2), (0, 2), (0, 0)]).is_valid
assert not Polygon([(0, 0), (3, 2), (0, 2), (3, 0), (0, 0)]).is_valid

folder = Path(sys.argv[1])
results = json.loads((folder / 'results.json').read_text())
assert results.get('completed'), 'Run has not completed'
root = Path(__file__).resolve().parents[2]
for name, expected in {**results['codeHashes'], **results['adapterHashes']}.items():
    assert hashlib.sha256((root / name).read_bytes()).hexdigest() == expected, name


def read(p):
    with gzip.open(p, 'rt') as stream:
        return json.load(stream)


def edge(a, b):
    return tuple(sorted((tuple(a), tuple(b))))


def keys(rings):
    return sorted(tuple(sorted(edge(r[i-1], r[i]) for i in range(1, len(r)))) for r in rings)


def graph_cycles(es):
    adjacency = collections.defaultdict(set)
    for a, b in es:
        adjacency[a].add(b)
        adjacency[b].add(a)
    degrees = {point: len(neighbors) for point, neighbors in adjacency.items()}
    seen, cycles = set(), []
    component_types = collections.Counter()
    for seed in adjacency:
        if seed in seen:
            continue
        stack, component = [seed], set()
        while stack:
            point = stack.pop()
            if point in component:
                continue
            component.add(point)
            stack.extend(adjacency[point] - component)
        seen.update(component)
        if all(degrees[v] == 2 for v in component):
            component_types['closed_degree_two_cycle'] += 1
            cycles.append(tuple(sorted({edge(v, n) for v in component for n in adjacency[v]})))
        elif all(degrees[v] <= 2 for v in component):
            component_types['open_path'] += 1
        else:
            component_types['branching'] += 1
    return degrees, component_types, sorted(cycles)


def inspect(rings):
    polygons = [Polygon(r) for r in rings]
    return {'rings': len(rings), 'invalid': sum(not p.is_valid for p in polygons),
            'zero_area': sum(p.area == 0 for p in polygons),
            'not_closed': sum(r[0] != r[-1] for r in rings)}


snapshots = []
for p in sorted(folder.glob('*.json.gz')):
    if p.name.endswith(('-full.json.gz', '-competitors.json.gz', '-reference.json.gz')):
        continue
    s = read(p)
    actual = inspect(s['rings'])
    assert actual['invalid'] == actual['zero_area'] == actual['not_closed'] == 0, p.name
    es = {edge(r[i-1], r[i]) for r in s['rings'] for i in range(1, len(r))}
    es.update(edge([v['p1']['lon'], v['p1']['lat']], [v['p2']['lon'], v['p2']['lat']]) for v in s['residual'])
    _, kinds, cycles = graph_cycles(es)
    cycle_agreement = cycles == keys(s['rings']) if not kinds['branching'] else None
    if cycle_agreement is not None and not s['row']['resourceLimited']:
        assert cycle_agreement, (p.name, 'missed independent degree-two cycles')
    snapshots.append({'file': p.name, **actual, 'independent_degree_two_cycle_agreement': cycle_agreement,
                      'component_types': dict(kinds)})
comparisons = []
for p in sorted(folder.glob('*-competitors.json.gz')):
    c = read(p)
    source = {edge([s['p1']['lon'], s['p1']['lat']], [s['p2']['lon'], s['p2']['lat']]) for s in c['source']}
    row = {'file': p.name, 'level': c['comparison']['level'], 'order': c['comparison']['order']}
    for method in ['looplook', 'gdal', 'd3']:
        rs = c[method]
        if rs is None:
            row[method] = {'status': 'unsupported-unknown-direction'}
            continue
        row[method] = {**inspect(rs), 'exact_ring_edge_agreement_with_looplook': keys(rs) == keys(c['looplook']),
                       'non_source_output_edges': sum(edge(r[i-1], r[i]) not in source for r in rs for i in range(1, len(r)))}
        if method != 'looplook':
            assert row[method]['exact_ring_edge_agreement_with_looplook'] == c['comparison'][method+'ExactRingAgreement']
    comparisons.append(row)
graphs = []
for p in sorted(folder.glob('level-*-full.json.gz')):
    c = read(p)
    es = {edge([s['p1']['lon'], s['p1']['lat']], [s['p2']['lon'], s['p2']['lat']]) for s in c['input']}
    degrees, component_types, cycles = graph_cycles(es)
    cycle_agreement = cycles == keys(c['rings']) if not component_types['branching'] else None
    if cycle_agreement is not None:
        assert cycle_agreement, 'LoopLook did not recover exact degree-two cycle components'
    open_ends = [point for point, degree in degrees.items() if degree == 1]
    interior_open_ends = [point for point in open_ends if point[0] not in (0, 1362) and point[1] not in (0, 1059)]
    graphs.append({'file': p.name, 'unique_edges': len(es), 'vertex_degree_histogram': dict(collections.Counter(degrees.values())),
                   'component_types': dict(component_types), 'independent_degree_two_cycle_agreement': cycle_agreement,
                   'open_endpoints': len(open_ends), 'interior_open_endpoints': interior_open_ends,
                   'branch_vertices_degree_above_two': sum(n > 2 for n in degrees.values()),
                   'full_looplook': inspect(c['rings']), 'full_residual_edges': len(c['residual'])})
references = []
for p in sorted(folder.glob('*-reference.json.gz')):
    c = read(p)
    references.append({'file': p.name, **inspect(c['rings']),
                       'exact_ring_agreement': c['row']['exactRingAgreement'],
                       'non_source_edges': c['row']['nonSourceEdges'],
                       'unaccounted_source_edges': c['row']['unaccountedSourceEdges']})
audit = {'geos': shapely.geos_version_string, 'shapely': shapely.__version__,
         'auditor_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
         'results_sha256': hashlib.sha256((folder/'results.json').read_bytes()).hexdigest(),
         'scope': 'Individual closed-ring validity and exact graph-edge agreement, not physical region/holes correctness. Native competitor unfinished fragments unavailable.',
         'snapshot_count': len(snapshots), 'polygon_appearances': sum(s['rings'] for s in snapshots),
         'snapshots': snapshots, 'comparisons': comparisons, 'reference_comparisons': references, 'full_graphs': graphs}
(folder/'geos_audit.json').write_text(json.dumps(audit, indent=2)+'\n')
print(json.dumps({k:v for k,v in audit.items() if k not in ['snapshots']}, indent=2))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
