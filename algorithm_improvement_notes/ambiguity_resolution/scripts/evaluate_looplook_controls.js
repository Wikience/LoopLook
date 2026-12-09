#!/usr/bin/env node
// Supplied-segment sketch controls, not full-grid or incremental-performance evidence.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const LoopLook = require('../../../src/core/loopLook');
const { calibrateValidity } = require('./full_grid_evaluation');

function main() {
  const output = process.argv[2];
  if (!output) throw new Error('Usage: node evaluate_looplook_controls.js NEW_OUTPUT_DIRECTORY');
  if (fs.existsSync(output)) throw new Error('Refusing to overwrite existing output directory');
  fs.mkdirSync(output, { recursive: true });
  const write = (file, value) => fs.writeFileSync(path.join(output, file), JSON.stringify(value, null, 2) + '\n');
  const p = (lon, lat) => ({ lon, lat });
  const edge = (id, a, b) => ({ id, level: 10, p1: p(...a), p2: p(...b) });
  const tail = [edge('tail-1', [-3, -1], [-1, -1]), edge('tail-2', [-1, -1], [0, 0])];
  const right = [edge('right-1', [0, 0], [3, 0]), edge('right-2', [3, 0], [1, 2]), edge('right-3', [1, 2], [0, 0])];
  const left = [edge('left-1', [0, 0], [-3, 2]), edge('left-2', [-3, 2], [-3, -1])];
  const engine = new LoopLook();
  const manifest = { startedAt: new Date().toISOString(),
    scope: 'Sketch analogue with independently specified cycles; exact-endpoint snapshot/replay only',
    coordinates: 'Synthetic planar coordinates, NOT geographic longitude/latitude',
    matching: 'Exact; no snapping, connectors, repair, noding or perturbation',
    validityCalibration: calibrateValidity(),
    batches: [[...tail, ...right, left[0]], [left[1]]],
    expectations: [{ rings: 1, residualEdges: 3, sourceEdges: 6 }, { rings: 2, residualEdges: 0, sourceEdges: 7 }],
    snapshots: [] };
  write('protocol.json', manifest); // Freeze expectations before running the prototype.

  for (const [index, batch] of manifest.batches.entries()) {
    const result = engine.addSegments(batch).snapshot({ contextComplete: index === 1 });
    const expected = manifest.expectations[index];
    assert.equal(result.rings.length, expected.rings);
    assert.equal(result.residualSegments.length, expected.residualEdges);
    assert.equal(result.accounting.sourceEdges, expected.sourceEdges);
    assert.equal(result.exploration.resourceLimited, false);
    // Check exact source/output edge sets independently of the engine accounting.
    const key = (a, b) => JSON.stringify([[a.lon, a.lat], [b.lon, b.lat]].sort());
    const source = new Set(manifest.batches.slice(0, index + 1).flat().map(s => key(s.p1, s.p2)));
    const represented = new Set(result.residualSegments.map(s => key(s.p1, s.p2)));
    for (const ring of result.rings) for (let i = 1; i < ring.points.length; i++) {
      represented.add(key(ring.points[i - 1], ring.points[i]));
    }
    assert.deepEqual([...represented].sort(), [...source].sort());
    const name = `arrival-${index + 1}`;
    write(`${name}.json`, result);
    write(`${name}.geojson`, { type: 'FeatureCollection', features: [
      ...result.rings.map(ring => ({ type: 'Feature', properties: {
        level: ring.level, status: ring.status, provisional: ring.provisional, segmentIds: ring.segmentIds,
      }, geometry: { type: 'Polygon', coordinates: [ring.points.map(q => [q.lon, q.lat])] } })),
      ...result.residualSegments.map(s => ({ type: 'Feature', properties: {
        level: s.level, status: s.status, sourceIds: s.sourceIds,
      }, geometry: { type: 'LineString', coordinates: [[s.p1.lon, s.p1.lat], [s.p2.lon, s.p2.lat]] } })),
    ] });
    manifest.snapshots.push({ name, rings: result.rings.length, residualEdges: result.residualSegments.length,
      sourceEdges: source.size, sourceOutputEdgeSetsEqual: true, ...result.exploration });
  }
  manifest.completedAt = new Date().toISOString();
  write('manifest.json', manifest);
  console.log(JSON.stringify(manifest.snapshots, null, 2));
}

if (require.main === module) main();

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
