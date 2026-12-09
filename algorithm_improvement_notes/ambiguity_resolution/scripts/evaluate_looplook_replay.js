#!/usr/bin/env node
// Same-segment comparison: full-resolution extraction evidence, not tile integration.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const LoopLook = require('../../../src/core/loopLook');
const { shuffled, calibrateValidity } = require('./full_grid_evaluation');

const baseline = path.resolve(__dirname, '../results/polygonization-20261026');
const output = process.argv[2];
if (!output) throw new Error('Usage: node evaluate_looplook_replay.js NEW_OUTPUT_DIRECTORY [CASE ...]');
if (fs.existsSync(output)) throw new Error('Refusing to overwrite existing output directory');
const cases = process.argv.slice(3);
if (!cases.length) cases.push('touching-positive', 'touching-negative', 'nested-annulus',
  'open-domain', 'open-mask', 'shifted-positive', 'inverted-annulus', 'msl-11');
const write = (file, value) => fs.writeFileSync(path.join(output, file), JSON.stringify(value) + '\n');
const edgeKey = (a, b) => JSON.stringify([[a.lon, a.lat], [b.lon, b.lat]].sort());
const signature = result => JSON.stringify({
  candidates: result.candidates.map(r => [r.id, r.status]).sort(),
  residual: result.residualSegments.map(s => s.id).sort(),
  limited: result.exploration.resourceLimited,
});
fs.mkdirSync(output, { recursive: true });
const manifest = { startedAt: new Date().toISOString(), cases, maxStates: 20000,
  scope: 'Exact-endpoint full-context snapshot/replay on unchanged retained segments; no tile integration',
  validityCalibration: calibrateValidity(),
  orders: ['original', 'reverse', 'shuffle', 'flipped'], runs: [] };
write('protocol.json', manifest);

for (const name of cases) {
  const bytes = fs.readFileSync(path.join(baseline, name, 'segments.json'));
  const { segments, level } = JSON.parse(bytes);
  const source = new Set(segments.map(s => edgeKey(s.p1, s.p2)));
  const metrics = JSON.parse(fs.readFileSync(path.join(baseline, name, 'metrics.json')));
  const signatures = [];
  for (const order of manifest.orders) {
    const input = order === 'reverse' ? [...segments].reverse()
      : order === 'shuffle' ? shuffled(segments, 20261026)
        : order === 'flipped' ? segments.map(s => ({ ...s, p1: s.p2, p2: s.p1 })) : segments;
    const start = performance.now();
    const result = new LoopLook({ maxStates: manifest.maxStates }).addSegments(input)
      .snapshot({ contextComplete: true });
    const elapsedMs = performance.now() - start;
    const represented = new Set(result.residualSegments.map(s => edgeKey(s.p1, s.p2)));
    const polygonEdges = new Set();
    for (const ring of result.rings) for (let i = 1; i < ring.points.length; i++) {
      const key = edgeKey(ring.points[i - 1], ring.points[i]);
      represented.add(key);
      polygonEdges.add(key);
    }
    // Independent geometry accounting, not the engine's represented-edge counter.
    assert.deepEqual([...represented].sort(), [...source].sort());
    if (metrics.expected) {
      // Frozen analytic expectations predate LoopLook; region/hole semantics
      // are deliberately not inferred from the independent-ring output.
      assert.equal(result.exploration.resourceLimited, false);
      assert.equal(result.rings.length, metrics.expected.rings);
      assert.equal(result.candidates.some(r => !r.valid), false);
      assert.equal(result.conflicts.length, 0);
      assert.equal(polygonEdges.size, metrics.expected.rings ? source.size : 0);
    }
    const run = { name, level, order, inputSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      sourceEdges: source.size, acceptedRings: result.rings.length,
      candidates: result.candidates.length, invalidCandidates: result.candidates.filter(r => !r.valid).length,
      conflictingCandidates: result.candidates.filter(r => r.status === 'conflicting').length,
      residualEdges: result.residualSegments.length, polygonEdges: polygonEdges.size,
      missingEdges: 0, addedEdges: 0, elapsedMs, exploration: result.exploration };
    signatures.push(signature(result));
    manifest.runs.push(run);
    if (order === 'original') {
      write(`${name}-comparison.json`, { baselineMetrics: metrics, loopLook: run });
      write(`${name}-candidates.json`, result.candidates);
      write(`${name}.geojson`, { type: 'FeatureCollection', features: [
        ...result.rings.map(r => ({ type: 'Feature', properties: {
          level: r.level, status: r.status, provisional: r.provisional,
        }, geometry: { type: 'Polygon', coordinates: [r.points.map(p => [p.lon, p.lat])] } })),
        ...result.residualSegments.map(s => ({ type: 'Feature', properties: {
          level: s.level, status: s.status,
        }, geometry: { type: 'LineString', coordinates: [[s.p1.lon, s.p1.lat], [s.p2.lon, s.p2.lat]] } })),
      ] });
    }
    write('manifest.json', manifest);
    console.log(JSON.stringify(run));
  }
  write(`${name}-order-check.json`, { identical: signatures.every(s => s === signatures[0]) });
}
manifest.completedAt = new Date().toISOString();
write('manifest.json', manifest);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
