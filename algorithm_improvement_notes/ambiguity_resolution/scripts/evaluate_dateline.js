#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Conrec = require('../../../src/core/conrec');
const Reference = require('../../../src/algorithms/standard/full-grid-polygon-reference');
const { loadGrid, validateRing } = require('./full_grid_evaluation');
const root = path.resolve(__dirname, '../results');
const directory = path.join(root, 'full-grid-dateline-20261022');
if (fs.existsSync(directory)) throw new Error(`Refusing overwrite: ${directory}`);

function assemble(segments, level, period, wrapped, rule) {
  const reference = new Reference([level], { mu: 0, epsilon: 1e-4, continuationRule: rule,
    wrapLongitude: wrapped, minLongitude: 0, longitudePeriod: period, includeUnclosedLineStrings: true });
  const result = reference.buildFromSegments(segments);
  const geojson = reference.referenceToGeoJSON(result, 1);
  return { metadata: result.metadata, geojson,
    invalid: geojson.features.filter(f => f.geometry.type === 'Polygon' && !validateRing(f.geometry.coordinates[0]).valid).length };
}

const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
// Independent negative/positive control: one hill centred on the periodic seam.
const control = Array.from({ length: 9 }, (_, r) => Array.from({ length: 17 }, (_, c) =>
  (r - 4) ** 2 + 4 * (1 - Math.cos(2 * Math.PI * (c % 16) / 16))));
const controlSegments = conrec.computeSegments(control, [1.5]);
const open = assemble(controlSegments, 1.5, 16, false, 'farthest');
const closed = assemble(controlSegments, 1.5, 16, true, 'farthest');
assert.equal(open.metadata.naturalClosedPolygons, 0);
assert.equal(open.metadata.unclosedParts, 2);
assert.equal(closed.metadata.naturalClosedPolygons, 1);
assert.equal(closed.metadata.unclosedParts, 0);
assert.equal(closed.invalid, 0);
assert.equal(closed.metadata.repairedPolygons, 0);

const baseline = JSON.parse(fs.readFileSync(path.join(root, 'full-grid-unique-tight-20261022/msl/manifest.json')));
const data = loadGrid(baseline.file);
assert.equal(data.inputHash, baseline.inputHash);
assert.deepEqual([data.rows, data.cols], [721, 1440]);
// Original ERA5 longitudes: 0..359.75. Rotate, do not average/resample,
// to place the seam at +/-180; append one duplicate sample column for its cell.
const grid = data.grid.map(row => row.slice(720).concat(row.slice(0, 720), row[720]));
for (let r = 0; r < 721; r++) for (let c = 0; c <= 1440; c++) {
  assert.equal(grid[r][c], data.grid[r][(c + 720) % 1440]);
}
fs.mkdirSync(directory);
const manifest = { dataset: 'msl', inputHash: data.inputHash, file: baseline.file,
  originalDimensions: [721, 1440], extractionDimensions: [721, 1441], downsampleFactor: 1,
  coordinates: 'Grid indices. Geographic longitude = -180 + 0.25*x; latitude = 90 - 0.25*y. Wrapped output may be unwrapped outside this longitude range for continuity.',
  mu: 0, epsilon: 1e-4, period: 1440,
  limitations: 'Dateline connectivity audit with both poles left open; not complete spherical polygon semantics or validated repair.',
  sourceHashes: Object.fromEntries([__filename, require.resolve('../../../src/core/conrec'), require.resolve('../../../src/algorithms/standard/zalipynis-polygon-reference')]
    .map(file => [path.basename(file), crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')])),
  control: { unwrapped: open.metadata, wrapped: closed.metadata, wrappedInvalid: closed.invalid }, rows: [] };
for (const [i, { value }] of baseline.levels.entries()) {
  const segments = conrec.computeSegments(grid, [value]);
  const row = { level: value, runs: [] };
  for (const wrapped of [false, true]) for (const rule of ['first', 'farthest']) {
    const result = assemble(segments, value, 1440, wrapped, rule);
    const name = `level-${String(i + 1).padStart(2, '0')}-${wrapped ? 'wrapped' : 'open'}-${rule}.geojson`;
    fs.writeFileSync(path.join(directory, name), JSON.stringify({ ...result.geojson, coordinateSystem: manifest.coordinates }) + '\n');
    row.runs.push({ wrapped, rule, metadata: result.metadata, invalid: result.invalid, output: name });
  }
  manifest.rows.push(row);
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Dateline level ${i + 1}/13`);
  if (global.gc) global.gc();
}
manifest.completedAt = new Date().toISOString();
fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
