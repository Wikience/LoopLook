#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..');
const protocols = ['full-grid-baseline-20261022', 'full-grid-tight-matching-20261022'];
const datasets = ['msl', 'sp'];
const rows = [], aggregate = [], orderRows = [], extractionRows = [];
let checkedExports = 0;
for (const protocol of protocols) for (const dataset of datasets) {
  const directory = path.join(ROOT, 'results', protocol, dataset);
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json')));
  assert.ok(manifest.completedAt, 'Experiment must be complete');
  assert.deepEqual(manifest.dimensions, [721, 1440]);
  assert.equal(manifest.downsampleFactor, 1);
  assert.equal(manifest.rows.length, 13);
  for (let i = 0; i < manifest.rows.length; i++) {
    const row = manifest.rows[i];
    assert.equal(row.extractionStats.processedCells, 720 * 1439);
    assert.equal(row.extractionStats.skippedMissingCells, row.events.missingCells);
    for (const run of row.runs) {
      assert.equal(run.metadata.inputSegments, row.segments.count);
      assert.equal(run.continuationTraceCount, run.metadata.multiCandidateDecisionCount);
      const base = path.join(directory, `level-${String(i + 1).padStart(2, '0')}`, `${run.rule}-${run.order}`);
      const geojson = JSON.parse(fs.readFileSync(`${base}.geojson`));
      assert.equal(geojson.features.filter(f => f.geometry.type === 'Polygon').length,
        run.metadata.naturalClosedPolygons + run.metadata.repairedPolygons);
      assert.equal(geojson.features.filter(f => f.geometry.type === 'LineString').length, run.metadata.unclosedParts);
      checkedExports++;
      rows.push({ protocol, dataset, levelIndex: i + 1, level: row.value, rule: run.rule, order: run.order,
        segments: row.segments.count, exactSamples: row.events.exactSamples, exactCentres: row.events.exactCentres,
        decisions: run.metadata.multiCandidateDecisionCount, natural: run.metadata.naturalClosedPolygons,
        repaired: run.metadata.repairedPolygons, open: run.metadata.unclosedParts,
        discarded: run.metadata.discardedSmallParts, invalidNatural: run.invalidNaturalPolygons,
        invalidRepaired: run.invalidRepairedPolygons, assemblyMs: run.assemblyMs });
    }
  }
  for (const rule of ['first', 'farthest']) {
    const selected = rows.filter(r => r.protocol === protocol && r.dataset === dataset && r.rule === rule && r.order === 'original');
    aggregate.push({ protocol, dataset, rule, levelsWithDecisions: selected.filter(r => r.decisions > 0).length,
      ...Object.fromEntries(['decisions', 'natural', 'repaired', 'open', 'invalidNatural', 'invalidRepaired']
        .map(key => [key, selected.reduce((sum, r) => sum + r[key], 0)])) });
    const probe = manifest.rows.find(r => r.value === manifest.orderProbeLevel);
    const runs = probe.runs.filter(r => r.rule === rule);
    orderRows.push({ protocol, dataset, rule, level: probe.value,
      distinctGeometries9Decimals: new Set(runs.map(r => r.geometrySignature9Decimals)).size,
      distinctSegmentPartitions: new Set(runs.map(r => r.partitionSignature)).size });
  }
  if (protocol === protocols[0]) {
    const audit = JSON.parse(fs.readFileSync(path.join(directory, 'extraction-audit/summary.json')));
    assert.equal(audit.inputHash, manifest.inputHash);
    extractionRows.push({ dataset, ...Object.fromEntries(['expectedSegmentIncidences', 'actualSegmentIncidences',
      'missingTriangleSegmentIncidences', 'extraTriangleSegmentIncidences', 'affectedCells']
      .map(key => [key, audit.rows.reduce((sum, r) => sum + r[key], 0)])) });
  }
}
// Matching sensitivity must not silently change the source field or extracted segments.
for (const dataset of datasets) {
  const manifests = protocols.map(p => JSON.parse(fs.readFileSync(path.join(ROOT, 'results', p, dataset, 'manifest.json'))));
  assert.equal(manifests[0].inputHash, manifests[1].inputHash);
  assert.deepEqual(manifests[0].levels, manifests[1].levels);
  assert.deepEqual(manifests[0].rows.map(r => r.segments), manifests[1].rows.map(r => r.segments));
}
const fields = Object.keys(rows[0]);
fs.writeFileSync(path.join(ROOT, 'results/full-grid-summary.csv'), [fields.join(','),
  ...rows.map(row => fields.map(key => row[key]).join(','))].join('\n') + '\n');
fs.writeFileSync(path.join(ROOT, 'results/full-grid-summary.json'), JSON.stringify({ checkedExports, aggregate, orderRows, extractionRows }, null, 2) + '\n');
const table = (header, values) => [
  `| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`,
  ...values.map(row => `| ${row.join(' | ')} |`),
].join('\n');
const document = [
  '# Full-grid baseline measurements — 22 October 2026',
  '',
  'Generated from the completed experiment manifests. All real grids are 721 × 1440, downsample factor 1. Counts sum across 13 levels; they are not counts of unique spatial features across levels. Original segment order only in the aggregate table. GeoJSON exports retain grid-index coordinates, not geographic longitude/latitude.',
  '',
  '## Continuation and output counts',
  '',
  'Protocol `angular` uses epsilon 0.04 grid cells (0.01°). Protocol `tight` uses epsilon 0.0001 grid cells (0.000025°). Both use mu √2 grid cells and the identical extracted segments.',
  '',
  table(['Protocol', 'Grid', 'Rule', 'Levels with decisions', 'Competing decisions', 'Natural rings', 'Repaired rings', 'Open parts', 'Invalid natural', 'Invalid repaired'],
    aggregate.map(r => [r.protocol === protocols[0] ? 'angular' : 'tight', r.dataset, r.rule, r.levelsWithDecisions,
      r.decisions, r.natural, r.repaired, r.open, r.invalidNatural, r.invalidRepaired])),
  '',
  '## Extraction audit against independent triangle intersections',
  '',
  'Incidences are counted per source cell, retaining multiplicity. A missing incidence can duplicate coverage emitted by a neighboring triangle/cell; it is not automatically a unique missing piece of the contour. Coordinate comparison tolerance: 1e-9 grid cells. Counts of affected cells are summed across levels.',
  '',
  table(['Grid', 'Expected incidences', 'Actual incidences', 'Missing incidences', 'Extra incidences', 'Affected cell-level pairs'],
    extractionRows.map(r => [r.dataset, r.expectedSegmentIncidences, r.actualSegmentIncidences,
      r.missingTriangleSegmentIncidences, r.extraTriangleSegmentIncidences, r.affectedCells])),
  '',
  '## Focused segment-order probes',
  '',
  'At the first level with a competing decision in each protocol/grid, compare original, reverse and seeded shuffled orders. More than one geometry signature demonstrates sensitivity, but not which output is correct. Signatures ignore ring starting point and orientation and round coordinates to nine decimals; segment membership partitions are a separate metric.',
  '',
  table(['Protocol', 'Grid', 'Level', 'Rule', 'Distinct geometries / 3', 'Distinct segment partitions / 3'],
    orderRows.map(r => [r.protocol === protocols[0] ? 'angular' : 'tight', r.dataset, r.level, r.rule,
      r.distinctGeometries9Decimals, r.distinctSegmentPartitions])),
  '',
  '## Retained artifacts and validation',
  '',
  `Validated ${checkedExports} GeoJSON exports against their manifest counts. Checked full dimensions, completed levels, unchanged input hashes, unchanged extraction across matching protocols, skipped-missing-cell counts, and trace/decision-count agreement.`,
  '',
  '- `full-grid-summary.csv`: all runs, including focused order probes.',
  '- `full-grid-summary.json`: machine-readable aggregates.',
  '- `full-grid-baseline-20261022/{msl,sp}/`: angular-tolerance manifests, GeoJSON, candidate traces and extraction audit.',
  '- `full-grid-tight-matching-20261022/{msl,sp}/`: tight-tolerance manifests, GeoJSON and candidate traces.',
  '- `full-grid-baseline-20261022/controlled.json`: independent triangle controls, validity calibration and repair controls.',
  '- `full-grid-baseline-20261022/lookup-equivalence.json`: lookup-cache equivalence validation.',
  '',
  'This is an open-rectangular-domain baseline with missing-data masks preserved, not a completed global periodic/polar evaluation or a validated new heuristic. Timings are instrumented single-run observations. See `../EXPERIMENT_LOG.md` for interpretation, limitations and next steps.',
  '',
].join('\n');
fs.writeFileSync(path.join(ROOT, 'results/FULL_GRID_RESULTS.md'), document);
console.log(`Validated ${checkedExports} exports; wrote results/FULL_GRID_RESULTS.md and summary CSV/JSON.`);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
