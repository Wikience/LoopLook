'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { splitClosedWalk } = require('./split_walk.cjs');
const HERE = __dirname, ROOT = path.resolve(HERE, '../..');
const hash = x => crypto.createHash('sha256').update(x).digest('hex');
const edge = (a,b) => JSON.stringify([a,b].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
const edges = rings => rings.flatMap(r=>r.slice(1).map((p,i)=>edge(r[i],p))).sort();
const fixtures = [
 [[0,0],[1,0],[0,1],[0,0]],
 [[0,0],[1,0],[0,1],[0,0],[-1,0],[0,-1],[0,0]],
 [[0,0],[1,0],[2,0],[1,0],[1,1],[0,0]],
 [[0,0],[0,0]],
 [[0,0],[1,0],[1,1],[0,0],[1,0],[1,1],[0,0]],
];
for (const ring of fixtures) for (const r of [ring, ring.slice().reverse()]) {
 const cycles=splitClosedWalk(r);
 assert.deepEqual(edges(cycles),edges([r]));
 for(const c of cycles) assert.deepEqual(c[0],c.at(-1));
}
assert.equal(splitClosedWalk(fixtures[1]).length,2);
assert.throws(()=>splitClosedWalk([[0,0],[1,1]]));
const bytes=fs.readFileSync(path.join(HERE,'cases.json'));
assert.equal(hash(bytes),fs.readFileSync(path.join(HERE,'cases.sha256'),'utf8').split(' ')[0]);
const manifest=JSON.parse(bytes), grids=new Map();
const selected=manifest.cases.filter(c=>c.input);
for(const c of selected) {
 const input=c.input;
 if(!grids.has(input.file)) {
  const csv=fs.readFileSync(path.join(ROOT,input.file));
  assert.equal(hash(csv),input.sha256);
  const grid=csv.toString().trim().split(/\r?\n/).map(row=>row.split(',').map(s=>s.trim()===''?NaN:Number(s.trim())));
  assert.equal(grid.length,input.originalRows);
  assert(grid.every(row=>row.length===input.originalCols));
  grids.set(input.file,grid);
 }
 const crop=grids.get(input.file).slice(input.rowOffset,input.rowOffset+input.rows).map(row=>row.slice(input.colOffset,input.colOffset+input.cols));
 assert.deepEqual(crop,c.grid);
 assert(c.grid.flat().every(Number.isFinite));
}
const result=JSON.parse(fs.readFileSync(path.join(HERE,'results.json')));
assert(result.complete);
for(const [file, expected] of Object.entries(result.sourceHashes)) assert.equal(hash(fs.readFileSync(path.resolve(ROOT,file))),expected,file);
assert.equal(result.results.length,108);
for(const r of result.results) {
 assert.equal(r.states.length,13); assert.equal(r.trials.length,5);
 for(const t of r.trials) {
  assert.equal(t.steps.length,13);
  assert(Math.abs(t.steps.reduce((a,s)=>a+s.wallMs,0)-t.totalUpdateToSerializationMs)<1e-7);
  for(const s of t.steps) {
   assert(s.wallMs>=0 && s.snapshotMs>=0);
   assert(s.snapshotMs<=s.wallMs);
   if(r.method==='gdal-merger-split') assert(s.nativeInsertionMs>=0 && s.bridgeRequestMs>=s.nativeInsertionMs);
  }
 }
}
console.log(JSON.stringify({splitControls:10,openWalkRejected:true,frozenRealCases:selected.length,originalCsvFiles:grids.size,sourceHashesChecked:Object.keys(result.sourceHashes).length,sequences:108,measuredUpdates:7020},null,2));

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
