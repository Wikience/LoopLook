#!/usr/bin/env node
// Diagnostic comparison, not a new production algorithm or a scalar-region oracle.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const Conrec = require('../../../src/core/conrec');
const Reference = require('../../../src/algorithms/standard/full-grid-polygon-reference');
const { loadGrid, chooseLevels, shuffled, calibrateValidity } = require('./full_grid_evaluation');
const { expectedGridSegments } = require('./controlled_evaluation');
const jsts = require(require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }));

const METHODS = ['first', 'farthest', 'high-left', 'jsts'];
const ORDERS = ['original', 'reverse', 'shuffle', 'flipped'];
const reader = new jsts.io.GeoJSONReader();
const writer = new jsts.io.GeoJSONWriter();
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const point = p => [p.lon, p.lat];
const edgeKey = (a, b) => JSON.stringify([a, b].sort((p, q) => p[0] - q[0] || p[1] - q[1]));
const sourceKeys = segments => new Set(segments.map(s => edgeKey(point(s.p1), point(s.p2))));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value) + '\n');

// Expectations are analytic, not derived from a competing contour implementation.
function controls() {
  const lobes = (sign, shift = 0) => Array.from({ length: 9 }, (_, r) =>
    Array.from({ length: 11 }, (_, c) => sign * Math.max(0,
      3 - Math.min(Math.abs(r - 4) + Math.abs(c - 2 - shift), Math.abs(r - 4) + Math.abs(c - 6 - shift)))));
  const annulus = Array.from({ length: 13 }, (_, r) => Array.from({ length: 13 }, (_, c) =>
    2 - Math.abs(Math.abs(r - 6) + Math.abs(c - 6) - 4)));
  const ramp = Array.from({ length: 8 }, (_, r) => Array.from({ length: 9 }, (_, c) => r + 2 * c));
  const masked = ramp.map((row, r) => row.map(v => r === 3 ? NaN : v));
  return [
    { name: 'touching-positive', grid: lobes(1), level: 1,
      expected: { faces: 2, rings: 2, selectedArea: 16, selectedHoles: 0, exteriorAbove: false } },
    { name: 'touching-negative', grid: lobes(-1), level: -1,
      expected: { faces: 2, rings: 2, selectedArea: 0, selectedHoles: 0, exteriorAbove: true } },
    { name: 'nested-annulus', grid: annulus, level: 1,
      expected: { faces: 2, rings: 2, selectedArea: 32, selectedHoles: 1, exteriorAbove: false } },
    { name: 'open-domain', grid: ramp, level: 9.25,
      expected: { faces: 0, rings: 0, selectedArea: 0, selectedHoles: 0, exteriorAbove: true } },
    { name: 'open-mask', grid: masked, level: 9.25,
      expected: { faces: 0, rings: 0, selectedArea: 0, selectedHoles: 0, exteriorAbove: true } },
    // Frozen additional controls, not tuning cases: shifted geometry and sign reversal.
    { name: 'shifted-positive', grid: lobes(1, 1), level: 1,
      expected: { faces: 2, rings: 2, selectedArea: 16, selectedHoles: 0, exteriorAbove: false } },
    { name: 'inverted-annulus', grid: annulus.map(row => row.map(v => -v)), level: -1,
      expected: { faces: 2, rings: 2, selectedArea: 18, selectedHoles: 0, exteriorAbove: true } },
  ];
}

function uniqueSegments(raw) {
  const reference = new Reference();
  return [...reference.groupSegmentsByLevel(reference.normalizeSegments(raw)).values()].flat();
}

function assemble(method, segments, level) {
  if (method !== 'jsts') return new Reference([level], {
    continuationRule: method, epsilon: 1e-4, mu: 0, wrapLongitude: false,
  }).buildFromSegments(segments);
  const polygonizer = new jsts.operation.polygonize.Polygonizer();
  polygonizer.add(reader.read({ type: 'MultiLineString',
    coordinates: segments.map(s => [point(s.p1), point(s.p2)]) }));
  // Force all lazy work inside the measured assembly, retaining diagnostics.
  return { polygons: polygonizer.getPolygons().toArray(),
    dangles: polygonizer.getDangles().toArray(), cutEdges: polygonizer.getCutEdges().toArray(),
    invalidRingLines: polygonizer.getInvalidRingLines().toArray() };
}

function outputs(method, result) {
  if (method === 'jsts') return Object.fromEntries(Object.entries(result)
    .map(([kind, geometries]) => [kind, geometries.map(g => writer.write(g))]));
  return Object.fromEntries(['polygons', 'unclosed', 'discarded'].map(kind => [kind,
    result[kind].map(chain => ({ type: kind === 'polygons' ? 'Polygon' : 'LineString',
      coordinates: kind === 'polygons' ? [chain.points.map(point)] : chain.points.map(point) }))]));
}

function lines(geometry) {
  return geometry.type === 'Polygon' ? geometry.coordinates : [geometry.coordinates];
}

function geometryEdges(geometries) {
  const keys = new Set();
  for (const geometry of geometries) for (const line of lines(geometry)) {
    for (let i = 1; i < line.length; i++) keys.add(edgeKey(line[i - 1], line[i]));
  }
  return keys;
}

function canonicalLine(line) {
  let keys = line.map(p => JSON.stringify(p));
  if (keys[0] !== keys.at(-1)) return [keys.join(';'), [...keys].reverse().join(';')].sort()[0];
  keys.pop();
  const minimum = keys.reduce((a, b) => a < b ? a : b);
  const variants = [];
  for (const sequence of [keys, [...keys].reverse()]) for (let i = 0; i < sequence.length; i++) {
    if (sequence[i] === minimum) variants.push(sequence.slice(i).concat(sequence.slice(0, i)).join(';'));
  }
  return variants.sort()[0];
}

// Independently evaluate the declared centre-triangulated linear field, with barycentric coordinates.
function scalarAt(grid, [x, y]) {
  const r = Math.floor(y), c = Math.floor(x);
  if (r < 0 || c < 0 || r + 1 >= grid.length || c + 1 >= grid[0].length) return null;
  const z = [grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]];
  if (!z.every(Number.isFinite)) return null;
  const p = [[c, r], [c + 1, r], [c + 1, r + 1], [c, r + 1]];
  const centre = [c + 0.5, r + 0.5], mean = z.reduce((a, b) => a + b) / 4;
  for (let i = 0; i < 4; i++) {
    const a = p[i], b = p[(i + 1) % 4], d = centre;
    const denominator = (b[1] - d[1]) * (a[0] - d[0]) + (d[0] - b[0]) * (a[1] - d[1]);
    const u = ((b[1] - d[1]) * (x - d[0]) + (d[0] - b[0]) * (y - d[1])) / denominator;
    const v = ((d[1] - a[1]) * (x - d[0]) + (a[0] - d[0]) * (y - d[1])) / denominator;
    const w = 1 - u - v;
    if (Math.min(u, v, w) >= -1e-12) return u * z[i] + v * z[(i + 1) % 4] + w * mean;
  }
  throw new Error('No triangle contains the interior point');
}

function summarize(method, result, geometry, segments, grid, level) {
  const expected = sourceKeys(segments), dispositions = {};
  for (const [kind, values] of Object.entries(geometry)) dispositions[kind] = geometryEdges(values);
  const represented = new Set(Object.values(dispositions).flatMap(s => [...s]));
  const missing = [...expected].filter(k => !represented.has(k));
  const added = [...represented].filter(k => !expected.has(k));
  const polygons = geometry.polygons;
  const invalid = [];
  polygons.forEach((g, index) => {
    const op = new jsts.operation.valid.IsValidOp(reader.read(g));
    if (!op.isValid()) invalid.push({ index, reason: op.getValidationError().toString() });
  });
  const rings = new Set(polygons.flatMap(g => g.coordinates.map(canonicalLine)));
  const signature = hash(JSON.stringify(Object.entries(geometry).map(([kind, gs]) =>
    [kind, gs.map(g => lines(g).map(canonicalLine).sort().join('|')).sort()])));
  const summary = { counts: Object.fromEntries(Object.entries(geometry).map(([k, v]) => [k, v.length])),
    uniquePolygonRings: rings.size, invalidPolygons: invalid, exactGeometrySignature: signature,
    coverage: { inputUniqueEdges: expected.size, missingEdges: missing.length, addedEdges: added.length,
      polygonEdges: dispositions.polygons.size,
      dispositionEdgeCounts: Object.fromEntries(Object.entries(dispositions).map(([k, v]) => [k, v.size])) },
    metadata: result.metadata || null };
  if (method !== 'jsts') {
    const ids = [...result.polygons, ...result.unclosed, ...result.discarded].flatMap(c => c.segmentIds);
    assert.equal(ids.length, segments.length);
    assert.equal(new Set(ids).size, segments.length);
    summary.sourceIdsAccountedFor = true;
    summary.regionCheck = 'Not assigned: independent rings are not an above-level region union.';
  } else {
    const faces = result.polygons.map((face, index) => {
      const probe = writer.write(face.getInteriorPoint()).coordinates;
      const value = scalarAt(grid, probe);
      return { index, probe, value, above: value === null ? null : value > level,
        area: face.getArea(), holes: face.getNumInteriorRing() };
    });
    summary.faces = faces;
    summary.selectedArea = faces.filter(f => f.above === true).reduce((n, f) => n + f.area, 0);
    summary.selectedHoles = faces.filter(f => f.above === true).reduce((n, f) => n + f.holes, 0);
    summary.unknownFaces = faces.filter(f => f.above === null).length;
  }
  return { summary, disposition: { missing, added,
    sourceEdges: [...expected].map(key => ({ key,
      categories: Object.keys(dispositions).filter(kind => dispositions[kind].has(key)) })) } };
}

function runCase(definition, output, repeats) {
  const { name, grid, level } = definition;
  const raw = new Conrec({ normalizePoles: false, normalizeAntimeridian: false }).computeSegments(grid, [level]);
  const segments = uniqueSegments(raw);
  const directory = path.join(output, name);
  fs.mkdirSync(directory);
  write(path.join(directory, 'segments.json'), { level, segments });
  const row = { name, level, expected: definition.expected || null,
    rawSegments: raw.length, uniqueSegments: segments.length, runs: [] };
  if (definition.expected) {
    assert.deepEqual([...sourceKeys(expectedGridSegments(grid, level))].sort(), [...sourceKeys(segments)].sort());
    row.extractionAgreesWithIndependentTriangleIntersections = true;
  }
  for (const order of ORDERS) {
    const input = order === 'reverse' ? [...segments].reverse()
      : order === 'shuffle' ? shuffled(segments, 20261026)
        : order === 'flipped' ? segments.map(s => ({ ...s, p1: s.p2, p2: s.p1,
          aboveLeft: typeof s.aboveLeft === 'boolean' ? !s.aboveLeft : null })) : segments;
    // Rotate method order to avoid always warming the same method first.
    const shift = ORDERS.indexOf(order);
    for (const method of METHODS.slice(shift).concat(METHODS.slice(0, shift))) {
      let result;
      const assemblyMs = [];
      for (let repeat = 0; repeat < repeats; repeat++) {
        result = null;
        if (global.gc) global.gc();
        const start = performance.now();
        result = assemble(method, input, level);
        assemblyMs.push(performance.now() - start);
      }
      const geometry = outputs(method, result);
      const { summary, disposition } = summarize(method, result, geometry, segments, grid, level);
      row.runs.push({ method, order, assemblyMs, ...summary });
      if (order === 'original') {
        write(path.join(directory, `${method}-output.json`), geometry);
        write(path.join(directory, `${method}-edges.json`), disposition);
      }
      if (method === 'jsts' && definition.expected) {
        const e = definition.expected;
        assert.equal(summary.counts.polygons, e.faces, `${name}: face count`);
        assert.equal(summary.uniquePolygonRings, e.rings, `${name}: ring count`);
        assert.equal(summary.invalidPolygons.length, 0, `${name}: invalid face`);
        assert.equal(summary.coverage.missingEdges, 0, `${name}: missing edge`);
        assert.equal(summary.coverage.addedEdges, 0, `${name}: added edge`);
        assert.ok(Math.abs(summary.selectedArea - e.selectedArea) < 1e-9, `${name}: selected area`);
        assert.equal(summary.selectedHoles, e.selectedHoles, `${name}: hole assignment`);
      }
    }
  }
  row.repeatability = Object.fromEntries(METHODS.map(method => [method,
    new Set(row.runs.filter(r => r.method === method).map(r => r.exactGeometrySignature)).size === 1]));
  write(path.join(directory, 'metrics.json'), row);
  console.log(JSON.stringify({ name, unique: segments.length, repeatability: row.repeatability,
    runs: row.runs.filter(r => r.order === 'original').map(r => ({ method: r.method,
      polygons: r.counts.polygons, invalid: r.invalidPolygons.length, coverage: r.coverage })) }));
  return row;
}

function main() {
  const [output, scope = 'controls'] = process.argv.slice(2);
  if (!output || !['controls', 'full'].includes(scope)) {
    throw new Error('Usage: node --expose-gc evaluate_polygonization.js NEW_OUTPUT_DIRECTORY [controls|full]');
  }
  fs.mkdirSync(output, { recursive: false });
  const fixtures = controls();
  const datasets = scope === 'full' ? [
    ['msl', 'src/tools/visualize/msl.csv'], ['sp', 'dataset/two/sp.csv'],
  ].map(([name, file]) => {
    const data = loadGrid(file);
    assert.equal(data.rows, 721); assert.equal(data.cols, 1440);
    return { name, file, hash: data.inputHash, levels: chooseLevels(data) };
  }) : [];
  const protocol = { startedAt: new Date().toISOString(), scope, methods: METHODS, orders: ORDERS,
    repeats: 3, epsilon: 1e-4, mu: 0, wrapping: false, jstsVersion: jsts.version,
    codeHash: hash(fs.readFileSync(__filename)), node: process.version,
    inputPolicy: 'Common exact-deduplicated segments. No noding, snapping, repair or boundary insertion.',
    coveragePolicy: 'Exact undirected source-edge union across polygons AND diagnostics. Shared face edges may occur twice.',
    timingPolicy: 'Three assembly-only observations per method/order, including native input conversion; extraction, validation and export excluded. Not a performance claim.',
    regionPolicy: 'JSTS bounded faces classified by one interior scalar probe. Controlled area/hole expectations checked; real-data whole-face region correctness not established. Exterior/domain-reaching regions lack boundary linework.',
    memoryPolicy: 'No isolated per-method peak-memory measurement in this diagnostic phase.',
    controls: fixtures, datasets, validityCalibration: calibrateValidity() };
  // Freeze inputs and expectations before any comparison outcomes are inspected.
  write(path.join(output, 'protocol.json'), protocol);
  const manifest = { protocol: 'protocol.json', cases: [] };
  for (const fixture of fixtures) {
    manifest.cases.push(runCase(fixture, output, protocol.repeats));
    write(path.join(output, 'manifest.json'), manifest);
  }
  for (const dataset of datasets) {
    const data = loadGrid(dataset.file);
    assert.equal(data.inputHash, dataset.hash);
    for (const [index, level] of dataset.levels.entries()) {
      manifest.cases.push(runCase({ name: `${dataset.name}-${index}`, grid: data.grid, level: level.value }, output, protocol.repeats));
      write(path.join(output, 'manifest.json'), manifest);
    }
  }
  manifest.completedAt = new Date().toISOString();
  write(path.join(output, 'manifest.json'), manifest);
}

if (require.main === module) main();
module.exports = { controls, scalarAt, assemble, summarize, uniqueSegments };

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
