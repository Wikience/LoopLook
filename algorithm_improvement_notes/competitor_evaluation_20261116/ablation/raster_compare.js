'use strict';
// Frozen raster discoveries; actual tile pipelines and same-input assemblers.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {createRequire}=require('node:module');
const HERE=__dirname,ROOT=path.resolve(HERE,'../../..'),scratch=path.join(ROOT,'build/competitor-evaluation');
const Builder=require('../../../src/algorithms/tiled/topology-aware-strip');
const Engine=require('../../../src/core/incrementalLoopLook');
const {storeSegments}=require('../../../src/core/loopLookGraph');
const {snapshot:replay}=require('../../ambiguity_resolution/scripts/looplook_mechanism_controls');
const {splitClosedWalk}=require('../broader/split_walk.cjs');
const builderFile=require.resolve('../../../src/algorithms/tiled/topology-aware-strip');
const Graph=new Function('require','module',fs.readFileSync(builderFile,'utf8')+'\nreturn QuantizedSegmentGraph;')(createRequire(builderFile),{exports:{}});
const d3File=path.join(ROOT,'vendor/d3/node_modules/d3-contour/src/contours.js'),binary=path.join(scratch,'gdal-segment-adapter');
const source=fs.readFileSync(d3File,'utf8'),start=source.indexOf('    function stitch(line) {'),end=source.indexOf('\n  }\n\n  function index',start);
assert(start>0&&end>start);
const factory=new Function('index',`var fragmentByStart=[],fragmentByEnd=[],x=0,y=0;const rings=[];const callback=ring=>rings.push(ring);${source.slice(start,end)}\nreturn {add:stitch,rings};`);
const jsts=require(require.resolve('jsts',{paths:[path.dirname(require.resolve('@turf/jsts'))]})),reader=new jsts.io.GeoJSONReader();
const hash=x=>crypto.createHash('sha256').update(x).digest('hex'),xy=p=>[p.lon,p.lat],ek=(a,b)=>JSON.stringify([JSON.stringify(a),JSON.stringify(b)].sort());
const edges=r=>r.slice(1).map((p,i)=>ek(r[i],p)).sort();
const signature=rs=>JSON.stringify(rs.map(r=>JSON.stringify(edges(r))).sort());
const manifestBytes=fs.readFileSync(path.join(HERE,'raster_cases.json')),manifest=JSON.parse(manifestBytes),oracles=JSON.parse(fs.readFileSync(path.join(HERE,'independent_oracles.json')));
assert.equal(hash(manifestBytes),oracles.manifestSHA256);
function permute(a,order){a=a.slice();if(order==='reverse')return a.reverse();if(order==='shuffle'){let s=20261117;for(let i=a.length-1;i>0;i--){s=(Math.imul(s,1664525)+1013904223)>>>0;let j=s%(i+1);[a[i],a[j]]=[a[j],a[i]];}}return a;}
function rings(fc){return fc.features.flatMap(f=>f.geometry.type==='Polygon'?f.geometry.coordinates:f.geometry.type==='MultiPolygon'?f.geometry.coordinates.flat():[]);}
function inspect(rs,input,expected){const supported=new Set(input.map(s=>ek(xy(s.p1),xy(s.p2))));return {rings:rs,exactGraphCyclePartition:signature(rs)===signature(expected),inventedEdges:rs.flatMap(edges).filter(e=>!supported.has(e)),invalid:rs.filter(r=>{try{return !new jsts.operation.valid.IsValidOp(reader.read({type:'Polygon',coordinates:[r]})).isValid();}catch(_){return true;}}).length};}
const runs=[];
for(const c of manifest.cases)for(const order of ['original','reverse','shuffle']){
 const oracle=oracles.cases.find(o=>o.id===c.id),expected=oracle.expectedEdgeDisjointCyclePartition;assert(expected!==null);
 const options={normalizePoles:false,normalizeAntimeridian:false,expectedTileCoverage:{minTileI:0,minTileJ:0,maxTileI:2,maxTileJ:2}};
 const builders={looplook:new Builder([0],1,{...options,assemblyMode:'looplook',scalarSelection:'bounded-side',maxStates:20000}),looplookDefault:new Builder([0],1,{...options,assemblyMode:'looplook',maxStates:20000}),legacyFirst:new Builder([0],1,{...options,continuationRule:'first'}),legacyFarthest:new Builder([0],1,{...options,continuationRule:'farthest'})};
 const snapshots=[];let input;
 for(const [i,j]of permute(Array.from({length:9},(_,k)=>[Math.floor(k/3),k%3]),order)){
  const out={};for(const [name,b]of Object.entries(builders)){b.addTile(i,j,[[c.grid[i][j]]]);out[name]=b.getIsolinesAsGeoJSON();}
  input=[...storeSegments(new Map(),[...builders.looplook.segmentCache.values()].flatMap(v=>v.emittedSegments)).values()];
  snapshots.push({tile:[i,j],source:input,outputs:out,diagnostics:builders.looplook.loopLookSnapshot});
 }
 const support=input.map(s=>ek(xy(s.p1),xy(s.p2))).sort();assert.deepEqual(support,oracle.exactSourceEdges.map(e=>ek(...e)).sort(),c.id);
 const full=builders.looplook.loopLookSnapshot;
 const outputs={looplookBounded:inspect(full.rings.map(r=>r.points.map(xy)),input,expected)};
 for(const [name,b]of Object.entries(builders))if(name!=='looplook')outputs[name]=inspect(rings(b.getIsolinesAsGeoJSON()),input,expected);
 // Pure identical-source comparisons. Original extraction order follows tile arrival.
 for(const rule of ['first','farthest']){const g=new Graph([0],2**-40,{continuationRule:rule});input.forEach(s=>g.addSegment(s));outputs['sameInput'+rule]=inspect(rings({features:g.toGeoJSONFeatures()}),input,expected);}
 for(const scalarSelection of [false,'bounded-side']){
  const engine=new Engine({maxStates:20000});engine.replaceSource('all',input);const s=engine.snapshot({contextComplete:true,scalarSelection});
  outputs['looplook-'+scalarSelection]={...inspect(s.rings.map(r=>r.points.map(xy)),input,expected),diagnostics:s};
 }
 const nb=replay(input,{contextComplete:true,scalarSelection:'bounded-side',maxStates:20000},'no-branch');
 outputs.noBranch={...inspect(nb.rings.map(r=>r.points.map(xy)),input,expected),diagnostics:nb};
 const nbOff=replay(input,{contextComplete:true,scalarSelection:false,maxStates:20000},'no-branch');
 outputs.noBranchNoScalar={...inspect(nbOff.rings.map(r=>r.points.map(xy)),input,expected),diagnostics:nbOff};
 const d=factory(JSON.stringify),unknown=input.filter(s=>typeof s.aboveLeft!=='boolean').length;
 if(!unknown){input.forEach(s=>d.add(s.aboveLeft?[xy(s.p1),xy(s.p2)]:[xy(s.p2),xy(s.p1)]));outputs.d3=inspect(d.rings,input,expected);outputs.d3Split=inspect(d.rings.flatMap(splitClosedWalk),input,expected);}else outputs.d3={unsupportedUnknownDirection:unknown};
 const protocol='NEW 0\nSTEP 0 '+input.length+'\n'+input.map(s=>[...xy(s.p1),...xy(s.p2)].join(' ')).join('\n')+'\nEND\n';
 const p=spawnSync(binary,[],{input:protocol,encoding:'utf8'});assert.equal(p.status,0,p.stderr);const response=JSON.parse(p.stdout.trim().split('\n')[0]);
 outputs.gdal=inspect(response.rings,input,expected);outputs.gdalSplit=inspect(response.rings.flatMap(splitClosedWalk),input,expected);
 for(const [name,o]of Object.entries(outputs))if(o.inventedEdges)assert.equal(o.inventedEdges.length,0,c.id+'/'+name);
 runs.push({case:c.id,family:c.family,order,expected,oracleGraph:oracle.graph,input,outputs,snapshots,gdalProtocol:protocol});
}
const hashes=Object.fromEntries([...new Set([__filename,builderFile,d3File,binary,...Object.keys(require.cache).filter(p=>p.includes('/src/core/'))])].map(p=>[path.relative(ROOT,p),hash(fs.readFileSync(p))]));
fs.writeFileSync(path.join(HERE,'raster_results.json'),JSON.stringify({complete:true,noPerformanceAnalysis:true,manifestSHA256:hash(manifestBytes),hashes,contracts:{oracle:'Unique graph-cycle partition only; NOT physical high/low or plateau polygon truth.',d3:'Actual upstream stitch body with exact index adapter; requires known source direction.',gdal:'Actual compiled merger, no scanline release, identical owned-cell input; not native raster extraction.',split:'Exact repeated-vertex splitting, no validity filtering.',noBranch:'Fresh evaluation-only replay; not persistent production implementation.'},runs},null,2)+'\n');
for(const name of Object.keys(runs[0].outputs)){const rows=runs.map(r=>r.outputs[name]).filter(Boolean);console.log(name,JSON.stringify({traces:rows.length,match:rows.filter(r=>r.exactGraphCyclePartition).length,invalid:rows.filter(r=>r.invalid).length,unsupported:rows.filter(r=>r.unsupportedUnknownDirection).length}));}

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
