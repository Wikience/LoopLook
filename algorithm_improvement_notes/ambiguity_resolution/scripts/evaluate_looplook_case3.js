#!/usr/bin/env node
// Bounded evaluation of the B+C proposal, not a production selector.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const Conrec = require('../../../src/core/conrec');
const { loadGrid } = require('./full_grid_evaluation');
const { assemble, uniqueSegments } = require('./evaluate_polygonization');
const jsts = require(require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }));
const root = path.resolve(__dirname, '../../..');
const reader = new jsts.io.GeoJSONReader();
const writer = new jsts.io.GeoJSONWriter();
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const edgeKey = (a, b) => JSON.stringify([JSON.stringify(a), JSON.stringify(b)].sort());
const edges = points => new Set(points.slice(1).map((p, i) => edgeKey(points[i], p)));
const union = sets => new Set(sets.flatMap(s => [...s]));
const polygon = points => reader.read({ type: 'Polygon', coordinates: [[...points, points[0]]] });
const validity = geometry => {
  const op = new jsts.operation.valid.IsValidOp(geometry);
  return { valid: op.isValid(), reason: op.getValidationError()?.getMessage() ?? null };
};

// Clip a triangle's affine scalar field at zero; vertices are [x,y,value-level].
// This uses raster values, not LoopLook orientation labels or accepted output.
function clip(vertices, side) {
  // A vertex/edge exactly on level has no area; do not pass a collapsed polygon to overlay.
  if (!vertices.some(p => side * p[2] > 0)) return [];
  const output = [];
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i], b = vertices[(i + 1) % vertices.length];
    const insideA = side * a[2] >= 0, insideB = side * b[2] >= 0;
    if (insideA) output.push(a.slice(0, 2));
    if (insideA !== insideB) {
      const t = -a[2] / (b[2] - a[2]);
      output.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  }
  return output;
}

function main() {
  const output = process.argv[2];
  assert(output, 'Supply a new results directory');
  assert(!fs.existsSync(output), 'Refusing to overwrite existing results');
  // Independent asymmetric analytic calibration: a quarter of the triangle is below.
  const control = [[0, 0, -1], [1, 0, 1], [0, 1, 1]];
  assert.equal(polygon(clip(control, -1)).getArea(), 0.125);
  assert.equal(polygon(clip(control, 1)).getArea(), 0.375);
  assert.deepEqual(clip([[0, 0, 0], [1, 0, 0], [0, 1, -1]], 1), []);
  assert.deepEqual(clip([[0, 0, 0], [1, 0, 0], [0, 1, 0]], -1), []);

  const dataFile = path.join(__dirname, '../figures/looplook_unresolved_cases_data.json');
  const data = JSON.parse(fs.readFileSync(dataFile));
  const input = 'dataset/two/sp.csv';
  const sp = loadGrid(input), level = data.spConflicts.level;
  assert.equal(sp.inputHash, data.sourcesSHA256[input]);
  assert.equal(sp.missingSamples, 0);
  assert.deepEqual([sp.rows, sp.cols, level], [721, 1440, 101344.55]);
  const candidates = data.spConflicts.groups[1].candidates;
  assert.deepEqual(candidates.map(c => c.edgeCount), [8, 13, 45]);
  const sets = candidates.map(c => edges(c.points));
  const allEdges = union(sets);
  const source = new Conrec({ normalizePoles: false, normalizeAntimeridian: false })
    .computeSegments(sp.grid, [level]);
  const sourceEdges = new Set(source.map(s => edgeKey([s.p1.lon, s.p1.lat], [s.p2.lon, s.p2.lat])));
  assert([...allEdges].every(e => sourceEdges.has(e)), 'Frozen boundaries differ from current extraction');
  const geometries = candidates.map(c => reader.read({ type: 'Polygon', coordinates: [c.points] }));
  const polygonized = assemble('jsts', uniqueSegments(source), level);
  const jstsBoundaries = polygonized.polygons.flatMap(g => writer.write(g).coordinates).map(edges);
  const jstsMatches = sets.map(s => jstsBoundaries.filter(b => b.size === s.size && [...s].every(e => b.has(e))).length);
  assert(jstsMatches.every(n => n > 0), 'Candidate missing from full-grid JSTS boundaries');

  const selections = {};
  for (const [name, indices] of Object.entries({ A: [0], B: [1], C: [2], AB: [0, 1], AC: [0, 2], BC: [1, 2], ABC: [0, 1, 2] })) {
    const selectedEdges = union(indices.map(i => sets[i]));
    const geometry = reader.read({ type: 'MultiPolygon', coordinates: indices.map(i => [candidates[i].points]) });
    selections[name] = {
      rings: indices.length, uniqueEdges: selectedEdges.size,
      duplicateEdgeOccurrences: indices.reduce((n, i) => n + sets[i].size, 0) - selectedEdges.size,
      omittedGroupEdges: [...allEdges].filter(e => !selectedEdges.has(e)).length,
      inventedGroupEdges: [...selectedEdges].filter(e => !allEdges.has(e)).length,
      areaGridSquared: geometry.getArea(), multiPolygon: validity(geometry),
    };
  }
  assert.equal(selections.A.omittedGroupEdges, 50);
  assert.equal(selections.BC.omittedGroupEdges, 0);
  assert.equal(selections.BC.duplicateEdgeOccurrences, 0);
  assert(selections.BC.multiPolygon.valid);
  assert(!selections.ABC.multiPolygon.valid);
  const exactEdgeCovers = Object.entries(selections).filter(([, s]) =>
    s.omittedGroupEdges === 0 && s.duplicateEdgeOccurrences === 0).map(([name]) => name);
  assert.deepEqual(exactEdgeCovers, ['BC']);
  const pairwise = [];
  for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) {
    const intersection = geometries[a].intersection(geometries[b]);
    pairwise.push({ pair: 'ABC'[a] + 'ABC'[b], sharedEdges: [...sets[a]].filter(e => sets[b].has(e)).length,
      intersectionArea: intersection.getArea(), intersection: writer.write(intersection) });
    assert.equal(intersection.getArea(), 0);
  }

  const points = candidates.flatMap(c => c.points);
  const bounds = [Math.floor(Math.min(...points.map(p => p[0]))) - 1,
    Math.floor(Math.min(...points.map(p => p[1]))) - 1,
    Math.ceil(Math.max(...points.map(p => p[0]))) + 1,
    Math.ceil(Math.max(...points.map(p => p[1]))) + 1];
  const scalar = geometries.map(g => ({ area: g.getArea(), aboveArea: 0, belowArea: 0, onLevelArea: 0 }));
  const triangleRecords = [];
  for (let r = bounds[1]; r < bounds[3]; r++) for (let c = bounds[0]; c < bounds[2]; c++) {
    const values = [sp.grid[r][c], sp.grid[r][c + 1], sp.grid[r + 1][c + 1], sp.grid[r + 1][c]];
    assert(values.every(Number.isFinite));
    const corners = [[c, r], [c + 1, r], [c + 1, r + 1], [c, r + 1]];
    const mean = values.reduce((a, b) => a + b) / 4;
    for (let t = 0; t < 4; t++) {
      const vertices = [[...corners[t], values[t] - level],
        [...corners[(t + 1) % 4], values[(t + 1) % 4] - level], [c + 0.5, r + 0.5, mean - level]];
      const flat = vertices.every(p => p[2] === 0);
      const record = { cell: [c, r], triangle: t, vertices, intersections: [] };
      for (let i = 0; i < 3; i++) {
        const parts = {};
        for (const [kind, side] of [['aboveArea', 1], ['belowArea', -1], ['onLevelArea', 0]]) {
          const clipped = side === 0 ? (flat ? vertices.map(p => p.slice(0, 2)) : [])
            : (flat ? [] : clip(vertices, side));
          const patch = clipped.length >= 3 ? polygon(clipped) : null;
          if (patch) assert(validity(patch).valid, 'Invalid clipped scalar patch');
          const area = patch ? patch.intersection(geometries[i]).getArea() : 0;
          assert(area <= Math.min(patch?.getArea() ?? 0, scalar[i].area) + 1e-8, 'Overlay area exceeds its inputs');
          parts[kind] = area;
          scalar[i][kind] += area;
        }
        record.intersections.push(parts);
      }
      triangleRecords.push(record);
    }
  }
  const areaTolerance = 1e-8;
  scalar.forEach((s, i) => {
    s.reconciliationError = Math.abs(s.area - s.aboveArea - s.belowArea - s.onLevelArea);
    assert(s.reconciliationError < areaTolerance, `Triangle area coverage failed: ${JSON.stringify({ candidate: 'ABC'[i], ...s })}`);
    assert(s.onLevelArea < areaTolerance, 'Flat on-level interior requires a separate interpretation');
    assert((i === 0 ? s.belowArea : s.aboveArea) < areaTolerance, 'Interior scalar sign contradicts proposal');
  });
  const hashes = Object.fromEntries([__filename, dataFile, path.join(root, input),
    path.join(root, 'src/core/conrec.js'), path.join(__dirname, 'full_grid_evaluation.js'),
    path.join(root, 'src/algorithms/standard/full-grid-polygon-reference.js'),
    require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }),
    path.join(__dirname, 'evaluate_polygonization.js')].map(f => [path.relative(root, f), hash(fs.readFileSync(f))]));
  const summary = { completedAt: new Date().toISOString(), scope: 'Completed-field Case 3 diagnostic; not an incremental acceptance-policy change',
    input, inputHash: sp.inputHash, rows: sp.rows, cols: sp.cols, missingSamples: sp.missingSamples,
    levelPa: level, nodeVersion: process.version, jstsVersion: jsts.version, sourceHashes: hashes,
    groupEdges: allEdges.size, fullGridJstsBoundaryMatches: jstsMatches,
    individualValidity: geometries.map(validity), selections, exactEdgeCovers, pairwise,
    scalar: { model: 'Affine interpolation in four arithmetic-mean centre triangles per cell',
      coverage: 'All triangles covering the candidate bounding box plus one-cell margin; polygon/half-triangle area intersections, not sparse probes',
      bounds, triangles: triangleRecords.length, areaUnits: 'grid-coordinate squared', areaTolerance,
      coordinateSnapping: false, candidates: Object.fromEntries(scalar.map((s, i) => ['ABC'[i], s])) },
    limitations: ['Floating-point geometric overlays, not a symbolic proof or independent physical ground truth.',
      'B+C is justified for below-level regions; A is a valid above-level region, not a spurious contour.',
      'Completed-field support does not authorize early commitment before supporting tiles arrive.',
      'One audited conflict component does not establish a universal shared-edge selection rule.'] };
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  fs.writeFileSync(path.join(output, 'triangle-audit.json'), JSON.stringify(triangleRecords) + '\n');
  fs.writeFileSync(path.join(output, 'candidates.geojson'), JSON.stringify({ type: 'FeatureCollection',
    features: candidates.map((c, i) => ({ type: 'Feature', properties: { candidate: 'ABC'[i],
      interiorSide: i === 0 ? 'above' : 'below', proposedBC: i !== 0 },
    geometry: { type: 'Polygon', coordinates: [c.points] } })) }) + '\n');
  console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) main();

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
