'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=__dirname;
const manifest=require('./cases.json'),a=require('./assembly-results.json'),d=require('./d3-native-results.json'),g=require('./gdal-native-results.json'),c=require('./contrek/results.json');
const jsts=require(require.resolve('jsts',{paths:[path.dirname(require.resolve('@turf/jsts'))]}));
const reader=new jsts.io.GeoJSONReader();
const median=xs=>{const s=xs.slice().sort((a,b)=>a-b);return s[Math.floor(s.length/2)];};
const validity=geom=>{try{return new jsts.operation.valid.IsValidOp(reader.read(geom)).isValid();}catch{return false;}};
function geometryStats(geom,offset=0){
 const polygons=geom.type==='MultiPolygon'?geom.coordinates:geom.type==='Polygon'?[geom.coordinates]:[];
 return {polygons:polygons.length,holes:polygons.reduce((n,p)=>n+p.length-1,0),
  invalidPolygons:polygons.filter(p=>!validity({type:'Polygon',coordinates:p})).length,
  multiPolygonValid:validity({type:'MultiPolygon',coordinates:polygons}),
  rings:polygons.flat().length};
}
const summaries=[];
for(const entry of manifest.cases){
 const seqs=a.outputs.filter(o=>o.case===entry.id),ds=d.outputs.find(o=>o.case===entry.id),gs=g.outputs.find(o=>o.case===entry.id);
 const complete=seqs.map(o=>o.states.filter(s=>s.action==='arrival').at(-1));
 const restored=seqs.map(o=>o.states.find(s=>s.action==='restore'));
 const nativeGdalAbove=gs.modes['polygon-bands'].features.filter(f=>f.max>entry.level&&f.min===entry.level);
 const row={case:entry.id,kind:entry.kind,level:entry.level,
  nativeD3:{...geometryStats(ds.geometry),medianMs:median(ds.trials.map(t=>t.operationMs))},
  nativeGdal:{lineFeatures:gs.modes.lines.features.length,invalidBandFeatures:gs.modes['polygon-bands'].features.filter(f=>!f.valid).length,
   aboveBand: nativeGdalAbove.map(f=>geometryStats(f.geometry)),medianLineMs:median(gs.modes.lines.trials.map(t=>t.operationMs)),
   medianBandMs:median(gs.modes['polygon-bands'].trials.map(t=>t.operationMs))},
  assembly:complete[0],
  finalOrderInvariant:Object.fromEntries(['looplook','d3','gdal'].map(m=>[m,complete.every(s=>s[m].boundaryHash===complete[0][m].boundaryHash)])),
  restoration:Object.fromEntries(['looplook','d3','gdal'].map(m=>[m,complete.every((s,i)=>s[m].boundaryHash===restored[i][m].boundaryHash)])),
  retainedReplayDisagreements:seqs.flatMap(o=>o.states.filter(s=>!s.retainedReplayEqual).map(s=>({order:o.order,step:s.step,
   looplook:s.looplook.rings,replay:s.replayRings,replayResourceLimited:s.replayExploration?.resourceLimited}))),
  timings:seqs.map(o=>({order:o.order,
   looplookSequenceMedianMs:median([...new Set(o.trials.map(t=>t.rep))].map(rep=>o.trials.filter(t=>t.rep===rep).reduce((n,t)=>n+t.looplookUpdateSnapshotMs,0))),
   d3SequenceInsertMedianMs:median([...new Set(o.trials.map(t=>t.rep))].map(rep=>o.trials.filter(t=>t.rep===rep).reduce((n,t)=>n+t.d3InsertMs,0))),
   gdalSequenceInsertMedianMs:median([...new Set(o.trials.map(t=>t.rep))].map(rep=>o.trials.filter(t=>t.rep===rep).reduce((n,t)=>n+t.gdalInsertMs,0))),
   gdalSequenceProcessWallMs:median(o.trials.filter(t=>t.gdalSequenceProcessWallMs!==undefined).map(t=>t.gdalSequenceProcessWallMs)),
   gdalSequenceUnattributedOverheadMs:median(o.trials.filter(t=>t.gdalSequenceUnattributedOverheadMs!==undefined).map(t=>t.gdalSequenceUnattributedOverheadMs))}))};
 summaries.push(row);
}
const all=a.outputs.flatMap(o=>o.states),last=summaries.filter(s=>s.kind==='analytic-control');
assert.equal(a.outputs.length,16*3);
assert.equal(all.length,723);
assert(all.every(s=>s.looplook.invalid===0&&s.looplook.observableMissingEdges===0&&s.looplook.observableInventedEdges===0));
assert(summaries.every(s=>Object.values(s.finalOrderInvariant).every(Boolean)));
assert(summaries.every(s=>Object.values(s.restoration).every(Boolean)));
for(const r of last){const expected=manifest.cases.find(c=>c.id===r.case).expected;if(expected.rings!==undefined)assert.equal(r.assembly.looplook.rings,expected.rings,r.case);}
const cap=require('./replay-budget-100000.json');
assert.equal(cap.exploration.resourceLimited,false);
assert.deepEqual(cap.ringKeys,summaries.find(s=>s.case===cap.case).assembly.looplook.ringKeys);
assert.equal(c.cases_sha256,d.casesSha256);assert.equal(c.cases_sha256,g.casesSha256);
const result={createdAt:new Date().toISOString(),cases:16,sequences:a.outputs.length,states:all.length,
 stateCounts:{looplookInvalid:all.filter(s=>s.looplook.invalid).length,d3Invalid:all.filter(s=>s.d3.invalid).length,gdalInvalid:all.filter(s=>s.gdal.invalid).length,
 retainedReplayDisagreements:all.filter(s=>!s.retainedReplayEqual).length,allDisagreementsReplayLimited:all.filter(s=>!s.retainedReplayEqual).every(s=>s.replayExploration.resourceLimited),
 adapterRebuildStates:all.filter(s=>s.competitorUpdate==='adapter-full-rebuild').length},summaries};
fs.writeFileSync(path.join(dir,'summary.json'),JSON.stringify(result,null,2)+'\n');
const rows=summaries.map(s=>`| ${s.case} | ${s.assembly.looplook.rings} / ${s.assembly.looplook.invalid} | ${s.assembly.d3.rings} / ${s.assembly.d3.invalid} | ${s.assembly.gdal.rings} / ${s.assembly.gdal.invalid} |`);
const native=summaries.map(s=>`| ${s.case} | ${s.nativeD3.medianMs.toFixed(3)} | ${s.nativeGdal.medianLineMs.toFixed(3)} | ${s.nativeGdal.medianBandMs.toFixed(3)} |`);
const cost=summaries.filter(s=>s.kind!=='analytic-control').map(s=>{const t=s.timings.find(t=>t.order==='row-major');return `| ${s.case} | ${t.looplookSequenceMedianMs.toFixed(3)} | ${t.d3SequenceInsertMedianMs.toFixed(3)} | ${t.gdalSequenceInsertMedianMs.toFixed(3)} |`;});
fs.writeFileSync(path.join(dir,'RESULT_TABLES.md'),`# Executed result tables\n\n## Same-CONREC assembly at completed arrival\n\nEach cell is rings / invalid rings. Individual rings, not nested-region polygons. All three arrival orders produce identical completed boundary sets on these cases.\n\n| Case | LoopLook | Adapted d3 stitch | GDAL segment merger |\n|---|---:|---:|---:|\n${rows.join('\n')}\n\n## Native complete-grid API timings (median of five, milliseconds)\n\nNo common-output speed ranking: d3 makes threshold-region MultiPolygons; GDAL line and band outputs differ. Setup, validation and external process launch excluded.\n\n| Case | d3 threshold regions | GDAL lines | GDAL polygon bands |\n|---|---:|---:|---:|\n${native.join('\n')}\n\n## Assembly microtimings, row-major entire 16-state sequence (milliseconds)\n\nLoopLook includes named-source updates, selection and snapshot. d3/GDAL columns include insertion only, excluding publication and scalar selection; these columns CANNOT support an equal-work speedup claim. All comparisons include explicit adapter rebuilds after removal/change.\n\n| Case | LoopLook update + snapshot | d3 insertion only | GDAL insertion only |\n|---|---:|---:|---:|\n${cost.join('\n')}\n`);
const bridge=summaries.filter(s=>s.kind!=='analytic-control').map(s=>{const t=s.timings.find(t=>t.order==='row-major');return `| ${s.case} | ${t.gdalSequenceInsertMedianMs.toFixed(3)} | ${t.gdalSequenceProcessWallMs.toFixed(3)} | ${t.gdalSequenceUnattributedOverheadMs.toFixed(3)} |`;});
fs.writeFileSync(path.join(dir,'GDAL_BRIDGE_TIMINGS.md'),`# Node-to-native GDAL integration cost\n\nMedian of five full 16-state row-major sequences (12 arrivals + replacement, withdrawal, restoration, identical replacement), milliseconds. One C++ process per sequence; no process startup for each tile. All state input and output is sent through the real stdin/stdout bridge.\n\n| Case | Native insertion sum | Complete process wall | Wall minus insertion sum |\n|---|---:|---:|---:|\n${bridge.join('\n')}\n\nWall includes process startup, dynamic linking, input parsing, native insertion, repeated ring-coordinate serialization, pipe transfer, and Node JSON parsing. The remainder is NOT pure IPC time. Each column is a separate median; medians need not subtract exactly. Not a browser integration or a Node native binding.\n`);
console.log(JSON.stringify({cases:result.cases,sequences:result.sequences,states:result.states,...result.stateCounts},null,2));

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
