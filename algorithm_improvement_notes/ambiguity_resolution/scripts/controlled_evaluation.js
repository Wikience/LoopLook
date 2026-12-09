#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const Conrec = require('../../../src/core/conrec');
const Reference = require('../../../src/algorithms/standard/full-grid-polygon-reference');
const { calibrateValidity, validateRing, segmentSignature, shuffled } = require('./full_grid_evaluation');

// Independent definition: intersect each triangle edge with the selected plane.
// All-on triangles are deliberately ignored, matching the stated local contract.
function intersectTriangle(values, points, level) {
  if (values.every(value => value === level)) return [];
  const hits = [];
  const add = point => {
    if (!hits.some(p => p.lat === point.lat && p.lon === point.lon)) hits.push(point);
  };
  for (let i = 0; i < 3; i++) {
    if (values[i] === level) add(points[i]);
    const j = (i + 1) % 3;
    if ((values[i] < level && values[j] > level) || (values[i] > level && values[j] < level)) {
      const t = (level - values[i]) / (values[j] - values[i]);
      add({ lat: points[i].lat + t * (points[j].lat - points[i].lat),
        lon: points[i].lon + t * (points[j].lon - points[i].lon) });
    }
  }
  assert.ok(hits.length <= 2, 'Non-flat triangle has at most two distinct plane intersections');
  return hits.length === 2 ? [{ p1: hits[0], p2: hits[1] }] : [];
}

function expectedGridSegments(grid, level) {
  const segments = [];
  for (let r = 0; r < grid.length - 1; r++) for (let c = 0; c < grid[0].length - 1; c++) {
    const values = [grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]];
    if (!values.every(Number.isFinite)) continue;
    const points = [{ lat: r, lon: c }, { lat: r, lon: c + 1 },
      { lat: r + 1, lon: c + 1 }, { lat: r + 1, lon: c }];
    const centre = values.reduce((a, b) => a + b, 0) / 4;
    for (let i = 0; i < 4; i++) for (const segment of intersectTriangle(
      [values[i], values[(i + 1) % 4], centre],
      [points[i], points[(i + 1) % 4], { lat: r + 0.5, lon: c + 0.5 }], level)) {
      segments.push({ ...segment, cellLat: r, cellLon: c, triangle: i });
    }
  }
  return segments;
}

function coverageDifference(expected, actual) {
  const a = new Set(expected.map(segmentSignature)), b = new Set(actual.map(segmentSignature));
  return { missing: [...a].filter(s => !b.has(s)), extra: [...b].filter(s => !a.has(s)),
    expectedSegments: expected.length, actualSegments: actual.length };
}

function evaluate() {
  const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 2 }, { lat: 1, lon: 0 }];
  // Asymmetric geometry and scalars make the oracle's arithmetic independently checkable.
  assert.deepEqual(intersectTriangle([-1, 3, -1], points, 0), [
    { p1: { lat: 0, lon: 0.5 }, p2: { lat: 0.75, lon: 0.5 } },
  ]);
  assert.deepEqual(intersectTriangle([0, -1, -1], points, 0), []);
  assert.deepEqual(intersectTriangle([0, 0, 2], points, 0), [{ p1: points[0], p2: points[1] }]);
  assert.deepEqual(intersectTriangle([0, 0, 0], points, 0), []);
  const triangleCases = [];
  for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const c of [-1, 0, 1]) {
    const values = [a, b, c];
    const expected = intersectTriangle(values, points, 0);
    const actual = conrec.processTriangle(...values, ...points, 0);
    const difference = coverageDifference(expected, actual);
    triangleCases.push({ values, expected, actual, difference,
      agrees: !difference.missing.length && !difference.extra.length });
  }
  const nearCases = [];
  for (const offset of [-0.0002, -0.00005, 0, 0.00005, 0.0002]) {
    const grid = [[10 + offset, 12], [8, 12]];
    const expected = expectedGridSegments(grid, 10);
    const actual = conrec.computeSegments(grid, [10]);
    nearCases.push({ offset, expected, actual, difference: coverageDifference(expected, actual) });
  }
  const grid = Array.from({ length: 9 }, (_, r) => Array.from({ length: 11 }, (_, c) => (r - 4) ** 2 + 2 * (c - 5) ** 2));
  const level = 7.25;
  const expected = expectedGridSegments(grid, level);
  const actual = conrec.computeSegments(grid, [level]);
  assert.deepEqual(coverageDifference(expected, actual).missing, []);
  assert.deepEqual(coverageDifference(expected, actual).extra, []);
  const closedControl = [];
  for (const rule of ['first', 'farthest']) {
    const result = new Reference([level], { epsilon: 1e-8, mu: 0, continuationRule: rule }).buildFromSegments(actual);
    assert.equal(result.polygons.length, 1);
    assert.equal(result.unclosed.length, 0);
    assert.equal(result.metadata.multiCandidateDecisionCount, 0);
    const validity = validateRing(result.polygons[0].points.map(p => [p.lon, p.lat]));
    assert.equal(validity.valid, true);
    closedControl.push({ rule, metadata: result.metadata, validity });
  }
  // Complete known square; remove one known edge, rather than use another heuristic as truth.
  const square = [
    { id: 0, level: 1, p1: { lat: 0, lon: 0 }, p2: { lat: 0, lon: 2 } },
    { id: 1, level: 1, p1: { lat: 0, lon: 2 }, p2: { lat: 1, lon: 2 } },
    { id: 2, level: 1, p1: { lat: 1, lon: 2 }, p2: { lat: 1, lon: 0 } },
    { id: 3, level: 1, p1: { lat: 1, lon: 0 }, p2: { lat: 0, lon: 0 } },
  ];
  const damaged = square.filter(s => s.id !== 3);
  const repair = new Reference([1], { epsilon: 1e-8, mu: 1.01 }).buildFromSegments(damaged);
  const reject = new Reference([1], { epsilon: 1e-8, mu: 0.99 }).buildFromSegments(damaged);
  assert.equal(repair.metadata.repairedPolygons, 1);
  assert.equal(repair.polygons[0].repairDistance, 1);
  assert.equal(reject.metadata.repairedPolygons, 0);
  assert.equal(reject.unclosed.length, 1);
  assert.equal(new Set(shuffled(square, 20261022).map(s => s.id)).size, square.length);
  return { generatedAt: new Date().toISOString(), validityCalibration: calibrateValidity(), triangleCases,
    triangleMismatches: triangleCases.filter(c => !c.agrees).length, nearCases, closedControl,
    repairControl: { removedSegment: square[3], accepted: repair.metadata, rejected: reject.metadata },
    interpretation: 'Triangle mismatches are measured implementation discrepancies, not failed assertions hidden as success. No refinement has been validated by these baseline controls.' };
}

if (require.main === module) {
  const result = evaluate();
  if (process.argv[2]) fs.writeFileSync(path.resolve(process.argv[2]), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ triangleCases: result.triangleCases.length, triangleMismatches: result.triangleMismatches,
    validityControls: result.validityCalibration.length, naturalClosureControls: result.closedControl.length,
    knownRemovedEdgeRepairControls: 2, nearLevelCases: result.nearCases.length }, null, 2));
}

module.exports = { intersectTriangle, expectedGridSegments, coverageDifference, evaluate };

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
