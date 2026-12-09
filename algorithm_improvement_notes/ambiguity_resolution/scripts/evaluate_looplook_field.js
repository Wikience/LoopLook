#!/usr/bin/env node
// Independent implicit fields and original-grid scalar queries. This is a
// reconstruction comparison, not automatic repair or tile-arrival timing.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const Replay = require('../../../src/core/loopLook');
const Persistent = require('../../../src/core/incrementalLoopLook');
const { loadGrid, shuffled } = require('./full_grid_evaluation');
const { scalarAt } = require('./evaluate_polygonization');
const scalarGrid = require('../../../src/core/scalarGrid');
const output = process.argv[2];
const automatic = process.argv.includes('--automatic');
if (!output || fs.existsSync(output)) throw new Error('Provide a NEW output directory');
fs.mkdirSync(output, { recursive: true });
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const write = (name, data) => fs.writeFileSync(path.join(output, name), JSON.stringify(data) + '\n');
const point = ([lon, lat]) => ({ lon, lat });
const edges = (v, prefix, level, aboveLeft) => v.slice(1).map((p, i) => ({ id: `${prefix}-${i}`,
  level, aboveLeft, p1: point(v[i]), p2: point(p) }));
const lobes = [...edges([[0, 0], [-2, 3], [2, 3], [0.02, 0]], 'upper', 10, false),
  ...edges([[0.005, -0.005], [-2, -3], [2, -3], [0.025, -0.005]], 'lower', 10, true)];
const implicit = ({ lon: x, lat: y }) => 10 + Math.max(
  Math.min(y, 3 - y, 3 * x + 2 * y, 0.06 - 3 * x + 1.98 * y),
  Math.min(-0.005 - y, y + 3, 2.995 * (x - 0.005) - 2.005 * (y + 0.005),
    2.995 * (0.025 - x) - 1.975 * (y + 0.005)));
const field = { sample: implicit, valueTolerance: 1e-10, regionMode: 'bounded-above-union',
  witnesses: [[0, 1], [0, -1], [0.0125, -0.0025]].map(p => ({ point: point(p), level: 10 })) };
const cases = [
  { name: 'two-lobes', segments: lobes, scalarField: field, expected: 'distinguished-at-samples' },
  { name: 'two-lobes-masked', segments: lobes, scalarField: { ...field, sample: () => null }, expected: 'unresolved' },
  { name: 'two-lobes-on-level', segments: lobes, scalarField: { ...field, sample: () => 10 }, expected: 'unresolved' },
  { name: 'two-lobes-partial-context', segments: lobes, scalarField: field, contextComplete: false, expected: 'unresolved' },
  { name: 'two-lobes-sample-budget', segments: lobes, scalarField: { ...field, maxSamples: 1 }, expected: 'resource-limited' },
  { name: 'two-lobes-inverted-field', segments: lobes, scalarField: { ...field, sample: p => 20 - implicit(p) }, expected: 'unresolved' },
  { name: 'zero-level-triangle', segments: edges([[0, 0], [2, 0], [0, 2], [0, 0.01]], 'triangle', 0, true),
    scalarField: { sample: ({ lon: x, lat: y }) => Math.min(x, y, 2 - x - y), valueTolerance: 1e-10,
      regionMode: 'bounded-above-union', witnesses: [[0.5, 0.5], [2, 2]].map(p => ({ point: point(p), level: 0 })) },
    expected: 'distinguished-at-samples' },
];
const input = 'src/tools/visualize/msl.csv', data = loadGrid(input);
assert.deepEqual([data.rows, data.cols], [721, 1440]);
const prior = path.join(__dirname, '../results/looplook-near-20261103');
const priorManifest = JSON.parse(fs.readFileSync(path.join(prior, 'manifest.json')));
assert.equal(data.inputHash, priorManifest.fullGrid.inputHash);
const frozenHashes = {};
for (const name of ['full-msl-perturbed-endpoint', 'full-msl-perturbed-with-distractor']) {
  const file = path.join(prior, `${name}-input.json`), bytes = fs.readFileSync(file), frozen = JSON.parse(bytes);
  frozenHashes[name] = hash(bytes);
  assert.equal(frozen.segments.length, name.endsWith('distractor') ? 52927 : 52926);
  cases.push({ ...frozen, scalarField: { sample: p => scalarAt(data.grid, [p.lon, p.lat]), valueTolerance: 1e-6 },
    expected: 'unresolved', note: 'Full original-grid mutated linework. Boundary queries only; no global region-union assumption.' });
}
if (automatic) {
  // Frozen geometric/scalar transform, chosen before measuring the probe rule.
  // This is an additional analytic control, not an independent real dataset.
  const transform = p => ({ lon: 17 + 1.7 * p.lon, lat: 11 + 2.3 * p.lat });
  cases.push({ name: 'two-lobes-transformed', radius: 0.04 * 2.3, expected: 'distinguished-at-samples',
    segments: lobes.map(s => ({ ...s, level: 35, p1: transform(s.p1), p2: transform(s.p2) })),
    scalarField: { ...field, valueTolerance: 1e-8, sample: p =>
      35 + 100 * (implicit({ lon: (p.lon - 17) / 1.7, lat: (p.lat - 11) / 2.3 }) - 10) } });
  const gridQuery = scalarGrid(data.rows, data.cols, (r, c) => data.grid[r][c]);
  for (const c of cases) {
    const query = c.scalarField.sample;
    c.scalarField = { ...c.scalarField, witnesses: [], autoProbes: true,
      sample: c.name.startsWith('full-msl') ? p => {
        const result = gridQuery(p), independent = scalarAt(data.grid, [p.lon, p.lat]);
        assert(independent === null ? result.value === null : Math.abs(result.value - independent) < 1e-8,
          'Tracked grid sampler must agree with independent barycentric interpolation');
        return result;
      } : p => { const value = query(p); return { value,
        support: { complete: Number.isFinite(value), cells: [], model: c.name } }; } };
  }
}
const manifest = { startedAt: new Date().toISOString(),
  scope: `${cases.length - 2} analytic controls plus two complete-grid MSL controlled mutations, each in four input variants`,
  probePlacement: automatic ? 'Automatic local scanline intervals; no supplied witness coordinates; tracked scalar support'
    : 'Manually prescribed regional witness coordinates',
  fullGrid: { input, inputHash: data.inputHash, dimensions: [data.rows, data.cols], frozenHashes,
    model: 'Independent barycentric interpolation of the four centre triangles; missing/outside is unknown' },
  fieldModel: 'Two analytic trapezoids: max of their half-plane minimum fields; triangle: min(x,y,2-x-y)',
  limits: 'Finite probes, not a topology proof. No automatic repair. No hole/nesting semantics. No timing claim.',
  codeHashes: Object.fromEntries(['src/core/loopLookField.js', 'src/core/loopLookNear.js', 'src/core/loopLook.js',
    'src/core/scalarGrid.js',
    'src/core/incrementalLoopLook.js', 'algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_looplook_field.js',
    'algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_polygonization.js']
    .map(file => [file, hash(fs.readFileSync(file))])), cases: [] };
write('protocol.json', manifest);
for (const c of cases) {
  const options = { compareNearEndpoints: true, nearEndpointRadius: c.radius || 0.04,
    contextComplete: c.contextComplete ?? true, scalarField: c.scalarField };
  write(`${c.name}-input.json`, { ...c, scalarField: { ...c.scalarField, sample: undefined },
    fieldDescription: c.name.startsWith('full-msl') ? manifest.fullGrid.model : manifest.fieldModel });
  const row = { name: c.name, expected: c.expected, runs: [] };
  manifest.cases.push(row);
  let invariant;
  for (const order of ['original', 'reverse', 'shuffle', 'flipped']) {
    const input = order === 'reverse' ? c.segments.slice().reverse() : order === 'shuffle' ? shuffled(c.segments, 20261104)
      : order === 'flipped' ? c.segments.map(s => ({ ...s, p1: s.p2, p2: s.p1,
        aboveLeft: typeof s.aboveLeft === 'boolean' ? !s.aboveLeft : null })) : c.segments;
    const actual = new Replay().addSegments(input).snapshot(options);
    const persistent = new Persistent().replaceSource('input', input).snapshot(options);
    const analysis = actual.nearEndpointAnalysis;
    const summarize = a => ({ comparison: a.fieldComparison, sampling: a.fieldSampling,
      statuses: a.hypotheses.map(h => ({ pairs: h.associationIds,
        connectors: h.connectors.fieldEvidence.status, snapping: h.snapping.fieldEvidence.status })) });
    assert.deepEqual(summarize(analysis), summarize(persistent.nearEndpointAnalysis));
    const summary = summarize(analysis);
    if (invariant) assert.deepEqual(summary, invariant); else invariant = summary;
    assert.equal(analysis.fieldComparison.connectors.status, c.expected);
    assert.equal(analysis.selectedHypotheses.length, 0);
    assert.equal(actual.accounting.missingEdges, 0);
    if (c.name === 'two-lobes' || c.name === 'two-lobes-transformed') {
      const ids = analysis.fieldComparison.connectors.consistentHypotheses[0];
      const supported = analysis.hypotheses.find(h => JSON.stringify(h.associationIds) === JSON.stringify(ids));
      assert.equal(supported.associationIds.length, 2);
      assert.equal(supported.connectors.candidates.length, 2);
      assert(analysis.hypotheses.some(h => h.associationIds.length === 2 && h.connectors.candidates.length === 1
        && h.connectors.candidates[0].valid && h.selectionStatus === 'unresolved'
        && h.connectors.fieldEvidence.regions.some(p => p.inside === true && p.above === false
          && p.status === 'contradicted')));
    }
    if (c.name.startsWith('full-msl')) {
      const correct = analysis.hypotheses.find(h => JSON.stringify(h.associationIds) === JSON.stringify(c.truthPairs));
      assert(correct, 'The prescribed true association must remain present');
      assert.equal(correct.snapping.fieldEvidence.boundary.length, 3);
      assert(correct.snapping.fieldEvidence.boundary.every(p => p.status === 'consistent-at-sample'));
      assert(correct.connectors.fieldEvidence.boundary.some(p => p.status === 'contradicted'));
      assert.equal(correct.snapping.fieldEvidence.status, 'unknown'); // No full region interpretation.
      for (const h of analysis.hypotheses) if (h.associationIds.some(id => !c.truthPairs.includes(id))) {
        assert.equal(h.snapping.fieldEvidence.status, 'contradicted');
      }
    }
    row.runs.push({ order, hypotheses: analysis.hypotheses.length, ...summary });
    if (order === 'original') {
      write(`${c.name}-analysis.json`, analysis);
      write(`${c.name}-reconstruction-candidates.geojson`, { type: 'FeatureCollection',
        features: analysis.hypotheses.flatMap((h, i) => ['connectors', 'snapping'].flatMap(mode =>
          h[mode].candidates.map(candidate => ({ type: 'Feature', properties: { hypothesis: i, mode,
            associationIds: h.associationIds, valid: candidate.valid, experimental: true,
            fieldStatus: h[mode].fieldEvidence.status }, geometry: { type: 'Polygon',
            coordinates: [candidate.points.map(p => [p.lon, p.lat])] } })))) });
    }
    console.log(JSON.stringify({ name: c.name, order, hypotheses: analysis.hypotheses.length,
      comparison: analysis.fieldComparison, sampling: analysis.fieldSampling }));
  }
  write('manifest.json', manifest);
}
manifest.completedAt = new Date().toISOString();
write('manifest.json', manifest);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
