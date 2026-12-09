#!/usr/bin/env node
// Actual numeric tile arrivals; full-grid segments are an audit oracle only.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { gzipSync } = require('node:zlib');
const assert = require('node:assert/strict');
const Builder = require('../../../src/algorithms/tiled/topology-aware-strip');
const Conrec = require('../../../src/core/conrec');
const Replay = require('../../../src/core/loopLook');
const scalarGrid = require('../../../src/core/scalarGrid');
const { loadGrid, shuffled } = require('./full_grid_evaluation');
const output = process.argv[2];
if (!output || fs.existsSync(output)) throw new Error('Provide a NEW output directory');
const args = process.argv.slice(3);
const dataset = args.find(a => a.startsWith('--dataset='))?.split('=')[1] || 'msl';
const inputs = { msl: 'src/tools/visualize/msl.csv', sp: 'dataset/two/sp.csv' };
assert(inputs[dataset], 'dataset must be msl or sp');
const orders = args.find(a => a.startsWith('--orders='))?.split('=')[1].split(',')
  || (args.includes('--original-only') ? ['original'] : ['original', 'reverse', 'shuffle', 'withheld']);
assert(orders.length && orders.every(o => ['original', 'reverse', 'shuffle', 'withheld'].includes(o)));
const scalarSelection = args.includes('--bounded-side') ? 'bounded-side' : false;
const near = args.includes('--near');
const sizes = args.filter(a => !a.startsWith('--')).map(Number);
if (!sizes.length) sizes.push(64, 128);
assert(sizes.every(n => Number.isInteger(n) && n >= 2));
const seed = 20261103;
const input = inputs[dataset];
const data = loadGrid(input);
assert.deepEqual([data.rows, data.cols], [721, 1440]);
// Preserve the previous MSL level; use the predetermined median rule elsewhere.
const explicitLevel = args.find(a => a.startsWith('--level='))?.slice('--level='.length);
const level = explicitLevel === undefined
  ? dataset === 'msl' ? 101194.7475 : data.values[Math.floor(0.5 * (data.values.length - 1))]
  : Number(explicitLevel);
assert(Number.isFinite(level) && explicitLevel !== '', '--level must be a finite native-unit value');
const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
const extract = grid => conrec.computeSegments(grid, [level]).map(s => ({ ...s,
  id: JSON.stringify([s.level, s.cellLat, s.cellLon, s.triangleIndex]) }));
const originalSegments = extract(data.grid);
const edgeKey = (level, a, b) => JSON.stringify([level, ...[JSON.stringify(a), JSON.stringify(b)].sort()]);
const segmentKey = s => edgeKey(s.level, [s.p1.lon, s.p1.lat], [s.p2.lon, s.p2.lat]);
const signature = r => JSON.stringify({ candidates: r.candidates.map(c => [c.id, c.status, c.provisional]).sort(),
  residual: r.residualSegments.map(s => [s.id, s.status, [...s.sourceIds].sort()]).sort() });
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
fs.mkdirSync(output, { recursive: true });
const write = (file, value) => fs.writeFileSync(path.join(output, file), JSON.stringify(value) + '\n');
const fullGrid = new Replay().addSegments(originalSegments).snapshot({ contextComplete: true, scalarSelection });
assert.equal(fullGrid.exploration.resourceLimited, false, 'full-grid traversal budget');
const manifest = { startedAt: new Date().toISOString(), dataset, input, inputHash: data.inputHash,
  dimensions: [data.rows, data.cols], missingSamples: data.missingSamples, level, seed, sizes,
  levelRule: explicitLevel !== undefined ? 'explicit native-unit level'
    : dataset === 'msl' ? 'previous fixed MSL level' : 'finite-sample empirical median',
  orders, scalarSelection, nearPolicy: near ? { nearEndpointRadius: 0.04, maxAssociationStates: 8,
    provisionalMode: 'snapping', valueTolerance: 1e-6,
    regionMode: null, context: null, reason: 'No justified global bounded-region interpretation for climate contours' } : null,
  fullGrid: { rings: fullGrid.rings.length, residualEdges: fullGrid.residualSegments.length,
    sourceEdges: fullGrid.accounting.sourceEdges, exploration: fullGrid.exploration },
  maxStates: 20000, scope: 'Real tile/halo extraction and persistent assembly, open rectangular grid indices',
  checks: ['fresh replay of cached segments', 'independent supported full-grid cell linework and provenance',
    'exact exported polygon+diagnostic edge union', 'arrival-order and restoration equivalence'],
  outputFormat: 'Every step: diagnostic.geojson.gz and versions.json.gz; final polygon-only GeoJSON',
  codeHashes: Object.fromEntries(['src/core/conrec.js', 'src/core/loopLook.js', 'src/core/loopLookGraph.js',
    'src/core/loopLookNear.js', 'src/core/loopLookField.js', 'src/core/scalarGrid.js',
    'src/core/loopLookEvidence.js', 'src/core/orientationJunctions.js',
    'src/core/incrementalLoopLook.js', 'src/algorithms/tiled/topology-aware-strip.js',
    'algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_looplook_tiles.js']
    .map(file => [file, hash(fs.readFileSync(path.resolve(__dirname, '../../..', file)))])), runs: [] };
write('protocol.json', manifest);
write('full-grid-diagnostic.geojson', { type: 'FeatureCollection', features: [
  ...fullGrid.rings.map(c => ({ type: 'Feature', properties: { level: c.level },
    geometry: { type: 'Polygon', coordinates: [c.points.map(p => [p.lon, p.lat])] } })),
  ...fullGrid.residualSegments.map(s => ({ type: 'Feature', properties: { level: s.level, status: s.status },
    geometry: { type: 'LineString', coordinates: [s.p1, s.p2].map(p => [p.lon, p.lat]) } }))] });
let finalSignature;
for (const size of sizes) {
  const rowTiles = Math.ceil(data.rows / size), colTiles = Math.ceil(data.cols / size);
  const all = Array.from({ length: rowTiles * colTiles }, (_, k) => [Math.floor(k / colTiles), k % colTiles]);
  const centre = [Math.floor(rowTiles / 2), Math.floor(colTiles / 2)];
  const centreKey = centre.join(',');
  const tile = ([i, j], grid = data.grid) => grid.slice(i * size, (i + 1) * size)
    .map(row => row.slice(j * size, (j + 1) * size));
  for (const order of orders) {
    const arrivals = order === 'reverse' ? all.slice().reverse() : order === 'shuffle' ? shuffled(all, seed)
      : order === 'withheld' ? all.filter(pair => pair.join(',') !== centreKey).concat([centre]) : all;
    const name = `${dataset}-${size}-${order}`;
    const builder = new Builder([level], size, { assemblyMode: 'looplook', maxStates: manifest.maxStates,
      scalarSelection,
      compareNearEndpoints: near, nearEndpointRadius: near ? 0.04 : 0,
      maxAssociationStates: 8, provisionalMode: near ? 'snapping' : undefined,
      expectedTileCoverage: { minTileI: 0, maxTileI: rowTiles - 1, minTileJ: 0, maxTileJ: colTiles - 1 } });
    if (near) builder.loopLookEvidence.scalarField = {
      sample: scalarGrid(data.rows, data.cols, (r, c) => builder.getValueAtGlobalCoordinate(r, c)),
      valueTolerance: 1e-6, autoProbes: true, revision: 0,
    };
    const loaded = new Set();
    let referenceSegments = originalSegments, step = 0;
    const supported = s => [[s.cellLat, s.cellLon], [s.cellLat + 1, s.cellLon],
      [s.cellLat, s.cellLon + 1], [s.cellLat + 1, s.cellLon + 1]]
      .every(([r, c]) => loaded.has(`${Math.floor(r / size)},${Math.floor(c / size)}`));
    function check(action, update) {
      const start = performance.now();
      if (update) update();
      const geojson = builder.getIsolinesAsGeoJSON(), actual = builder.getLoopLookSnapshot();
      const incrementalMs = performance.now() - start;
      const complete = loaded.size === all.length;
      assert.equal(actual.contextComplete, complete);
      assert.equal(actual.exploration.resourceLimited, false, `${name}/${action}: persistent budget`);
      // Cache replay tests state maintenance independently of extraction.
      const cached = [...builder.segmentCache.values()].flatMap(c => c.emittedSegments);
      const replayStart = performance.now();
      const replay = new Replay().addSegments(cached).snapshot({ contextComplete: complete, scalarSelection });
      const replayMs = performance.now() - replayStart;
      assert.equal(replay.exploration.resourceLimited, false);
      assert.equal(signature(actual), signature(replay), `${name}/${action}: replay`);
      // Independently extract full-grid linework, then retain only supported cells.
      // This expected geometry is never supplied to the tile builder.
      const expected = referenceSegments.filter(supported);
      const incidences = segments => segments.map(s => JSON.stringify([segmentKey(s), s.id])).sort();
      assert.deepEqual(incidences(cached), incidences(expected), `${name}/${action}: extraction/provenance`);
      const represented = new Set();
      for (const f of geojson.features) {
        const line = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates;
        for (let n = 1; n < line.length; n++) represented.add(edgeKey(f.properties.level, line[n - 1], line[n]));
      }
      assert.deepEqual([...represented].sort(), [...new Set(expected.map(segmentKey))].sort());
      const provisional = builder.getProvisionalReconstructions();
      assert.equal(provisional.features.length, 0, 'Do not invent a global climate-region contract');
      const prefix = `${name}-${String(++step).padStart(3, '0')}`;
      fs.writeFileSync(path.join(output, `${prefix}-diagnostic.geojson.gz`),
        gzipSync(JSON.stringify(geojson), { level: 1 }));
      fs.writeFileSync(path.join(output, `${prefix}-versions.json.gz`),
        gzipSync(JSON.stringify(actual.incremental), { level: 1 }));
      if (near) fs.writeFileSync(path.join(output, `${prefix}-provisional.geojson.gz`),
        gzipSync(JSON.stringify(provisional), { level: 1 }));
      const { versions, ...persistent } = actual.incremental;
      const row = { name, step, action, loadedTiles: loaded.size, complete,
        rings: actual.rings.length, residualEdges: actual.residualSegments.length,
        candidateStatuses: actual.candidates.reduce((counts, c) => {
          counts[c.status] = (counts[c.status] || 0) + 1; return counts;
        }, {}),
        junctions: actual.evidence.junctions,
        sourceEdges: actual.accounting.sourceEdges, emittedIncidences: cached.length,
        incrementalMs, replayMs, recomputedTileKeys: geojson.metadata.segmentCache.recomputedTileKeys,
        persistent, exploration: actual.exploration, replayEqual: true,
        near: actual.nearEndpointAnalysis && { proposals: actual.nearEndpointAnalysis.proposals.length,
          hypotheses: actual.nearEndpointAnalysis.hypotheses.length,
          exploration: actual.nearEndpointAnalysis.exploration,
          fieldComparison: actual.nearEndpointAnalysis.fieldComparison,
          incremental: actual.nearEndpointAnalysis.incremental },
        provisional: actual.provisionalPublication,
        extractionIncidencesEqual: true, sourceOutputEdgesEqual: true, files: prefix };
      manifest.runs.push(row); write('manifest.json', manifest);
      console.log(JSON.stringify({ name, step, action, rings: row.rings, sourceEdges: row.sourceEdges,
        liveStates: row.exploration.liveStates, retainedVersions: persistent.retainedVersions }));
      return actual;
    }
    for (const pair of arrivals) check(`arrive-${pair}`, () => {
      loaded.add(pair.join(',')); builder.addTile(...pair, tile(pair));
    });
    const modified = data.grid.map(row => row.slice());
    for (let r = centre[0] * size; r < Math.min(data.rows, (centre[0] + 1) * size); r++) {
      for (let c = centre[1] * size; c < Math.min(data.cols, (centre[1] + 1) * size); c++)
        modified[r][c] += 500;
    }
    referenceSegments = extract(modified);
    check(`replace-${centreKey}`, () => builder.addTile(...centre, tile(centre, modified)));
    referenceSegments = originalSegments;
    check(`evict-${centreKey}`, () => { loaded.delete(centreKey); builder.removeTile(...centre); });
    check(`restore-${centreKey}`, () => { loaded.add(centreKey); builder.addTile(...centre, tile(centre)); });
    const repeated = check('repeat-identical-tile', () => builder.addTile(...centre, tile(centre)));
    assert.equal(repeated.exploration.createdStates, 0);
    assert.equal(repeated.incremental.recomputedComponents, 0);
    const final = signature(repeated);
    assert.equal(final, signature(fullGrid), `${name}: final differs from full-grid assembly`);
    if (finalSignature === undefined) finalSignature = final;
    assert.equal(final, finalSignature, `${name}: final output differs`);
    const geojson = builder.getIsolinesAsGeoJSON();
    write(`${name}-final-diagnostic.geojson`, geojson);
    if (near) write(`${name}-final-provisional.geojson`, builder.getProvisionalReconstructions());
    write(`${name}-final-polygons.geojson`, { ...geojson,
      features: geojson.features.filter(f => f.geometry.type === 'Polygon') });
  }
}
manifest.completedAt = new Date().toISOString();
write('manifest.json', manifest);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
