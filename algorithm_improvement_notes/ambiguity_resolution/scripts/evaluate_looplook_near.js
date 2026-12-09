#!/usr/bin/env node
// Controlled connectivity oracle, NOT scalar-field truth. Full MSL linework
// controls are explicitly perturbed after extraction from the original grid.
const fs = require('node:fs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const path = require('node:path');
const Replay = require('../../../src/core/loopLook');
const Persistent = require('../../../src/core/incrementalLoopLook');
const Conrec = require('../../../src/core/conrec');
const { loadGrid, shuffled } = require('./full_grid_evaluation');
const output = process.argv[2];
if (!output || fs.existsSync(output)) throw new Error('Provide a NEW output directory');
fs.mkdirSync(output, { recursive: true });
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const write = (name, data) => fs.writeFileSync(path.join(output, name), JSON.stringify(data) + '\n');
const point = p => ({ lon: p[0], lat: p[1] });
const pk = p => JSON.stringify([p.lon, p.lat]);
const pair = (level, a, b) => JSON.stringify([level, ...[pk(a), pk(b)].sort()]);
const edgeKey = s => pair(s.level, s.p1, s.p2);
const edges = (vertices, prefix = '', aboveLeft = true, level = 10) => vertices.slice(1).map((p, i) => ({
  id: `${prefix}${i}`, level, p1: point(vertices[i]), p2: point(p), aboveLeft }));
const cases = [];
for (const delta of [1e-8, 1e-4, 0.01]) cases.push({ name: `gap-${delta}`, radius: delta * 1.5,
  segments: edges([[0, 0], [2, 0], [0, 2], [0, delta]]),
  truthPairs: [pair(10, point([0, 0]), point([0, delta]))] });
cases.push({ name: 'two-lobes-and-valid-false-join', radius: 0.04,
  segments: [...edges([[0, 0], [-2, 3], [2, 3], [0.02, 0]], 'upper', false),
    ...edges([[0.005, -0.005], [-2, -3], [2, -3], [0.025, -0.005]], 'lower')],
  truthPairs: [pair(10, point([0, 0]), point([0.02, 0])), pair(10, point([0.005, -0.005]), point([0.025, -0.005]))] });
cases.push({ name: 'false-near-open-domain-ends', radius: 0.04,
  segments: [...edges([[0, 0], [-3, 2]], 'a'), ...edges([[0.01, 0], [3, 2]], 'b', false)], truthPairs: [] });
cases.push({ name: 'invalid-crossing', radius: 0.04,
  segments: edges([[0, 0], [3, 2], [0, 2], [3, 0], [0.001, 0]]),
  truthPairs: [], reason: 'No repair prescribed for self-crossing source linework' });
cases.push({ name: 'snap-coalescence', radius: 0.04,
  segments: [...edges([[0, 0], [0, 2]], 'a'), ...edges([[0.01, 0], [0, 2]], 'b')],
  truthPairs: [], reason: 'No repair prescribed: this is a short-open-path degeneration control' });

const input = 'src/tools/visualize/msl.csv', data = loadGrid(input), level = 101194.7475;
assert.deepEqual([data.rows, data.cols], [721, 1440]);
const full = new Conrec({ normalizePoles: false, normalizeAntimeridian: false }).computeSegments(data.grid, [level]);
const baseline = new Replay().addSegments(full).snapshot({ contextComplete: true });
const lookup = new Map(full.map(s => [edgeKey(s), s])), degree = new Map();
for (const s of lookup.values()) for (const p of [s.p1, s.p2]) degree.set(pk(p), (degree.get(pk(p)) || 0) + 1);
const ring = baseline.rings.filter(r => r.segmentIds.length >= 5 && r.points.every(p => degree.get(pk(p)) === 2))
  .sort((a, b) => a.id.localeCompare(b.id))[0];
assert(ring, 'Need an isolated degree-two source ring for the controlled mutation');
const target = lookup.get(ring.segmentIds[0]), original = target.p1;
const delta = 1e-6, moved = { lon: original.lon + delta, lat: original.lat };
const mutated = full.map(s => s === target ? { ...s, p1: moved } : s);
cases.push({ name: 'full-msl-perturbed-endpoint', radius: delta * 1.5, segments: mutated,
  truthPairs: [pair(level, original, moved)], scope: 'All original full-grid segments, with one endpoint displaced' });
const remaining = full.find(s => s !== target && (pk(s.p1) === pk(original) || pk(s.p2) === pk(original)));
assert(remaining && typeof remaining.aboveLeft === 'boolean');
const outgoing = (pk(remaining.p1) === pk(original)) === remaining.aboveLeft;
cases.push({ name: 'full-msl-perturbed-with-distractor', radius: delta * 1.5,
  segments: [...mutated, { id: 'synthetic-distractor', level, aboveLeft: !outgoing,
    p1: { lon: original.lon + delta / 2, lat: original.lat + delta / 2 },
    p2: { lon: original.lon + 10, lat: original.lat + 10 } }],
  truthPairs: [pair(level, original, moved)], scope: 'Controlled MSL mutation plus one artificial distractor edge' });
const manifest = { startedAt: new Date().toISOString(), seed: 20261103,
  scope: 'Independent labelled segment controls and controlled perturbations of COMPLETE full-grid MSL extraction',
  fullGrid: { input, inputHash: data.inputHash, dimensions: [data.rows, data.cols], level,
    originalIncidences: full.length, originalRings: baseline.rings.length, targetRingId: ring.id,
    originalEndpoint: original, movedEndpoint: moved },
  limitations: 'No automatic near selection; abstention is not successful recovery. Scalar-field truth and real tile timing are not evaluated.',
  codeHashes: Object.fromEntries(['src/core/loopLookNear.js', 'src/core/loopLookEvidence.js', 'src/core/loopLook.js',
    'src/core/incrementalLoopLook.js', 'src/core/loopLookGraph.js', 'src/core/conrec.js',
    'algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_looplook_near.js']
    .map(file => [file, hash(fs.readFileSync(file))])), cases: [] };
write('protocol.json', manifest);
for (const c of cases) {
  write(`${c.name}-input.json`, c); // Freeze expected pairs before running the case.
  const row = { name: c.name, scope: c.scope || 'Analytic segment control', radius: c.radius,
    expectedPairs: c.truthPairs, runs: [] };
  manifest.cases.push(row);
  let invariant;
  for (const order of ['original', 'reverse', 'shuffle', 'flipped']) {
    const input = order === 'reverse' ? c.segments.slice().reverse() : order === 'shuffle' ? shuffled(c.segments, 20261103)
      : order === 'flipped' ? c.segments.map(s => ({ ...s, p1: s.p2, p2: s.p1,
        aboveLeft: typeof s.aboveLeft === 'boolean' ? !s.aboveLeft : null })) : c.segments;
    const options = { compareNearEndpoints: true, nearEndpointRadius: c.radius, maxAssociationStates: 64 };
    const replay = new Replay().addSegments(input).snapshot(options);
    const persistent = new Persistent().replaceSource('input', input).snapshot(options);
    const summarize = r => r.nearEndpointAnalysis.hypotheses.map(h => ({ pairs: h.associationIds,
      cycles: h.associationOnly.cycles.length, connectorValidity: h.connectors.candidates.map(c => c.valid).sort(),
      snapValidity: h.snapping.candidates.map(c => c.valid).sort(), coalesced: h.snapping.coalescedSourceEdges,
      selectionStatus: h.selectionStatus })).sort((a, b) => JSON.stringify(a.pairs).localeCompare(JSON.stringify(b.pairs)));
    assert.deepEqual(summarize(replay), summarize(persistent));
    const summary = summarize(replay);
    if (invariant) assert.deepEqual(summary, invariant); else invariant = summary;
    const a = replay.nearEndpointAnalysis;
    const truePairs = a.proposals.filter(p => c.truthPairs.includes(p.id)).length;
    assert.equal(truePairs, c.truthPairs.length, 'Expected association must be proposed');
    assert(a.hypotheses.some(h => c.truthPairs.every(id => h.associationIds.includes(id))), 'Keep a hypothesis containing the truth pairs');
    assert.equal(a.selectedHypotheses.length, 0);
    assert.equal(replay.accounting.missingEdges, 0);
    assert.equal(replay.accounting.sourceEdges, new Set(c.segments.map(edgeKey)).size);
    const result = { order, proposals: a.proposals.length, trueProposals: truePairs,
      falseProposals: a.proposals.length - truePairs, hypotheses: a.hypotheses.length,
      selectedTruePairs: 0, selectedFalsePairs: 0, unresolvedTruePairs: c.truthPairs.length,
      resourceLimited: a.exploration.resourceLimited, summary };
    row.runs.push(result);
    if (order === 'original') {
      write(`${c.name}-analysis.json`, a);
      const features = a.hypotheses.flatMap((h, index) => ['connectors', 'snapping'].flatMap(mode =>
        h[mode].candidates.map(candidate => ({ type: 'Feature', properties: { hypothesis: index, mode,
          experimental: true, valid: candidate.valid, associationIds: h.associationIds }, geometry: {
          type: 'Polygon', coordinates: [candidate.points.map(p => [p.lon, p.lat])] } }))));
      write(`${c.name}-reconstruction-candidates.geojson`, { type: 'FeatureCollection', features });
    }
    console.log(JSON.stringify({ name: c.name, ...result, summary: undefined }));
  }
  write('manifest.json', manifest);
}
manifest.completedAt = new Date().toISOString();
write('manifest.json', manifest);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
