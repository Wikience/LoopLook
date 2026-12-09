'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'../..');
const Conrec=require('../../src/core/conrec');
const Persistent=require('../../src/core/incrementalLoopLook');
const Replay=require('../../src/core/loopLook');
const {canonicalRing}=require('../../src/core/loopLookGraph');
const {shuffled}=require('../ambiguity_resolution/scripts/full_grid_evaluation');
const jsts=require(require.resolve('jsts',{paths:[path.dirname(require.resolve('@turf/jsts'))]}));
const reader=new jsts.io.GeoJSONReader();
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,'cases.json')));
assert.equal(hash(fs.readFileSync(path.join(__dirname,'cases.json'))),fs.readFileSync(path.join(__dirname,'cases.sha256'),'utf8').split(' ')[0]);
const sourceFile=path.join(ROOT,'vendor/d3/node_modules/d3-contour/src/contours.js');
const source=fs.readFileSync(sourceFile,'utf8');
const frozenFiles=[...Object.keys(require.cache),sourceFile,__filename,
 path.join(ROOT,'package-lock.json'),path.join(ROOT,'build/competitor-evaluation/gdal-segment-adapter'),
 ...['segment_merger.h','point.h','utility.h'].map(f=>path.join(ROOT,'vendor/gdal-3.8.4',f)),
 path.join(__dirname,'gdal_segment_adapter.cpp')];
const frozenHashes=Object.fromEntries(frozenFiles.map(f=>[f,hash(fs.readFileSync(f))]));
const start=source.indexOf('    function stitch(line) {');
const end=source.indexOf('\n  }\n\n  function index',start);
assert(start>0 && end>start);
// Reuse the upstream stitch function verbatim. Only endpoint indexing is adapted:
// JSON coordinate keys instead of a half-grid integer address; CONREC's coordinates
// are already interpolated. No d3 smoothing, scalar selection or new pairing rule.
const factory=new Function('index',`var fragmentByStart=[], fragmentByEnd=[], x=0,y=0;
 const rings=[]; const callback=ring=>rings.push(ring);
 ${source.slice(start,end)}
 return {add:stitch,rings,fragments:()=>Object.values(fragmentByStart).map(f=>f.ring)};`);
const point=p=>[p.lon,p.lat];
const edge=(a,b)=>JSON.stringify([JSON.stringify(a),JSON.stringify(b)].sort());
const key=s=>edge(point(s.p1),point(s.p2));
function unique(ss){const m=new Map(); for(const s of ss){const k=key(s);if(!m.has(k))m.set(k,{...s});else{
 const old=m.get(k),same=JSON.stringify(point(old.p1))===JSON.stringify(point(s.p1));
 const side=typeof s.aboveLeft==='boolean'?(same?s.aboveLeft:!s.aboveLeft):null;
 if(side!==old.aboveLeft)old.aboveLeft=null;
 }}return [...m.values()];}
const ringKey=r=>hash(canonicalRing(r.map(JSON.stringify)));
function summarize(rings,segments,fragments=[]){
 const input=new Set(segments.map(key)), represented=new Set(), all=new Set();
 let invalid=0,zeroArea=0;
 for(const r of rings){
   try{const g=reader.read({type:'Polygon',coordinates:[r]}); if(!new jsts.operation.valid.IsValidOp(g).isValid())invalid++; if(g.getArea()===0)zeroArea++;}catch{invalid++;}
   for(let i=1;i<r.length;i++)represented.add(edge(r[i-1],r[i]));
 }
 for(const r of [...rings,...fragments])for(let i=1;i<r.length;i++)all.add(edge(r[i-1],r[i]));
 return {rings:rings.length,invalid,zeroArea,boundaryHash:hash(JSON.stringify(rings.map(ringKey).sort())),
  ringKeys:rings.map(ringKey).sort(), inputUniqueEdges:input.size, publishedEdges:represented.size,
  inventedBoundaryEdges:[...represented].filter(k=>!input.has(k)).length,
  unpublishedInputEdges:[...input].filter(k=>!represented.has(k)).length,
  observableMissingEdges:[...input].filter(k=>!all.has(k)).length,
  observableInventedEdges:[...all].filter(k=>!input.has(k)).length};
}
function extract(c,grid){return new Conrec({normalizePoles:false,normalizeAntimeridian:false})
 .computeSegments(grid,[c.level]).map(s=>({...s,id:`${s.cellLat}:${s.cellLon}:${s.triangleIndex}`}));}
function sequence(c,order){
 const h=c.grid.length,w=c.grid[0].length,z=c.tileSize;
 const tiles=[];for(let y=0;y<h;y+=z)for(let x=0;x<w;x+=z)tiles.push([Math.floor(y/z),Math.floor(x/z)]);
 const pairs=order==='reverse'?tiles.slice().reverse():order==='shuffle'?shuffled(tiles,manifest.seed):tiles;
 const centre=tiles[Math.floor(tiles.length/2)],loaded=new Set();
 const original=extract(c,c.grid),changed=c.grid.map(row=>row.slice());
 const span=Math.max(...c.grid.flat())-Math.min(...c.grid.flat());
 for(let y=centre[0]*z;y<Math.min(h,(centre[0]+1)*z);y++)for(let x=centre[1]*z;x<Math.min(w,(centre[1]+1)*z);x++)changed[y][x]+=span*.3 || 1;
 const modified=extract(c,changed),states=[];
 function emit(action,pair,ss){
  if(action==='withdraw')loaded.delete(pair.join(','));else loaded.add(pair.join(','));
  const supported=ss.filter(s=>[[s.cellLat,s.cellLon],[s.cellLat+1,s.cellLon],[s.cellLat,s.cellLon+1],[s.cellLat+1,s.cellLon+1]]
   .every(([y,x])=>loaded.has(`${Math.floor(y/z)},${Math.floor(x/z)}`)));
  const groups=new Map();
  for(const s of supported){const id=`${Math.floor(s.cellLat/z)},${Math.floor(s.cellLon/z)}`;if(!groups.has(id))groups.set(id,[]);groups.get(id).push(s);}
  states.push({action,pair,complete:loaded.size===tiles.length,groups,segments:unique(supported)});
 }
 for(const p of pairs)emit('arrival',p,original);
 emit('replace',centre,modified);emit('withdraw',centre,modified);emit('restore',centre,original);emit('identical-replacement',centre,original);
 return states;
}
function d3Engine(){const engine=factory(JSON.stringify);let unknown=0;return{engine,get unknown(){return unknown;},add(s){
 if(typeof s.aboveLeft!=='boolean'){unknown++;return;}
 const a=point(s.p1),b=point(s.p2);engine.add(s.aboveLeft?[a,b]:[b,a]);
}};}
function probeD3(){const a=factory(JSON.stringify);a.add([[0,0],[3,0]]);a.add([[3,2],[0,2]]);assert.equal(a.rings.length,0);
 a.add([[3,0],[3,2]]);a.add([[0,2],[0,0]]);assert.equal(a.rings.length,1);assert.equal(a.fragments().length,0);
 assert.equal(summarize(a.rings,[]).invalid,0);}
probeD3();
const outputs=[],geometry=[];
for(const c of manifest.cases)for(const order of manifest.orders){
 const states=sequence(c,order), trials=[];
 for(let rep=-manifest.warmups;rep<manifest.repetitions;rep++){
  const persistent=new Persistent({maxStates:20000}),oldGroups=new Map();let d3=d3Engine(),previous=new Map();
  const cpp=[],rows=[];
  cpp.push(`NEW ${c.level}`);
  for(const [i,s]of states.entries()){
   const direction=s=>JSON.stringify([point(s.p1),s.aboveLeft]);
   const identities=new Map(s.segments.map(s=>[key(s),direction(s)]));
   const removed=[...previous].some(([k,v])=>!identities.has(k)||identities.get(k)!==v);
   const added=s.segments.filter(e=>!previous.has(key(e)));
   // Native competitors have no deletion operation. Explicit full rebuild on
   // removal; arrivals reuse retained state. Identical replacement adds nothing.
   const rebuild=removed;
   if(rebuild){d3=d3Engine();cpp.push(`NEW ${c.level}`);}
   const feed=rebuild?s.segments:added;
   cpp.push(`STEP ${i} ${feed.length}`,...feed.map(e=>[...point(e.p1),...point(e.p2)].join(' ')));
   let begin=performance.now();
   for(const id of new Set([...oldGroups.keys(),...s.groups.keys()])){
    const next=s.groups.get(id)||[];
    const sig=hash(JSON.stringify(next));
    if(oldGroups.get(id)!==sig){persistent.replaceSource(id,next);oldGroups.set(id,sig);}
   }
   const snap=persistent.snapshot({contextComplete:s.complete,scalarSelection:'bounded-side'});
   const loopMs=performance.now()-begin;
   const rings=snap.rings.map(r=>r.points.map(point));
   begin=performance.now();for(const e of feed)d3.add(e);const d3Ms=performance.now()-begin;
   const d3rings=d3.engine.rings;
   if(rep>0){const baseline=outputs.find(o=>o.case===c.id&&o.order===order).states[i];
    assert.deepEqual(rings.map(ringKey).sort(),baseline.looplook.ringKeys,'LoopLook repeatability');
    assert.deepEqual(d3rings.map(ringKey).sort(),baseline.d3.ringKeys,'d3 repeatability');}
   if(rep===0){
    // Fresh replay checks retained LoopLook state at EVERY update, without using
    // it as truth for a competing method's different connectivity convention.
    const replay=new Replay({maxStates:20000}).addSegments([...s.groups.values()].flat()).snapshot({contextComplete:s.complete,scalarSelection:'bounded-side'});
    var replayEqual=JSON.stringify(rings.map(ringKey).sort())===JSON.stringify(replay.rings.map(r=>ringKey(r.points.map(point))).sort());
    var replayExploration=replay.exploration;
    var replayRings=replay.rings.length;
    // A disagreement is an experimental result: preserve it, do not discard the
    // case or silently raise only one method's resource cap.
    const loop=summarize(rings,s.segments,snap.residualSegments.map(e=>[point(e.p1),point(e.p2)]));
    assert.equal(loop.observableMissingEdges,0);assert.equal(loop.observableInventedEdges,0);
    rows.push({step:i+1,action:s.action,complete:s.complete,inputEdges:s.segments.length,feedEdges:feed.length,
     competitorUpdate:rebuild?'adapter-full-rebuild':'retained-insert-only',looplook:loop,
     looplookResourceLimited:snap.exploration?.resourceLimited??null,
     retainedReplayEqual:replayEqual,replayRings,replayExploration,looplookExploration:snap.exploration,
     d3:summarize(d3rings,s.segments,d3.engine.fragments()),d3UnorientableSegments:d3.unknown,
     looplookCandidates:snap.candidates.length,looplookForks:snap.forks?.length??null});
    geometry.push({case:c.id,order,step:i+1,action:s.action,looplook:rings,d3:d3rings.map(r=>r.map(p=>p.slice()))});
   }
   if(rep>=0)trials.push({rep,step:i+1,action:s.action,looplookUpdateSnapshotMs:loopMs,d3InsertMs:d3Ms});
   previous=identities;
  }
  cpp.push('END');
  const bridgeStart=performance.now();
  const process=spawnSync(path.join(ROOT,'build/competitor-evaluation/gdal-segment-adapter'),[],{input:cpp.join('\n')+'\n',encoding:'utf8',maxBuffer:128*1024*1024});
  assert.equal(process.status,0,process.stderr);
  const native=process.stdout.trim().split('\n').map(JSON.parse);assert.equal(native.length,states.length+1);
  const gdalProcessWallMs=performance.now()-bridgeStart;
  if(rep>=0){const trial=trials.find(t=>t.rep===rep);trial.gdalSequenceProcessWallMs=gdalProcessWallMs;
   trial.gdalSequenceUnattributedOverheadMs=gdalProcessWallMs-native.slice(0,-1).reduce((n,r)=>n+r.assemblyMs,0);}
  // Wall time includes startup, stdin parsing, all ring snapshots, stdout transfer
  // and JSON parsing. The remainder is NOT a pure transport-only measurement.
  if(rep>0)for(let i=0;i<states.length;i++)assert.deepEqual(native[i].rings.map(ringKey).sort(),
   outputs.find(o=>o.case===c.id&&o.order===order).states[i].gdal.ringKeys,'GDAL repeatability');
  if(rep>=0)for(let i=0;i<states.length;i++)trials.find(t=>t.rep===rep&&t.step===i+1).gdalInsertMs=native[i].assemblyMs;
  if(rep===0)for(let i=0;i<states.length;i++){
   rows[i].gdal=summarize(native[i].rings,states[i].segments);
   rows[i].gdal.observableMissingEdges=null; // active fragments are private, not lost.
   geometry.find(g=>g.case===c.id&&g.order===order&&g.step===i+1).gdal=native[i].rings;
  }
  if(rep===0)outputs.push({case:c.id,order,states:rows,finalOpenFragments:native.at(-1).finalOpenFragments,trials});
 }
 console.log(`${c.id} ${order}: ${states.length} states`);
}
const sourceHashes={};
for(const [file,expected] of Object.entries(frozenHashes)){
 assert.equal(hash(fs.readFileSync(file)),expected,`Dependency changed during experiment: ${file}`);
 sourceHashes[path.relative(ROOT,file)]=expected;
}
fs.writeFileSync(path.join(__dirname,'assembly-results.json'),JSON.stringify({createdAt:new Date().toISOString(),node:process.version,sourceHashes,
 timing:'Five warm-process repetitions after one warm-up. LoopLook includes source updates, selection and snapshot; competitor insert timings exclude publication, scalar selection and C++ IPC. These are NOT equivalent end-to-end speed rankings.',
 limitations:'Adapted internal assemblers, not native public tile APIs. d3 requires directed segments; unknown side metadata is not guessed. Exact duplicate edges deduplicated for all methods. GDAL private unfinished fragments are not observed; residual count is therefore not an edge-loss verdict. Native removal unsupported: rebuild explicitly reported.',outputs},null,2)+'\n');
fs.writeFileSync(path.join(__dirname,'assembly-geometry.json'),JSON.stringify(geometry)+'\n');

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
