#!/usr/bin/env node
// Compare assembly policies on the same original-resolution CONREC linework.
// Neither reference policy is asserted to be scientific ground truth.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Conrec = require('../../../src/core/conrec');
const Reference = require('../../../src/algorithms/standard/full-grid-polygon-reference');
const { canonicalRing } = require('../../../src/core/loopLookGraph');
const { loadGrid, validateRing } = require('./full_grid_evaluation');
const [arrivalDirectory, output] = process.argv.slice(2);
if (!arrivalDirectory || !output || fs.existsSync(output))
  throw new Error('Usage: compare_looplook_full_grid.js ARRIVAL_DIRECTORY NEW_OUTPUT_DIRECTORY');
const manifest = JSON.parse(fs.readFileSync(path.join(arrivalDirectory, 'manifest.json')));
assert(manifest.completedAt, 'Arrival experiment must have completed');
const data = loadGrid(manifest.input);
assert.equal(data.inputHash, manifest.inputHash);
const source = new Conrec({ normalizePoles: false, normalizeAntimeridian: false })
  .computeSegments(data.grid, [manifest.level]);
const tiled = JSON.parse(fs.readFileSync(path.join(arrivalDirectory,
  `${manifest.dataset}-${manifest.sizes[0]}-${manifest.orders[0]}-final-diagnostic.geojson`)));
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const edge = (a, b) => JSON.stringify([a, b].map(JSON.stringify).sort());
const sourceEdges = new Set(source.map(s => edge([s.p1.lon, s.p1.lat], [s.p2.lon, s.p2.lat])));
const outputEdges = new Set(tiled.features.flatMap(f => {
  const points = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates;
  return points.slice(1).map((p, i) => edge(points[i], p));
}));
assert.deepEqual([...sourceEdges].sort(), [...outputEdges].sort());
const ringKey = coordinates => hash(canonicalRing(coordinates.map(p => JSON.stringify(p))));
const tiledRings = new Set(tiled.features.filter(f => f.geometry.type === 'Polygon')
  .map(f => ringKey(f.geometry.coordinates[0])));
fs.mkdirSync(output, { recursive: true });
const write = (name, value) => fs.writeFileSync(path.join(output, name), JSON.stringify(value, null, 2) + '\n');
const summary = { input: manifest.input, inputHash: data.inputHash, dimensions: [data.rows, data.cols],
  level: manifest.level, missingSamples: data.missingSamples, arrivalDirectory,
  comparison: 'Same full-grid CONREC extraction, different assembly and repair policies; not ground truth',
  tiled: { rings: tiledRings.size, sourceEdges: sourceEdges.size, exactEdgeUnionEqual: true },
  codeHashes: Object.fromEntries([__filename, path.resolve(__dirname, '../../../src/core/conrec.js'),
    path.resolve(__dirname, '../../../src/algorithms/standard/zalipynis-polygon-reference.js')]
    .map(file => [path.relative(path.resolve(__dirname, '../../..'), file), hash(fs.readFileSync(file))])),
  references: [] };
for (const continuationRule of ['farthest', 'high-left']) {
  for (const repair of [false, true]) {
    const options = { continuationRule, epsilon: repair ? 0.04 : 1e-10,
      mu: repair ? Math.SQRT2 : 0, includeUnclosedLineStrings: true, wrapLongitude: false };
    const reference = new Reference([manifest.level], options);
    const start = performance.now();
    const result = reference.buildFromSegments(source);
    const assemblyMs = performance.now() - start;
    const keys = new Set(result.polygons.map(c => ringKey(c.points.map(p => [p.lon, p.lat]))));
    const name = `${continuationRule}-${repair ? 'paper-tolerances' : 'tight-no-repair'}`;
    write(`${name}.geojson`, reference.referenceToGeoJSON(result, 1));
    const row = { name, options, assemblyMs, metadata: result.metadata,
      invalidPolygons: result.polygons.filter(c => !validateRing(c.points.map(p => [p.lon, p.lat])).valid).length,
      sharedExactRings: [...keys].filter(k => tiledRings.has(k)).length,
      referenceOnlyRings: [...keys].filter(k => !tiledRings.has(k)),
      tiledOnlyRings: [...tiledRings].filter(k => !keys.has(k)) };
    summary.references.push(row);
    console.log(JSON.stringify({ name, polygons: result.polygons.length,
      repaired: result.metadata.repairedPolygons, shared: row.sharedExactRings,
      referenceOnly: row.referenceOnlyRings.length, tiledOnly: row.tiledOnlyRings.length }));
  }
}
summary.completedAt = new Date().toISOString();
write('comparison.json', summary);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
