#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const Conrec = require('../../../src/core/conrec');
const Reference = require('../../../src/algorithms/standard/full-grid-polygon-reference');
const { loadGrid, validateRing, calibrateValidity } = require('./full_grid_evaluation');
const root = path.resolve(__dirname, '../results');
const output = path.join(root, 'shared-edge-sensitivity-20261022.json');
if (fs.existsSync(output)) throw new Error(`Refusing overwrite: ${output}`);

class DiagnosedReference extends Reference {
  constructor(level, epsilon) {
    super([level], { epsilon, mu: Math.SQRT2 });
    this.exactDecisions = 0;
    this.nonzeroMatchDecisions = 0;
  }

  selectContinuation(candidates, previousPoint) {
    if (candidates.length > 1) {
      if (candidates.every(c => c.distance === 0)) this.exactDecisions++;
      else this.nonzeroMatchDecisions++;
    }
    return super.selectContinuation(candidates, previousPoint);
  }
}

function evaluate(segments, level, epsilon, rule) {
  const reference = new DiagnosedReference(level, epsilon);
  reference.continuationRule = rule;
  const result = reference.buildFromSegments(segments);
  // Exact unordered endpoint identity; independent of any matching epsilon.
  const unique = new Set(segments.map(s => [s.p1, s.p2].map(p => JSON.stringify([p.lat, p.lon])).sort().join(';')));
  assert.equal(result.metadata.uniqueSegments, unique.size);
  assert.equal(result.metadata.duplicateSegments, segments.length - unique.size);
  assert.equal(reference.exactDecisions + reference.nonzeroMatchDecisions, result.metadata.multiCandidateDecisionCount);
  const invalid = result.polygons.filter(p => !validateRing(p.points.map(q => [q.lon, q.lat])).valid);
  return { level, epsilon, rule, exactDecisions: reference.exactDecisions,
    nonzeroMatchDecisions: reference.nonzeroMatchDecisions, ...result.metadata,
    invalidNatural: invalid.filter(p => !p.repaired).length, invalidRepaired: invalid.filter(p => p.repaired).length };
}

const report = { generatedAt: new Date().toISOString(), validityCalibration: calibrateValidity(),
  source: 'Complete 721 x 1440 samples; no resampling/filling, open rectangular domain.',
  epsilonUnits: 'grid units; multiply by 0.25 for degrees', mu: Math.SQRT2,
  epsilonSweep: [], bandSweep: [], inputs: [] };
for (const dataset of ['msl', 'sp']) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'full-grid-unique-tight-20261022', dataset, 'manifest.json')));
  const data = loadGrid(manifest.file);
  assert.equal(data.inputHash, manifest.inputHash);
  assert.deepEqual([data.rows, data.cols], [721, 1440]);
  report.inputs.push({ dataset, hash: data.inputHash, file: manifest.file, dimensions: [data.rows, data.cols] });
  const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
  for (const { value } of manifest.levels) {
    const segments = conrec.computeSegments(data.grid, [value]);
    for (const epsilon of [1e-8, 1e-4, 1e-3, 1e-2, 0.04]) for (const rule of ['first', 'farthest']) {
      report.epsilonSweep.push({ dataset, ...evaluate(segments, value, epsilon, rule) });
    }
    if (global.gc) global.gc();
  }
  console.log(`Completed epsilon sweep: ${dataset}`);
  if (dataset === 'msl') {
    report.bandDefinition = { min: 101194.5, max: 101195, step: 0.01, levels: 51, units: 'Pa',
      selection: 'Selected after observing MSL failures near 101194.81 Pa. Conditional frequency within this band only; not global prevalence or a held-out validation set.' };
    for (let integer = 10119450; integer <= 10119500; integer++) {
      const level = integer / 100;
      const segments = conrec.computeSegments(data.grid, [level]);
      for (const rule of ['first', 'farthest']) report.bandSweep.push(evaluate(segments, level, 1e-4, rule));
      if (global.gc) global.gc();
    }
    console.log('Completed 51-level MSL band sweep');
  }
}
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(`Saved ${report.epsilonSweep.length} epsilon-sweep and ${report.bandSweep.length} band-sweep runs.`);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
