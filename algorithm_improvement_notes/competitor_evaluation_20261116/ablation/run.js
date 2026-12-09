'use strict';
// Actual pipeline versus same-input assembler ablations. No production edits.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const readline = require('node:readline'), assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const HERE = __dirname, ROOT = path.resolve(HERE, '../../..'), BROAD = path.join(HERE, '../broader');
const Builder = require('../../../src/algorithms/tiled/topology-aware-strip');
const Engine = require('../../../src/core/incrementalLoopLook');
const { storeSegments } = require('../../../src/core/loopLookGraph');
const { snapshot: replay } = require('../../ambiguity_resolution/scripts/looplook_mechanism_controls');
const { shuffled } = require('../../ambiguity_resolution/scripts/full_grid_evaluation');
const builderFile = require.resolve('../../../src/algorithms/tiled/topology-aware-strip');
const builderText = fs.readFileSync(builderFile, 'utf8');
// Evaluate the unchanged module to expose its private original graph class.
const Graph = new Function('require', 'module', `${builderText}\nreturn QuantizedSegmentGraph;`)(createRequire(builderFile), { exports: {} });
const jsts = require(require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }));
const reader = new jsts.io.GeoJSONReader();
const hash = x => crypto.createHash('sha256').update(x).digest('hex');
const baseline = JSON.parse(fs.readFileSync(path.join(BROAD, 'results.json')));
assert(baseline.complete);
for (const [file, h] of Object.entries(baseline.sourceHashes)) assert.equal(hash(fs.readFileSync(path.join(ROOT, file))), h, file);
const manifest = JSON.parse(fs.readFileSync(path.join(BROAD, 'cases.json')));
assert.equal(hash(fs.readFileSync(path.join(BROAD, 'cases.json'))), baseline.casesSha256);
const cases = new Map(manifest.cases.map(c => [c.id, c]));
const xy = p => [p.lon, p.lat];
const edge = (a,b) => JSON.stringify([JSON.stringify(a),JSON.stringify(b)].sort());
const sourceKey = segments => hash(JSON.stringify(segments.map(s => [s.level, edge(xy(s.p1),xy(s.p2))]).sort()));
const canonical = r => {
 const vs = r.slice(0,-1).map(JSON.stringify); if(!vs.length) return '[]';
 const min=vs.reduce((a,b)=>a<b?a:b), choices=[];
 for(const seq of [vs,vs.slice().reverse()])for(let i=0;i<seq.length;i++)if(seq[i]===min)choices.push(JSON.stringify(seq.slice(i).concat(seq.slice(0,i))));
 return choices.sort()[0];
};
const polygonCoordinates = features => features.flatMap(f => f.geometry.type==='Polygon' ? [f.geometry.coordinates] : f.geometry.type==='MultiPolygon' ? f.geometry.coordinates : []);
const boundary = features => hash(JSON.stringify(polygonCoordinates(features).map(p=>p.map(canonical).sort()).sort()));
function publish(s) {
 return [...s.rings.map(r=>({type:'Feature',properties:{status:r.status},geometry:{type:'Polygon',coordinates:[r.points.map(xy)]}})),
  ...s.residualSegments.map(e=>({type:'Feature',properties:{status:e.status},geometry:{type:'LineString',coordinates:[xy(e.p1),xy(e.p2)]}}))];
}
function graphStats(segments) {
 const dedup=[...storeSegments(new Map(),segments).values()], nodes=new Map();
 for(const s of dedup)for(const p of [s.p1,s.p2]){const k=JSON.stringify([s.level,xy(p)]);nodes.set(k,(nodes.get(k)||0)+1);}
 return {rawSegments:segments.length,uniqueEdges:dedup.length,branchNodes:[...nodes.values()].filter(n=>n>2).length,
  oddBranchNodes:[...nodes.values()].filter(n=>n>2&&n%2).length,openEndpoints:[...nodes.values()].filter(n=>n===1).length,
  maximumDegree:Math.max(0,...nodes.values()),sourceHash:sourceKey(segments)};
}
function sequence(c,order) {
 const z=c.tileSize,h=c.grid.length,w=c.grid[0].length;
 let pairs=[];for(let y=0;y<h;y+=z)for(let x=0;x<w;x+=z)pairs.push([y/z,x/z]);
 const centre=pairs[Math.floor(pairs.length/2)];
 if(order==='reverse')pairs=pairs.slice().reverse();else if(order==='shuffle')pairs=shuffled(pairs,manifest.seed);
 const span=Math.max(...c.grid.flat())-Math.min(...c.grid.flat());
 const tile=(i,j,changed=false)=>c.grid.slice(i*z,(i+1)*z).map(r=>r.slice(j*z,(j+1)*z).map(v=>changed?v+(span*.3||1):v));
 return [...pairs.map(([i,j])=>({action:'arrival',i,j,values:tile(i,j)})),...['replace','withdraw','restore','identical-replacement'].map(action=>({action,i:centre[0],j:centre[1],values:tile(...centre,action==='replace')}))];
}
function createBuilder(c,rule) {return new Builder([c.level],c.tileSize,{continuationRule:rule,expectedTileCoverage:{minTileI:0,minTileJ:0,maxTileI:Math.ceil(c.grid.length/c.tileSize)-1,maxTileJ:Math.ceil(c.grid[0].length/c.tileSize)-1}});}
function validity(features) {
 return polygonCoordinates(features).map(coordinates=>{try{const g=reader.read({type:'Polygon',coordinates});return {valid:new jsts.operation.valid.IsValidOp(g).isValid(),area:g.getArea()};}catch(error){return {valid:false,error:error.message};}});
}
async function main() {
 const file=fs.openSync(path.join(HERE,'geometry.ndjson'),'w'),summaries=[], states=[];
 let current=null,builders,off,updates;
 try {
 for await(const line of readline.createInterface({input:fs.createReadStream(path.join(BROAD,'results-geometry.ndjson')),crlfDelay:Infinity})) {
  const row=JSON.parse(line);if(row.method!=='looplook')continue;
  const c=cases.get(row.case),key=`${row.case}/${row.order}`;
  if(current!==key){current=key;builders={first:createBuilder(c,'first'),farthest:createBuilder(c,'farthest')};off=new Engine({maxStates:20000});updates=sequence(c,row.order);}
  const update=updates[row.step-1];assert.equal(update.action,row.action);
  const input=row.sourceSegments, originalHash=hash(JSON.stringify(input));
  const exact=graphStats(input);states.push({case:row.case,order:row.order,step:row.step,action:row.action,complete:row.metadata.coverage.contextComplete,...exact});
  function save(method,features,extra={}) {
   const checks=validity(features),record={case:row.case,order:row.order,step:row.step,action:row.action,method,complete:row.metadata.coverage.contextComplete,
    polygons:checks.length,invalid:checks.filter(v=>!v.valid).length,boundaryHash:boundary(features),matchesLoopLookBoundary:boundary(features)===boundary(row.features),...extra};
   summaries.push(record);fs.writeSync(file,JSON.stringify({...record,features})+'\n');
  }
  save('looplook-bounded-reused',row.features,{diagnostics:row.loopLookDiagnostics});
  let oldSourceHash;
  for(const [rule,b] of Object.entries(builders)) {
   if(update.action==='withdraw')b.removeTile(update.i,update.j);else b.addTile(update.i,update.j,update.values);
   const fc=b.getIsolinesAsGeoJSON(),segments=[...b.segmentCache.values()].flatMap(v=>v.emittedSegments),source=graphStats(segments);
   if(oldSourceHash)assert.equal(source.sourceHash,oldSourceHash);oldSourceHash=source.sourceHash;
   save(`legacy-${rule}`,fc.features,{source,graph:fc.metadata.graph,repair:fc.metadata.glueURepair,sourceMatchesOwned:source.sourceHash===exact.sourceHash});
  }
  for(const [label,epsilon]of [['default',1e-6],['fine',2**-40]])for(const rule of ['first','farthest']) {
   const graph=new Graph([c.level],epsilon,{continuationRule:rule});for(const s of input)graph.addSegment(s);
   const features=graph.toGeoJSONFeatures();save(`same-input-${label}-${rule}`,features,{epsilon,graph:graph.getStats(),sourceHash:exact.sourceHash});
  }
  off.replaceSource('current-input',input);const noEvidence=off.snapshot({contextComplete:row.metadata.coverage.contextComplete,scalarSelection:false});
  save('looplook-no-scalar',publish(noEvidence),{resourceLimited:noEvidence.exploration.resourceLimited,candidates:noEvidence.candidates.length,conflicts:noEvidence.conflicts.length,residuals:noEvidence.residualSegments.length,accounting:noEvidence.accounting});
  if(row.metadata.coverage.contextComplete&&['arrival','restore'].includes(row.action)) {
   const result=replay(input,{contextComplete:true,scalarSelection:'bounded-side',maxStates:20000},'no-branch');
   save('replay-no-branch',publish(result),{resourceLimited:result.exploration.resourceLimited,candidates:result.candidates.length,conflicts:result.conflicts.length,residuals:result.residualSegments.length,accounting:result.accounting});
  }
  assert.equal(hash(JSON.stringify(input)),originalHash,'Input mutation');
  if(row.action==='identical-replacement')console.log(key,'complete');
 }
 } finally {fs.closeSync(file);}
 const sources=[__filename,builderFile,require.resolve('../../../src/core/incrementalLoopLook'),require.resolve('../../../src/core/loopLook'),require.resolve('../../../src/core/loopLookEvidence'),require.resolve('../../ambiguity_resolution/scripts/looplook_mechanism_controls')];
 for(const [file,h]of Object.entries(baseline.sourceHashes))assert.equal(hash(fs.readFileSync(path.join(ROOT,file))),h,file);
 const report={complete:true,performance:'excluded',priorCaseSha256:baseline.casesSha256,priorGeometrySha256:hash(fs.readFileSync(path.join(BROAD,'results-geometry.ndjson'))),
  sourceHashes:Object.fromEntries(sources.map(f=>[path.relative(ROOT,f),hash(fs.readFileSync(f))])),sourceStates:states,results:summaries};
 fs.writeFileSync(path.join(HERE,'results.json'),JSON.stringify(report)+'\n');
 for(const m of [...new Set(summaries.map(r=>r.method))]){const rs=summaries.filter(r=>r.method===m);console.log(m,JSON.stringify({states:rs.length,invalidStates:rs.filter(r=>r.invalid).length,differFromLoopLook:rs.filter(r=>!r.matchesLoopLookBoundary).length,limited:rs.filter(r=>r.resourceLimited).length}));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
