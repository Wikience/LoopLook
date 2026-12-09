#!/usr/bin/env node
// Focused full-resolution check, not the complete 39-level evaluation or a
// scientific ground-truth oracle. No repair, normalization or downsampling.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const Conrec = require('../../../src/core/conrec');
const Replay = require('../../../src/core/loopLook');
const Persistent = require('../../../src/core/incrementalLoopLook');
const { loadGrid, shuffled } = require('./full_grid_evaluation');
const output = process.argv[2];
if (!output || fs.existsSync(output)) throw new Error('Provide a NEW output directory');
fs.mkdirSync(output, { recursive: true });
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const write = (file, data) => fs.writeFileSync(path.join(output, file), JSON.stringify(data) + '\n');
const signature = r => JSON.stringify({ candidates: r.candidates.map(c => [c.id, c.status]).sort(),
  residual: r.residualSegments.map(s => s.id).sort() });
const geometryKey = (level, a, b) => JSON.stringify([level, ...[JSON.stringify(a), JSON.stringify(b)].sort()]);
function geojson(result) {
  const features = [
    ...result.rings.map(r => ({ type: 'Feature', properties: { level: r.level, status: r.status },
      geometry: { type: 'Polygon', coordinates: [r.points.map(p => [p.lon, p.lat])] } })),
    ...result.residualSegments.map(s => ({ type: 'Feature', properties: { level: s.level, status: s.status },
      geometry: { type: 'LineString', coordinates: [s.p1, s.p2].map(p => [p.lon, p.lat]) } })),
  ];
  return { type: 'FeatureCollection', features };
}
function audit(result, edges) {
  const expected = new Set(edges.map(s => geometryKey(s.level, [s.p1.lon, s.p1.lat], [s.p2.lon, s.p2.lat])));
  const actual = new Set();
  const output = geojson(result);
  for (const f of output.features) {
    const points = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates;
    for (let i = 1; i < points.length; i++) actual.add(geometryKey(f.properties.level, points[i - 1], points[i]));
  }
  assert.deepEqual(actual, expected);
  assert.equal(result.accounting.missingEdges, 0);
  return output;
}
const manifest = { startedAt: new Date().toISOString(),
  scope: 'One predetermined level per original 721x1440 variable; complete graphs, NOT tile arrivals',
  levelSelection: 'MSL traced level 101194.7475 Pa; SP finite-sample empirical median',
  geometry: 'Open source grid coordinates; no normalization, filling, repair or resampling',
  matching: 'Exact traversal; degree-one near proposals only; radii 1e-8 and 1e-4 grid-index units',
  scalarPolicy: 'Optional alternating degree-four above-level sectors; unsupported junctions abstain',
  codeHashes: Object.fromEntries(['src/core/loopLook.js', 'src/core/incrementalLoopLook.js',
    'src/core/loopLookGraph.js', 'src/core/loopLookEvidence.js', 'src/core/orientationJunctions.js',
    'src/core/conrec.js', 'algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_looplook_evidence.js']
    .map(file => [file, hash(fs.readFileSync(file))])), datasets: [] };
write('protocol.json', manifest);
for (const [name, file] of [['msl', 'src/tools/visualize/msl.csv'], ['sp', 'dataset/two/sp.csv']]) {
  const data = loadGrid(file);
  assert.deepEqual([data.rows, data.cols], [721, 1440]);
  const level = name === 'msl' ? 101194.7475 : data.values[Math.floor(0.5 * (data.values.length - 1))];
  const edges = new Conrec({ normalizePoles: false, normalizeAntimeridian: false }).computeSegments(data.grid, [level]);
  const dataset = { name, file, inputHash: data.inputHash, level, rows: data.rows, cols: data.cols,
    missingSamples: data.missingSamples, incidences: edges.length, runs: [] };
  manifest.datasets.push(dataset);
  const original = new Replay().addSegments(edges);
  const baseline = original.snapshot({ contextComplete: true });
  write(`${name}-baseline.geojson`, audit(baseline, edges));
  const expected = new Map();
  for (const order of ['original', 'reverse', 'shuffle', 'flipped']) {
    const input = order === 'reverse' ? edges.slice().reverse() : order === 'shuffle' ? shuffled(edges, 20261103)
      : order === 'flipped' ? edges.map(s => ({ ...s, p1: s.p2, p2: s.p1,
        aboveLeft: typeof s.aboveLeft === 'boolean' ? !s.aboveLeft : null })) : edges;
    const replay = new Replay().addSegments(input);
    const persistent = new Persistent().replaceSource('full-grid', input);
    for (const radius of [1e-8, 1e-4]) {
      const options = { contextComplete: true, scalarSelection: true, nearEndpointRadius: radius };
      const result = persistent.snapshot(options), control = replay.snapshot(options);
      assert.equal(signature(result), signature(control));
      const features = audit(result, edges);
      const digest = hash(signature(result));
      if (expected.has(radius)) assert.equal(digest, expected.get(radius)); else expected.set(radius, digest);
      const row = { order, radius, signature: digest, baselineRings: baseline.rings.length,
        acceptedRings: result.rings.length, residualEdges: result.residualSegments.length,
        candidateStatuses: result.candidates.reduce((out, c) => {
          out[c.status] = (out[c.status] || 0) + 1; return out;
        }, {}), junctions: result.evidence.junctions,
        associations: result.evidence.associations, resourceLimited: result.exploration.resourceLimited,
        checks: 'fresh replay, order/direction invariant candidate statuses, exact exported source edge union' };
      dataset.runs.push(row);
      if (order === 'original') {
        write(`${name}-${radius}-selected-diagnostic.geojson`, features);
        write(`${name}-${radius}-evidence.json`, result.evidence);
      }
      console.log(JSON.stringify({ name, level, order, radius, rings: result.rings.length,
        residual: result.residualSegments.length, statuses: row.candidateStatuses,
        near: row.associations.length, limited: row.resourceLimited }));
    }
  }
  write('manifest.json', manifest);
}
manifest.completedAt = new Date().toISOString();
write('manifest.json', manifest);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
