#!/usr/bin/env node
// Original-resolution screening; neither ring closure nor sampled sides certify a scalar region.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');
const os = require('node:os');
const Conrec = require('../../../src/core/conrec');
const Replay = require('../../../src/core/loopLook');
const { canonicalRing } = require('../../../src/core/loopLookGraph');
const { loadGrid, chooseLevels, validateRing, calibrateValidity } = require('./full_grid_evaluation');
const { scalarAt } = require('./evaluate_polygonization');
const ROOT = path.resolve(__dirname, '../../..');
const INPUTS = { msl: 'src/tools/visualize/msl.csv', sp: 'dataset/two/sp.csv' };
const SETTINGS = { maxStates: 20000, contextComplete: true, nearEndpointRadius: 0,
  normalizePoles: false, normalizeAntimeridian: false,
  sampler: { maxRings: 256, maxEdgesPerRing: 8, offsetGridUnits: 1e-5,
    maximumOffsetFractionOfEdge: 0.01, relativeValueTolerance: 1e-12 } };
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const xy = p => [p.lon, p.lat];
const edgeKey = (a, b) => JSON.stringify([JSON.stringify(a), JSON.stringify(b)].sort());
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
const counts = items => items.reduce((out, item) => { out[item] = (out[item] || 0) + 1; return out; }, {});
const indices = (length, maximum) => Array.from({ length: Math.min(length, maximum) },
  (_, i) => Math.floor(i * length / Math.min(length, maximum)));

function sampleSides(rings, grid, level) {
  const records = [], config = SETTINGS.sampler;
  for (const index of indices(rings.length, config.maxRings)) {
    const ring = rings[index], origin = ring.points[0];
    const area = ring.points.slice(1).reduce((sum, b, i) => {
      const a = ring.points[i];
      return sum + (a.lon - origin.lon) * (b.lat - origin.lat)
        - (b.lon - origin.lon) * (a.lat - origin.lat);
    }, 0);
    const samples = [];
    for (const edgeIndex of indices(ring.points.length - 1, config.maxEdgesPerRing)) {
      const a = ring.points[edgeIndex], b = ring.points[edgeIndex + 1];
      const dx = b.lon - a.lon, dy = b.lat - a.lat, length = Math.hypot(dx, dy);
      const offset = Math.min(config.offsetGridUnits, length * config.maximumOffsetFractionOfEdge);
      const midpoint = [(a.lon + b.lon) / 2, (a.lat + b.lat) / 2];
      const direction = Math.sign(area);
      const inside = [midpoint[0] - direction * dy / length * offset,
        midpoint[1] + direction * dx / length * offset];
      const outside = [midpoint[0] + direction * dy / length * offset,
        midpoint[1] - direction * dx / length * offset];
      let interiorValue = null, exteriorValue = null, error = null;
      try { interiorValue = scalarAt(grid, inside); exteriorValue = scalarAt(grid, outside); }
      catch (e) { error = e.message; }
      const tolerance = config.relativeValueTolerance * Math.max(1, Math.abs(level),
        Math.abs(interiorValue || 0), Math.abs(exteriorValue || 0));
      const known = !error && area !== 0 && length > 0 && offset > 0
        && Number.isFinite(interiorValue) && Number.isFinite(exteriorValue)
        && Math.abs(interiorValue - level) > tolerance && Math.abs(exteriorValue - level) > tolerance;
      const expectedAbove = ring.scalarEvidence.interiorSide === 'above';
      const status = !known ? 'unknown' : (interiorValue > level) === expectedAbove
        && (exteriorValue > level) !== expectedAbove ? 'support' : 'contradiction';
      samples.push({ edgeIndex, midpoint, offset, inside, outside, interiorValue, exteriorValue,
        tolerance, status, ...(error ? { error } : {}) });
    }
    records.push({ ringHash: hash(ring.id), interiorSide: ring.scalarEvidence.interiorSide,
      samples, counts: counts(samples.map(s => s.status)) });
  }
  return { method: 'Deterministic evenly spaced ring and edge indices; geometric signed-area interior, independent centre-triangle barycentric scalarAt on both offset sides; no aboveLeft reads.',
    limitation: 'Bounded local samples only; no independent ground truth or global region certification. Near-level/missing/numeric ambiguity is unknown.',
    eligibleRings: rings.length, sampledRings: records.length,
    sampleCounts: counts(records.flatMap(r => r.samples.map(s => s.status))),
    ringCounts: counts(records.map(r => r.counts.contradiction ? 'contradiction'
      : r.counts.unknown ? 'unknown' : 'support')), records };
}

function exportSnapshot(snapshot, level, policy) {
  return { type: 'FeatureCollection', coordinateSystem: 'unmodified grid indices x=column,y=row; open rectangular domain',
    features: [
      ...snapshot.rings.map(r => ({ type: 'Feature', properties: { level, policy, status: r.status,
        ringHash: hash(r.id), interiorSide: r.scalarEvidence?.interiorSide || null },
      geometry: { type: 'Polygon', coordinates: [r.points.map(xy)] } })),
      ...snapshot.residualSegments.map(s => ({ type: 'Feature', properties: { level, policy, status: s.status },
        geometry: { type: 'LineString', coordinates: [xy(s.p1), xy(s.p2)] } })),
    ] };
}

function verifyExport(file, expected) {
  // Re-read the compressed artifact, not merely the in-memory source IDs.
  const exported = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
  const represented = new Set();
  for (const f of exported.features) {
    const line = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates;
    for (let i = 1; i < line.length; i++) represented.add(edgeKey(line[i - 1], line[i]));
  }
  const missing = [...expected].filter(k => !represented.has(k));
  const invented = [...represented].filter(k => !expected.has(k));
  assert.equal(missing.length, 0, 'Export lost source edges');
  assert.equal(invented.length, 0, 'Export invented edges');
  return { sourceUniqueEdges: expected.size, exportedUniqueEdges: represented.size,
    missing: missing.length, invented: invented.length, exactUndirectedCoordinateUnionEqual: true };
}

function main() {
  const output = process.argv[2] && path.resolve(process.argv[2]);
  if (!output || fs.existsSync(output)) throw new Error('Usage: node --expose-gc evaluate_looplook_bounded.js NEW_OUTPUT_DIRECTORY');
  fs.mkdirSync(output, { recursive: true });
  const sourceFiles = [__filename, 'src/core/conrec.js', 'src/core/loopLook.js', 'src/core/loopLookGraph.js',
    'src/core/loopLookEvidence.js', 'src/core/orientationJunctions.js',
    'algorithm_improvement_notes/ambiguity_resolution/scripts/full_grid_evaluation.js',
    'algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_polygonization.js'];
  const sourceHashes = Object.fromEntries(sourceFiles.map(p => [path.relative(ROOT, path.resolve(ROOT, p)),
    hash(fs.readFileSync(path.resolve(ROOT, p)))]));
  const auditFile = path.resolve(__dirname, '../results/looplook-ring-differences-scalar-20261104/audit.json');
  const audit = JSON.parse(fs.readFileSync(auditFile));
  const manifest = { startedAt: new Date().toISOString(), command: process.argv, settings: SETTINGS,
    sourceHashes, priorAudit: { path: path.relative(ROOT, auditFile), hash: hash(fs.readFileSync(auditFile)) },
    node: process.version, cpu: os.cpus()[0]?.model, validityCalibration: calibrateValidity(),
    scope: 'Full-grid original-resolution screening, not held-out validation; diagnostics selected after discovery are labelled separately.',
    limitations: ['No resampling, normalization, filling, snapping or repair; missing cells use existing extractor behaviour.',
      'Open rectangular grid excludes cyclic seam/polar topology; ring validity is planar JSTS only.',
      'Exact union accounting ignores duplicate incidences; raw and unique edge counts are both retained.',
      'Single-process instrumented wall times and memory observations are NOT comparative benchmarks.',
      'Fixed 20000-state budget per snapshot; any truncation is retained, not rerun with a larger budget.',
      'Source-side evidence is not independent truth; independent samples are bounded local diagnostics only.'],
    datasets: [], rows: [] };
  write(path.join(output, 'manifest.json'), manifest);
  for (const [dataset, input] of Object.entries(INPUTS)) {
    const data = loadGrid(input);
    assert.deepEqual([data.rows, data.cols], [721, 1440]);
    const screening = chooseLevels(data);
    const levels = screening.map(l => ({ ...l, strata: ['prespecified-screening'] }));
    const diagnostic = dataset === 'msl' ? 101194.7475 : dataset === 'sp' ? 100551.55 : null;
    if (diagnostic !== null) for (const delta of [0, -0.001, 0.001]) {
      const value = diagnostic + delta, label = `post-discovery-${dataset}-${delta === 0 ? 'exact' : delta}`;
      const existing = levels.find(l => l.value === value);
      if (existing) { existing.sources.push(label); existing.strata.push('post-discovery-diagnostic'); }
      else levels.push({ value, sources: [label], strata: ['post-discovery-diagnostic'] });
    }
    manifest.datasets.push({ dataset, input, inputHash: data.inputHash, dimensions: [data.rows, data.cols],
      missingSamples: data.missingSamples, min: data.min, max: data.max, levels });
    for (let index = 0; index < levels.length; index++) {
      const selected = levels[index], prefix = `${dataset}-${String(index + 1).padStart(2, '0')}`;
      const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
      const start = performance.now();
      const source = conrec.computeSegments(data.grid, [selected.value]);
      const extractionMs = performance.now() - start;
      const expected = new Set(source.map(s => edgeKey(xy(s.p1), xy(s.p2))));
      const replay = new Replay({ maxStates: SETTINGS.maxStates }).addSegments(source);
      const nodes = new Map();
      for (const s of replay.segments.values()) for (const p of [s.p1, s.p2]) {
        const k = JSON.stringify(xy(p));
        nodes.set(k, (nodes.get(k) || 0) + 1);
      }
      const row = { dataset, index: index + 1, ...selected, extractionMs, extractionStats: conrec.getStats(),
        rawEdges: source.length, sourceUniqueEdges: expected.size,
        exactDegreeHistogram: counts([...nodes.values()]),
        junctions: [...nodes].filter(([, degree]) => degree > 2).map(([p, degree]) => ({ point: JSON.parse(p), degree })),
        sourceExactEdgeSetHash: hash(JSON.stringify([...expected].sort())),
        memoryAfterExtraction: process.memoryUsage(), runs: [] };
      for (const policy of [false, true, 'bounded-side']) {
        const before = process.memoryUsage(), t = performance.now();
        const snapshot = replay.snapshot({ contextComplete: true, scalarSelection: policy });
        const snapshotMs = performance.now() - t;
        const file = `${prefix}-${String(policy)}.geojson.gz`;
        fs.writeFileSync(path.join(output, file), zlib.gzipSync(JSON.stringify(exportSnapshot(snapshot, selected.value, policy))));
        const statuses = counts(snapshot.candidates.map(c => c.status));
        const run = { policy, snapshotMs, memoryBefore: before, memoryAfterSnapshot: process.memoryUsage(),
          processLifetimeMaxRSSKiB: process.resourceUsage().maxRSS,
          candidates: snapshot.candidates.length, rings: snapshot.rings.length, statuses,
          invalidCandidates: snapshot.candidates.filter(c => !c.valid).length,
          invalidAcceptedRings: snapshot.rings.filter(r => !validateRing(r.points.map(xy)).valid).length,
          sharedEdgeConflicts: snapshot.conflicts.length, incompatible: statuses['scalar-incompatible'] || 0,
          unknown: statuses['scalar-unknown'] || 0, residualEdges: snapshot.residualSegments.length,
          acceptedSides: counts(snapshot.rings.map(r => r.scalarEvidence?.interiorSide || 'unassigned')),
          candidateSides: counts(snapshot.candidates.map(r => r.scalarEvidence?.interiorSide || 'unassigned')),
          accounting: snapshot.accounting, exploration: snapshot.exploration,
          coverage: verifyExport(path.join(output, file), expected), file,
          artifactHash: hash(fs.readFileSync(path.join(output, file))) };
        assert.equal(run.invalidAcceptedRings, 0);
        if (policy === 'bounded-side') {
          const samples = sampleSides(snapshot.rings, data.grid, selected.value);
          const sampleFile = `${prefix}-independent-sides.json.gz`;
          fs.writeFileSync(path.join(output, sampleFile), zlib.gzipSync(JSON.stringify(samples)));
          const { records, ...summary } = samples;
          run.independentSides = { ...summary, file: sampleFile, artifactHash: hash(fs.readFileSync(path.join(output, sampleFile))) };
        }
        if (selected.value === diagnostic) {
          const prior = audit.report.find(r => r.dataset === dataset);
          const ringHashes = new Set(prior.records.flatMap(r => r.tiledRings.map(ring => ring.hash)));
          run.priorDifferenceRings = snapshot.candidates.filter(c => ringHashes.has(hash(
            canonicalRing(c.points.map(p => JSON.stringify(xy(p)))))))
            .map(c => ({ hash: hash(canonicalRing(c.points.map(p => JSON.stringify(xy(p))))),
              edges: c.segmentIds.length, status: c.status, evidence: c.scalarEvidence,
              bounds: c.points.reduce((b, p) => [Math.min(b[0], p.lon), Math.min(b[1], p.lat),
                Math.max(b[2], p.lon), Math.max(b[3], p.lat)], [Infinity, Infinity, -Infinity, -Infinity]) }));
        }
        row.runs.push(run);
        console.log(JSON.stringify({ dataset, level: selected.value, strata: selected.strata, policy,
          candidates: run.candidates, rings: run.rings, statuses, sides: run.acceptedSides,
          truncated: run.exploration.resourceLimited, samples: run.independentSides?.sampleCounts }));
      }
      write(path.join(output, `${prefix}-summary.json`), row);
      manifest.rows.push(row);
      write(path.join(output, 'manifest.json'), manifest);
      if (global.gc) global.gc();
    }
  }
  manifest.completedAt = new Date().toISOString();
  manifest.sourceHashesAfter = Object.fromEntries(sourceFiles.map(p => [path.relative(ROOT, path.resolve(ROOT, p)),
    hash(fs.readFileSync(path.resolve(ROOT, p)))]));
  manifest.sourceUnchangedDuringRun = JSON.stringify(manifest.sourceHashes) === JSON.stringify(manifest.sourceHashesAfter);
  write(path.join(output, 'manifest.json'), manifest);
  write(path.join(output, 'summary.json'), { completedAt: manifest.completedAt,
    sourceUnchangedDuringRun: manifest.sourceUnchangedDuringRun,
    strataNote: 'Rows may belong to both strata where a diagnostic level equals a prespecified level; do not add overlapping strata.',
    groups: ['prespecified-screening', 'post-discovery-diagnostic'].flatMap(stratum => Object.keys(INPUTS).map(dataset => ({
      stratum, dataset, levels: manifest.rows.filter(r => r.dataset === dataset && r.strata.includes(stratum)).map(r => ({
        level: r.value, runs: r.runs.map(({ policy, candidates, rings, statuses, acceptedSides, residualEdges,
          exploration, independentSides }) => ({ policy, candidates, rings, statuses, acceptedSides, residualEdges,
          truncated: exploration.resourceLimited, independentSamples: independentSides?.sampleCounts })) })),
    }))) });
}

if (require.main === module) main();

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
