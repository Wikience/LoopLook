#!/usr/bin/env node
// Frozen shared-owner-trace comparison. Native faces are not scalar-region truth.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { gzipSync, gunzipSync } = require('node:zlib');
const { spawnSync } = require('node:child_process');
const Builder = require('../../../src/algorithms/tiled/topology-aware-strip');
const Replay = require('../../../src/core/loopLook');
const Persistent = require('../../../src/core/incrementalLoopLook');
const Reference = require('../../../src/algorithms/standard/full-grid-polygon-reference');
const Conrec = require('../../../src/core/conrec');
const { canonicalRing } = require('../../../src/core/loopLookGraph');
const { loadGrid, shuffled } = require('./full_grid_evaluation');
const { assemble, scalarAt, controls } = require('./evaluate_polygonization');
const jstsPath = require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] });
const jsts = require(jstsPath);
const writer = new jsts.io.GeoJSONWriter();
const reader = new jsts.io.GeoJSONReader();
const METHODS = ['persistent', 'replay', 'high-left', 'jsts'];
const CASES = [
  ['msl', 'src/tools/visualize/msl.csv', 101194.7475],
  ['msl', 'src/tools/visualize/msl.csv', 100734.56],
  ['msl', 'src/tools/visualize/msl.csv', 101598.81],
  ['sp', 'dataset/two/sp.csv', 100551.55],
  ['sp', 'dataset/two/sp.csv', 98259.55],
  ['sp', 'dataset/two/sp.csv', 101344.55],
];
const INPUT_HASHES = {
  msl: 'ed8edf88c0107e86a1f3f8f6d4bf866cab108bbd42c19a48437a0c346a7a2bd7',
  sp: 'a15b0a33c1a09033ba18bf1377af2253d1f1879ad8a528657c46ed7b80eb4efe',
};
const root = path.resolve(__dirname, '../../..');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const point = p => [p.lon, p.lat];
const edge = (a, b) => JSON.stringify([JSON.stringify(a), JSON.stringify(b)].sort());
const segmentEdge = s => edge(point(s.p1), point(s.p2));
const ringKey = coordinates => hash(canonicalRing(coordinates.map(JSON.stringify)));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value) + '\n');
const zip = (file, value) => fs.writeFileSync(file, gzipSync(JSON.stringify(value), { level: 1 }));
const unzip = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
const signature = r => hash(JSON.stringify({ candidates: r.candidates.map(c => [c.id, c.status, c.provisional]).sort(),
  residual: r.residualSegments.map(s => [s.id, s.status, [...s.sourceIds].sort()]).sort() }));
const geometryLines = g => g.type === 'Polygon' ? g.coordinates : [g.coordinates];

function engine(method) {
  const sources = new Map(), persistent = method === 'persistent' ? new Persistent() : null;
  return update => {
    for (const [id, segments] of update.deltas) {
      if (persistent) persistent.replaceSource(id, segments);
      else if (segments.length) sources.set(id, segments); else sources.delete(id);
    }
    const segments = persistent ? null : [...sources.values()].flat();
    const options = { contextComplete: update.complete, scalarSelection: 'bounded-side' };
    if (persistent) return persistent.snapshot(options);
    if (method === 'replay') return new Replay().addSegments(segments).snapshot(options);
    if (method === 'high-left') return new Reference([update.level], {
      continuationRule: 'high-left', epsilon: 1e-10, mu: 0, wrapLongitude: false,
    }).buildFromSegments(segments);
    // The other engines deduplicate unordered exact edges intrinsically. JSTS
    // requires unique linework: repeated triangle incidences are not parallel
    // physical edges. Charge this normalization inside its assembly interval.
    const seen = new Set();
    return assemble('jsts', segments.filter(s => {
      const key = JSON.stringify([s.level, segmentEdge(s)]);
      if (seen.has(key)) return false;
      seen.add(key); return true;
    }), update.level);
  };
}

// Costed consistently as coordinate materialization plus exact residual reconciliation.
// Native output is retained unmodified, including polygonizer holes and diagnostics.
function publish(method, result, segments, level) {
  let native;
  if (method === 'persistent' || method === 'replay') {
    native = { polygons: result.rings.map(r => ({ type: 'Polygon', coordinates: [r.points.map(point)] })),
      residual: result.residualSegments.map(s => ({ type: 'LineString', coordinates: [point(s.p1), point(s.p2)] })) };
  } else if (method === 'high-left') {
    native = Object.fromEntries(['polygons', 'unclosed', 'discarded'].map(kind => [kind,
      result[kind].map(c => ({ type: kind === 'polygons' ? 'Polygon' : 'LineString',
        coordinates: kind === 'polygons' ? [c.points.map(point)] : c.points.map(point) }))]));
  } else native = Object.fromEntries(Object.entries(result).map(([kind, gs]) => [kind, gs.map(g => writer.write(g))]));
  const represented = new Set();
  const features = [];
  for (const [kind, gs] of Object.entries(native)) for (const geometry of gs) {
    features.push({ type: 'Feature', properties: { level, disposition: kind }, geometry });
    for (const line of geometryLines(geometry)) for (let i = 1; i < line.length; i++) represented.add(edge(line[i - 1], line[i]));
  }
  const missing = new Map();
  for (const s of segments) if (!represented.has(segmentEdge(s))) missing.set(segmentEdge(s), s);
  for (const s of missing.values()) features.push({ type: 'Feature',
    properties: { level, disposition: 'reconciled-source-residual' },
    geometry: { type: 'LineString', coordinates: [point(s.p1), point(s.p2)] } });
  return { native, diagnostic: { type: 'FeatureCollection', features }, reconciledEdges: missing.size };
}

function measure(publication, segments) {
  const source = new Set(segments.map(segmentEdge)), counts = new Map(), rings = new Map();
  let invalid = 0, boundaryEdges = 0;
  for (const [kind, gs] of Object.entries(publication.native)) for (const g of gs) {
    if (kind === 'polygons') {
      for (const line of g.coordinates) rings.set(ringKey(line), line);
      if (!new jsts.operation.valid.IsValidOp(reader.read(g)).isValid()) invalid++;
    }
    for (const line of geometryLines(g)) for (let i = 1; i < line.length; i++) {
      const key = edge(line[i - 1], line[i]);
      counts.set(key, (counts.get(key) || 0) + 1);
      if (kind === 'polygons') boundaryEdges++;
    }
  }
  const added = [...counts.keys()].filter(k => !source.has(k));
  return { nativeCounts: Object.fromEntries(Object.entries(publication.native).map(([k, gs]) => [k, gs.length])),
    rings: [...rings.keys()].sort(), invalid, inputEdges: source.size,
    nativeMissingEdges: [...source].filter(k => !counts.has(k)).length, nativeAddedEdges: added.length,
    duplicateEdgeOccurrences: [...counts.values()].reduce((n, c) => n + c - 1, 0), boundaryEdges,
    nativeLength: [...counts].reduce((sum, [key]) => {
      const [a, b] = JSON.parse(key).map(JSON.parse); return sum + Math.hypot(a[0] - b[0], a[1] - b[1]);
    }, 0), sourceLength: [...source].reduce((sum, key) => {
      const [a, b] = JSON.parse(key).map(JSON.parse); return sum + Math.hypot(a[0] - b[0], a[1] - b[1]);
    }, 0), reconciledEdges: publication.reconciledEdges };
}

// Independent current-field barycentric sampling, never aboveLeft metadata.
// Opposite-side checks are local support, not a region/continuation oracle.
function sampleBoundaries(native, grid, level, complete) {
  const seen = new Set(), rows = [];
  for (const g of native.polygons) for (const line of g.coordinates) {
    const id = ringKey(line); if (seen.has(id)) continue; seen.add(id);
    if (rows.length >= (complete ? 256 : 16)) break;
    const samples = [];
    for (let k = 0; k < Math.min(complete ? 8 : 4, line.length - 1); k++) {
      const i = Math.floor(k * (line.length - 1) / Math.min(complete ? 8 : 4, line.length - 1));
      const a = line[i], b = line[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
      const d = Math.min(1e-5, length * 0.01), x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
      const left = scalarAt(grid, [x - dy / length * d, y + dx / length * d]);
      const right = scalarAt(grid, [x + dy / length * d, y - dx / length * d]);
      samples.push({ edge: i, left, right, status: left === null || right === null
        || Math.abs(left - level) <= 1e-8 || Math.abs(right - level) <= 1e-8 ? 'unknown'
        : (left - level) * (right - level) < 0 ? 'opposite' : 'same-side' });
    }
    rows.push({ id, samples });
  }
  return rows;
}

function extractTrace(data, dataset, level, order, directory) {
  const size = 128, rows = 6, cols = 12, centre = [3, 6], loaded = new Set();
  const all = Array.from({ length: 72 }, (_, k) => [Math.floor(k / cols), k % cols]);
  const arrivals = order === 'reverse' ? all.slice().reverse() : order === 'shuffle' ? shuffled(all, 20261103) : all;
  const builder = new Builder([level], size, { assemblyMode: 'looplook', scalarSelection: 'bounded-side',
    expectedTileCoverage: { minTileI: 0, maxTileI: rows - 1, minTileJ: 0, maxTileJ: cols - 1 } });
  // Evaluation-only extraction sink: no assembly work is hidden in extraction time.
  let deltas;
  builder.loopLook = { replaceSource(id, segments) { deltas.push([id, segments]); } };
  const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
  const extract = grid => conrec.computeSegments(grid, [level]).map(s => ({ ...s,
    id: JSON.stringify([s.level, s.cellLat, s.cellLon, s.triangleIndex]) }));
  const original = extract(data.grid), modified = data.grid.map(row => row.slice());
  for (let r = 384; r < 512; r++) for (let c = 768; c < 896; c++) modified[r][c] += 500;
  const replacement = extract(modified);
  const tile = (pair, grid) => grid.slice(pair[0] * size, (pair[0] + 1) * size)
    .map(row => row.slice(pair[1] * size, (pair[1] + 1) * size));
  const trace = [];
  function step(action, pair, grid, remove = false) {
    deltas = [];
    const start = performance.now();
    if (remove) { loaded.delete(pair.join(',')); builder.removeTile(...pair); }
    else { loaded.add(pair.join(',')); builder.addTile(...pair, tile(pair, grid)); }
    builder.ensureSegmentCache();
    const extractionMs = performance.now() - start;
    const cached = [...builder.segmentCache.values()].flatMap(c => c.emittedSegments);
    const oracle = (grid === modified ? replacement : original).filter(s =>
      [[s.cellLat, s.cellLon], [s.cellLat + 1, s.cellLon], [s.cellLat, s.cellLon + 1], [s.cellLat + 1, s.cellLon + 1]]
        .every(([r, c]) => loaded.has(`${Math.floor(r / size)},${Math.floor(c / size)}`)));
    const incidence = ss => ss.map(s => JSON.stringify([s.id, segmentEdge(s), s.aboveLeft])).sort();
    assert.deepEqual(incidence(cached), incidence(oracle), 'Independent supported-cell provenance');
    trace.push({ action, level, complete: loaded.size === 72, loaded: [...loaded].sort(),
      modified: grid === modified, extractionMs, extractionEqual: true, deltas });
  }
  for (const pair of arrivals) step(`arrive-${pair}`, pair, data.grid);
  step('replace-centre', centre, modified);
  step('evict-centre', centre, data.grid, true);
  step('restore-centre', centre, data.grid);
  step('identical-centre', centre, data.grid);
  const file = path.join(directory, `${dataset}-${level}-${order}-trace.json.gz`);
  zip(file, trace);
  return { file: path.basename(file), sha256: hash(fs.readFileSync(file)), trace };
}

function correctness(trace, data, directory, name, ablations) {
  const states = Object.fromEntries(METHODS.map(m => [m, engine(m)])), sources = new Map(), observations = [];
  const modified = data.grid.map(row => row.slice());
  for (let r = 384; r < 512; r++) for (let c = 768; c < 896; c++) modified[r][c] += 500;
  let finalSignature;
  const integrated = new Builder([trace[0].level], 128, { assemblyMode: 'looplook', scalarSelection: 'bounded-side',
    expectedTileCoverage: { minTileI: 0, maxTileI: 5, minTileJ: 0, maxTileJ: 11 } });
  for (let index = 0; index < trace.length; index++) {
    const update = trace[index];
    for (const [id, ss] of update.deltas) if (ss.length) sources.set(id, ss); else sources.delete(id);
    const segments = [...sources.values()].flat(), results = {}, row = { step: index + 1, action: update.action,
      complete: update.complete, extractionMs: update.extractionMs, methods: {}, ablations: {} };
    const available = new Set(update.loaded), currentGrid = update.modified ? modified : data.grid;
    // Unknown future tiles are NaN even for the independent sampler.
    const supportedGrid = currentGrid.map((r, i) => r.map((v, j) => available.has(`${Math.floor(i / 128)},${Math.floor(j / 128)}`) ? v : NaN));
    for (const method of METHODS) {
      const result = states[method](update); results[method] = result;
      const publication = publish(method, result, segments, update.level);
      const metrics = measure(publication, segments);
      const samples = sampleBoundaries(publication.native, supportedGrid, update.level, index >= 71);
      const statuses = result.candidates?.reduce((counts, c) => { counts[c.status] = (counts[c.status] || 0) + 1; return counts; }, {});
      row.methods[method] = { ...metrics, statuses, exploration: result.exploration,
        incremental: result.incremental && { ...result.incremental, versions: undefined },
        scalarSamples: samples.flatMap(r => r.samples).reduce((a, s) => { a[s.status] = (a[s.status] || 0) + 1; return a; }, {}) };
      zip(path.join(directory, `${name}-${index + 1}-${method}.json.gz`), {
        ...publication, samples, exportSchema: 2,
        candidates: result.candidates?.map(c => ({ ...c, candidateReference: hash(c.id) })),
        // Canonical ring IDs contain whole coordinate sequences. Repeating them
        // for every shared edge can exceed V8's maximum JSON string size. Keep
        // each original ID in its candidate and use lossless references here.
        conflicts: result.conflicts?.map(c => ({ segmentId: c.segmentId, ringRefs: c.ringIds.map(hash) })),
        versions: result.incremental?.versions, summary: row.methods[method] });
    }
    assert.equal(signature(results.persistent), signature(results.replay), `${name}/${index}: persistent/replay`);
    // Independently exercise the public numeric-tile entry point, including export.
    const pair = index < 72 ? update.action.slice(7).split(',').map(Number) : [3, 6];
    if (update.action === 'evict-centre') integrated.removeTile(...pair);
    else integrated.addTile(...pair, currentGrid.slice(pair[0] * 128, (pair[0] + 1) * 128)
      .map(r => r.slice(pair[1] * 128, (pair[1] + 1) * 128)));
    const integratedGeoJSON = integrated.getIsolinesAsGeoJSON();
    assert.equal(signature(integrated.getLoopLookSnapshot()), signature(results.persistent), 'Integrated tile entry point');
    const exported = new Set(integratedGeoJSON.features.flatMap(f => geometryLines(f.geometry)
      .flatMap(line => line.slice(1).map((p, i) => edge(line[i], p)))));
    assert.deepEqual([...exported].sort(), [...new Set(segments.map(segmentEdge))].sort(), 'Integrated edge union');
    row.integratedEqual = true;
    if (index === 71) finalSignature = signature(results.persistent);
    if (index === 74 || index === 75) assert.equal(signature(results.persistent), finalSignature, 'restoration');
    for (const method of METHODS) {
      const a = new Set(row.methods.persistent.rings), b = new Set(row.methods[method].rings);
      row.methods[method].comparison = { shared: [...b].filter(k => a.has(k)).length,
        persistentOnly: [...a].filter(k => !b.has(k)), nativeOnly: [...b].filter(k => !a.has(k)) };
    }
    if (ablations) for (const variant of ['no-branch', 'start-only', 'geometry-only', 'above-sector']) {
      const result = require('./looplook_mechanism_controls').snapshot(segments,
        { contextComplete: update.complete, scalarSelection: 'bounded-side' }, variant);
      const publication = publish('replay', result, segments, update.level), metrics = measure(publication, segments);
      const baseline = new Set(row.methods.replay.rings), keys = new Set(metrics.rings);
      row.ablations[variant] = { ...metrics, exploration: result.exploration,
        baselineOnly: [...baseline].filter(k => !keys.has(k)), variantOnly: [...keys].filter(k => !baseline.has(k)) };
      zip(path.join(directory, `${name}-${index + 1}-${variant}.json.gz`), { ...publication, candidates: result.candidates });
    }
    observations.push(row);
    if ((index + 1) % 12 === 0 || index >= 72) console.log(JSON.stringify({ name, step: index + 1,
      rings: Object.fromEntries(METHODS.map(m => [m, row.methods[m].rings.length])) }));
  }
  return observations;
}

function worker(traceFile, method, destination) {
  assert(global.gc, 'Resource workers require --expose-gc');
  const trace = unzip(traceFile);
  function sequence(measured) {
    const apply = engine(method), sources = new Map(), records = [];
    for (const update of trace) {
      // Shared publication input is prepared outside assembly and publication timing.
      for (const [id, ss] of update.deltas) if (ss.length) sources.set(id, ss); else sources.delete(id);
      const segments = [...sources.values()].flat();
      const start = performance.now(), result = apply(update), assemblyMs = performance.now() - start;
      const publicationStart = performance.now();
      const publication = publish(method, result, segments, update.level);
      const publicationMs = performance.now() - publicationStart;
      if (measured) records.push({ action: update.action, assemblyMs, publicationMs,
        memory: process.memoryUsage(), rings: publication.native.polygons.length,
        resourceLimited: result.exploration?.resourceLimited || false,
        liveStates: result.exploration?.liveStates, sourceEdges: result.accounting?.sourceEdges });
    }
    return records;
  }
  sequence(false); global.gc();
  const baselineMemory = process.memoryUsage(), started = performance.now();
  const records = sequence(true), elapsedMs = performance.now() - started;
  save(destination, { method, trace: path.basename(traceFile), traceHash: hash(fs.readFileSync(traceFile)),
    baselineMemory, records, elapsedMs, lifetimeMaxRssKiB: process.resourceUsage().maxRSS,
    observedAfterUpdateMaxRss: Math.max(...records.map(r => r.memory.rss)) });
}

function comparatorControls() {
  const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
  return controls().map(control => {
    const segments = conrec.computeSegments(control.grid, [control.level]);
    const rows = {};
    for (const method of METHODS) {
      const result = engine(method)({ deltas: [['control', segments]], level: control.level, complete: true });
      const publication = publish(method, result, segments, control.level);
      rows[method] = measure(publication, segments);
      assert.equal(rows[method].nativeMissingEdges, 0, `${control.name}/${method}: geometry loss`);
      assert.equal(rows[method].nativeAddedEdges, 0, `${control.name}/${method}: invented edge`);
      if (method !== 'high-left') {
        assert.equal(rows[method].rings.length, control.expected.rings, `${control.name}/${method}: analytic ring count`);
        assert.equal(rows[method].invalid, 0);
      }
    }
    return { name: control.name, expected: control.expected, rows };
  });
}

function main(output, reuseDirectory) {
  if (!output || fs.existsSync(output)) throw new Error('Provide a NEW output directory');
  fs.mkdirSync(output, { recursive: true });
  const files = [__filename, ...['loopLook', 'incrementalLoopLook', 'loopLookGraph', 'loopLookEvidence',
    'orientationJunctions', 'conrec'].map(n => path.join(root, 'src/core', `${n}.js`)),
  path.join(root, 'src/algorithms/tiled/topology-aware-strip.js'),
  path.join(root, 'src/algorithms/standard/zalipynis-polygon-reference.js'),
  path.join(__dirname, 'looplook_mechanism_controls.js')];
  const protocol = { startedAt: new Date().toISOString(), cases: CASES, inputHashes: INPUT_HASHES,
    orders: ['original', 'reverse', 'shuffle'], seed: 20261103, tileSize: 128, maxStates: 20000,
    methods: METHODS, jstsPath, jstsVersion: jsts.version, repeats: 3,
    codeHashes: Object.fromEntries(files.map(f => [path.relative(root, f), hash(fs.readFileSync(f))])),
    environment: { node: process.version, v8: process.versions.v8, platform: os.platform(), release: os.release(),
      cpu: os.cpus()[0].model, cpus: os.cpus().length, gc: !!global.gc },
    semantics: 'Native faces and boundary rings retained separately; no scientific oracle. No common scalar selection postprocessor.',
    timing: 'Worker assembly includes source update and snapshot; publication includes materialization and source residual reconciliation. No compression/I/O/audit. Untimed identical warmup, fresh state, GC before measured sequence.',
    memory: 'After-update observations, not sampled peaks; lifetime maxRSS includes setup and warmup. No browser claims.',
    deviations: ['Memory uses synchronous after-update observations rather than parent polling; no peak claim.',
      'Native failures/added or missing edges are recorded; reconciliation is a separate labelled diagnostic, never a silent native repair.'] };
  let reused;
  if (reuseDirectory) {
    reused = JSON.parse(fs.readFileSync(path.join(reuseDirectory, 'manifest.json')));
    for (const key of ['cases', 'inputHashes', 'orders', 'seed', 'tileSize', 'maxStates', 'methods', 'jstsVersion'])
      assert.deepEqual(reused[key], protocol[key], `Reuse protocol ${key}`);
    for (const [file, expected] of Object.entries(reused.codeHashes)) if (file !== path.relative(root, __filename))
      assert.equal(protocol.codeHashes[file], expected, `Reuse dependency ${file}`);
    const previousScript = path.join(reuseDirectory, 'evaluated_script.js');
    assert.equal(hash(fs.readFileSync(previousScript)), reused.codeHashes[path.relative(root, __filename)]);
    protocol.reusedFrom = { directory: path.resolve(reuseDirectory), protocolHash: hash(fs.readFileSync(path.join(reuseDirectory, 'protocol.json'))),
      evaluatorHash: hash(fs.readFileSync(previousScript)), completedSequences: reused.sequences.map(s => s.name),
      change: 'Diagnostic export only: candidate hash references replace repeated canonical ring IDs in conflicts. Assembly, geometry, policy and budgets unchanged.' };
    protocol.deviations.push('15 completed correctness sequences reused after diagnostic string-size failure; origin and exact prior evaluator retained. Failed partial sequence rerun, not counted twice.');
    fs.copyFileSync(previousScript, path.join(output, 'previous-evaluator.js'));
  }
  save(path.join(output, 'protocol.json'), protocol);
  // The standalone control runner writes its independently specified expectations.
  const controlRun = spawnSync(process.execPath, [path.join(__dirname, 'looplook_mechanism_controls.js'),
    path.join(output, 'controls.json')], { cwd: root, encoding: 'utf8' });
  assert.equal(controlRun.status, 0, controlRun.stderr || controlRun.stdout);
  save(path.join(output, 'comparator-controls.json'), comparatorControls());
  const manifest = { ...protocol, sequences: [], resourceFiles: [] };
  for (let c = 0; c < CASES.length; c++) {
    const [dataset, input, level] = CASES[c], data = loadGrid(input);
    assert.equal(data.inputHash, INPUT_HASHES[dataset]);
    assert.deepEqual([data.rows, data.cols], [721, 1440]);
    for (const order of protocol.orders) {
      const name = `${dataset}-${level}-${order}`;
      const previous = reused?.sequences.find(s => s.name === name);
      if (previous) {
        assert.equal(previous.count, 76);
        assert.equal(hash(fs.readFileSync(path.join(reuseDirectory, previous.trace))), previous.traceHash);
        for (const file of fs.readdirSync(reuseDirectory).filter(f => f.startsWith(`${name}-`)))
          fs.copyFileSync(path.join(reuseDirectory, file), path.join(output, file));
        manifest.sequences.push({ ...previous, origin: path.resolve(reuseDirectory), exportSchema: 1 });
        save(path.join(output, 'manifest.json'), manifest);
        console.log(JSON.stringify({ reused: name }));
        continue;
      }
      const trace = extractTrace(data, dataset, level, order, output);
      const observations = correctness(trace.trace, data, output, name, order === 'original' && (c === 0 || c === 3));
      zip(path.join(output, `${name}-observations.json.gz`), observations);
      manifest.sequences.push({ name, dataset, level, order, trace: trace.file, traceHash: trace.sha256,
        observations: `${name}-observations.json.gz`, count: observations.length,
        final: observations.at(-1).methods });
      save(path.join(output, 'manifest.json'), manifest);
    }
  }
  for (let repeat = 0; repeat < 3; repeat++) for (const sequence of manifest.sequences.filter(s => s.order === 'original')) {
    const methods = METHODS.slice(repeat).concat(METHODS.slice(0, repeat));
    for (const method of methods) {
      const file = `${sequence.name}-${method}-resource-${repeat + 1}.json`;
      const child = spawnSync(process.execPath, ['--expose-gc', __filename, '--worker',
        path.join(output, sequence.trace), method, path.join(output, file)], { cwd: root, encoding: 'utf8' });
      assert.equal(child.status, 0, child.stderr || child.stdout);
      manifest.resourceFiles.push(file); save(path.join(output, 'manifest.json'), manifest);
      console.log(JSON.stringify({ resource: file }));
    }
  }
  for (const [file, expected] of Object.entries(protocol.codeHashes)) assert.equal(hash(fs.readFileSync(path.join(root, file))), expected, 'Code changed during run');
  manifest.completedAt = new Date().toISOString();
  save(path.join(output, 'manifest.json'), manifest);
}

if (require.main === module) {
  if (process.argv[2] === '--worker') worker(...process.argv.slice(3));
  else main(process.argv[2], process.argv[3]);
}
module.exports = { engine, publish, measure, sampleBoundaries, signature, extractTrace, correctness };

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
