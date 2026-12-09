#!/usr/bin/env node
'use strict';
// Supplement the frozen final identical-segment comparisons with the repository reference.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { gunzipSync, gzipSync } = require('node:zlib');
const assert = require('node:assert/strict');
const Reference = require('../../src/algorithms/standard/full-grid-polygon-reference');
const directory = process.argv[2];
const results = JSON.parse(fs.readFileSync(path.join(directory, 'results.json')));
assert(results.completed, 'Main evaluation must finish first');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const root = path.resolve(__dirname, '../..');
const key = (a, b) => JSON.stringify([JSON.stringify(a), JSON.stringify(b)].sort());
const ringKeys = rs => rs.map(r => JSON.stringify(r.slice(1).map((p,i) => key(r[i],p)).sort())).sort();
const summary = { method: 'Repository full-grid polygon reference, farthest continuation; not an independently reproduced 2011 implementation.',
 options: { epsilon: 1e-10, mu: 0, includeUnclosedLineStrings: true, continuationRule: 'farthest' },
 scope: 'Same frozen final CONREC linework; zero-distance matching only for GLUE-U (mu=0). No nonzero-distance gap repair. Endpoint tolerance remains explicit.',
 sourceHashes: Object.fromEntries([__filename, ...Object.keys(require.cache).filter(f => f.includes('/src/'))].map(f => [path.relative(root,f), hash(fs.readFileSync(f))])), runs: [] };
for (const name of fs.readdirSync(directory).filter(n => n.endsWith('-competitors.json.gz')).sort()) {
 const bytes = fs.readFileSync(path.join(directory,name)); const c = JSON.parse(gunzipSync(bytes));
 const ref = new Reference([c.comparison.level], summary.options).buildFromSegments(c.source);
 const rings = ref.polygons.map(p => p.points.map(v => [v.lon,v.lat]));
 const edgeSet = new Set(c.source.map(s => key([s.p1.lon,s.p1.lat],[s.p2.lon,s.p2.lat])));
 const used = new Set();
 for (const part of [...ref.polygons, ...ref.unclosed, ...ref.discarded])
  for (let i=1;i<part.points.length;i++) used.add(key([part.points[i-1].lon,part.points[i-1].lat],[part.points[i].lon,part.points[i].lat]));
 const row = { level: c.comparison.level, order: c.comparison.order, inputHash: hash(bytes),
 rings: rings.length, looplookRings: c.looplook.length, exactRingAgreement: JSON.stringify(ringKeys(rings))===JSON.stringify(ringKeys(c.looplook)),
 nonSourceEdges: [...used].filter(k => !edgeSet.has(k)).length,
 unaccountedSourceEdges: [...edgeSet].filter(k => !used.has(k)).length,
 unclosedParts: ref.unclosed.length, discardedParts: ref.discarded.length, metadata: ref.metadata };
 summary.runs.push(row);
 fs.writeFileSync(path.join(directory,`${row.level}-${row.order}-reference.json.gz`), gzipSync(JSON.stringify({ row, rings, unclosed: ref.unclosed, discarded: ref.discarded })));
 console.log(JSON.stringify(row));
}
fs.writeFileSync(path.join(directory,'reference_summary.json'),JSON.stringify(summary,null,2)+'\n');

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
