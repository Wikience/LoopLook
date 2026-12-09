// Bounded adaptation of the preserved pipeline; all edit anchors are unique.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const hash = x => crypto.createHash('sha256').update(x).digest('hex');
let source = fs.readFileSync(path.join(HERE, 'base-pipeline.mjs'), 'utf8');
function edit(a, b) { assert.equal(source.split(a).length, 2, a); source = source.replace(a, b); }
edit("const DIR = path.dirname(HERE), ROOT = path.resolve(DIR, '../..');", "const DIR = HERE, ROOT = path.resolve(HERE, '../..');");
edit("require('../../../src/algorithms/tiled/topology-aware-strip')", "require('./snapshot/src/algorithms/tiled/topology-aware-strip')");
edit("require('../../../src/core/loopLookGraph')", "require('./snapshot/src/core/loopLookGraph')");
edit("const { shuffled } = require('../../ambiguity_resolution/scripts/full_grid_evaluation');", `const { splitClosedWalk } = require('./split_walk.cjs');
function shuffled(items, seed) {
 const result = items.slice(); let state = seed >>> 0;
 for (let i=result.length-1;i>0;i--) {
  state=(Math.imul(state,1664525)+1013904223)>>>0;
  const j=state%(i+1); [result[i],result[j]]=[result[j],result[i]];
 } return result;
}`);
edit("path.join(ROOT, 'vendor/d3/node_modules/d3-contour/src/contours.js')", "path.join(HERE, 'snapshot/d3-contour/src/contours.js')");
edit("const { contours } = await import(pathToFileURL(path.join(path.dirname(d3Path), 'index.js')));", '// Only the extracted upstream stitch function is needed; no raster extractor.');
edit("path.join(ROOT, 'build/competitor-evaluation/gdal-segment-adapter')", "path.join(HERE, 'gdal-segment-adapter')");
edit("const frozenFiles = [...Object.keys(require.cache), d3Path, gdalBinary, contrekBinary,\n fileURLToPath(import.meta.url), path.join(HERE, 'native_gdal_service.py')];", `function files(dir) { return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(path.join(dir,e.name)):[path.join(dir,e.name)]); }
const frozenFiles = [...new Set([...Object.keys(require.cache), ...files(path.join(HERE,'snapshot')), d3Path, gdalBinary,
 fileURLToPath(import.meta.url), path.join(HERE,'run.mjs'), path.join(HERE,'split_walk.cjs'), path.join(HERE,'PROTOCOL.md')])];`);
edit("const METHODS = ['looplook', 'd3-stitch', 'gdal-merger', 'd3-native', 'gdal-native', 'contrek-native'];", "const METHODS = ['looplook', 'd3-stitch-split', 'gdal-merger-split'];");
edit("const selected = process.argv.includes('--smoke') ? manifest.cases.filter(c => c.id === 'touching-positive') : manifest.cases;", "const selected = manifest.cases.filter(c => c.input).filter((c,i)=>!process.argv.includes('--smoke') || i===0); assert.equal(manifest.cases.filter(c=>c.input).length,8);");
edit("const repetitions = process.argv.includes('--smoke') ? 1 : manifest.repetitions;", "const repetitions = process.argv.includes('--smoke') ? 1 : 5;");
edit("const warmups = process.argv.includes('--smoke') ? 0 : manifest.warmups;", "const warmups = process.argv.includes('--smoke') ? 0 : 1;");
edit('this.method = method; this.level = level;', "this.method = method.replace(/-split$/, ''); this.level = level;");
edit("if (method === 'd3-stitch') this.d3 = d3Factory(JSON.stringify);", "if (this.method === 'd3-stitch') this.d3 = d3Factory(JSON.stringify);");
edit("if (method === 'd3-stitch' || method === 'gdal-merger') {", "if (method === 'd3-stitch-split' || method === 'gdal-merger-split') {");
edit("else if (method === 'gdal-merger') await builder.loopLook.close();", "else if (method === 'gdal-merger-split') await builder.loopLook.close();");
edit('   const reset = this.first || rebuild ?', '   const bridgeStart = performance.now();\n   const reset = this.first || rebuild ?');
edit('   rings = response.rings;', '   this.nativeMs = response.assemblyMs; this.bridgeMs = performance.now() - bridgeStart;\n   rings = response.rings;');
edit('  this.last = { update:', `  this.rawRings = rings; rings = rings.flatMap(splitClosedWalk);
  this.splitRings = rings;
  this.last = { postprocessing: 'exact repeated-vertex splitting', update:`);
// Time the actual snapshot including split; do not include correctness checks.
edit(' return builder;\n}', ` const originalSnapshot = builder.loopLook.snapshot.bind(builder.loopLook);
 builder.loopLook.snapshot = function(...args) {
  const start = performance.now();
  const done = value => { this.snapshotMs = performance.now()-start; return value; };
  const result = originalSnapshot(...args);
  return result && typeof result.then === 'function' ? result.then(done) : done(result);
 };
 return builder;
}`);
// Canonicalize even repeated minima, without modifying native output.
edit('const ringKey = r => hash(canonicalRing(r.map(JSON.stringify)));', `function canonicalAll(keys) {
 const v=keys.slice(0,-1); if (!v.length) return '[]';
 const min=v.reduce((a,b)=>a<b?a:b), choices=[];
 for(const d of [v,v.slice().reverse()]) for(let i=0;i<d.length;i++) if(d[i]===min) choices.push(JSON.stringify(d.slice(i).concat(d.slice(0,i))));
 return choices.sort()[0];
}
const ringKey = r => hash(canonicalAll(r.map(JSON.stringify)));`);
edit('bytes: Buffer.byteLength(json) });', `bytes: Buffer.byteLength(json), snapshotMs: builder.loopLook.snapshotMs,
      nativeInsertionMs: builder.loopLook.nativeMs ?? null, bridgeRequestMs: builder.loopLook.bridgeMs ?? null });
     if (method !== 'looplook') {
      const edges = rings => rings.flatMap(r=>r.slice(1).map((p,i)=>edge(r[i],p))).sort();
      assert.deepEqual(edges(builder.loopLook.rawRings), edges(builder.loopLook.splitRings), 'split edge multiplicity');
     }`);
edit('     if (rep > 0) assert.equal(signature, run.states[index].geometryHash, `${method}/${c.id}/${order}/${index}: repeated output differs`);', `     if (rep > 0 && signature !== run.states[index].geometryHash) {
      (run.repeatDifferences ??= []).push({rep,step:index+1,geometryHash:signature});
      fs.writeSync(geometryFile,JSON.stringify({case:c.id,order,method,rep,step:index+1,features:fc.features,metadata:fc.metadata})+'\\n');
     }`);
edit("       assert.equal(summary.accounting.omittedFromAllOutput, 0);\n       assert.equal(summary.accounting.inventedInAllOutput, 0);", '// Preserve failed accounting as an outcome, never filter it.');
edit("       features: fc.features, metadata: fc.metadata }) + '\\n');", `       features: fc.features, metadata: fc.metadata,
       sourceSegments: [...builder.segmentCache.values()].flatMap(v=>v.emittedSegments),
       loopLookDiagnostics: method==='looplook' ? builder.loopLookSnapshot.exploration : undefined }) + '\\n');`);
edit('const results = [], completed = new Map();', `const results = [], completed = new Map();
fs.writeFileSync(path.join(HERE,'execution-source-hashes.json'), JSON.stringify({createdAt:new Date().toISOString(), hashes:Object.fromEntries(Object.entries(frozenHashes).map(([f,h])=>[path.relative(ROOT,f),h]))},null,2));`);
edit(" semantics: 'looplook/d3-stitch/gdal-merger share production owned-cell CONREC extraction and publisher. Native public APIs replace extraction AND assembly and produce regions, not the same closed-loop geometry. Contrek native arbitrary 2D updates unsupported: explicit full replay with process per update; not native streaming.',", " semantics: 'LoopLook and two split adapters share copied production owned-cell CONREC extraction and publisher. No native raster extractor. See PROTOCOL.md for differences.',");
const output = path.join(HERE, 'generated.mjs');
fs.writeFileSync(output,source);
fs.writeFileSync(path.join(HERE,'generation.json'),JSON.stringify({baseSha256:hash(fs.readFileSync(path.join(HERE,'base-pipeline.mjs'))),driverSha256:hash(fs.readFileSync(fileURLToPath(import.meta.url))),generatedSha256:hash(source)},null,2));
await import(pathToFileURL(output));

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
