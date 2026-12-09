#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Conrec = require('../../../src/core/conrec');
const { loadGrid } = require('./full_grid_evaluation');
const { expectedGridSegments } = require('./controlled_evaluation');

function sameSegment(left, right, tolerance = 1e-9) {
  const near = (a, b) => Math.hypot(a.lat - b.lat, a.lon - b.lon) <= tolerance;
  return (near(left.p1, right.p1) && near(left.p2, right.p2)) ||
    (near(left.p1, right.p2) && near(left.p2, right.p1));
}

function compareExtraction(expected, actual, grid) {
  const cells = new Map();
  for (const [kind, segments] of [['expected', expected], ['actual', actual]]) for (const segment of segments) {
    const key = `${segment.cellLat}:${segment.cellLon}`;
    if (!cells.has(key)) cells.set(key, { row: segment.cellLat, col: segment.cellLon, expected: [], actual: [] });
    cells.get(key)[kind].push(segment);
  }
  const differences = [];
  let missingIncidences = 0, extraIncidences = 0;
  for (const cell of cells.values()) {
    const remaining = cell.actual.slice(), missing = [];
    for (const segment of cell.expected) {
      const index = remaining.findIndex(other => sameSegment(segment, other));
      if (index < 0) missing.push(segment);
      else remaining.splice(index, 1);
    }
    if (missing.length || remaining.length) {
      missingIncidences += missing.length;
      extraIncidences += remaining.length;
      const { row, col } = cell;
      differences.push({ ...cell, corners: [grid[row][col], grid[row][col + 1], grid[row + 1][col + 1], grid[row + 1][col]],
        missing, extra: remaining });
    }
  }
  return { missingTriangleSegmentIncidences: missingIncidences, extraTriangleSegmentIncidences: extraIncidences,
    affectedCells: differences.length, differences };
}

function run(manifestPath) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const data = loadGrid(manifest.file);
  if (data.inputHash !== manifest.inputHash || data.rows !== 721 || data.cols !== 1440) {
    throw new Error('Input identity/full-grid check failed');
  }
  const output = path.join(path.dirname(manifestPath), 'extraction-audit');
  if (fs.existsSync(output)) throw new Error(`Refusing overwrite: ${output}`);
  fs.mkdirSync(output);
  const audit = { generatedAt: new Date().toISOString(), inputHash: data.inputHash,
    dimensions: [data.rows, data.cols], downsampleFactor: 1, geometryToleranceGridUnits: 1e-9,
    contract: 'Exact triangle-plane intersections; on-level edge retained; single point and all-on triangle ignored. Compare segment incidences per source cell; duplicates may represent the same coverage.',
    sourceHashes: Object.fromEntries([__filename, require.resolve('./controlled_evaluation'), require.resolve('../../../src/core/conrec')]
      .map(file => [path.basename(file), crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')])), rows: [] };
  const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
  for (let i = 0; i < manifest.levels.length; i++) {
    const { value } = manifest.levels[i];
    const expected = expectedGridSegments(data.grid, value);
    const actual = conrec.computeSegments(data.grid, [value]);
    const result = compareExtraction(expected, actual, data.grid);
    const { differences, ...counts } = result;
    const row = { level: value, expectedSegmentIncidences: expected.length, actualSegmentIncidences: actual.length, ...counts };
    audit.rows.push(row);
    fs.writeFileSync(path.join(output, `level-${String(i + 1).padStart(2, '0')}.json`), JSON.stringify({ ...row, differences }, null, 2) + '\n');
    console.log(manifest.dataset, JSON.stringify(row));
    if (global.gc) global.gc();
  }
  fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify(audit, null, 2) + '\n');
}

if (require.main === module) {
  if (!process.argv[2]) throw new Error('Usage: node --expose-gc full_grid_extraction_audit.js DATASET_MANIFEST');
  run(path.resolve(process.argv[2]));
}

module.exports = { sameSegment, compareExtraction };

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
