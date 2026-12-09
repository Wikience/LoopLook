// Instantiate the FROZEN prior pipeline harness without editing its source or
// results. Save the exact generated evaluator; every changed anchor is asserted.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const base = path.join(HERE, '../pipeline/run.mjs');
let source = fs.readFileSync(base, 'utf8');
const hash = x => crypto.createHash('sha256').update(x).digest('hex');
const prior = JSON.parse(fs.readFileSync(path.join(HERE, '../pipeline/results.json')));
assert.equal(hash(source), prior.packagedHarnessSha256, 'Packaged harness changed; inspect before adapting');
function edit(old, next) {
 assert.equal(source.split(old).length, 2, `Expected exactly one anchor: ${old.slice(0, 90)}`);
 source = source.replace(old, next);
}
edit("const HERE = path.dirname(fileURLToPath(import.meta.url));", `const HERE = ${JSON.stringify(HERE)};`);
edit("path.join(DIR, 'cases.json')", "path.join(HERE, 'cases.json')");
edit("path.join(DIR, 'cases.sha256')", "path.join(HERE, 'cases.sha256')");
// Keep the real finite-input GDAL service unchanged, in its original directory.
source = source.replaceAll("path.join(HERE, 'native_gdal_service.py')", "path.join(DIR, 'pipeline', 'native_gdal_service.py')");
edit("const require = createRequire(import.meta.url);", `const require = createRequire(import.meta.url);\nconst { splitClosedWalk } = require(${JSON.stringify(path.join(HERE, 'split_walk.cjs'))});`);
edit("const frozenFiles = [...Object.keys(require.cache),", `const frozenFiles = [${JSON.stringify(fileURLToPath(import.meta.url))}, ...Object.keys(require.cache),`);
edit("const METHODS = ['looplook', 'd3-stitch', 'gdal-merger', 'd3-native', 'gdal-native', 'contrek-native'];",
 "const METHODS = ['looplook', 'd3-stitch', 'gdal-merger', 'd3-stitch-split', 'gdal-merger-split', 'd3-native', 'gdal-native', 'contrek-native'];");
edit('this.method = method; this.level = level;', "this.method = method.replace(/-split$/, ''); this.splitWalk = method.endsWith('-split'); this.level = level;");
edit("if (method === 'd3-stitch') this.d3 = d3Factory(JSON.stringify);", "if (this.method === 'd3-stitch') this.d3 = d3Factory(JSON.stringify);");
edit("if (method === 'd3-stitch' || method === 'gdal-merger') {", "if (method.startsWith('d3-stitch') || method.startsWith('gdal-merger')) {");
edit("else if (method === 'gdal-merger') await builder.loopLook.close();", "else if (method.startsWith('gdal-merger')) await builder.loopLook.close();");
edit('  this.last = { update:', `  if (this.splitWalk) {
   const before = rings.flatMap(r => r.slice(1).map((p, i) => edge(r[i], p))).sort();
   rings = rings.flatMap(splitClosedWalk);
   const after = rings.flatMap(r => r.slice(1).map((p, i) => edge(r[i], p))).sort();
   assert.deepEqual(after, before, 'Splitter must preserve every native edge with multiplicity');
  }
  this.last = { postprocessing: this.splitWalk ? 'exact repeated-vertex walk splitting; no scalar selection or repair' : 'none', update:`);
// Robust comparison also considers every occurrence of a repeated minimum vertex
// in invalid walks. This changes comparison only, never native output geometry.
edit('const ringKey = r => hash(canonicalRing(r.map(JSON.stringify)));', `function canonicalAll(keys) {
 const vertices = keys.slice(0, -1);
 if (!vertices.length) return '[]';
 const minimum = vertices.reduce((a,b) => a < b ? a : b), variants = [];
 for (const direction of [vertices, vertices.slice().reverse()]) for (let i=0;i<direction.length;i++)
  if (direction[i] === minimum) variants.push(JSON.stringify(direction.slice(i).concat(direction.slice(0,i))));
 return variants.sort()[0];
}
const ringKey = r => hash(canonicalAll(r.map(JSON.stringify)));`);
// Save the current input-support ledger once per LoopLook state so independent
// oracles can check actual extraction rather than reconstructing it from output.
edit("features: fc.features, metadata: fc.metadata }) + '\\n');", `features: fc.features, metadata: fc.metadata,
       sourceSegments: method === 'looplook' ? [...builder.segmentCache.values()].flatMap(v => v.emittedSegments) : undefined,
       loopLookDiagnostics: method === 'looplook' ? { exploration: builder.loopLookSnapshot.exploration,
        candidateStatuses: builder.loopLookSnapshot.candidates.map(c => c.status), conflicts: builder.loopLookSnapshot.conflicts.length,
        residualStatuses: [...new Set(builder.loopLookSnapshot.residualSegments.map(s => s.status))] } : undefined }) + '\\n');`);
edit('     const json = JSON.stringify(fc);', `     if (fc.metadata.diagnostics) delete fc.metadata.diagnostics.nativeMs;
     const json = JSON.stringify(fc);`);
// No performance samples or rankings in this experiment.
source = source.replaceAll('performance.now()', '0');
edit("timing: 'Per step: tile store update → actual dirty-tile CONREC extraction for assembler substitutions OR native whole-raster replay → assembly → GeoJSON materialization → JSON.stringify. Live native IPC and adapters included; setup and teardown separately recorded. Validation/hash/audit/write excluded. No network, browser, rendering, DB storage or memory-ranking claim.'",
 "performance: 'Not assessed or reported in this correctness-only experiment.'");
edit('if (rep >= 0) runs.get(method).trials.push({ rep, setupMs, steps: timings,\n     totalUpdateToSerializationMs: timings.reduce((n, t) => n + t.wallMs, 0),\n     teardownMs: lifecycleWithExcludedAuditMs - processingWithExcludedAuditMs });', '// Performance measurements deliberately excluded.');
// Use the original file as module base for its relative CommonJS dependencies.
source = source.replaceAll('import.meta.url', JSON.stringify(pathToFileURL(base).href));
const generated = path.join(ROOT, 'build/competitor-evaluation/broader-generated.mjs');
fs.writeFileSync(generated, source);
fs.writeFileSync(path.join(HERE, 'harness-provenance.json'), JSON.stringify({ base, baseSha256: hash(fs.readFileSync(base)),
 driverSha256: hash(fs.readFileSync(fileURLToPath(import.meta.url))), generated, generatedSha256: hash(source),
 changes: 'Frozen fixture/output paths; two edge-conserving closed-walk split baselines; robust invalid-walk comparison; raw source support and diagnostics; no performance measurements. Original pipeline methods and production code are unchanged.' }, null, 2) + '\n');
await import(pathToFileURL(generated));

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
