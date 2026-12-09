// Evaluation-only full tile-update harness. Production algorithms remain unchanged.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = HERE, ROOT = path.resolve(HERE, '../..');
const Builder = require('./snapshot/src/algorithms/tiled/topology-aware-strip');
const { canonicalRing, storeSegments } = require('./snapshot/src/core/loopLookGraph');
const { splitClosedWalk } = require('./split_walk.cjs');
function shuffled(items, seed) {
 const result = items.slice(); let state = seed >>> 0;
 for (let i=result.length-1;i>0;i--) {
  state=(Math.imul(state,1664525)+1013904223)>>>0;
  const j=state%(i+1); [result[i],result[j]]=[result[j],result[i]];
 } return result;
}
const jsts = require(require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }));
const reader = new jsts.io.GeoJSONReader();
const hash = x => crypto.createHash('sha256').update(x).digest('hex');
const manifestBytes = fs.readFileSync(path.join(DIR, 'cases.json'));
assert.equal(hash(manifestBytes), fs.readFileSync(path.join(DIR, 'cases.sha256'), 'utf8').split(' ')[0]);
const manifest = JSON.parse(manifestBytes);
const d3Path = path.join(HERE, 'snapshot/d3-contour/src/contours.js');
// Only the extracted upstream stitch function is needed; no raster extractor.
const d3Source = fs.readFileSync(d3Path, 'utf8');
const start = d3Source.indexOf('    function stitch(line) {');
const end = d3Source.indexOf('\n  }\n\n  function index', start);
assert(start > 0 && end > start);
const d3Factory = new Function('index', `var fragmentByStart=[],fragmentByEnd=[],x=0,y=0;
 const rings=[];const callback=ring=>rings.push(ring);${d3Source.slice(start, end)}
 return {add:stitch,rings};`);
const gdalBinary = path.join(HERE, 'gdal-segment-adapter');
const contrekBinary = path.join(ROOT, 'build/competitor-evaluation/contrek/build/native');
function files(dir) { return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(path.join(dir,e.name)):[path.join(dir,e.name)]); }
const frozenFiles = [...new Set([...Object.keys(require.cache), ...files(path.join(HERE,'snapshot')), d3Path, gdalBinary,
 fileURLToPath(import.meta.url), path.join(HERE,'run.mjs'), path.join(HERE,'split_walk.cjs'), path.join(HERE,'PROTOCOL.md')])];
const frozenHashes = Object.fromEntries(frozenFiles.map(f => [f, hash(fs.readFileSync(f))]));
const METHODS = ['looplook', 'd3-stitch-split', 'gdal-merger-split'];
const selected = manifest.cases.filter(c => c.input).filter((c,i)=>!process.argv.includes('--smoke') || i===0); assert.equal(manifest.cases.filter(c=>c.input).length,8);
const repetitions = process.argv.includes('--smoke') ? 1 : 5;
const warmups = process.argv.includes('--smoke') ? 0 : 1;
const outputName = process.argv.includes('--smoke') ? 'smoke' : 'results';
const point = p => [p.lon, p.lat];
const edge = (a, b) => JSON.stringify([JSON.stringify(a), JSON.stringify(b)].sort());
const segmentKey = s => edge(point(s.p1), point(s.p2));
function canonicalAll(keys) {
 const v=keys.slice(0,-1); if (!v.length) return '[]';
 const min=v.reduce((a,b)=>a<b?a:b), choices=[];
 for(const d of [v,v.slice().reverse()]) for(let i=0;i<d.length;i++) if(d[i]===min) choices.push(JSON.stringify(d.slice(i).concat(d.slice(0,i))));
 return choices.sort()[0];
}
const ringKey = r => hash(canonicalAll(r.map(JSON.stringify)));
const ringsOf = g => g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : [];
const polygonsOf = g => g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
const geometryKey = fc => hash(JSON.stringify(fc.features.map(f => f.geometry.type === 'LineString'
 ? ['L', edge(...f.geometry.coordinates)]
 : [f.geometry.type, polygonsOf(f.geometry).map(p => [ringKey(p[0]), p.slice(1).map(ringKey).sort()]).sort()]).sort()));

// A real live process, not a pre-scripted whole trace. Each request is awaited
// before the next tile update, including pipe transfer and JSON materialization.
class Lines {
 constructor(command, args, options = {}) {
  this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], ...options });
  this.queue = []; this.waiters = []; this.errors = ''; this.failure = null;
  this.child.stderr.on('data', data => { this.errors += data; });
  this.child.on('error', e => this.fail(e));
  this.closed = new Promise(resolve => this.child.on('close', (code, signal) => {
   const e = new Error(`Child exited ${code}/${signal}: ${this.errors}`);
   if (this.waiters.length || code !== 0) this.fail(e);
   resolve({ code, signal });
  }));
  createInterface({ input: this.child.stdout }).on('line', text => {
   const waiter = this.waiters.shift(); if (waiter) waiter.resolve(text); else this.queue.push(text);
  });
 }
 fail(e) { this.failure = e; for (const waiter of this.waiters.splice(0)) waiter.reject(e); }
 async request(text) {
  if (this.failure) throw this.failure;
  const response = this.queue.length ? Promise.resolve(this.queue.shift()) : new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  this.child.stdin.write(text + '\n');
  return JSON.parse(await response);
 }
 async end() { this.child.stdin.end(); const result = await this.closed; assert.equal(result.code, 0, this.errors); }
}
class Assembly {
 constructor(method, level) {
  this.method = method.replace(/-split$/, ''); this.level = level; this.sources = new Map(); this.previous = new Map(); this.first = true; this.step = 0;
  if (this.method === 'd3-stitch') this.d3 = d3Factory(JSON.stringify);
  else this.bridge = new Lines(gdalBinary, []);
 }
 replaceSource(id, segments) { if (segments.length) this.sources.set(id, segments); else this.sources.delete(id); }
 async snapshot({ contextComplete }) {
  // Exact source deduplication is the existing common graph helper. It does not
  // select rings, node intersections or repair output for either competitor.
  const segments = [...storeSegments(new Map(), [...this.sources.values()].flat()).values()];
  const signature = s => JSON.stringify([point(s.p1), this.method === 'd3-stitch' ? s.aboveLeft : null]);
  const next = new Map(segments.map(s => [segmentKey(s), signature(s)]));
  const rebuild = [...this.previous].some(([k, v]) => !next.has(k) || next.get(k) !== v);
  const feed = rebuild ? segments : segments.filter(s => !this.previous.has(segmentKey(s)));
  let rings;
  if (this.method === 'd3-stitch') {
   if (rebuild) this.d3 = d3Factory(JSON.stringify);
   for (const s of feed) if (typeof s.aboveLeft === 'boolean') this.d3.add(s.aboveLeft ? [point(s.p1), point(s.p2)] : [point(s.p2), point(s.p1)]);
   rings = this.d3.rings;
  } else {
   const bridgeStart = performance.now();
   const reset = this.first || rebuild ? `NEW ${this.level}\n` : '';
   const response = await this.bridge.request(`${reset}STEP ${this.step++} ${feed.length}\n${feed.map(s => [...point(s.p1), ...point(s.p2)].join(' ')).join('\n')}`);
   this.nativeMs = response.assemblyMs; this.bridgeMs = performance.now() - bridgeStart;
   rings = response.rings;
  }
  this.rawRings = rings; rings = rings.flatMap(splitClosedWalk);
  this.splitRings = rings;
  this.last = { postprocessing: 'exact repeated-vertex splitting', update: rebuild ? 'adapter-full-assembly-rebuild' : 'retained-insert-only', feedEdges: feed.length,
   unorientableInputEdges: this.method === 'd3-stitch' ? segments.filter(s => typeof s.aboveLeft !== 'boolean').length : 0,
   unfinishedFragments: 'not published by native API; residual publication comes from adapter source ledger' };
  this.first = false; this.previous = next;
  const used = new Set(); for (const r of rings) for (let i = 1; i < r.length; i++) used.add(edge(r[i - 1], r[i]));
  return { rings: rings.map((r, id) => ({ id, level: this.level, status: 'native-closed-unvalidated', provisional: !contextComplete,
    points: r.map(([lon, lat]) => ({ lon, lat })) })),
   residualSegments: segments.filter(s => !used.has(segmentKey(s))).map(s => ({ ...s, sourceIds: [...s.sourceIds], status: 'adapter-retained-input-not-published' })),
   candidates: [], conflicts: [], incremental: this.last };
 }
 async close() { if (this.bridge) { await this.bridge.request('END'); await this.bridge.end(); } }
}
// Reuse the production builder's OWN publisher, modifying only its await point
// to allow a native subprocess response. Exact substitutions are asserted.
const publisherSource = Builder.prototype.buildLoopLookIsolines.toString();
assert.equal(publisherSource.split('this.loopLook.snapshot(').length, 2);
const asyncPublisher = new Function(`return (async function ${publisherSource.replace('buildLoopLookIsolines()', 'publish()').replace('this.loopLook.snapshot(', 'await this.loopLook.snapshot(')});`)();
function builderFor(c, method) {
 const builder = new Builder([c.level], c.tileSize, { assemblyMode: 'looplook', scalarSelection: 'bounded-side', maxStates: 20000,
  expectedTileCoverage: { minTileI: 0, maxTileI: Math.ceil(c.grid.length / c.tileSize) - 1,
   minTileJ: 0, maxTileJ: Math.ceil(c.grid[0].length / c.tileSize) - 1 } });
 if (method === 'd3-stitch-split' || method === 'gdal-merger-split') {
  builder.loopLook = new Assembly(method, c.level);
  builder.buildLoopLookIsolines = async function() {
   const fc = await asyncPublisher.call(this);
   fc.metadata.algorithm = `topology-aware-strip-${method}`;
   fc.metadata.assembly = { ...this.loopLook.last, nativeClosedRings: fc.metadata.loopLook.acceptedRings,
    scalarSelection: 'not supplied by competitor', residuals: 'adapter source ledger, not observed native fragments' };
   delete fc.metadata.loopLook;
   return fc;
  };
 }
 const originalSnapshot = builder.loopLook.snapshot.bind(builder.loopLook);
 builder.loopLook.snapshot = function(...args) {
  const start = performance.now();
  const done = value => { this.snapshotMs = performance.now()-start; return value; };
  const result = originalSnapshot(...args);
  return result && typeof result.then === 'function' ? result.then(done) : done(result);
 };
 return builder;
}
function sequence(c, order) {
 const h = c.grid.length, w = c.grid[0].length, z = c.tileSize;
 let pairs = []; for (let y = 0; y < h; y += z) for (let x = 0; x < w; x += z) pairs.push([y / z, x / z]);
 const centre = pairs[Math.floor(pairs.length / 2)];
 if (order === 'reverse') pairs = pairs.slice().reverse(); else if (order === 'shuffle') pairs = shuffled(pairs, manifest.seed);
 const span = Math.max(...c.grid.flat()) - Math.min(...c.grid.flat());
 const tile = (i, j, changed = false) => c.grid.slice(i * z, (i + 1) * z).map(row => row.slice(j * z, (j + 1) * z).map(v => changed ? v + (span * .3 || 1) : v));
 const states = pairs.map(([i, j]) => ({ action: 'arrival', i, j, values: tile(i, j) }));
 for (const action of ['replace', 'withdraw', 'restore', 'identical-replacement']) states.push({ action, i: centre[0], j: centre[1], values: tile(...centre, action === 'replace') });
 return states;
}
function fullValues(builder, c) {
 const h = c.grid.length, w = c.grid[0].length, z = c.tileSize;
 const values = Array(h * w).fill(NaN);
 for (const t of builder.tiles.values()) for (let y = 0; y < t.rows; y++) for (let x = 0; x < t.cols; x++) values[(t.i * z + y) * w + t.j * z + x] = t.data[y][x];
 return values;
}
async function publishNative(method, builder, c, state, bridge) {
 let features, diagnostics;
 if (method === 'd3-native') {
  const geometry = contours().size([c.grid[0].length, c.grid.length]).smooth(true).contour(fullValues(builder, c), c.level);
  features = [{ type: 'Feature', properties: { level: c.level }, geometry }];
  diagnostics = { mode: 'full-raster-rebuild', missingSupport: 'NaN treated as below threshold', coordinates: 'native sample centres +0.5' };
 } else if (method === 'gdal-native') {
  const response = await bridge.request(JSON.stringify({ id: ++bridge.id, command: state.action === 'withdraw' ? 'remove' : 'put', i: state.i, j: state.j, ...(state.action === 'withdraw' ? {} : { values: state.values }) }));
  assert.equal(response.status, 'ok', JSON.stringify(response));
  features = response.features; diagnostics = { mode: response.mode, nativeMs: response.nativeMs, allBandFeatures: response.allBands.length,
   missingSupport: 'unknown samples declared NoData', coordinates: 'sample centres aligned to grid indices' };
 } else {
  const h = c.grid.length, w = c.grid[0].length;
  const values = fullValues(builder, c).map(v => Number.isFinite(v) && v >= c.level ? 1 : 0);
  const child = spawnSync(contrekBinary, ['full', '/dev/null'], { input: `${w} ${h} ${Math.max(2, c.tileSize)}\n${values.join(' ')}\n`, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  features = result.result.polygons.map(coordinates => ({ type: 'Feature', properties: { level: c.level }, geometry: { type: 'Polygon', coordinates } }));
  diagnostics = { mode: 'adapter-full-raster-rebuild-new-process', nativeMs: result.elapsed_ms,
   missingSupport: 'unknown pixels classified unselected', coordinates: 'native pixel corners',
   nativeArbitrary2DTileUpdates: 'unsupported; native ordered streaming measured separately' };
 }
 return { type: 'FeatureCollection', features, metadata: { algorithm: method, coverage: builder.loopLookCoverage(), diagnostics,
  semantics: 'threshold-region polygons, including domain/mask boundaries; NOT closed isoline loops' } };
}
function check(fc, method, builder) {
 const polygons = fc.features.flatMap(f => polygonsOf(f.geometry));
 let invalid = 0, zeroArea = 0;
 for (const coordinates of polygons) {
  const geometry = reader.read({ type: 'Polygon', coordinates });
  if (!new jsts.operation.valid.IsValidOp(geometry).isValid()) invalid++;
  if (!geometry.getArea()) zeroArea++;
 }
 const ringKeys = fc.features.flatMap(f => ringsOf(f.geometry)).map(ringKey).sort();
 const result = { polygons: polygons.length, rings: ringKeys.length, invalid, zeroArea, boundaryHash: hash(JSON.stringify(ringKeys)),
  geometryHash: geometryKey(fc), outputFeatures: fc.features.length, contextComplete: fc.metadata.coverage.contextComplete };
 if (!method.endsWith('-native')) {
  const input = [...storeSegments(new Map(), [...builder.segmentCache.values()].flatMap(x => x.emittedSegments)).values()];
  const source = new Set(input.map(segmentKey)), published = new Set(), all = new Set();
  for (const f of fc.features) {
   const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : ringsOf(f.geometry);
   for (const line of lines) for (let i = 1; i < line.length; i++) {
    const key = edge(line[i - 1], line[i]); all.add(key); if (f.geometry.type !== 'LineString') published.add(key);
   }
  }
  result.accounting = { sourceEdges: source.size, unpublishedEdges: [...source].filter(k => !published.has(k)).length,
   inventedPolygonEdges: [...published].filter(k => !source.has(k)).length,
   omittedFromAllOutput: [...source].filter(k => !all.has(k)).length,
   inventedInAllOutput: [...all].filter(k => !source.has(k)).length,
   residualOrigin: method === 'looplook' ? 'native engine' : 'adapter source ledger; no native fragment-loss conclusion' };
  result.resourceLimited = method === 'looplook' ? builder.loopLookSnapshot.exploration.resourceLimited : null;
  result.update = method === 'looplook' ? 'native-source-replacement' : builder.loopLook.last.update;
  result.unorientableInputEdges = method === 'looplook' ? null : builder.loopLook.last.unorientableInputEdges;
 }
 return result;
}
const results = [], completed = new Map();
fs.writeFileSync(path.join(HERE,'execution-source-hashes.json'), JSON.stringify({createdAt:new Date().toISOString(), hashes:Object.fromEntries(Object.entries(frozenHashes).map(([f,h])=>[path.relative(ROOT,f),h]))},null,2));
const geometryPath = path.join(HERE, `${outputName}-geometry.ndjson`);
const geometryFile = fs.openSync(geometryPath, 'w');
try {
 for (const c of selected) for (const order of manifest.orders) {
  const states = sequence(c, order);
  const runs = new Map(METHODS.map(method => [method, { case: c.id, order, method, states: [], trials: [] }]));
  for (let rep = -warmups; rep < repetitions; rep++) {
   // Rotate method order to reduce systematic always-first warm-cache bias.
   const shift = (rep + warmups + manifest.orders.indexOf(order)) % METHODS.length;
   for (const method of METHODS.slice(shift).concat(METHODS.slice(0, shift))) {
    const began = performance.now();
    const builder = builderFor(c, method);
    let bridge;
    if (method === 'gdal-native') {
     bridge = new Lines('/usr/bin/python3', ['-B', path.join(HERE, 'native_gdal_service.py')], { env: { ...process.env, PYTHONNOUSERSITE: '1' } });
     bridge.id = 0;
     const response = await bridge.request(JSON.stringify({ id: bridge.id, command: 'init', rows: c.grid.length, cols: c.grid[0].length, tileSize: c.tileSize, level: c.level }));
     assert.equal(response.status, 'ok', JSON.stringify(response));
    }
    const setupMs = performance.now() - began, timings = [];
    for (const [index, state] of states.entries()) {
     const start = performance.now();
     if (state.action === 'withdraw') builder.removeTile(state.i, state.j); else builder.addTile(state.i, state.j, state.values);
     const fc = method.endsWith('-native') ? await publishNative(method, builder, c, state, bridge) : await builder.getIsolinesAsGeoJSON();
     const json = JSON.stringify(fc);
     const wallMs = performance.now() - start;
     timings.push({ step: index + 1, action: state.action, wallMs, bytes: Buffer.byteLength(json), snapshotMs: builder.loopLook.snapshotMs,
      nativeInsertionMs: builder.loopLook.nativeMs ?? null, bridgeRequestMs: builder.loopLook.bridgeMs ?? null });
     if (method !== 'looplook') {
      const edges = rings => rings.flatMap(r=>r.slice(1).map((p,i)=>edge(r[i],p))).sort();
      assert.deepEqual(edges(builder.loopLook.rawRings), edges(builder.loopLook.splitRings), 'split edge multiplicity');
     }
     // All validation, evidence writes, comparisons and hashing are outside timing.
     const signature = geometryKey(fc), run = runs.get(method);
     if (rep > 0 && signature !== run.states[index].geometryHash) {
      (run.repeatDifferences ??= []).push({rep,step:index+1,geometryHash:signature});
      fs.writeSync(geometryFile,JSON.stringify({case:c.id,order,method,rep,step:index+1,features:fc.features,metadata:fc.metadata})+'\n');
     }
     if (rep === 0) {
      const summary = { step: index + 1, action: state.action, ...check(fc, method, builder) };
      if (summary.accounting) {
// Preserve failed accounting as an outcome, never filter it.
      }
      run.states.push(summary);
      fs.writeSync(geometryFile, JSON.stringify({ case: c.id, order, step: index + 1, action: state.action, method,
       features: fc.features, metadata: fc.metadata,
       sourceSegments: [...builder.segmentCache.values()].flatMap(v=>v.emittedSegments),
       loopLookDiagnostics: method==='looplook' ? builder.loopLookSnapshot.exploration : undefined }) + '\n');
     }
    }
    const processingWithExcludedAuditMs = performance.now() - began;
    if (method === 'gdal-native') { const response = await bridge.request(JSON.stringify({ id: ++bridge.id, command: 'close' })); assert.equal(response.status, 'ok'); await bridge.end(); }
    else if (method === 'gdal-merger-split') await builder.loopLook.close();
    const lifecycleWithExcludedAuditMs = performance.now() - began;
    if (rep >= 0) runs.get(method).trials.push({ rep, setupMs, steps: timings,
     totalUpdateToSerializationMs: timings.reduce((n, t) => n + t.wallMs, 0),
     teardownMs: lifecycleWithExcludedAuditMs - processingWithExcludedAuditMs });
   }
  }
  for (const run of runs.values()) {
   const arrival = run.states[states.length - 5], restored = run.states.at(-2), identical = run.states.at(-1);
   run.restorationExact = arrival.geometryHash === restored.geometryHash;
   run.identicalReplacementExact = restored.geometryHash === identical.geometryHash;
   const id = `${c.id}/${run.method}`;
   run.arrivalMatchesFirstOrder = !completed.has(id) || arrival.geometryHash === completed.get(id);
   if (!completed.has(id)) completed.set(id, arrival.geometryHash);
   // These are experimental outcomes, not assumed successes. In particular an
   // invalid self-touching native walk may pair arms differently after replay.
   results.push(run);
  }
  fs.writeFileSync(path.join(HERE, `${outputName}.json`), JSON.stringify({ complete: false, results }));
  console.log(`${c.id} ${order}: ${states.length} states × ${METHODS.length} configurations × ${repetitions + warmups} passes`);
 }
} finally { fs.closeSync(geometryFile); }
for (const [f, expected] of Object.entries(frozenHashes)) assert.equal(hash(fs.readFileSync(f)), expected, `Source changed during run: ${f}`);
const report = { complete: true, createdAt: new Date().toISOString(), node: process.version, casesSha256: hash(manifestBytes), repetitions, warmups,
 sourceHashes: Object.fromEntries(Object.entries(frozenHashes).map(([f, h]) => [path.relative(ROOT, f), h])),
 timing: 'Per step: tile store update → actual dirty-tile CONREC extraction for assembler substitutions OR native whole-raster replay → assembly → GeoJSON materialization → JSON.stringify. Live native IPC and adapters included; setup and teardown separately recorded. Validation/hash/audit/write excluded. No network, browser, rendering, DB storage or memory-ranking claim.',
 semantics: 'LoopLook and two split adapters share copied production owned-cell CONREC extraction and publisher. No native raster extractor. See PROTOCOL.md for differences.',
 results };
fs.writeFileSync(path.join(HERE, `${outputName}.json`), JSON.stringify(report) + '\n');
console.log(`Wrote ${results.length} completed sequence/configurations; ${outputName}.json and ${outputName}-geometry.ndjson`);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
