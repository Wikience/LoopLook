'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process'),{gzipSync}=require('node:zlib');
const HERE=__dirname,ROOT=path.resolve(HERE,'../../..'),BASE=path.dirname(HERE);
const Conrec=require('../../../src/core/conrec'),LoopLook=require('../../../src/core/loopLook');
const {storeSegments}=require('../../../src/core/loopLookGraph');
const {splitClosedWalk}=require('../../../algorithm_improvement_notes/competitor_evaluation_20261116/broader/split_walk.cjs');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const write=(n,x)=>fs.writeFileSync(path.join(HERE,n),JSON.stringify(x,null,2)+'\n');
const pack=(n,x)=>fs.writeFileSync(path.join(HERE,n),gzipSync(JSON.stringify(x)));
const source=path.join(BASE,'USGS_n59w135_native_zero_free_1363x1060.tif');
const manifest=JSON.parse(fs.readFileSync(path.join(BASE,'manifest.json')));
assert.equal(sha(fs.readFileSync(source)),manifest.files[path.basename(source)].sha256);
const loaded=spawnSync('/usr/bin/python3',['-c',`import sys
from osgeo import gdal
assert sys.byteorder=='little'
d=gdal.Open(sys.argv[1]); assert (d.RasterXSize,d.RasterYSize)==(1363,1060)
sys.stdout.buffer.write(d.GetRasterBand(1).ReadRaster(buf_type=gdal.GDT_Float32))`,source],{env:{...process.env,PYTHONNOUSERSITE:'1'},maxBuffer:16*1024*1024});
assert.equal(loaded.status,0,String(loaded.stderr));
const rows=1060,cols=1363;
assert.equal(sha(loaded.stdout),manifest.sample_bytes_sha256);
const grid=Array.from({length:rows},(_,r)=>Array.from({length:cols},(_,c)=>loaded.stdout.readFloatLE(4*(r*cols+c))));
assert(grid.every(row=>row.every(v=>Number.isFinite(v)&&v!==0&&v!==manifest.nodata)));
const selected=new Map();
function add(level,reason,location){if(!selected.has(level))selected.set(level,{level,reasons:[]});selected.get(level).reasons.push({reason,location});}
function quantiles(a,reason){a.sort((x,y)=>x[0]-y[0]||x[1]-y[1]||x[2]-y[2]);for(let k=1;k<=9&&a.length;k++){const at=Math.floor(k*(a.length-1)/10),[v,r,c]=a[at];add(v,reason,{row:r,column:c,rank:at,candidates:a.length,decile:k});}return a.length;}
[500,1000,1500].forEach(v=>add(v,'prior-control',null));
const candidates={};
if(!fs.existsSync(path.join(HERE,'selection.json'))){
 const represented=[],saddles=[],vertices=[];
 for(let r=0;r<rows;r++)for(let c=0;c<cols;c++)represented.push([grid[r][c],r,c]);
 candidates.represented=quantiles(represented,'represented-sample-decile');
 const mean=(r,c)=>(grid[r][c]+grid[r][c+1]+grid[r+1][c+1]+grid[r+1][c])/4;
 for(let r=0;r<rows-1;r++)for(let c=0;c<cols-1;c++){
  const m=mean(r,c),z=[grid[r][c],grid[r][c+1],grid[r+1][c+1],grid[r+1][c]];
  if(z.every(v=>v!==m)&&z.every((v,i)=>(v>m)!==(z[(i+1)%4]>m)))saddles.push([m,r,c]);
 }
 candidates.saddleCells=quantiles(saddles,'critical-cell-mean-decile');
 for(let r=1;r<rows-1;r++)for(let c=1;c<cols-1;c++){
  const v=grid[r][c],fan=[grid[r-1][c],mean(r-1,c),grid[r][c+1],mean(r,c),grid[r+1][c],mean(r,c-1),grid[r][c-1],mean(r-1,c-1)];
  if(fan.every(x=>x!==v)&&fan.filter((x,i)=>(x>v)!==(fan[(i+1)%8]>v)).length>=4)vertices.push([v,r,c]);
 }
 candidates.criticalSamples=quantiles(vertices,'critical-represented-vertex-decile');
 write('selection.json',{created:new Date().toISOString(),protocolSHA256:sha(fs.readFileSync(path.join(HERE,'PROTOCOL.md'))),sourceSHA256:sha(fs.readFileSync(source)),sampleBytesSHA256:sha(loaded.stdout),dimensions:{rows,cols},candidates,levels:[...selected.values()].sort((a,b)=>a.level-b.level)});
}
const selection=JSON.parse(fs.readFileSync(path.join(HERE,'selection.json')));
assert.equal(selection.protocolSHA256,sha(fs.readFileSync(path.join(HERE,'PROTOCOL.md'))));
const scratch=path.join(ROOT,'build/competitor-evaluation');
const d3File=path.join(ROOT,'vendor/d3/node_modules/d3-contour/src/contours.js'),binary=path.join(scratch,'gdal-segment-adapter');
const d3Source=fs.readFileSync(d3File,'utf8'),start=d3Source.indexOf('    function stitch(line) {'),end=d3Source.indexOf('\n  }\n\n  function index',start);
assert(start>0&&end>start);
const factory=new Function('index',`var fragmentByStart=[],fragmentByEnd=[],x=0,y=0;const rings=[];const callback=ring=>rings.push(ring);${d3Source.slice(start,end)}\nreturn {add:stitch,rings};`);
const files=[...Object.keys(require.cache).filter(f=>f.startsWith(path.join(ROOT,'src/'))),__filename,path.join(HERE,'PROTOCOL.md'),path.join(HERE,'audit.py'),d3File,binary,
 path.join(ROOT,'algorithm_improvement_notes/competitor_evaluation_20261116/broader/split_walk.cjs'),
 ...['segment_merger.h','point.h','utility.h'].map(f=>path.join(ROOT,'vendor/gdal-3.8.4',f)),
 path.join(BASE,'manifest.json'),path.join(ROOT,'package-lock.json')];
const hashes={};
for(const file of files){const rel=path.relative(ROOT,file),dest=path.join(HERE,'source_snapshot',rel);fs.mkdirSync(path.dirname(dest),{recursive:true});if(fs.existsSync(dest))assert.equal(sha(fs.readFileSync(dest)),sha(fs.readFileSync(file)),'source drift '+rel);else fs.copyFileSync(file,dest);hashes[rel]=sha(fs.readFileSync(file));}
write('provenance.json',{head:spawnSync('git',['rev-parse','HEAD'],{cwd:ROOT,encoding:'utf8'}).stdout.trim(),workingTree:spawnSync('git',['status','--short'],{cwd:ROOT,encoding:'utf8'}).stdout,node:process.version,hashes,selectionSHA256:sha(fs.readFileSync(path.join(HERE,'selection.json'))),note:'Working-tree sources, not clean HEAD. Adapter binary snapshot included; no timing analysis.'});
const xy=p=>[p.lon,p.lat],ek=(a,b)=>JSON.stringify([JSON.stringify(a),JSON.stringify(b)].sort());
const edges=r=>r.slice(1).map((p,i)=>ek(r[i],p));
const signature=rs=>sha(JSON.stringify(rs.map(r=>JSON.stringify(edges(r).sort())).sort()));
function inspect(rs,input){const source=new Set(input.map(s=>ek(xy(s.p1),xy(s.p2)))),emitted=rs.flatMap(edges),published=new Set(emitted),invented=emitted.filter(e=>!source.has(e));assert.equal(invented.length,0);return {rings:rs.length,signature:signature(rs),inventedEdges:invented.length,closedEdges:emitted.length,uniqueClosedEdges:published.size,unpublishedSourceEdges:[...source].filter(e=>!published.has(e)).length};}
function graph(input){const nodes=new Map();input.forEach((s,i)=>{for(const p of [s.p1,s.p2]){const k=JSON.stringify(xy(p));if(!nodes.has(k))nodes.set(k,[]);nodes.get(k).push(i);}});const degrees={};for(const a of nodes.values())degrees[a.length]=(degrees[a.length]||0)+1;const seen=new Set(),components=[];for(const k of nodes.keys())if(!seen.has(k)){const todo=[k],vs=[],es=new Set();seen.add(k);while(todo.length){const v=todo.pop();vs.push(v);for(const e of nodes.get(v)){es.add(e);const s=input[e];for(const p of [s.p1,s.p2]){const n=JSON.stringify(xy(p));if(!seen.has(n)){seen.add(n);todo.push(n);}}}}components.push({vertices:vs.length,edges:es.size,branches:vs.filter(v=>nodes.get(v).length>2).length,cycleRank:es.size-vs.length+1,edgeIndices:vs.some(v=>nodes.get(v).length>2)?[...es]:undefined});}return {degrees,vertices:nodes.size,edges:input.length,components};}
function permute(input,order){const a=input.slice();if(order==='reverse')return a.reverse();if(order==='shuffle'){let s=20261204;for(let i=a.length-1;i>0;i--){s=(Math.imul(s,1664525)+1013904223)>>>0;const j=s%(i+1);[a[i],a[j]]=[a[j],a[i]];}}return a;}
const summary=[];
for(const [index,{level}]of selection.levels.entries()){
 const name=`level-${String(index).padStart(2,'0')}`,outputFile=path.join(HERE,name+'.json.gz');
 if(fs.existsSync(outputFile)){console.log('existing',name);continue;}
 const extractor=new Conrec({normalizePoles:false,normalizeAntimeridian:false}),raw=extractor.computeSegments(grid,[level]);
 const input=[...storeSegments(new Map(),raw).values()].map(s=>({...s,sourceIds:[...s.sourceIds]}));
 const g=graph(input),unknown=input.filter(s=>typeof s.aboveLeft!=='boolean').length;
 const runs=[];
 for(const order of ['original','reverse','shuffle']){
  const feed=permute(input,order),s=new LoopLook({maxStates:20000}).addSegments(feed).snapshot({contextComplete:true,scalarSelection:false});
  const looplook=s.rings.map(r=>r.points.map(xy));
  const sourceEdges=input.map(s=>ek(xy(s.p1),xy(s.p2))).sort(),outEdges=[...looplook.flatMap(edges),...s.residualSegments.map(s=>ek(xy(s.p1),xy(s.p2)))].sort();
  assert.deepEqual(outEdges,sourceEdges,'LoopLook polygon+residual edge MULTISET conservation');
  const d=factory(JSON.stringify);if(!unknown)for(const s of feed)d.add(s.aboveLeft?[xy(s.p1),xy(s.p2)]:[xy(s.p2),xy(s.p1)]);
  const protocol=`NEW ${level}\nSTEP 0 ${feed.length}\n`+feed.map(s=>[...xy(s.p1),...xy(s.p2)].join(' ')).join('\n')+'\nEND\n';
  const child=spawnSync(binary,[],{input:protocol,encoding:'utf8',maxBuffer:128*1024*1024});assert.equal(child.status,0,child.stderr);
  const [response,final]=child.stdout.trim().split('\n').map(JSON.parse);
  const geometry={looplook,gdal:response.rings,gdalSplit:response.rings.flatMap(splitClosedWalk),d3:unknown?null:d.rings,d3Split:unknown?null:d.rings.flatMap(splitClosedWalk)};
  for(const m of ['gdal','d3'])if(geometry[m])assert.deepEqual(geometry[m].flatMap(edges).sort(),geometry[m+'Split'].flatMap(edges).sort());
  const audits=Object.fromEntries(Object.entries(geometry).map(([k,rs])=>[k,rs?inspect(rs,input):{unsupportedUnknownDirection:unknown}]));
  for(const a of Object.values(audits))if(a.signature)a.exactLoopLookAgreement=a.signature===audits.looplook.signature;
  runs.push({order,geometry,audits,looplookDiagnostics:{exploration:s.exploration,conflicts:s.conflicts.length,candidates:s.candidates.length,accounting:s.accounting,residualEdges:s.residualSegments.length,sourceOutputExact:true},gdalFinalOpenFragments:final.finalOpenFragments,gdalStderr:child.stderr});
 }
 const result={index,level,selection:selection.levels[index],source:input,rawIncidences:raw.length,duplicateIncidences:raw.length-input.length,extraction:extractor.getStats(),graph:g,unknownDirection:unknown,runs};
 pack(name+'.json.gz',result);
 const row={index,level,rawIncidences:raw.length,sourceEdges:input.length,degrees:g.degrees,branchComponents:g.components.filter(c=>c.branches).length,unknownDirection:unknown,runs:runs.map(({order,audits,looplookDiagnostics})=>({order,audits,looplookDiagnostics}))};
 summary.push(row);write('summary-progress.json',summary);console.log(JSON.stringify(row));
}
write('completed.json',{completed:new Date().toISOString(),levels:selection.levels.length,sourceHashes:hashes,files:selection.levels.map((_,i)=>{const file=`level-${String(i).padStart(2,'0')}.json.gz`;return {file,sha256:sha(fs.readFileSync(path.join(HERE,file)))}})});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
