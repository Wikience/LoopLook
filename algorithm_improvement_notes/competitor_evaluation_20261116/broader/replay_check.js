'use strict';
// Independent history-equivalence check using saved source input, not outputs
// as inputs. Does not provide scientific ground truth or performance results.
const fs = require('node:fs');
const readline = require('node:readline');
const crypto = require('node:crypto');
const path = require('node:path');
const IncrementalLoopLook = require('../../../src/core/incrementalLoopLook');
const { canonicalRing } = require('../../../src/core/loopLookGraph');
const HERE = __dirname;
const key = rings => JSON.stringify(rings.map(r => canonicalRing(r.map(p => JSON.stringify(p)))).sort());
async function main() {
 const checks = [];
 for await (const line of readline.createInterface({ input: fs.createReadStream(path.join(HERE, 'results-geometry.ndjson')), crlfDelay: Infinity })) {
  const row = JSON.parse(line);
  if (row.method !== 'looplook' || !row.metadata.coverage.contextComplete || !['arrival', 'restore'].includes(row.action)) continue;
  const published = row.features.filter(f => f.geometry.type === 'Polygon').map(f => f.geometry.coordinates[0]);
  const attempts = [];
  for (const maxStates of [20000, 100000]) {
   const engine = new IncrementalLoopLook({ maxStates });
   engine.replaceSource('all-current-source-segments', row.sourceSegments);
   const snapshot = engine.snapshot({ contextComplete: true, scalarSelection: 'bounded-side' });
   const rings = snapshot.rings.map(r => r.points.map(p => [p.lon, p.lat]));
   attempts.push({ maxStates, rings: rings.length, resourceLimited: snapshot.exploration.resourceLimited,
    matchesPublishedRings: key(rings) === key(published), accounting: snapshot.accounting });
   if (!snapshot.exploration.resourceLimited) break;
  }
  checks.push({ case: row.case, order: row.order, step: row.step, action: row.action, publishedRings: published.length, attempts });
 }
 const report = { scope: 'Fresh persistent-engine construction from all saved current input segments vs retained pipeline closed rings. Complete arrival and restoration states only. No performance analysis. Default-cap limitations are retained; larger-cap attempts are labelled.',
  sourceSha256: crypto.createHash('sha256').update(fs.readFileSync(require.resolve('../../../src/core/incrementalLoopLook'))).digest('hex'),
  checks };
 fs.writeFileSync(path.join(HERE, 'replay_checks.json'), JSON.stringify(report, null, 2) + '\n');
 console.log(JSON.stringify({ checks: checks.length, defaultLimited: checks.filter(c => c.attempts[0].resourceLimited).length,
  defaultMismatches: checks.filter(c => !c.attempts[0].matchesPublishedRings).length,
  finalLimited: checks.filter(c => c.attempts.at(-1).resourceLimited).length,
  finalMismatches: checks.filter(c => !c.attempts.at(-1).matchesPublishedRings).length }, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
