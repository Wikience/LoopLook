#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../results');
const read = file => JSON.parse(fs.readFileSync(path.join(root, file)));
const sensitivity = read('shared-edge-sensitivity-20261022.json');
const rows = [];
let checkedExports = 0;
for (const protocol of ['tight', 'angular']) for (const dataset of ['msl', 'sp']) {
  const before = read(`full-grid-corrected-${protocol}-20261022/${dataset}/manifest.json`);
  const after = read(`full-grid-unique-${protocol}-20261022/${dataset}/manifest.json`);
  assert.equal(before.inputHash, after.inputHash);
  assert.deepEqual(before.levels, after.levels);
  assert.deepEqual(before.rows.map(r => r.segments), after.rows.map(r => r.segments));
  assert.ok(after.completedAt);
  for (const [i, row] of after.rows.entries()) for (const run of row.runs) {
    const base = `full-grid-unique-${protocol}-20261022/${dataset}/level-${String(i + 1).padStart(2, '0')}/${run.rule}-${run.order}`;
    const geojson = read(`${base}.geojson`), trace = read(`${base}-trace.json`);
    assert.equal(run.metadata.inputSegments, run.metadata.uniqueSegments + run.metadata.duplicateSegments);
    assert.equal(geojson.features.filter(f => f.geometry.type === 'Polygon').length,
      run.metadata.naturalClosedPolygons + run.metadata.repairedPolygons);
    assert.equal(geojson.features.filter(f => f.geometry.type === 'LineString').length, run.metadata.unclosedParts);
    assert.equal(trace.continuation.length, run.metadata.multiCandidateDecisionCount);
    if (run.order === 'original') {
      const sweep = sensitivity.epsilonSweep.find(r => r.dataset === dataset && r.level === row.value && r.epsilon === run.options.epsilon && r.rule === run.rule);
      for (const [key, value] of Object.entries(run.metadata)) assert.deepEqual(sweep[key], value);
    }
    checkedExports++;
  }
  for (const rule of ['first', 'farthest']) for (const [version, manifest] of [['before', before], ['after', after]]) {
    const totals = { protocol, dataset, rule, version, decisions: 0, natural: 0, repaired: 0, open: 0, discarded: 0, invalidNatural: 0, invalidRepaired: 0 };
    for (const level of manifest.rows) {
      const r = level.runs.find(r => r.rule === rule && r.order === 'original');
      for (const [output, input] of Object.entries({ decisions: 'multiCandidateDecisionCount', natural: 'naturalClosedPolygons', repaired: 'repairedPolygons', open: 'unclosedParts', discarded: 'discardedSmallParts' })) totals[output] += r.metadata[input];
      totals.invalidNatural += r.invalidNaturalPolygons;
      totals.invalidRepaired += r.invalidRepairedPolygons;
    }
    rows.push(totals);
  }
}
const dateline = read('full-grid-dateline-20261022/manifest.json');
assert.ok(dateline.completedAt);
for (const row of dateline.rows) for (const run of row.runs) {
  const geojson = read(`full-grid-dateline-20261022/${run.output}`);
  assert.equal(geojson.features.filter(f => f.geometry.type === 'Polygon').length, run.metadata.naturalClosedPolygons);
  assert.equal(geojson.features.filter(f => f.geometry.type === 'LineString').length, run.metadata.unclosedParts);
  assert.equal(run.metadata.repairedPolygons, 0);
  checkedExports++;
}
const table = (head, data) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...data.map(r => `| ${r.join(' | ')} |`)].join('\n');
const epsilonRows = [];
for (const dataset of ['msl', 'sp']) for (const epsilon of [1e-8, 1e-4, 1e-3, 1e-2, 0.04]) for (const rule of ['first', 'farthest']) {
  const runs = sensitivity.epsilonSweep.filter(r => r.dataset === dataset && r.epsilon === epsilon && r.rule === rule);
  assert.equal(runs.length, 13);
  epsilonRows.push([dataset, epsilon, rule, ...['exactDecisions', 'nonzeroMatchDecisions', 'invalidNatural', 'invalidRepaired'].map(k => runs.reduce((n, r) => n + r[k], 0))]);
}
const report = [
  '# Shared-edge handling and remaining ambiguity — 22 October 2026', '',
  'Full 721 × 1440 inputs; no downsampling. Shared edges are deduplicated only by exact unordered endpoints within the same isoline level. Nearby edges and edges on different levels remain distinct. Original raw incidences remain counted as inputSegments; uniqueSegments and duplicateSegments expose the transformation. Extraction itself is unchanged.', '',
  'The default repair distance is now √2 times gridResolution. Experiments continue to pass √2 explicitly, so the default correction does not explain their before/after differences. Spatial epsilon is separate.', '',
  '## Original-order before/after, summed across 13 diagnostic levels', '',
  table(['Tolerance', 'Grid', 'Rule', 'Version', 'Decisions', 'Natural', 'Repaired', 'Open', 'Discarded', 'Invalid natural', 'Invalid repaired'], rows.map(r => [r.protocol, r.dataset, r.rule, r.version, r.decisions, r.natural, r.repaired, r.open, r.discarded, r.invalidNatural, r.invalidRepaired])), '',
  'Deduplication reduces redundant choices, not all junction ambiguities. Identifiers of retained representatives follow input order; no general order-invariance claim follows. Two-point deletion remains a separate policy: angular MSL farthest discards 8,204 short parts versus 3,359 for first (2.44×). These are part counts, not a scalar-field coverage error measurement.', '',
  '## Epsilon sweep', '',
  'Epsilon is in grid units (×0.25 for degrees). Every row sums the same 13 levels. Exact choices have zero matching distance for all candidates; a nonzero-match choice has at least one candidate with nonzero distance. The latter is not automatically an incorrect choice.', '',
  table(['Grid', 'Epsilon', 'Rule', 'Exact choices', 'Nonzero-match choices', 'Invalid natural', 'Invalid repaired'], epsilonRows), '',
  '## Contiguous MSL level band', '',
  'All 51 levels from 101194.50 through 101195.00 Pa in 0.01 Pa steps were evaluated at epsilon 0.0001 grid units, both rules, original order. Each uses the complete grid. The band was chosen after inspecting failures: results estimate frequency only in this band, not the global dataset or held-out performance. Both rules encounter choices at 22/51 levels. First has 95 decisions and no invalid natural rings; farthest has 98 decisions and one invalid natural ring, at one level. This does not make first universally correct or establish scalar-field region semantics.', '',
  '## Dateline audit', '',
  'Rotate all original MSL samples by 720 columns to put the seam at ±180°, then append the first sample column to create the cyclic cell. No averaging or resampling. Use identical segments with wrapping disabled/enabled and mu = 0 to isolate connectivity. The independent periodic-hill control yields two open parts without wrapping and one valid natural ring with wrapping.', '',
  'Across 13 real MSL levels, open parts fall from 63 to zero under both rules. Natural ring counts change from 1,038 to 1,071 (first), and 1,035 to 1,068 (farthest). However, 13 first-rule exported rings and 16 farthest-rule exported rings are invalid. Inspection of first-rule output finds 13 winding rings with a first/last longitude difference of exactly one full period: planar LinearRings are not closed after unwrapping. Farthest retains three additional invalid rings. Periodic connectivity is not a completed planar polygon export solution; pole/region semantics must be addressed rather than inserting an artificial closing chord.', '',
  '## Retained evidence and status', '',
  `Validated ${checkedExports} exports: 180 shared-edge/tolerance outputs and 52 dateline outputs. The 390 epsilon-sweep assemblies agree with repeated exported runs at the overlapping tolerances; the 102 band assemblies retain metrics, not individual GeoJSON files.`, '',
  '- `full-grid-unique-tight-20261022/` and `full-grid-unique-angular-20261022/`: GeoJSON, candidate traces, manifests, test log.',
  '- `shared-edge-sensitivity-20261022.json`: all epsilon/band measurements and level-selection scope.',
  '- `full-grid-dateline-20261022/`: control, source hashes, full-grid periodic experiment and all 52 GeoJSON exports.', '',
  '33 targeted tests pass. A source-grid diamond control retains its whole boundary with no repair, false choices or discarded duplicates. The near-edge/different-level regression also passes. Remaining work: justified M2 pairing and held-out cases; mask-supported repair validation; winding-aware region/pole/export policy. No invalid outputs are hidden and no general solution is claimed. All work remains local/uncommitted.', '',
].join('\n');
fs.writeFileSync(path.join(root, 'SHARED_EDGE_RESULTS.md'), report);
console.log(`Validated ${checkedExports} exports; saved SHARED_EDGE_RESULTS.md.`);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
