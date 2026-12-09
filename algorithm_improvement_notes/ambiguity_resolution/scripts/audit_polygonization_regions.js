#!/usr/bin/env node
// Sample bounded faces against independently evaluated CONREC triangle centroids.
// This is a diagnostic, not a whole-face proof or an exterior-region evaluator.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { loadGrid } = require('./full_grid_evaluation');
const jsts = require(require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }));

// Return null on a boundary, otherwise strict interior membership. Do not use
// the polygonizer's point-in-polygon or scalar-probe implementation as an oracle.
function inRing([x, y], ring) {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
    const cross = (x - ax) * (by - ay) - (y - ay) * (bx - ax);
    if (Math.abs(cross) <= 1e-10 * Math.max(1, Math.hypot(bx - ax, by - ay))
      && x >= Math.min(ax, bx) - 1e-10 && x <= Math.max(ax, bx) + 1e-10
      && y >= Math.min(ay, by) - 1e-10 && y <= Math.max(ay, by) + 1e-10) return null;
    if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
  }
  return inside;
}

function inPolygon(p, polygon) {
  const outer = inRing(p, polygon.coordinates[0]);
  if (outer !== true) return outer;
  for (const hole of polygon.coordinates.slice(1)) {
    const hit = inRing(p, hole);
    if (hit === null) return null;
    if (hit) return false;
  }
  return true;
}

function calibrate() {
  const polygon = { coordinates: [
    [[0, 0], [6, 0], [6, 5], [0, 5], [0, 0]],
    [[1, 1], [3, 1], [3, 4], [1, 4], [1, 1]],
  ] };
  for (const [p, expected] of [[[5, 2], true], [[2, 2], false], [[7, 2], false],
    [[0, 2], null], [[1, 2], null], [[5, 0], null]]) {
    assert.equal(inPolygon(p, polygon), expected);
    assert.equal(inPolygon(p, { coordinates: polygon.coordinates.map(r => [...r].reverse()) }), expected);
  }
}

function audit(row, polygons, grid, stride) {
  const reference = row.runs.find(r => r.method === 'jsts' && r.order === 'original');
  assert.equal(polygons.length, reference.faces.length);
  const tree = new jsts.index.strtree.STRtree();
  polygons.forEach((polygon, i) => {
    const xs = polygon.coordinates[0].map(p => p[0]);
    const ys = polygon.coordinates[0].map(p => p[1]);
    tree.insert(new jsts.geom.Envelope(Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)), i);
  });
  const hits = Array(polygons.length).fill(0);
  const result = { name: row.name, level: row.level, stride, sampledPoints: 0,
    skippedMaskedCells: 0, onBoundary: 0, equalLevel: 0, outsideBoundedFaces: 0,
    comparedMemberships: 0, contradictions: 0, unknownReferenceMemberships: 0, examples: [] };
  // Four triangle centroids per sampled cell. The linear value is exactly the
  // arithmetic mean of that triangle's two corner values and its centre value.
  const offsets = [[0.5, 1 / 6], [5 / 6, 0.5], [0.5, 5 / 6], [1 / 6, 0.5]];
  for (let r = 0; r < grid.length - 1; r += stride[0]) {
    for (let c = 0; c < grid[0].length - 1; c += stride[1]) {
      const z = [grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]];
      if (!z.every(Number.isFinite)) { result.skippedMaskedCells++; continue; }
      const centre = z.reduce((a, b) => a + b, 0) / 4;
      offsets.forEach(([dx, dy], triangle) => {
        const p = [c + dx, r + dy];
        const value = (z[triangle] + z[(triangle + 1) % 4] + centre) / 3;
        result.sampledPoints++;
        if (Math.abs(value - row.level) <= 1e-10 * Math.max(1, Math.abs(row.level))) {
          result.equalLevel++; return;
        }
        const candidates = tree.query(new jsts.geom.Envelope(p[0], p[0], p[1], p[1])).toArray();
        let contained = false, boundary = false;
        for (const index of candidates) {
          const hit = inPolygon(p, polygons[index]);
          if (hit === null) { boundary = true; continue; }
          if (!hit) continue;
          contained = true;
          hits[index]++;
          const expectedAbove = reference.faces[index].above;
          if (expectedAbove === null) { result.unknownReferenceMemberships++; continue; }
          result.comparedMemberships++;
          if ((value > row.level) !== expectedAbove) {
            result.contradictions++;
            if (result.examples.length < 20) result.examples.push({ face: index, p, value, expectedAbove, triangle, cell: [r, c] });
          }
        }
        if (boundary) result.onBoundary++;
        if (!contained && !boundary) result.outsideBoundedFaces++;
      });
    }
  }
  result.facesWithSamples = hits.filter(n => n > 0).length;
  result.facesWithoutSamples = hits.map((n, i) => n === 0 ? i : null).filter(i => i !== null);
  return result;
}

function main() {
  const [directory, output] = process.argv.slice(2);
  if (!directory || !output) throw new Error('Usage: node audit_polygonization_regions.js EXISTING_RUN NEW_OUTPUT_JSON');
  assert.ok(!fs.existsSync(output), 'Refusing to overwrite an existing audit');
  calibrate();
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json')));
  const protocol = JSON.parse(fs.readFileSync(path.join(directory, 'protocol.json')));
  assert.ok(manifest.completedAt, 'Only audit a completed run');
  const grids = new Map();
  for (const d of protocol.datasets) {
    const data = loadGrid(d.file);
    assert.equal(data.inputHash, d.hash, `${d.name}: original input hash`);
    grids.set(d.name, data.grid);
  }
  const result = { createdAt: new Date().toISOString(), sourceRun: directory,
    scriptHash: crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),
    policy: 'Triangle-centroid scalar means versus strict ray-crossing membership in bounded JSTS faces. STRtree only accelerates envelope queries. Controls sample every cell; real grids use row/column strides 7/11. Equal-level and polygon-boundary samples excluded.',
    limitation: 'Finite sampling, not a whole-face or region-completeness proof. Unsampled faces and exterior/domain-reaching regions remain unverified.',
    cases: [] };
  for (const row of manifest.cases) {
    const control = protocol.controls.find(c => c.name === row.name);
    // JSON serializes NaN as null; restore the mask in frozen controls.
    const grid = control ? control.grid.map(r => r.map(z => z === null ? NaN : z)) : grids.get(row.name.split('-')[0]);
    const { polygons } = JSON.parse(fs.readFileSync(path.join(directory, row.name, 'jsts-output.json')));
    const metrics = audit(row, polygons, grid, control ? [1, 1] : [7, 11]);
    result.cases.push(metrics);
    console.log(JSON.stringify({ name: row.name, comparisons: metrics.comparedMemberships,
      contradictions: metrics.contradictions, facesSampled: metrics.facesWithSamples, totalFaces: polygons.length }));
  }
  fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
}

if (require.main === module) main();
module.exports = { inRing, inPolygon, audit };

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
