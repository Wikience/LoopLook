#!/usr/bin/env python3
"""Independent exact graph-cycle and GEOS validation; no production graph helpers."""
import collections
import gzip
import hashlib
import json
from pathlib import Path

import shapely
from shapely.geometry import Polygon
from shapely.validation import explain_validity

HERE = Path(__file__).resolve().parent
sha = lambda b: hashlib.sha256(b).hexdigest()


def edge(a, b):
    return tuple(sorted((tuple(a), tuple(b))))


def graph_oracle(segments):
    endpoints = [(tuple((s['p1']['lon'], s['p1']['lat'])),
                  tuple((s['p2']['lon'], s['p2']['lat']))) for s in segments]
    adjacency = collections.defaultdict(list)
    for i, (a, b) in enumerate(endpoints):
        assert a != b
        adjacency[a].append(i)
        adjacency[b].append(i)
    assert len(set(edge(*p) for p in endpoints)) == len(endpoints)
    seen, components, all_cycles = set(), [], {}
    for first in adjacency:
        if first in seen:
            continue
        todo, vertices, source_edges = [first], [], set()
        seen.add(first)
        while todo:
            v = todo.pop()
            vertices.append(v)
            for e in adjacency[v]:
                source_edges.add(e)
                a, b = endpoints[e]
                w = b if a == v else a
                if w not in seen:
                    seen.add(w)
                    todo.append(w)
        terminals = sorted(v for v in vertices if len(adjacency[v]) != 2)
        visited, chains = set(), []

        def walk(v, e):
            points, ids = [v], []
            start = v
            while e not in visited:
                visited.add(e)
                ids.append(e)
                a, b = endpoints[e]
                v = b if a == v else a
                points.append(v)
                if v == start or len(adjacency[v]) != 2:
                    break
                e = next(k for k in adjacency[v] if k != e)
            chains.append((points, ids))

        for v in terminals:
            for e in adjacency[v]:
                if e not in visited:
                    walk(v, e)
        for e in sorted(source_edges):
            if e not in visited:
                walk(endpoints[e][0], e)
        assert visited == source_edges
        compressed = collections.defaultdict(list)
        for k, (points, ids) in enumerate(chains):
            compressed[points[0]].append((k, False))
            if points[0] != points[-1]:
                compressed[points[-1]].append((k, True))
        cycles, states, limited = {}, 0, False

        def dfs(start, current, used_vertices, used_chains, points, ids):
            nonlocal states, limited
            states += 1
            if states > 100000 or len(cycles) >= 10000:
                limited = True
                return
            for k, reverse in compressed[current]:
                if k in used_chains:
                    continue
                pp, ee = chains[k]
                if reverse:
                    pp, ee = list(reversed(pp)), list(reversed(ee))
                target = pp[-1]
                # Every elementary cycle is visited from its least terminal.
                if target < start:
                    continue
                new_points, new_ids = points + pp[1:], ids + ee
                if target == start:
                    if len(new_ids) >= 3:
                        cycles[tuple(sorted(new_ids))] = new_points
                elif target not in used_vertices:
                    dfs(start, target, used_vertices | {target}, used_chains | {k}, new_points, new_ids)
                if limited:
                    return

        for start in sorted(compressed):
            dfs(start, start, {start}, set(), [start], [])
            if limited:
                break
        counts = collections.Counter(e for key in cycles for e in key)
        exclusive = {key for key in cycles if all(counts[e] == 1 for e in key)}
        valid = {key for key, points in cycles.items() if Polygon(points).is_valid and Polygon(points).area > 0}
        index = len(components)
        for key, points in cycles.items():
            all_cycles[key] = {'component': index, 'points': points, 'valid': key in valid,
                               'edgeExclusive': key in exclusive, 'enumerationLimited': limited}
        components.append({'index': index, 'vertices': len(vertices), 'edges': len(source_edges),
                           'branchVertices': sum(len(adjacency[v]) > 2 for v in vertices),
                           'degreeOne': sum(len(adjacency[v]) == 1 for v in vertices),
                           'cycleRank': len(source_edges) - len(vertices) + 1,
                           'chains': len(chains), 'enumerationStates': states,
                           'enumerationLimited': limited, 'simpleCycles': len(cycles),
                           'validCycles': len(valid), 'exclusiveValidCycles': len(valid & exclusive),
                           'bounds': [min(v[0] for v in vertices), min(v[1] for v in vertices),
                                      max(v[0] for v in vertices), max(v[1] for v in vertices)],
                           'edgeIndices': sorted(source_edges) if any(len(adjacency[v]) > 2 for v in vertices) else None})
    return endpoints, adjacency, components, all_cycles


def calibration():
    rectangle = [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]
    crossing = [[0, 0], [2, 2], [0, 2], [2, 0], [0, 0]]
    assert Polygon(rectangle).is_valid and not Polygon(crossing).is_valid
    # Two triangles sharing a point plus an open tail: two edge-exclusive cycles.
    rr = [rectangle, [[0, 0], [-2, 0], [-1, -2], [0, 0]]]
    ee = [dict(p1=dict(lon=a[0], lat=a[1]), p2=dict(lon=b[0], lat=b[1]))
          for ring in rr for a, b in zip(ring, ring[1:])]
    ee.append(dict(p1=dict(lon=0, lat=0), p2=dict(lon=0, lat=-3)))
    _, _, _, cc = graph_oracle(ee)
    assert len(cc) == 2 and all(c['valid'] and c['edgeExclusive'] for c in cc.values())
    # Theta: three competing cycles, no edge-exclusive cycle.
    paths = [[[0, 0], [1, y], [2, 0]] for y in [-1, 0, 1]]
    ee = [dict(p1=dict(lon=a[0], lat=a[1]), p2=dict(lon=b[0], lat=b[1]))
          for pp in paths for a, b in zip(pp, pp[1:])]
    _, _, _, cc = graph_oracle(ee)
    assert len(cc) == 3 and not any(c['edgeExclusive'] for c in cc.values())
    return {'validRectangle': True, 'invalidCrossing': True,
            'twoTouchingCyclesWithTail': True, 'thetaThreeConflictingCycles': True}


if __name__ == '__main__':
    controls = calibration()
    completed = json.loads((HERE / 'completed.json').read_text())
    selection = json.loads((HERE / 'selection.json').read_text())
    assert sha((HERE.parent / 'USGS_n59w135_native_zero_free_1363x1060.tif').read_bytes()) == selection['sourceSHA256']
    assert sha((HERE / 'PROTOCOL.md').read_bytes()) == selection['protocolSHA256']
    provenance = json.loads((HERE / 'provenance.json').read_text())
    for name, digest in provenance['hashes'].items():
        assert sha((HERE / 'source_snapshot' / name).read_bytes()) == digest
    rows, branch_geometry = [], []
    totals = collections.Counter()
    for file_record in completed['files']:
        filename = HERE / file_record['file']
        assert sha(filename.read_bytes()) == file_record['sha256']
        data = json.loads(gzip.decompress(filename.read_bytes()))
        endpoints, adjacency, components, cycles = graph_oracle(data['source'])
        assert dict(collections.Counter(map(len, adjacency.values()))) == {int(k): v for k, v in data['graph']['degrees'].items()}
        assert len(components) == len(data['graph']['components'])
        lookup = {edge(*p): i for i, p in enumerate(endpoints)}
        eligible = {k for k, c in cycles.items() if c['valid'] and c['edgeExclusive'] and not c['enumerationLimited']}
        valid_cycles = {k for k, c in cycles.items() if c['valid']}
        comparisons = []
        for run in data['runs']:
            outputs = {}
            for method, rings in run['geometry'].items():
                if rings is None:
                    outputs[method] = {'unsupportedUnknownDirection': data['unknownDirection']}
                    totals['unsupportedMethodRuns'] += 1
                    continue
                found, invalid, unsupported = [], [], []
                for i, ring in enumerate(rings):
                    assert ring[0] == ring[-1]
                    ids = []
                    for a, b in zip(ring, ring[1:]):
                        key = edge(a, b)
                        if key not in lookup:
                            unsupported.append([i, a, b])
                        else:
                            ids.append(lookup[key])
                    found.append(tuple(sorted(ids)))
                    poly = Polygon(ring)
                    if not poly.is_valid or poly.area <= 0:
                        invalid.append({'ring': i, 'reason': explain_validity(poly), 'area': poly.area})
                assert not unsupported
                found_set = set(found)
                outputs[method] = {'rings': len(rings), 'invalid': invalid,
                                   'duplicateRingSignatures': len(found) - len(found_set),
                                   'missingExclusiveValidCycles': [list(k) for k in sorted(eligible - found_set)],
                                   'emittedNotSimpleSourceCycle': [i for i, k in enumerate(found) if k not in valid_cycles],
                                   'matchedValidSimpleCycles': len(found_set & valid_cycles),
                                   'exactAllSimpleCyclePartition': found_set == valid_cycles and len(found) == len(valid_cycles)}
                totals['ringsValidated'] += len(rings)
                totals['invalidRings'] += len(invalid)
            ll_keys = {tuple(sorted(lookup[edge(a, b)] for a, b in zip(r, r[1:]))) for r in run['geometry']['looplook']}
            advantage = {}
            for method in ['gdal', 'gdalSplit', 'd3', 'd3Split']:
                if run['geometry'][method] is None:
                    advantage[method] = None
                    continue
                other = {tuple(sorted(lookup[edge(a, b)] for a, b in zip(r, r[1:]))) for r in run['geometry'][method]}
                advantage[method] = [list(k) for k in sorted((ll_keys & eligible) - other)]
                totals[method + 'MissingRecoveredLoopAppearances'] += len(advantage[method])
            comparisons.append({'order': run['order'], 'outputs': outputs, 'looplookRecoversCompetitorMissingEligibleCycles': advantage})
            totals['runs'] += 1
            totals['looplookResourceLimited'] += run['looplookDiagnostics']['exploration']['resourceLimited']
        branches = [c for c in components if c['branchVertices']]
        totals['levels'] += 1
        totals['branchComponents'] += len(branches)
        totals['branchVertices'] += sum(c['branchVertices'] for c in branches)
        totals['enumerationLimitedComponents'] += sum(c['enumerationLimited'] for c in components)
        branch_geometry.append({'level': data['level'], 'index': data['index'], 'components': branches,
                                'cycles': [{'edgeIndices': list(k), **c} for k, c in cycles.items()
                                           if components[c['component']]['branchVertices']]})
        row = {'level': data['level'], 'index': data['index'], 'sourceEdges': len(endpoints),
               'degrees': dict(collections.Counter(map(len, adjacency.values()))),
               'unknownDirection': data['unknownDirection'], 'duplicateIncidences': data['duplicateIncidences'],
               'components': len(components), 'branchComponents': branches,
               'validSimpleCycles': len(valid_cycles), 'eligibleEdgeExclusiveValidCycles': len(eligible),
               'enumerationLimitedComponents': sum(c['enumerationLimited'] for c in components),
               'comparisons': comparisons}
        rows.append(row)
        print(data['index'], data['level'], 'cycles', len(cycles), 'branches', len(branches), flush=True)
    (HERE / 'branch_cycles.json.gz').write_bytes(gzip.compress(json.dumps(branch_geometry).encode()))
    result = {'complete': True, 'auditorSHA256': sha(Path(__file__).read_bytes()),
              'shapely': shapely.__version__, 'geos': shapely.geos_version_string,
              'calibration': controls, 'totals': dict(totals), 'levels': rows,
              'scope': 'Independent exact source graph cycle enumeration and GEOS ring validity, not independent raster extraction or physical region truth.'}
    (HERE / 'audit.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result['totals'], indent=2))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
