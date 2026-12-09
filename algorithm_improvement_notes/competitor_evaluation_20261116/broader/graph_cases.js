'use strict';
// Graph probes only: none are asserted to be output of CONREC on a raster.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '../../..');
const Engine = require(path.join(ROOT, 'src/core/incrementalLoopLook'));
const { storeSegments } = require(path.join(ROOT, 'src/core/loopLookGraph'));
const { splitClosedWalk } = require('./split_walk.cjs');
const jsts = require(require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }));
const reader = new jsts.io.GeoJSONReader();
const scratch = path.join(ROOT, 'build/competitor-evaluation');
const d3File = path.join(ROOT, 'vendor/d3/node_modules/d3-contour/src/contours.js');
const binary = path.join(scratch, 'gdal-segment-adapter');
const source = fs.readFileSync(d3File, 'utf8');
const start = source.indexOf('    function stitch(line) {');
const end = source.indexOf('\n  }\n\n  function index', start);
assert(start > 0 && end > start);
// Unchanged upstream stitch body. Exact coordinate key replaces the native
// half-grid integer index, as in pipeline/run.mjs; x=y=0 avoids translation.
const factory = new Function('index', `var fragmentByStart=[],fragmentByEnd=[],x=0,y=0;
 const rings=[];const callback=ring=>rings.push(ring);${source.slice(start, end)}
 return {add:stitch,rings};`);
const xy = p => [p.lon, p.lat];
const ek = (a, b) => JSON.stringify([JSON.stringify(a), JSON.stringify(b)].sort());
const sk = s => ek(xy(s.p1), xy(s.p2));
const edgesOf = lines => lines.flatMap(r => r.slice(1).map((p, i) => ek(r[i], p)));
const multiset = lines => Object.entries(edgesOf(lines).reduce((m, k) => (m[k] = (m[k] || 0) + 1, m), {})).sort();
const signature = rings => rings.map(r => JSON.stringify(edgesOf([r]).sort())).sort();
const e = (id, a, b, aboveLeft = true) => ({ id, level: 10, p1: { lon: a[0], lat: a[1] }, p2: { lon: b[0], lat: b[1] }, aboveLeft });
const ring = (id, p) => p.slice(1).map((b, i) => e(`${id}-${i}`, p[i], b));
const A = [[0, 0], [4, 0], [1, 3], [0, 0]];
const B = [[0, 0], [-2, 2], [-5, -1], [0, 0]];
const C = [[0, 0], [0, -4], [3, -2], [0, 0]];
const square = [[0, 0], [4, 0], [3, 3], [0, 2], [0, 0]];
const paths = [-3, -1, 1, 3].flatMap((y, i) => [e(`${i}a`, [0, 0], [3, y], i % 2 === 0), e(`${i}b`, [3, y], [6, 0], i % 2 === 0)]);
const lenses = [[ [0, 0], [3, -3], [6, 0], [3, -1], [0, 0] ], [[0, 0], [3, 1], [6, 0], [3, 3], [0, 0]]];
const sketch = [e('t1', [-3, -1], [-1, -1]), e('t2', [-1, -1], [0, 0]),
  e('r1', [0, 0], [3, 0]), e('r2', [3, 0], [1, 2]), e('r3', [1, 2], [0, 0]),
  e('l1', [0, 0], [-3, 2]), e('l2', [-3, 2], [-3, -1])];
const cases = [
  { id: 'ordinary', edges: ring('a', A), expected: [A], basis: 'single simple degree-two cycle' },
  { id: 'disjoint', edges: [...ring('a', A), ...ring('b', B.map(([x,y]) => [x-10,y]))], expected: [A, B.map(([x,y]) => [x-10,y])], basis: 'two disjoint degree-two cycles' },
  { id: 'asymmetric-touching', edges: [...ring('a', A), ...ring('b', B)], expected: [A, B], basis: 'two elementary simple cycles meeting only at O' },
  { id: 'degree-six-touching', edges: [...ring('a', A), ...ring('b', B), ...ring('c', C)], expected: [A, B, C], basis: 'three nonoverlapping elementary cycles at O' },
  { id: 'loop-with-tail', edges: [...ring('a', A), e('tail', [-2,-3], [0,0])], expected: [A], basis: 'tail edge lies on no cycle' },
  { id: 'late-second-loop', edges: sketch, expected: [[[0,0],[3,0],[1,2],[0,0]], [[-3,-1],[-1,-1],[0,0],[-3,2],[-3,-1]]], basis: 'two simple cycles; shared vertex, no shared edge' },
  { id: 'degree-three-theta', edges: [-2,0,2].flatMap((y,i) => [e(`${i}a`, [0,0], [3,y]), e(`${i}b`, [3,y], [6,0])]), basis: 'three valid competing cycles sharing paths; no unique edge-disjoint all-edge ring partition' },
  { id: 'shared-edge-conflict', edges: [...ring('s', square), e('chord', [4,0], [0,2])], basis: 'three competing valid cycles; no decomposition selected as truth' },
  { id: 'late-branch-withdrawal', edges: ring('s', square), branch: e('chord', [4,0], [0,2]), expected: [square], basis: 'final state withdraws late chord; native competitors require adapter rebuild' },
  { id: 'four-path-no-selection', edges: paths, basis: 'six valid cycles, topology alone does not identify an intended partition' },
  { id: 'four-path-sector-evidence', edges: paths, scalarSelection: true, expected: lenses, basis: 'alternating supplied above/below sectors bound exactly two above lenses; synthetic evidence contract, not physical truth' },
  { id: 'four-path-bounded-side', edges: paths, scalarSelection: 'bounded-side', basis: 'high and low bounded-side alternatives still share edges; no unique partition' },
  { id: 'unknown-side', edges: paths.map(s => ({ ...s, aboveLeft: null })), scalarSelection: true, basis: 'direction for d3 cannot be inferred; adapter skips unorientable edges, explicitly unsupported' },
  { id: 'contradictory-duplicate', edges: [...paths, { ...paths[0], id: 'contradiction', aboveLeft: !paths[0].aboveLeft }], scalarSelection: true, basis: 'duplicate side disagreement destroys reliable evidence; geometry is deduplicated, not duplicated' },
  { id: 'near-not-equal', edges: ring('a', A).map((s,i) => i===2 ? {...s,p2:{lon:0,lat:1e-12}} : s), expected: [], basis: 'open exact graph; no snapping or added closure allowed' },
  { id: 'bowtie', edges: ring('x', [[0,0],[3,2],[0,2],[3,0],[0,0]]), expected: [], basis: 'closed graph walk self-intersects geometrically, not a simple valid ring' },
  { id: 'unnoded-crossing-rings', edges: [...ring('a', [[0,0],[4,0],[2,4],[0,0]]), ...ring('b', [[0,3],[4,3],[2,-1],[0,3]])], basis: 'two individually valid cycles cross away from graph nodes; joint validity is not guaranteed' },
  { id: 'budget-one', edges: ring('a', A), maxStates: 1, expected: [A], basis: 'ordinary cycle remains intended geometry, but engine search is capped; preserve failure to resolve' },
];
const splitterInputs = {
  'asymmetric-figure-eight': [...A, ...B.slice(1)],
  'loop-plus-loop': [...A, ...A.slice(1)],
  backtrack: [[0,0],[2,0],[0,0]],
  'backtrack-with-loop': [[0,0],[2,0],[0,0], ...B.slice(1)],
  ordinary: A,
  'zero-length-edge': [[0,0],[0,0]],
};
const splitterTests = Object.entries(splitterInputs).map(([name, input]) => {
  const output = splitClosedWalk(input);
  assert.deepEqual(multiset(output), multiset([input]), name);
  assert.equal(output.length, ['asymmetric-figure-eight', 'loop-plus-loop', 'backtrack-with-loop'].includes(name) ? 2 : 1, name);
  assert(output.every(r => JSON.stringify(r[0]) === JSON.stringify(r.at(-1))));
  return { name, input, output, exactUndirectedMultisetConserved: true };
});
assert.throws(() => splitClosedWalk([[0,0],[1,1]]));
function audit(rings, input, expected) {
  const supported = new Set(input.map(sk)), used = edgesOf(rings), usedSet = new Set(used);
  const checks = rings.map(coordinates => {
    try {
      const g = reader.read({ type:'Polygon', coordinates:[coordinates] });
      return { valid: new jsts.operation.valid.IsValidOp(g).isValid(), area:g.getArea() };
    } catch (error) { return { valid:false, error:error.message }; }
  });
  let jointValid;
  try { jointValid = new jsts.operation.valid.IsValidOp(reader.read({type:'MultiPolygon',coordinates:rings.map(r=>[r])})).isValid(); }
  catch (_) { jointValid = false; }
  return { rings:rings.length, checks, individualInvalid:checks.filter(c=>!c.valid).length, jointMultiPolygonValid:jointValid,
    validOnlyPostFilterRingCount:checks.filter(c=>c.valid).length,
    validOnlyPostFilterExpectedMatch:expected ? JSON.stringify(signature(rings.filter((r,i)=>checks[i].valid)))===JSON.stringify(signature(expected)) : null,
    inventedEdges:[...usedSet].filter(k=>!supported.has(k)), sourceEdgesAbsentFromClosedOutput:[...supported].filter(k=>!usedSet.has(k)),
    repeatedOutputEdgeOccurrences:used.length-usedSet.size,
    expectedDecompositionMatch:expected ? JSON.stringify(signature(rings))===JSON.stringify(signature(expected)) : null };
}
function orderEdges(edges, order) {
  if(order==='reversed') return edges.slice().reverse().map(s=>({...s,p1:s.p2,p2:s.p1,aboveLeft:typeof s.aboveLeft==='boolean' ? !s.aboveLeft : null}));
  if(order==='shuffled') {
    const a=edges.slice(); let seed=20261117;
    for(let i=a.length-1;i>0;i--) {seed=(Math.imul(seed,1664525)+1013904223)>>>0; const j=seed%(i+1); [a[i],a[j]]=[a[j],a[i]];}
    return a;
  }
  return edges.slice();
}
const runs=[];
for(const c of cases) for(const order of ['original','reversed','shuffled']) {
  const ordered=orderEdges(c.edges,order), updates=ordered.map((s,i)=>({action:'insert',source:`edge-${i}`,segments:[s]}));
  if(c.branch) updates.push({action:'late-branch',source:'branch',segments:[c.branch]}, {action:'withdraw',source:'branch',segments:[]});
  const engine=new Engine({maxStates:c.maxStates||20000}), ledger=new Map(), steps=[];
  let d3=factory(JSON.stringify), previous=new Map(), protocol='';
  for(const [i,u] of updates.entries()) {
    ledger.set(u.source,u.segments); engine.replaceSource(u.source,u.segments);
    const input=[...storeSegments(new Map(),[...ledger.values()].flat()).values()];
    const next=new Map(input.map(s=>[sk(s),JSON.stringify([xy(s.p1),s.aboveLeft])]));
    const rebuild=[...previous].some(([k,v])=>!next.has(k)||next.get(k)!==v);
    const feed=rebuild ? input : input.filter(s=>!previous.has(sk(s)));
    if(rebuild) d3=factory(JSON.stringify);
    for(const s of feed) if(typeof s.aboveLeft==='boolean') d3.add(s.aboveLeft ? [xy(s.p1),xy(s.p2)] : [xy(s.p2),xy(s.p1)]);
    protocol+=(i===0||rebuild ? 'NEW 10\n':'')+`STEP ${i} ${feed.length}\n`+feed.map(s=>[...xy(s.p1),...xy(s.p2)].join(' ')).join('\n')+'\n';
    const raw=engine.snapshot({contextComplete:i===updates.length-1,scalarSelection:c.scalarSelection||false});
    const nativeRings=raw.rings.map(r=>r.points.map(xy));
    const d3Rings=JSON.parse(JSON.stringify(d3.rings));
    const split=d3Rings.flatMap(splitClosedWalk);
    assert.deepEqual(multiset(split),multiset(d3Rings));
    steps.push({update:u,input:input.map(s=>({...s,sourceIds:[...s.sourceIds]})),
      looplook:{raw, audit:audit(nativeRings,input,i===updates.length-1 ? c.expected:undefined)},
      d3:{rawRings:d3Rings,splitRings:split,audit:audit(d3Rings,input,i===updates.length-1?c.expected:undefined),splitAudit:audit(split,input,i===updates.length-1?c.expected:undefined),
        updateMode:rebuild?'adapter-full-rebuild':'native-retained-insertion',unorientableEdges:input.filter(s=>typeof s.aboveLeft!=='boolean').length},
      gdalUpdateMode:rebuild?'adapter-full-rebuild':'native-retained-insertion'});
    previous=next;
  }
  const child=spawnSync(binary,[],{input:protocol+'END\n',encoding:'utf8',maxBuffer:64*1024*1024});
  assert.equal(child.status,0,child.stderr);
  // Existing bridge emits elapsed time internally; discard it without analysis.
  const responses=child.stdout.trim().split('\n').map(s=>JSON.parse(s));
  const final=responses.pop(); assert.equal(responses.length,steps.length);
  for(const [i,r] of responses.entries()) {
    assert.equal(r.step,i); const split=r.rings.flatMap(splitClosedWalk);
    assert.deepEqual(multiset(split),multiset(r.rings));
    steps[i].gdal={rawRings:r.rings,splitRings:split,audit:audit(r.rings,steps[i].input,i===steps.length-1?c.expected:undefined),
      splitAudit:audit(split,steps[i].input,i===steps.length-1?c.expected:undefined)};
  }
  runs.push({case:c.id,order,steps,gdalProtocol:protocol+'END\n',gdalFinalOpenFragments:final.finalOpenFragments,gdalStderr:child.stderr});
}
const hashes=Object.fromEntries([...new Set([__filename,path.join(__dirname,'split_walk.cjs'),d3File,binary,
  path.join(ROOT,'vendor/gdal-3.8.4/segment_merger.h'),
  ...Object.keys(require.cache).filter(f=>f.includes('/src/core/')||f.includes('/jsts/'))])]
  .map(f=>[path.relative(ROOT,f),crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]));
const results={command:'node algorithm_improvement_notes/competitor_evaluation_20261116/broader/graph_cases.js',
  noPerformanceAnalysis:true,hashes,d3Version:JSON.parse(fs.readFileSync(path.join(path.dirname(d3File),'../package.json'))).version,
  gdalVersion:'3.8.4 pinned header compiled by ../build_gdal_adapter.sh',contrek:{status:'NOT APPLICABLE',reason:'native API consumes binary raster masks, not arbitrary segment graphs'},
  contracts:{deduplication:'common exact undirected source ledger as pipeline/run.mjs; duplicate side contradictions become unknown',
    d3:'upstream stitch body with exact coordinate index adapter, supplied side orientation, no public arbitrary-graph API',
    gdal:'actual compiled SegmentMerger polygon mode; closed callbacks retained; no scanline release; native unfinished coordinates not exposed',
    residuals:'LoopLook native; competitor sourceEdgesAbsentFromClosedOutput is audit ledger, NOT native fragment preservation',
    splitting:'exact repeated-vertex edge-multiset partition only; no validity filtering or evidence selection',
    joint:'JSTS MultiPolygon of all rings as independent exteriors; no containment/hole assignment implied'},
  splitterTests,cases,runs};
fs.writeFileSync(path.join(__dirname,'graph_results.json'),JSON.stringify(results,null,2)+'\n');
for(const c of cases) {
  const rows=runs.filter(r=>r.case===c.id).map(r=>{
    const s=r.steps.at(-1);return {order:r.order,looplook:s.looplook.audit.rings,limited:s.looplook.raw.exploration.resourceLimited,
      d3:s.d3.audit.rings,d3Invalid:s.d3.audit.individualInvalid,d3Split:s.d3.splitAudit.rings,d3SplitInvalid:s.d3.splitAudit.individualInvalid,
      gdal:s.gdal.audit.rings,gdalInvalid:s.gdal.audit.individualInvalid,gdalSplit:s.gdal.splitAudit.rings,gdalSplitInvalid:s.gdal.splitAudit.individualInvalid};
  });
  console.log(c.id,JSON.stringify(rows));
}

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
