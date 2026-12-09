#!/usr/bin/env node
// Controlled endpoint mutation, not a naturally occurring climate-data repair.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const Conrec = require('../../../src/core/conrec');
const Replay = require('../../../src/core/loopLook');
const Persistent = require('../../../src/core/incrementalLoopLook');
const scalarGrid = require('../../../src/core/scalarGrid');
const { canonicalRing } = require('../../../src/core/loopLookGraph');
const output = process.argv[2];
if (!output || fs.existsSync(output)) throw new Error('Provide a NEW output directory');
fs.mkdirSync(output, { recursive: true });
const write = (name, value) => fs.writeFileSync(path.join(output, name), JSON.stringify(value) + '\n');
const grid = Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, (_, c) =>
  2 - (r - 2) ** 2 - (c - 2) ** 2));
const original = new Conrec({ normalizePoles: false, normalizeAntimeridian: false }).computeSegments(grid, [0.3]);
const mutated = original.map((s, i) => i ? s : { ...s, p1: { ...s.p1, lon: s.p1.lon + 1e-6 } });
const baseline = new Replay().addSegments(original).snapshot({ contextComplete: true });
assert.equal(baseline.rings.length, 1);
const field = { sample: scalarGrid(5, 5, (r, c) => grid[r][c]), revision: 0,
  autoProbes: true, valueTolerance: 1e-10, regionMode: 'bounded-above-union',
  context: { bounds: { minX: 0.1, maxX: 3.9, minY: 0.1, maxY: 3.9 }, maxCells: 16 } };
const options = { contextComplete: true, nearEndpointRadius: 1.5e-6,
  compareNearEndpoints: true, provisionalMode: 'snapping', scalarField: field };
const engine = new Persistent().replaceSource('input', mutated);
const steps = [];
function check(name, expected, override = {}) {
  const result = engine.snapshot({ ...options, ...override });
  const publication = result.provisionalPublication;
  assert.equal(publication.features.length, expected);
  assert.equal(result.rings.length, 0, 'Never replace exact geometry with the provisional repair');
  if (expected) assert.equal(canonicalRing(publication.features[0].geometry.coordinates[0].map(JSON.stringify)),
    canonicalRing(baseline.rings[0].points.map(p => JSON.stringify([p.lon, p.lat]))));
  write(`${name}-provisional.geojson`, { type: 'FeatureCollection', features: publication.features });
  steps.push({ name, publication, fieldComparison: result.nearEndpointAnalysis.fieldComparison,
    exactRings: result.rings.length, contextComplete: result.contextComplete });
}
write('input.json', { grid, level: 0.3, original, mutated, mutation: 'First p1 longitude + 1e-6 grid units' });
write('full-grid-reference.geojson', { type: 'FeatureCollection', features: baseline.rings.map(c => ({
  type: 'Feature', properties: { level: c.level }, geometry: { type: 'Polygon',
    coordinates: [c.points.map(p => [p.lon, p.lat])] } })) });
check('01-supported', 1);
check('02-retained', 1);
const value = grid[4][4];
grid[4][4] = NaN; field.revision = 1; engine.invalidateScalarCells(['3,3'], 1);
check('03-missing-context', 0);
assert.equal(steps.at(-1).publication.retractedIds.length, 1);
grid[4][4] = value; field.revision = 2; engine.invalidateScalarCells(['3,3'], 2);
check('04-restored', 1);
check('05-incomplete-extraction', 0, { contextComplete: false });
check('06-complete-again', 1);
check('07-association-budget', 0, { maxAssociationStates: 1 });
check('08-budget-restored', 1);
engine.replaceSource('input', []);
check('09-source-withdrawn', 0);
write('manifest.json', { completedAt: new Date().toISOString(),
  scope: 'Analytic full-grid endpoint mutation and evidence lifecycle; not a real-data accuracy result', steps });
console.log(JSON.stringify({ steps: steps.length, exactFullGridRingRecovered: true,
  missingContextRetracts: true, sourceWithdrawalRetracts: true }));

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
