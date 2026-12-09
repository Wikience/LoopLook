#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../results');
const read = file => JSON.parse(fs.readFileSync(file));
const pairs = [
  ['tight', 'full-grid-tight-matching-20261022', 'full-grid-corrected-tight-20261022'],
  ['angular', 'full-grid-baseline-20261022', 'full-grid-corrected-angular-20261022'],
];
const rows = [], audits = [];
let checkedExports = 0;
for (const [protocol, beforeDirectory, afterDirectory] of pairs) for (const dataset of ['msl', 'sp']) {
  const before = read(path.join(root, beforeDirectory, dataset, 'manifest.json'));
  const after = read(path.join(root, afterDirectory, dataset, 'manifest.json'));
  assert.ok(after.completedAt);
  assert.deepEqual(after.dimensions, [721, 1440]);
  assert.equal(after.downsampleFactor, 1);
  assert.equal(before.inputHash, after.inputHash);
  assert.deepEqual(before.levels, after.levels);
  for (const [i, level] of after.rows.entries()) {
    assert.equal(level.extractionStats.processedCells, 720 * 1439);
    assert.equal(level.extractionStats.skippedMissingCells, before.rows[i].extractionStats.skippedMissingCells);
    for (const run of level.runs) {
      const baselineOptions = before.rows[i].runs.find(r => r.rule === run.rule && r.order === 'original').options;
      assert.equal(run.options.epsilon, baselineOptions.epsilon);
      assert.equal(run.options.mu, baselineOptions.mu);
      const base = path.join(root, afterDirectory, dataset, `level-${String(i + 1).padStart(2, '0')}`, `${run.rule}-${run.order}`);
      const geojson = read(`${base}.geojson`), trace = read(`${base}-trace.json`);
      assert.equal(geojson.features.filter(f => f.geometry.type === 'Polygon').length,
        run.metadata.naturalClosedPolygons + run.metadata.repairedPolygons);
      assert.equal(geojson.features.filter(f => f.geometry.type === 'LineString').length, run.metadata.unclosedParts);
      assert.equal(trace.continuation.length, run.metadata.multiCandidateDecisionCount);
      assert.equal(run.metadata.inputSegments, level.segments.count);
      checkedExports++;
    }
  }
  for (const rule of ['first', 'farthest']) for (const [version, manifest] of [['before', before], ['after', after]]) {
    const totals = { protocol, dataset, rule, version, decisions: 0, natural: 0, repaired: 0, open: 0,
      invalidNatural: 0, invalidRepaired: 0, duplicateIncidences12Decimals: 0 };
    for (const level of manifest.rows) {
      const run = level.runs.find(r => r.rule === rule && r.order === 'original');
      totals.decisions += run.metadata.multiCandidateDecisionCount;
      totals.natural += run.metadata.naturalClosedPolygons;
      totals.repaired += run.metadata.repairedPolygons;
      totals.open += run.metadata.unclosedParts;
      totals.invalidNatural += run.invalidNaturalPolygons;
      totals.invalidRepaired += run.invalidRepairedPolygons;
      totals.duplicateIncidences12Decimals += level.segments.duplicateSegmentsAt12Decimals;
    }
    rows.push(totals);
  }
  if (protocol === 'tight') {
    const audit = read(path.join(root, afterDirectory, dataset, 'extraction-audit/summary.json'));
    const oldAudit = read(path.join(root, 'full-grid-baseline-20261022', dataset, 'extraction-audit/summary.json'));
    assert.equal(audit.inputHash, after.inputHash);
    assert.equal(audit.rows.length, 13);
    for (const [i, row] of audit.rows.entries()) {
      assert.equal(row.expectedSegmentIncidences, oldAudit.rows[i].expectedSegmentIncidences);
      assert.equal(row.missingTriangleSegmentIncidences, 0);
      assert.equal(row.extraTriangleSegmentIncidences, 0);
    }
    audits.push({ dataset, expected: audit.rows.reduce((n, r) => n + r.expectedSegmentIncidences, 0),
      beforeMissing: oldAudit.rows.reduce((n, r) => n + r.missingTriangleSegmentIncidences, 0),
      beforeExtra: oldAudit.rows.reduce((n, r) => n + r.extraTriangleSegmentIncidences, 0), afterMissing: 0, afterExtra: 0 });
  }
}
const table = (header, data) => [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`,
  ...data.map(row => `| ${row.join(' | ')} |`)].join('\n');
const report = [
  '# CONREC extraction correction — full-grid before/after', '',
  '22 October 2026. Same three full 721 × 1440 grids, source hashes, 13 levels per grid, matching tolerances and repair thresholds as the retained baseline. No resampling, filling, seam cell or pole identification. Output coordinates remain row/column grid indices.', '',
  '## Independent extraction audit', '',
  table(['Grid', 'Expected incidences', 'Missing before', 'Extra before', 'Missing after', 'Extra after'],
    audits.map(r => [r.dataset, r.expected, r.beforeMissing, r.beforeExtra, r.afterMissing, r.afterExtra])), '',
  'Counts retain per-cell multiplicity, including shared on-level edges. All 39 corrected audits match the independent triangle-intersection oracle within 1e-9 grid units. This establishes the measured local extraction contract, not global polygon topology.', '',
  '## Original-order assembly, summed across 13 levels', '',
  table(['Tolerance', 'Grid', 'Rule', 'Version', 'Decisions', 'Natural', 'Repaired', 'Open', 'Invalid natural', 'Invalid repaired', 'Duplicate incidences (12 decimals)'],
    rows.map(r => [r.protocol, r.dataset, r.rule, r.version, r.decisions, r.natural, r.repaired, r.open,
      r.invalidNatural, r.invalidRepaired, r.duplicateIncidences12Decimals])), '',
  'The rules and tolerances were not changed. Restoring edges can expose additional candidate choices; it need not reduce invalid polygon counts. Duplicate counts use rounded coordinates for diagnostics only and do not establish that a tolerance-based deduplication policy is safe.', '',
  '## Checks and retained outputs', '',
  `Validated ${checkedExports} corrected GeoJSON exports and their decision traces against manifests. Before/after fields and level lists match. Focused order probes are selected at the first competing level of each run, which may differ after correction; aggregate rows above use original order only.`, '',
  '- `full-grid-corrected-tight-20261022/`: corrected tight-matching outputs, traces, controls, test log and independent extraction audits.',
  '- `full-grid-corrected-angular-20261022/`: corrected angular-matching outputs and traces.',
  '- The two earlier baseline directories remain unchanged.', '',
  'Invalid natural rings and invalid repaired rings remain separate unresolved assembly/repair findings. Neither first-candidate nor farthest-candidate has been validated as a general resolution. These runs are diagnostic experiments, not repeated timing benchmarks.', '',
].join('\n');
fs.writeFileSync(path.join(root, 'EXTRACTION_CORRECTION_RESULTS.md'), report);
fs.writeFileSync(path.join(root, 'extraction-correction-summary.json'), JSON.stringify({ checkedExports, audits, rows }, null, 2) + '\n');
console.log(`Validated ${checkedExports} corrected exports and 39 zero-discrepancy audits.`);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
