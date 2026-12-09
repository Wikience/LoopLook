#!/usr/bin/env node
// State-maintenance experiment on frozen source segments, NOT live tile extraction.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const Replay = require('../../../src/core/loopLook');
const Incremental = require('../../../src/core/incrementalLoopLook');
const { shuffled, calibrateValidity } = require('./full_grid_evaluation');
const baseline = path.resolve(__dirname, '../results/polygonization-20261026');
const output = process.argv[2];
if (!output) throw new Error('Usage: node evaluate_looplook_incremental.js NEW_OUTPUT_DIRECTORY [CASE ...]');
if (fs.existsSync(output)) throw new Error('Refusing to overwrite existing output directory');
const cases = process.argv.slice(3);
if (!cases.length) cases.push('touching-positive', 'touching-negative', 'nested-annulus',
  'open-domain', 'open-mask', 'shifted-positive', 'inverted-annulus', 'msl-11');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const write = (file, data) => fs.writeFileSync(path.join(output, file), JSON.stringify(data) + '\n');
const edgeKey = (level, a, b) => JSON.stringify([level, [a, b].sort()]);
const signature = r => JSON.stringify({
  candidates: r.candidates.map(c => [c.id, c.status, c.provisional]).sort(),
  residual: r.residualSegments.map(s => [s.id, s.status, [...s.sourceIds].sort()]).sort(),
});
function geojson(result) {
  return { type: 'FeatureCollection', features: [
    ...result.rings.map(r => ({ type: 'Feature', properties: {
      level: r.level, status: r.status, provisional: r.provisional,
    }, geometry: { type: 'Polygon', coordinates: [r.points.map(p => [p.lon, p.lat])] } })),
    ...result.residualSegments.map(s => ({ type: 'Feature', properties: {
      level: s.level, status: s.status, sourceIds: s.sourceIds,
    }, geometry: { type: 'LineString', coordinates: [[s.p1.lon, s.p1.lat], [s.p2.lon, s.p2.lat]] } })),
  ] };
}
fs.mkdirSync(output, { recursive: true });
const manifest = { startedAt: new Date().toISOString(), cases, seed: 20261103, maxStates: 20000,
  scope: 'Persistent source-batch updates versus fresh compressed replay; not tile/halo extraction',
  batches: 'Analytic controls: three interleaved segment batches. MSL: eight 90-cell-row bands of retained full-grid segments.',
  completion: 'Caller-declared full context only after all batches/restoration; withdrawal is incomplete.',
  orders: ['original', 'reverse', 'shuffle', 'flipped'], validityCalibration: calibrateValidity(),
  codeHashes: Object.fromEntries(['loopLook.js', 'loopLookGraph.js', 'incrementalLoopLook.js'].map(file =>
    [file, hash(fs.readFileSync(path.resolve(__dirname, '../../../src/core', file)))])),
  inputs: [], runs: [] };
write('protocol.json', manifest);

for (const name of cases) {
  const bytes = fs.readFileSync(path.join(baseline, name, 'segments.json'));
  const { segments } = JSON.parse(bytes);
  const groups = new Map();
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const key = name === 'msl-11' ? Math.floor(segment.cellLat / 90) : i % 3;
    if (!Number.isFinite(key)) throw new Error('Source cell metadata missing');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(segment);
  }
  manifest.inputs.push({ name, sha256: hash(bytes), segments: segments.length,
    batches: [...groups].map(([id, edges]) => ({ id, edges: edges.length })) });
  const finalSignatures = [];
  for (const order of manifest.orders) {
    const engine = new Incremental({ maxStates: manifest.maxStates }), sources = new Map();
    const keys = [...groups.keys()].sort((a, b) => a - b);
    if (order === 'reverse') keys.reverse();
    if (order === 'shuffle') keys.splice(0, keys.length, ...shuffled(keys, manifest.seed));
    const batch = key => order === 'flipped' ? groups.get(key).map(s => ({ ...s, p1: s.p2, p2: s.p1 })) : groups.get(key);
    let step = 0;
    function check(action, complete, update) {
      const start = performance.now();
      if (update) update();
      const result = engine.snapshot({ contextComplete: complete });
      const incrementalMs = performance.now() - start;
      const replayStart = performance.now();
      const expected = new Replay({ maxStates: manifest.maxStates }).addSegments([...sources.values()].flat())
        .snapshot({ contextComplete: complete });
      const replayMs = performance.now() - replayStart;
      assert.equal(result.exploration.resourceLimited, false);
      assert.equal(expected.exploration.resourceLimited, false);
      assert.equal(signature(result), signature(expected), `${name}/${order}/${action}`);
      assert.deepEqual(result.accounting, expected.accounting);
      const geometry = geojson(result);
      const sourceEdges = new Set([...sources.values()].flat().map(s =>
        edgeKey(s.level, [s.p1.lon, s.p1.lat], [s.p2.lon, s.p2.lat])));
      const represented = new Set();
      for (const feature of geometry.features) {
        const lines = feature.geometry.type === 'Polygon' ? feature.geometry.coordinates : [feature.geometry.coordinates];
        for (const line of lines) for (let i = 1; i < line.length; i++)
          represented.add(edgeKey(feature.properties.level, line[i - 1], line[i]));
      }
      assert.deepEqual([...represented].sort(), [...sourceEdges].sort());
      const { versions, ...updateStats } = result.incremental;
      const row = { name, order, step: ++step, action, complete, sourceEdges: sourceEdges.size,
        rings: result.rings.length, residualEdges: result.residualSegments.length,
        candidates: result.candidates.length, incrementalMs, replayMs, exploration: result.exploration,
        persistent: updateStats, replayEqual: true, sourceOutputEdgeSetsEqual: true };
      manifest.runs.push(row);
      if (order === 'original') {
        const prefix = `${name}-${String(step).padStart(2, '0')}`;
        write(`${prefix}.geojson`, geometry);
        write(`${prefix}-versions.json`, result.incremental);
      }
      write('manifest.json', manifest);
      console.log(JSON.stringify({ name, order, action, step, rings: row.rings,
        sourceEdges: row.sourceEdges, createdStates: row.exploration.createdStates,
        retainedVersions: updateStats.retainedVersions, resumed: updateStats.resumedVersionIds.length }));
      return result;
    }
    for (const key of keys) check(`arrive-${key}`, sources.size + 1 === keys.length, () => {
      const edges = batch(key); sources.set(String(key), edges); engine.replaceSource(String(key), edges);
    });
    const withdrawn = String(keys[0]), saved = sources.get(withdrawn);
    check(`withdraw-${withdrawn}`, false, () => { sources.delete(withdrawn); engine.replaceSource(withdrawn, []); });
    check(`restore-${withdrawn}`, true, () => { sources.set(withdrawn, saved); engine.replaceSource(withdrawn, saved); });
    const identical = check('repeat-identical-source', true, () => engine.replaceSource(withdrawn, saved));
    assert.equal(identical.exploration.createdStates, 0);
    assert.equal(identical.incremental.recomputedComponents, 0);
    const unchanged = check('unchanged-snapshot', true);
    assert.equal(unchanged.exploration.createdStates, 0);
    assert.equal(unchanged.incremental.recomputedComponents, 0);
    finalSignatures.push(signature(unchanged));
  }
  assert(finalSignatures.every(s => s === finalSignatures[0]), `${name}: final order mismatch`);
}
manifest.completedAt = new Date().toISOString();
write('manifest.json', manifest);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
