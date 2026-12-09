#!/usr/bin/env python3
"""Derive compact tables and a labelled, post-selected diagnostic, not new trials."""
import collections
import csv
import gzip
import hashlib
import json
import struct
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sha = lambda b: hashlib.sha256(b).hexdigest()
audit = json.loads((HERE / 'audit.json').read_text())
branches = json.loads(gzip.decompress((HERE / 'branch_cycles.json.gz').read_bytes()))
selection = json.loads((HERE / 'selection.json').read_text())
provenance = json.loads((HERE / 'provenance.json').read_text())


def edge(a, b):
    return tuple(sorted((tuple(a), tuple(b))))


methods = ['looplook', 'gdal', 'gdalSplit', 'd3', 'd3Split']
with (HERE / 'counts.csv').open('w') as f:
    writer = csv.writer(f)
    writer.writerow(['index', 'metres', 'sourceEdges', 'degree1', 'degree2', 'degree4',
                     'independentCycles', 'order', *methods, 'gdalSplitMissing', 'd3SplitMissing'])
    for level in audit['levels']:
        for comparison in level['comparisons']:
            writer.writerow([level['index'], level['level'], level['sourceEdges'],
                             *[level['degrees'].get(str(d), 0) for d in [1, 2, 4]],
                             level['validSimpleCycles'], comparison['order'],
                             *[comparison['outputs'][m].get('rings') for m in methods],
                             *[len(comparison['looplookRecoversCompetitorMissingEligibleCycles'][m] or [])
                               for m in ['gdalSplit', 'd3Split']]])

# Post-hoc diagnostic only: first selected level where both SPLIT comparators
# miss an eligible cycle in every tested order. Does not alter finite selection.
target_level = next(l for l in audit['levels'] if all(
    all(c['looplookRecoversCompetitorMissingEligibleCycles'][m] for m in ['gdalSplit', 'd3Split'])
    for c in l['comparisons']))
index = target_level['index']
data = json.loads(gzip.decompress((HERE / f'level-{index:02d}.json.gz').read_bytes()))
key = target_level['comparisons'][0]['looplookRecoversCompetitorMissingEligibleCycles']['gdalSplit'][0]
cycle = next(c for c in branches[index]['cycles'] if c['edgeIndices'] == key)
component = next(c for c in branches[index]['components'] if c['index'] == cycle['component'])
source = data['source']
cycle_edges = {edge((source[i]['p1']['lon'], source[i]['p1']['lat']),
                    (source[i]['p2']['lon'], source[i]['p2']['lat'])) for i in key}
boundary_encoding = json.dumps(sorted(cycle_edges), separators=(',', ':')).encode()
# Six-by-six original sample context around this tiny ring; never evaluated as
# a replacement for the full-window trial. Global coordinates remain unchanged.
x0, y0 = int(min(p[0] for p in cycle['points'])) - 1, int(min(p[1] for p in cycle['points'])) - 1
width = int(max(p[0] for p in cycle['points'])) + 3 - x0
height = int(max(p[1] for p in cycle['points'])) + 3 - y0
source_tif = HERE.parent / 'USGS_n59w135_native_zero_free_1363x1060.tif'
loader = subprocess.run(['/usr/bin/python3', '-c', '''import sys
from osgeo import gdal
assert sys.byteorder == 'little'
d=gdal.Open(sys.argv[1]); x,y,w,h=map(int,sys.argv[2:])
sys.stdout.buffer.write(d.GetRasterBand(1).ReadRaster(x,y,w,h,buf_type=gdal.GDT_Float32))''',
                         str(source_tif), str(x0), str(y0), str(width), str(height)],
                        capture_output=True, check=True, env={'PYTHONNOUSERSITE': '1'})
values = list(struct.unpack('<' + str(width * height) + 'f', loader.stdout))
grid = [values[i * width:(i + 1) * width] for i in range(height)]
for segment in (source[i] for i in key):
    r, c = segment['cellLat'] - y0, segment['cellLon'] - x0
    assert segment['z'] == [grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]]
outputs = []
for comparison, run in zip(target_level['comparisons'], data['runs']):
    methods_out = {}
    for method, rings in run['geometry'].items():
        found = []
        for i, ring in enumerate(rings or []):
            ee = {edge(a, b) for a, b in zip(ring, ring[1:])}
            if cycle_edges & ee:
                found.append({'ringIndex': i, 'points': ring,
                              'exactCycleBoundary': ee == cycle_edges,
                              'targetEdgesInClosedCallback': len(ee & cycle_edges)})
        methods_out[method] = {'fullWindowRings': len(rings) if rings is not None else None,
                               'closedRingsTouchingTargetCycle': found}
    outputs.append({'order': run['order'], 'outputs': methods_out})
target = {'scope': 'POST-SELECTED DIAGNOSTIC from full-window results, not a crop benchmark or additional independent sample.',
          'selectionRule': 'Lowest selected level where both split comparators miss an eligible cycle in all three orders.',
          'level': data['level'], 'fullWindowFile': f'level-{index:02d}.json.gz',
          'sourceSHA256': selection['sourceSHA256'],
          'criticalLevelSelection': data['selection'], 'component': component,
          'componentSourceSegments': [source[i] for i in component['edgeIndices']],
          'independentCycle': cycle,
          'boundarySHA256': sha(boundary_encoding),
          'boundaryHashEncoding': 'Python JSON compact separators of numerically sorted undirected coordinate endpoint pairs; integers from source JSON remain integers.',
          'sampleContext': {'scope': 'Display/context only. Unchanged Float32 source samples; no new contour run.',
                            'pixelWindowXYWH': [x0, y0, width, height],
                            'globalGridOffsets': {'row': y0, 'column': x0},
                            'rows': grid, 'sampleFloat32LEsha256': sha(loader.stdout),
                            'parentGeotransform': json.loads((HERE.parent / 'manifest.json').read_text())['geotransform'],
                            'coordinateContract': 'All contour coordinates remain (column,row) in the original full window, row increasing south. Source sample geographic centres require +0.5 pixel offsets before geotransform.'},
          'outputsFromFullWindowRuns': outputs}
(HERE / 'targeted_65m_component.json.gz').write_bytes(gzip.compress(json.dumps(target).encode()))

# Supplemental snapshots do not replace the original run's source manifest.
supplement = [ROOT / 'algorithm_improvement_notes/competitor_evaluation_20261116/gdal_segment_adapter.cpp',
              ROOT / 'algorithm_improvement_notes/competitor_evaluation_20261116/build_gdal_adapter.sh',
              ROOT / 'vendor/d3/node_modules/d3-contour/package.json',
              HERE / 'summarize.py']
hashes = {}
for file in supplement:
    relative = file.relative_to(ROOT)
    dest = HERE / 'source_snapshot' / relative
    dest.parent.mkdir(parents=True, exist_ok=True)
    content = file.read_bytes()
    if dest.exists():
        assert dest.read_bytes() == content
    else:
        dest.write_bytes(content)
    hashes[str(relative)] = sha(content)
drift = {name: sha((ROOT / name).read_bytes()) != digest
         for name, digest in provenance['hashes'].items()}
assert not any(drift.values()), drift
result = {'supplementalSourceHashes': hashes, 'originalRunSourceDriftAtCompletion': drift,
          'artifacts': {name: sha((HERE / name).read_bytes()) for name in
                        ['PROTOCOL.md', 'selection.json', 'provenance.json', 'completed.json',
                         'audit.json', 'branch_cycles.json.gz', 'counts.csv', 'targeted_65m_component.json.gz']}}
(HERE / 'evidence_manifest.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps({'targetIndex': index, 'targetLevel': target['level'],
                  'targetCycleEdges': len(key), 'componentEdges': component['edges'],
                  'sampleContextXYWH': [x0, y0, width, height],
                  'boundarySHA256': target['boundarySHA256'], 'artifacts': result['artifacts']}, indent=2))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
