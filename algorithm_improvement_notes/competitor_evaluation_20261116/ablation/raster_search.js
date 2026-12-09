'use strict';
// No assembly engines or competitor modules are imported by this experiment.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '../../..');
const Conrec = require(path.join(ROOT, 'src/core/conrec'));
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const pointKey = p => JSON.stringify([p.lon, p.lat]);
const edgeKey = (a, b) => JSON.stringify([a, b].sort());

function graph(segments) {
  const points = new Map(), edges = new Map(), adjacency = new Map();
  for (const s of segments) {
    const a = pointKey(s.p1), b = pointKey(s.p2);
    points.set(a, [s.p1.lon, s.p1.lat]); points.set(b, [s.p2.lon, s.p2.lat]);
    if (a !== b) edges.set(edgeKey(a, b), [a, b]);
  }
  for (const [a, b] of edges.values()) {
    if (!adjacency.has(a)) adjacency.set(a, new Set());
    if (!adjacency.has(b)) adjacency.set(b, new Set());
    adjacency.get(a).add(b); adjacency.get(b).add(a);
  }
  const vertices = [...adjacency.keys()].sort();
  // Exhaustive vertex-simple cycles, canonicalized by their exact edge sets.
  // At most 16 source triangle segments in this 3x3 search.
  const cycles = new Map();
  for (const start of vertices) {
    function visit(current, walk, visited) {
      for (const next of adjacency.get(current)) {
        if (next === start && walk.length >= 3) {
          const closed = [...walk, start];
          const keys = closed.slice(1).map((v, i) => edgeKey(closed[i], v)).sort();
          cycles.set(JSON.stringify(keys), { vertices: closed, edgeKeys: keys });
        } else if (next > start && !visited.has(next)) {
          visit(next, [...walk, next], new Set([...visited, next]));
        }
      }
    }
    visit(start, [start], new Set([start]));
  }
  const allCycles = [...cycles.values()].sort((a, b) => JSON.stringify(a.edgeKeys).localeCompare(JSON.stringify(b.edgeKeys)));
  const membership = new Map([...edges.keys()].map(k => [k, 0]));
  for (const c of allCycles) for (const e of c.edgeKeys) membership.set(e, membership.get(e) + 1);
  const bridges = [...membership].filter(([, n]) => n === 0).map(([k]) => k).sort();
  let components = 0;
  const seen = new Set();
  for (const v of vertices) if (!seen.has(v)) {
    components++;
    const todo = [v]; seen.add(v);
    while (todo.length) for (const n of adjacency.get(todo.pop())) if (!seen.has(n)) { seen.add(n); todo.push(n); }
  }
  const cycleVertices = new Set(allCycles.flatMap(c => c.vertices));
  const cycleWithTail = bridges.some(e => edges.get(e).some(v => cycleVertices.has(v)));
  const degreeHistogram = {};
  for (const ns of adjacency.values()) degreeHistogram[ns.size] = (degreeHistogram[ns.size] || 0) + 1;
  const maxDegree = Math.max(0, ...[...adjacency.values()].map(ns => ns.size));
  const sharedEdgeAlternatives = [...membership.values()].some(n => n > 1);
  const summary = { vertices: vertices.length, uniqueEdges: edges.size, components, degreeHistogram, maxDegree,
    cycleRank: edges.size - vertices.length + components, elementarySimpleCycles: allCycles.length,
    bridges: bridges.length, cycleWithTail, sharedEdgeAlternatives };
  // Different signatures imply nonisomorphic graphs; identical signatures are
  // deliberately collapsed even when they might not actually be isomorphic.
  const signature = JSON.stringify({ ...summary, cycleLengths: allCycles.map(c => c.edgeKeys.length).sort((a,b) => a-b),
    cycleEdgeMembership: [...membership.values()].sort((a,b) => a-b) });
  return { summary, signature, points, edges, adjacency, cycles: allCycles, bridges };
}

// Independent exact-rational centre-triangle intersection. This is not a call
// to Conrec.processTriangle or its classification table.
function gcd(a, b) { return b ? gcd(b, a % b) : Math.abs(a); }
function f(n, d = 1) { if (d < 0) { n = -n; d = -d; } const g = gcd(n, d); return [n/g, d/g]; }
const add = (a,b) => f(a[0]*b[1]+b[0]*a[1], a[1]*b[1]);
const sub = (a,b) => f(a[0]*b[1]-b[0]*a[1], a[1]*b[1]);
const mul = (a,b) => f(a[0]*b[0], a[1]*b[1]);
const div = (a,b) => f(a[0]*b[1], a[1]*b[0]);
const rationalPointKey = p => JSON.stringify(p);
function independentSegments(grid, level) {
  const out = new Map(); let allOnTriangles = 0, pointOnlyTriangles = 0;
  for (let y=0; y<grid.length-1; y++) for (let x=0; x<grid[0].length-1; x++) {
    const corners = [[x,y],[x+1,y],[x+1,y+1],[x,y+1]].map(p => p.map(v => f(v)));
    const z = [grid[y][x],grid[y][x+1],grid[y+1][x+1],grid[y+1][x]].map(v => f(v-level));
    const center = [f(2*x+1,2), f(2*y+1,2)], cz = div(z.reduce(add, f(0)), f(4));
    for (let i=0; i<4; i++) {
      const ps = [corners[i],corners[(i+1)%4],center], zs = [z[i],z[(i+1)%4],cz];
      if (zs.every(v => v[0] === 0)) { allOnTriangles++; continue; }
      const hits = new Map();
      for (let j=0; j<3; j++) {
        const k=(j+1)%3;
        if (zs[j][0] === 0) hits.set(rationalPointKey(ps[j]),ps[j]);
        if (zs[j][0]*zs[k][0] < 0) {
          const t=div(f(-zs[j][0],zs[j][1]),sub(zs[k],zs[j]));
          const p=ps[j].map((v,a) => add(v,mul(t,sub(ps[k][a],v))));
          hits.set(rationalPointKey(p),p);
        }
      }
      if (hits.size === 1) pointOnlyTriangles++;
      assert(hits.size <= 2);
      if (hits.size === 2) { const p=[...hits.values()]; out.set(edgeKey(rationalPointKey(p[0]),rationalPointKey(p[1])),p); }
    }
  }
  return { edges:out, allOnTriangles, pointOnlyTriangles };
}
// For ternary 3x3 grids all rational coordinates have denominator <= 14.
// This conversion is ONLY an extraction-support check; graph classification
// above ALWAYS uses exact IEEE coordinate keys, without rounding or snapping.
function rationalize(v) {
  for (let d=1; d<=64; d++) if (Math.abs(v*d-Math.round(v*d)) < 1e-12) return f(Math.round(v*d),d);
  throw new Error(`Unexpected coordinate ${v}`);
}
function supportAudit(g, independent) {
  const mapped = new Set([...g.edges.values()].map(([a,b]) => edgeKey(
    rationalPointKey(g.points.get(a).map(rationalize)), rationalPointKey(g.points.get(b).map(rationalize)))));
  assert.deepEqual([...mapped].sort(), [...independent.edges.keys()].sort());
  const rationalVertices = new Set([...g.points.values()].map(p => rationalPointKey(p.map(rationalize))));
  return { independentSupportMatch:true, exactIEEEVertices:g.points.size, rationalVertices:rationalVertices.size,
    ieeeVertexFragmentation:g.points.size-rationalVertices.size, ieeeEdgeFragmentation:g.edges.size-mapped.size,
    allOnTrianglesOmitted:independent.allOnTriangles, pointOnlyTrianglesOmitted:independent.pointOnlyTriangles };
}

function build() {
  const extractor = new Conrec({normalizePoles:false, normalizeAntimeridian:false});
  const categories = ['shared-edge-alternatives','cycle-with-tail','other-cyclic-branch','acyclic-branch'];
  const buckets = Object.fromEntries(categories.map(c => [c,[]]));
  const distinct = new Set(), counts = { searched:0, branchCases:0, degreeThree:0, degreeFourOrHigher:0,
    cycleWithTail:0, sharedEdgeAlternatives:0, supportChecked:0, ieeeFragmentationCases:0 };
  for (let code=0; code<3**9; code++) {
    let n=code; const grid=Array.from({length:3}, () => Array.from({length:3}, () => { const v=n%3-1; n=Math.floor(n/3); return v; }));
    const segments=extractor.computeSegments(grid,[0]), g=graph(segments);
    const independent=independentSegments(grid,0), audit=supportAudit(g,independent);
    counts.searched++; counts.supportChecked++;
    if (audit.ieeeVertexFragmentation || audit.ieeeEdgeFragmentation) counts.ieeeFragmentationCases++;
    if (g.summary.maxDegree < 3) continue;
    counts.branchCases++;
    if (g.summary.degreeHistogram[3]) counts.degreeThree++;
    if (g.summary.maxDegree >= 4) counts.degreeFourOrHigher++;
    if (g.summary.cycleWithTail) counts.cycleWithTail++;
    if (g.summary.sharedEdgeAlternatives) counts.sharedEdgeAlternatives++;
    const category=g.summary.sharedEdgeAlternatives ? categories[0] : g.summary.cycleWithTail ? categories[1]
      : g.summary.elementarySimpleCycles ? categories[2] : categories[3];
    if (distinct.has(g.signature)) continue;
    distinct.add(g.signature);
    if (buckets[category].length < 6) buckets[category].push({code,grid,category});
  }
  const selected=categories.flatMap(c => buckets[c]);
  const cases=selected.map(({code,grid,category}) => ({ id:`raster-ternary-${String(code).padStart(5,'0')}`,
    grid, level:0, tileSize:1, kind:'analytic-control', family:`raster-search-${category}` }));
  cases.push(
    {id:'raster-control-ordinary-cycle',grid:[[-1,-1,-1],[-1,1,-1],[-1,-1,-1]],level:0,tileSize:1,kind:'analytic-control',family:'raster-search-control',expected:{rings:1,reason:'Single degree-two closed level curve in the centre-triangle field.'}},
    {id:'raster-control-domain-open',grid:[[-1,0,1],[-1,0,1],[-1,0,1]],level:0,tileSize:1,kind:'analytic-control',family:'raster-search-control',expected:{rings:0,reason:'Vertical zero set joins opposite domain edges; no bounded cycle.'}},
    {id:'raster-control-empty',grid:[[-1,-1,-1],[-1,-1,-1],[-1,-1,-1]],level:0,tileSize:1,kind:'analytic-control',family:'raster-search-control',expected:{rings:0,reason:'Strictly below level everywhere.'}}
  );
  const provenance={ search:'All 19683 row-major 3x3 ternary grids at level 0; first sample is least significant base-3 digit; digits 0,1,2 map to -1,0,1.',
    selection:'Before any assembly outcomes: first six distinct structural signatures per exclusive category in order shared-edge alternatives, cycle-with-tail, other cyclic branch, acyclic branch. No backfilling. Up to 24 branches plus three controls.',
    signature:'Exact IEEE undirected simple graph: summary, sorted elementary-cycle lengths and sorted edge cycle-membership counts. A coarse invariant, not complete graph isomorphism.',
    normalization:{normalizePoles:false,normalizeAntimeridian:false}, noPerformanceAnalysis:true, counts,
    distinctBranchSignatures:distinct.size, selectedByCategory:Object.fromEntries(categories.map(c => [c,buckets[c].length])),
    sourceHashes:Object.fromEntries(['src/core/conrec.js',path.relative(ROOT,__filename),
      'algorithm_improvement_notes/competitor_evaluation_20261116/broader/prepare_cases.js',
      'algorithm_improvement_notes/competitor_evaluation_20261116/broader/graph_cases.js'].map(p => [p,hash(fs.readFileSync(path.join(ROOT,p)))])) };
  const manifest={purpose:'Frozen scalar-raster correctness corpus; no competitor or LoopLook outcomes used.', provenance, seed:20261117,
    orders:['row-major','reverse','shuffle'],repetitions:1,warmups:0,cases};
  const manifestBytes=JSON.stringify(manifest,null,2)+'\n';
  const oracles=cases.map(c => {
    const raw=extractor.computeSegments(c.grid,[c.level]), g=graph(raw), independent=independentSegments(c.grid,c.level);
    const support=supportAudit(g,independent);
    const expectedPartition=!g.summary.sharedEdgeAlternatives && !support.ieeeVertexFragmentation && !support.ieeeEdgeFragmentation;
    return {id:c.id,graph:g.summary,structuralSignature:g.signature,rawSegmentOccurrences:raw.length,
      coincidentDuplicateOccurrences:raw.length-g.edges.size,extraction:support,
      exactSourceEdges:[...g.edges.values()].map(([a,b]) => [g.points.get(a),g.points.get(b)]),
      independentRationalEdges:[...independent.edges.values()],
      elementarySimpleCycles:g.cycles.map(cycle => ({points:cycle.vertices.map(v => g.points.get(v)),edgeKeys:cycle.edgeKeys})),
      bridges:g.bridges.map(e => g.edges.get(e).map(v => g.points.get(v))),
      expectedEdgeDisjointCyclePartition:expectedPartition ? g.cycles.map(cycle => cycle.vertices.map(v => g.points.get(v))) : null,
      rationale:expectedPartition ? 'All vertex-simple cycles have disjoint edge support; noncycle edges are bridges. Unique all-cycle graph partition, not an inferred high/low polygon convention.'
        : 'Competing cycles share exact source edges (or IEEE fragmentation); enumerate alternatives only. No physically intended partition asserted.',
      scalarConvention:'Piecewise affine on four triangles per cell with arithmetic-mean centre. All-on triangles and point-only intersections omitted; on-level edges retained then deduplicated. No choice of high versus low regions.'};
  });
  return {manifest,manifestBytes,oracles};
}

if (require.main === module) {
  const result=build(), sha=hash(result.manifestBytes);
  const oracleBytes=JSON.stringify({manifestSHA256:sha,noAlgorithmComparisonPerformed:true,cases:result.oracles},null,2)+'\n';
  const report=`# Bounded scalar-raster branch search\n\nFrozen corpus SHA-256 (exact raster_cases.json bytes): \`${sha}\`.\n\nRun: \`node algorithm_improvement_notes/competitor_evaluation_20261116/ablation/raster_search.js\`; verify without writes with \`--verify\`. No assembly engine, competitor, timing, or production edits are involved.\n\n## Exhaustive results\n\n\`\`\`json\n${JSON.stringify(result.manifest.provenance,null,2)}\n\`\`\`\n\n## Selection and exact inputs\n\nThe manifest contains ${result.manifest.cases.length} cases. Its provenance specifies the fixed six-per-category quota; selection uses source graphs only. JSON records all exact grids, level 0 and tileSize 1 (cell stride). Structural signatures are coarse graph invariants: retained signatures are necessarily nonisomorphic, but some nonisomorphic graphs are intentionally collapsed. Counts of branch classes overlap; selection categories are exclusive. Cycle-with-tail means a bridge incident to a cycle vertex, including branches reaching the domain. Degree counts and cycles are computed after exact undirected IEEE segment deduplication, never from duplicate occurrences.\n\n## Independent oracles\n\nindependent_oracles.json supplies every exact source edge, rational triangle-intersection support, all vertex-simple cycles and all bridges for each selected case. The separate extractor intersects triangle edges with the level plane using integer rational arithmetic, not CONREC's triangle classifier. It independently checks support for **every searched grid**, not merely selected examples. The rational comparison only tests extraction support; it does not snap vertices in source graph classification. IEEE fragmentation is explicitly counted and per-case recorded. Cycles are obtained by exhaustive simple-path enumeration, independent of LoopLook. Edges appearing in no cycle are bridges. If cycles share edges, the oracle lists competing alternatives and leaves expected partition null; there is no invented physical partition. For edge-disjoint cycles, it supplies the unique graph-cycle partition, not high/low polygon semantics.\n\n## Limitations\n\nThis is a tiny, deliberately critical-level synthetic corpus, not representative real-data frequency evidence. Exhaustion is only over the declared 3x3 ternary domain. No general absence claim beyond that domain is justified. Centre-triangle support matches the declared CONREC convention, including omission of all-on triangles and isolated points; it is not independent evidence that this convention is physically mandatory. Plateau level sets can be two-dimensional. Graph cycles do not select region polarity, holes or jointly valid MultiPolygons. No missing data, geographic normalization, performance or competitor conclusions are tested. Source hashes bind the current working-tree extractor, not a claim of a clean checkout.\n`;
  const outputs={'raster_cases.json':result.manifestBytes,'independent_oracles.json':oracleBytes,'RASTER_SEARCH.md':report};
  for (const [file,bytes] of Object.entries(outputs)) {
    const dest=path.join(__dirname,file);
    if (process.argv.includes('--verify')) assert.equal(fs.readFileSync(dest,'utf8'),bytes,`Frozen artifact mismatch: ${file}`);
    else fs.writeFileSync(dest,bytes,{flag:'wx'});
  }
  console.log(JSON.stringify({sha256:sha,cases:result.manifest.cases.length,...result.manifest.provenance.counts,
    selectedByCategory:result.manifest.provenance.selectedByCategory,verified:process.argv.includes('--verify')},null,2));
}
module.exports={build,graph,independentSegments};

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
