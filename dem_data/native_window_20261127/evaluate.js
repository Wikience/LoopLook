#!/usr/bin/env node
'use strict';
// Native-resolution DEM validation; no production edits, filling or repair.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');
const ROOT = path.resolve(__dirname, '../..');
const Builder = require('../../src/algorithms/tiled/topology-aware-strip');
const Conrec = require('../../src/core/conrec');
const Replay = require('../../src/core/loopLook');
const { storeSegments } = require('../../src/core/loopLookGraph');
const { shuffled } = require('../../algorithm_improvement_notes/ambiguity_resolution/scripts/full_grid_evaluation');
const output = process.argv[2];
if (!output || fs.existsSync(output)) throw Error('Provide a NEW output directory');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const write = (name, data) => fs.writeFileSync(path.join(output, name), JSON.stringify(data, null, 2) + '\n');
const packed = (name, data) => fs.writeFileSync(path.join(output, name + '.json.gz'), gzipSync(JSON.stringify(data)));
const source = path.join(__dirname, 'USGS_n59w135_native_zero_free_1363x1060.tif');
const inputManifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json')));
assert.equal(sha(fs.readFileSync(source)), inputManifest.files[path.basename(source)].sha256);
const load = spawnSync('/usr/bin/python3', ['-c', `import sys
from osgeo import gdal
gdal.UseExceptions()
assert sys.byteorder == 'little'
d = gdal.Open(sys.argv[1])
assert (d.RasterXSize,d.RasterYSize)==(1363,1060)
sys.stdout.buffer.write(d.GetRasterBand(1).ReadRaster(buf_type=gdal.GDT_Float32))`, source],
{ env: { ...process.env, PYTHONNOUSERSITE: '1' }, maxBuffer: 32 * 1024 * 1024 });
assert.equal(load.status, 0, String(load.stderr));
const rows = 1060, cols = 1363, size = 128, levels = [500, 1000, 1500], maxStates = 20000;
assert.equal(load.stdout.length, rows * cols * 4);
const grid = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => load.stdout.readFloatLE((r * cols + c) * 4)));
assert(grid.every(row => row.every(v => Number.isFinite(v) && v !== 0 && v !== -999999)));
fs.mkdirSync(output, { recursive: true });
const coreFiles = Object.keys(require.cache).filter(f => f.includes('/src/core/') || f.includes('/src/algorithms/'));
const record = { started: new Date().toISOString(), source, sourceHash: sha(fs.readFileSync(source)),
 dimensions: { rows, cols }, levels, levelRule: 'Predetermined 500, 1000, 1500 metre elevation bands; not selected from contour outcomes.',
 tileSize: size, maxStates, seed: 20261103, scalarSelection: false, repair: false,
 coordinateContract: 'Grid coordinates (column,row), row increases southward. No global pole/antimeridian normalization. Geographic sample centres follow the input GeoTIFF transform; outputs here remain in index space.',
 scope: 'First native-resolution DEM trial. Single tile size, three fixed levels, three arrival orders; no performance comparison or independent scalar-region ground truth.',
 codeHashes: Object.fromEntries([...coreFiles, __filename].map(f => [path.relative(ROOT, f), sha(fs.readFileSync(f))])), snapshots: [], comparisons: [] };
write('protocol.json', { ...record, snapshots: undefined, comparisons: undefined });
const xy = p => [p.lon, p.lat];
const edge = (level, a, b) => JSON.stringify([level, ...[JSON.stringify(a), JSON.stringify(b)].sort()]);
const key = s => edge(s.level, xy(s.p1), xy(s.p2));
const signature = rings => sha(JSON.stringify(rings.map(r => r.slice(1).map((p, i) => edge(0, r[i], p)).sort()).map(JSON.stringify).sort()));
const rings = s => s.rings.map(r => r.points.map(xy));
const extraction = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
const all = Array.from({ length: Math.ceil(rows / size) * Math.ceil(cols / size) }, (_, n) =>
 [Math.floor(n / Math.ceil(cols / size)), n % Math.ceil(cols / size)]);
const coverage = { minTileI: 0, minTileJ: 0, maxTileI: Math.ceil(rows / size) - 1, maxTileJ: Math.ceil(cols / size) - 1 };
const tile = ([i, j], altered = false) => grid.slice(i * size, (i + 1) * size).map(row => row.slice(j * size, (j + 1) * size).map(v => altered ? v + 100 : v));
const d3File = path.join(ROOT, 'vendor/d3/node_modules/d3-contour/src/contours.js');
const d3Source = fs.readFileSync(d3File, 'utf8');
const start = d3Source.indexOf('    function stitch(line) {'), end = d3Source.indexOf('\n  }\n\n  function index', start);
assert(start > 0 && end > start);
const d3Factory = new Function('index', `var fragmentByStart=[],fragmentByEnd=[],x=0,y=0;const rings=[];const callback=ring=>rings.push(ring);${d3Source.slice(start, end)}\nreturn {add:stitch,rings};`);
const gdalBinary = path.join(ROOT, 'build/competitor-evaluation/gdal-segment-adapter');
record.adapterHashes = Object.fromEntries([d3File, gdalBinary].map(f => [path.relative(ROOT, f), sha(fs.readFileSync(f))]));
for (const level of levels) {
 const full = extraction.computeSegments(grid, [level]);
 const stats = extraction.getStats(); assert.equal(stats.skippedMissingCells, 0);
 const fullReplay = new Replay({ maxStates }).addSegments(full).snapshot({ contextComplete: true, scalarSelection: false });
 write(`level-${level}-full.json`, { extraction: stats, incidences: full.length, accounting: fullReplay.accounting, exploration: fullReplay.exploration, rings: fullReplay.rings.length });
 packed(`level-${level}-full`, { input: full, rings: rings(fullReplay), residual: fullReplay.residualSegments });
 let firstFinal;
 for (const order of ['original', 'reverse', 'shuffle']) {
  const builder = new Builder([level], size, { assemblyMode: 'looplook', repairCompleteGaps: false,
   scalarSelection: false, expectedTileCoverage: coverage, maxStates });
  const loaded = new Set(); const arrivals = order === 'reverse' ? [...all].reverse() : order === 'shuffle' ? shuffled(all, record.seed) : all;
  let reference = full, step = 0;
  function check(action, update) {
   update();
   const fc = builder.getIsolinesAsGeoJSON(), actual = builder.getLoopLookSnapshot();
   const cached = [...builder.segmentCache.values()].flatMap(v => v.emittedSegments);
   const expected = reference.filter(s => [[s.cellLat, s.cellLon], [s.cellLat + 1, s.cellLon], [s.cellLat, s.cellLon + 1], [s.cellLat + 1, s.cellLon + 1]]
    .every(([r, c]) => loaded.has(`${Math.floor(r / size)},${Math.floor(c / size)}`)));
   // Compare multiplicities, not merely edge sets, to catch duplicate cell extraction.
   assert.deepEqual(cached.map(key).sort(), expected.map(key).sort(), `${level}/${order}/${action}: extraction`);
   const replay = new Replay({ maxStates }).addSegments(cached).snapshot({ contextComplete: loaded.size === all.length, scalarSelection: false });
   const exact = signature(rings(actual)) === signature(rings(replay));
   if (!actual.exploration.resourceLimited && !replay.exploration.resourceLimited) assert(exact, 'persistent/fresh ring mismatch');
   const represented = new Set();
   for (const f of fc.features) {
    const line = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates;
    for (let i = 1; i < line.length; i++) represented.add(edge(level, line[i - 1], line[i]));
   }
   assert.deepEqual([...represented].sort(), [...new Set(expected.map(key))].sort(), 'output/source edge mismatch');
   assert.equal(fc.metadata.glueURepair.enabled, false);
   const row = { level, order, step: ++step, action, loadedTiles: loaded.size, rings: actual.rings.length,
    residualEdges: actual.residualSegments.length, sourceEdges: actual.accounting.sourceEdges,
    extractionExact: true, sourceOutputExact: true, replayRingsExact: exact,
    resourceLimited: actual.exploration.resourceLimited, replayResourceLimited: replay.exploration.resourceLimited,
    liveStates: actual.exploration.liveStates, conflicts: actual.conflicts.length,
    createdStates: actual.exploration.createdStates };
   record.snapshots.push(row);
   packed(`${level}-${order}-${String(step).padStart(3, '0')}`, { row, rings: rings(actual), residual: actual.residualSegments });
   write('results.json', record);
   if (step % 20 === 0 || !action.startsWith('arrive')) console.log(JSON.stringify(row));
   return { actual, cached };
  }
  let final;
  for (const pair of arrivals) final = check(`arrive-${pair}`, () => { loaded.add(pair.join(',')); builder.addTile(...pair, tile(pair)); });
  const finalSignature = signature(rings(final.actual));
  if (!final.actual.exploration.resourceLimited && !fullReplay.exploration.resourceLimited) assert.equal(finalSignature, signature(rings(fullReplay)), 'whole-grid assembly mismatch');
  if (firstFinal === undefined) firstFinal = finalSignature;
  assert.equal(finalSignature, firstFinal, 'arrival-order mismatch');
  // Same-segment FINAL merger comparison; does not claim native raster-extractor equivalence.
  const input = [...storeSegments(new Map(), final.cached).values()];
  const unknown = input.filter(s => typeof s.aboveLeft !== 'boolean').length;
  const d3 = d3Factory(JSON.stringify);
  if (!unknown) for (const s of input) d3.add(s.aboveLeft ? [xy(s.p1), xy(s.p2)] : [xy(s.p2), xy(s.p1)]);
  const protocol = `NEW ${level}\nSTEP 0 ${input.length}\n` + input.map(s => [...xy(s.p1), ...xy(s.p2)].join(' ')).join('\n') + '\nEND\n';
  const child = spawnSync(gdalBinary, [], { input: protocol, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  assert.equal(child.status, 0, child.stderr);
  const gdal = JSON.parse(child.stdout.trim().split('\n')[0]);
  const comparison = { level, order, looplookRings: final.actual.rings.length, looplookResourceLimited: final.actual.exploration.resourceLimited,
   gdalRings: gdal.rings.length, gdalExactRingAgreement: signature(gdal.rings) === finalSignature,
   d3UnknownDirectionEdges: unknown, d3Rings: unknown ? null : d3.rings.length,
   d3ExactRingAgreement: unknown ? null : signature(d3.rings) === finalSignature,
   scope: 'Same CONREC segments; adapted merger bodies only. Unknown d3 direction means unsupported, not failure. Native competitor unfinished state not recorded.' };
  record.comparisons.push(comparison);
  packed(`${level}-${order}-competitors`, { comparison, source: input, looplook: rings(final.actual), gdal: gdal.rings, d3: unknown ? null : d3.rings });
  // Choose a tile intersecting contours by maximum emitted source incidences, independent of recovery outcome.
  const chosen = [...builder.segmentCache].sort((a,b) => b[1].emittedSegments.length - a[1].emittedSegments.length || a[0].localeCompare(b[0]))[0][0].split(',').map(Number);
  const altered = grid.map(row => row.slice());
  for (let r = chosen[0]*size; r < Math.min(rows,(chosen[0]+1)*size); r++) for (let c = chosen[1]*size; c < Math.min(cols,(chosen[1]+1)*size); c++) altered[r][c] += 100;
  reference = extraction.computeSegments(altered, [level]);
  check(`replace-plus-100m-${chosen}`, () => builder.addTile(...chosen, tile(chosen, true)));
  reference = full;
  check(`withdraw-${chosen}`, () => { loaded.delete(chosen.join(',')); builder.removeTile(...chosen); });
  const restored = check(`restore-${chosen}`, () => { loaded.add(chosen.join(',')); builder.addTile(...chosen, tile(chosen)); });
  assert.equal(signature(rings(restored.actual)), finalSignature, 'restoration mismatch');
  const identical = check('identical-replacement', () => builder.addTile(...chosen, tile(chosen)));
  assert.equal(identical.actual.exploration.createdStates, 0);
  console.log('COMPLETED', level, order, JSON.stringify(comparison));
 }
}
record.completed = new Date().toISOString(); write('results.json', record);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
