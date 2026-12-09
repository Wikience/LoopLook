#!/usr/bin/env node
'use strict';
// Evaluation-only replay ablations for LOOPLOOK_PLAN section 26.4. No persistent
// engine, geometry repair, future context, or scientific ground-truth oracle.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Replay = require('../../../src/core/loopLook');
const Conrec = require('../../../src/core/conrec');
const filename = require.resolve('../../../src/core/loopLook');
const source = fs.readFileSync(filename, 'utf8');
const variants = Object.freeze(['full', 'no-branch', 'start-only', 'geometry-only', 'above-sector']);

function replaceOnce(text, before, after) {
  if (text.split(before).length !== 2) throw new Error('LoopLook source drift: expected exactly one transformation anchor');
  return text.replace(before, after);
}

function compile(text) {
  // Use the real source filename and module search paths so all dependencies
  // (including the bundled JSTS resolution) remain precisely the replay ones.
  // Do not register this evaluation module in require.cache under that filename.
  const evaluated = new Module(filename, module);
  evaluated.filename = filename;
  evaluated.paths = Module._nodeModulePaths(path.dirname(filename));
  evaluated._compile(text, filename);
  return evaluated.exports;
}

const StartOnly = compile(replaceOnce(source,
  'const repeated = ends.slice(0, -1).indexOf(end);',
  'const repeated = end === first ? 0 : -1;'));
const NoBranch = compile(replaceOnce(source,
  '          for (const choice of choices) {',
  `          if (choices.length > 1) {
            // Farthest-opposite-endpoint rule: measure from the immediately
            // preceding SOURCE vertex, not the junction or a compressed end.
            const incoming = version.chain.vertices;
            const previous = nodes.get(version.reversed ? incoming[1] : incoming.at(-2)).point;
            const rank = choice => {
              // The adjacent SOURCE vertex, never the remote compressed end.
              const vertices = choice.chain.vertices;
              const adjacent = nodes.get(choice.reversed ? vertices.at(-2) : vertices[1]).point;
              return { distance: Math.hypot(adjacent.lon - previous.lon, adjacent.lat - previous.lat),
                id: choice.reversed ? choice.chain.edgeIds.at(-1) : choice.chain.edgeIds[0] };
            };
            choices.sort((a, b) => {
              const x = rank(a), y = rank(b);
              return y.distance - x.distance || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
            });
            // Evaluation telemetry: retain all fork proposals, record the one
            // extension actually retained. Ties use canonical source-edge IDs.
            forks.at(-1).selectedSegmentId = rank(choices[0]).id;
            choices.splice(1);
          }
          for (const choice of choices) {`));

/** Return the unmodified replay snapshot schema (plus selectedSegmentId on
 * no-branch forks). options.maxStates is a constructor option; all other options
 * go to snapshot. Omitted options/variant reproduce native Replay exactly.
 * For matched bounded-side ablations pass scalarSelection: 'bounded-side':
 * no-branch/start-only preserve it; geometry-only forces false; above-sector
 * forces true. Nothing here retains state between calls or modifies inputs.
 */
function snapshot(segments, options = {}, variant = 'full') {
  if (!variants.includes(variant)) throw new Error(`Unknown replay variant: ${variant}`);
  const { maxStates, ...settings } = options;
  if (variant === 'geometry-only') settings.scalarSelection = false;
  if (variant === 'above-sector') settings.scalarSelection = true;
  const Engine = variant === 'no-branch' ? NoBranch : variant === 'start-only' ? StartOnly : Replay;
  return new Engine({ maxStates }).addSegments(segments).snapshot(settings);
}

const xy = p => [p.lon, p.lat];
const edgeKey = (level, a, b) => JSON.stringify([level, ...[JSON.stringify(a), JSON.stringify(b)].sort()]);
const boundary = (vertices, level = 10) => vertices.slice(1).map((p, i) => edgeKey(level, vertices[i], p)).sort();
const ringBoundary = ring => boundary(ring.points.map(xy), ring.level);
const boundarySets = rings => rings.map(r => JSON.stringify(ringBoundary(r))).sort();
const edge = (id, a, b, level = 10) => ({ id, level,
  p1: { lon: a[0], lat: a[1] }, p2: { lon: b[0], lat: b[1] } });
const line = (id, vertices) => vertices.slice(1).map((p, i) => edge(`${id}-${i}`, vertices[i], p));
const reverse = edges => edges.slice().reverse().map(s => ({ ...s, p1: s.p2, p2: s.p1,
  aboveLeft: typeof s.aboveLeft === 'boolean' ? !s.aboveLeft : s.aboveLeft }));
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function audit(result, edges, permissible) {
  // Independent coordinate accounting, not merely replay's missingEdges counter.
  const expected = [...new Set(edges.map(s => edgeKey(s.level, xy(s.p1), xy(s.p2))))].sort();
  const actual = new Set(result.residualSegments.map(s => edgeKey(s.level, xy(s.p1), xy(s.p2))));
  for (const ring of result.rings) for (const key of ringBoundary(ring)) actual.add(key);
  assert.deepEqual([...actual].sort(), expected, 'Source union lost or invented geometry');
  assert.equal(result.accounting.missingEdges, 0);
  assert.equal(result.accounting.sourceEdges, expected.length);
  const allowed = new Set(permissible.map(b => JSON.stringify(b)));
  for (const ring of result.candidates.filter(r => r.valid)) {
    assert(allowed.has(JSON.stringify(ringBoundary(ring))), 'Valid candidate outside enumerated permissible boundaries');
  }
  for (const ring of result.rings) assert(ring.valid && ring.status === 'accepted');
}

function runControls() {
  // Freeze expected geometry BEFORE running replay. These enumerate supplied
  // planar sketches, not a unique region interpretation of critical levels.
  // Sketch coordinates and analytic lobes reuse the existing supplied-segment
  // controls and loopLook.test.js constructions, not outputs as expectations.
  const tail = line('tail', [[-3, -1], [-1, -1], [0, 0]]);
  const right = line('right', [[0, 0], [3, 0], [1, 2], [0, 0]]);
  const left = line('left', [[0, 0], [-3, 2], [-3, -1]]);
  const rightBoundary = boundary([[0, 0], [3, 0], [1, 2], [0, 0]]);
  const leftBoundary = boundary([[-3, -1], [-1, -1], [0, 0], [-3, 2], [-3, -1]]);
  const square = [[0, 0], [3, 0], [2, 2], [0, 1], [0, 0]];
  const perimeter = line('perimeter', square), chord = edge('chord', square[0], square[2]);
  const alternatives = [boundary(square), boundary([square[0], square[1], square[2], square[0]]),
    boundary([square[0], square[2], square[3], square[0]])];
  const longVertices = Array.from({ length: 2000 }, (_, i) =>
    [3 * Math.cos(i * 2 * Math.PI / 2000), 2 * Math.sin(i * 2 * Math.PI / 2000)]);
  const longClosed = [...longVertices, longVertices[0]];
  const longEdges = line('long', longClosed), split = 817;
  const longAlternatives = [boundary(longClosed), boundary([...longVertices.slice(0, split + 1), longVertices[0]]),
    boundary([...longVertices.slice(split), longVertices[0], longVertices[split]])];
  const fixtures = [
    { name: 'delayed-shared-tail-initial/internal-loop', edges: [...tail, ...right, left[0]],
      permissible: [rightBoundary], accepted: [rightBoundary] },
    { name: 'delayed-shared-tail-complete', edges: [...tail, ...right, ...left],
      permissible: [rightBoundary, leftBoundary], accepted: [rightBoundary, leftBoundary], complete: true },
    { name: 'late-branch-before', edges: perimeter, permissible: [boundary(square)], accepted: [boundary(square)] },
    { name: 'late-branch-inserted', edges: [...perimeter, chord], permissible: alternatives, accepted: [] },
    { name: 'late-branch-withdrawn', edges: perimeter, permissible: [boundary(square)], accepted: [boundary(square)] },
    { name: 'missing-context', edges: right.slice(0, -1), permissible: [], accepted: [] },
    { name: 'true-domain-termination', edges: right.slice(0, -1), permissible: [], accepted: [], complete: true },
    { name: 'budget-ambiguous', edges: [...perimeter, chord], permissible: alternatives, accepted: [], maxStates: 1 },
    { name: 'long-open', edges: longEdges.slice(0, -1), permissible: [], accepted: [] },
    { name: 'long-closed', edges: longEdges, permissible: [boundary(longClosed)], accepted: [boundary(longClosed)] },
    { name: 'long-late-branch', edges: [...longEdges, edge('long-chord', longVertices[0], longVertices[split])],
      permissible: longAlternatives, accepted: [] },
    { name: 'long-budget', edges: longEdges, permissible: [boundary(longClosed)], accepted: [], maxStates: 1 },
  ];
  const lensPaths = [-3, -1, 1, 3].map((y, i) => line(`lens-${i}`, [[0, 0], [3, y], [6, 0]])
    .map(s => ({ ...s, aboveLeft: i % 2 === 0 })));
  const lensBoundaries = [];
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
    lensBoundaries.push(boundary([[0, 0], [3, [-3, -1, 1, 3][i]], [6, 0],
      [3, [-3, -1, 1, 3][j]], [0, 0]]));
  }
  fixtures.push({ name: 'shared-edge-sector-alternatives', edges: lensPaths.flat(),
    permissible: lensBoundaries, accepted: [], policy: 'bounded-side' });
  for (const sign of [1, -1]) {
    const grid = Array.from({ length: 9 }, (_, r) => Array.from({ length: 9 }, (_, c) =>
      sign * (3 - Math.min(Math.abs(r - 4) + Math.abs(c - 2), Math.abs(r - 4) + Math.abs(c - 6)))));
    // The analytic equation |x-centre| + |y-4| = 2 gives each boundary.
    // Half-grid subdivision follows the fixed CONREC centre-triangle model.
    const expected = [2, 6].map(centre => {
      const corners = [[centre, 2], [centre + 2, 4], [centre, 6], [centre - 2, 4], [centre, 2]];
      const points = corners.slice(1).flatMap((b, i) => Array.from({ length: 4 }, (_, j) =>
        [corners[i][0] + (b[0] - corners[i][0]) * j / 4, corners[i][1] + (b[1] - corners[i][1]) * j / 4]));
      return boundary([...points, points[0]], sign);
    });
    fixtures.push({ name: sign > 0 ? 'touching-hills' : 'touching-depressions',
      edges: new Conrec({ normalizePoles: false, normalizeAntimeridian: false }).computeSegments(grid, [sign]),
      permissible: expected, accepted: expected, policy: 'bounded-side', complete: true, sign });
  }
  // A fork with a very remote chain end but short first edge is a negative
  // control for accidentally ranking compressed endpoints. Two equally long
  // outgoing source edges also exercise stable canonical-ID tie-breaking.
  const ranking = [...line('incoming', [[-1, 0], [0, 0]]),
    ...line('remote', [[0, 0], [1, 0], [100, 0]]),
    ...line('up', [[0, 0], [0, 2], [0, 3]]),
    ...line('down', [[0, 0], [0, -2], [0, -4]])];
  fixtures.push({ name: 'first-outgoing-distance-and-tie', edges: ranking, permissible: [], accepted: [] });
  // Previous source vertex (-2,0) favours (1,0): distances 3 versus sqrt(2).
  // Measuring from O instead favours (-3,1); measuring from the incoming
  // compressed remote endpoint (100,100) also favours the wrong continuation.
  const asymmetric = [...line('asymmetric-incoming', [[100, 100], [-2, 0], [0, 0]]),
    ...line('asymmetric-forward', [[0, 0], [1, 0], [1000, 0]]),
    ...line('asymmetric-backward', [[0, 0], [-3, 1], [-3, 2]])];
  fixtures.push({ name: 'previous-source-vertex-not-outgoing-length', edges: asymmetric,
    permissible: [], accepted: [] });
  const expectations = fixtures.map(f => ({ name: f.name, source: f.edges,
    permissibleBoundaries: f.permissible, fullAcceptedBoundaries: f.accepted,
    options: { contextComplete: !!f.complete, scalarSelection: f.policy || false, maxStates: f.maxStates || 20000 } }));
  const frozenExpectations = JSON.stringify(expectations);
  const rows = [];
  let snapshotsChecked = 0;
  for (const f of fixtures) {
    const options = expectations.find(e => e.name === f.name).options;
    const baseline = new Replay({ maxStates: options.maxStates }).addSegments(f.edges).snapshot(options);
    assert.deepEqual(snapshot(f.edges, options), baseline, 'Full wrapper changed replay defaults/options');
    assert.deepEqual(boundarySets(baseline.rings), f.accepted.map(b => JSON.stringify(b)).sort(), f.name);
    if (!f.maxStates) assert.deepEqual(boundarySets(baseline.candidates.filter(r => r.valid)),
      f.permissible.map(b => JSON.stringify(b)).sort(), `${f.name}: full replay missed permissible boundaries`);
    if (f.name === 'delayed-shared-tail-initial/internal-loop') {
      assert(baseline.pruning.some(p => p.outsideSegmentIds.length === 2));
    }
    for (const variant of variants) {
      let original;
      for (const [order, edges] of [['original', f.edges], ['reverse-order', f.edges.slice().reverse()],
        ['reverse-directions', reverse(f.edges).reverse()], ['reverse-both', reverse(f.edges)]]) {
        const before = JSON.stringify(edges);
        const result = snapshot(edges, options, variant);
        snapshotsChecked++;
        assert.equal(JSON.stringify(edges), before, 'Evaluation mutated supplied source');
        audit(result, edges, f.permissible);
        assert.equal(result.exploration.resourceLimited, !!f.maxStates, `${f.name}/${variant} budget`);
        if (f.maxStates) {
          assert.equal(result.rings.length, 0);
          assert(result.exploration.createdStates <= f.maxStates);
          assert(result.exploration.exploredStates <= f.maxStates);
          assert(result.residualSegments.every(s => s.status === 'resource-limited'));
        }
        if (variant === 'start-only') assert.equal(result.pruning.length, 0, 'Start-only extracted an internal loop');
        if (variant === 'no-branch') assert(result.forks.every(fork =>
          fork.candidateSegmentIds.includes(fork.selectedSegmentId)), 'Missing deterministic fork decision');
        if (variant === 'geometry-only' || variant === 'above-sector') {
          const policy = variant === 'geometry-only' ? false : true;
          assert.deepEqual(result, new Replay({ maxStates: options.maxStates }).addSegments(edges)
            .snapshot({ ...options, scalarSelection: policy }));
          assert.deepEqual(boundarySets(result.candidates), boundarySets(baseline.candidates),
            'Selection-only variant changed discovery');
        }
        // Full/start-only may recover the same ring from independent seeds;
        // this is legitimate, not evidence the internal-loop switch failed.
        const signature = JSON.stringify({ candidates: result.candidates.map(r =>
          [JSON.stringify(ringBoundary(r)), r.status]).sort(), accepted: boundarySets(result.rings),
        residual: result.residualSegments.map(s => s.id).sort() });
        if (order === 'original') original = signature;
        else assert.equal(signature, original, `${f.name}/${variant} order/direction changed semantic output`);
        if (f.sign && ['full', 'start-only'].includes(variant)) {
          assert.deepEqual(boundarySets(result.rings), f.accepted.map(b => JSON.stringify(b)).sort());
          assert(result.rings.every(r => r.scalarEvidence.interiorSide === (f.sign > 0 ? 'above' : 'below')));
        }
        if (order === 'original') rows.push({ control: f.name, variant,
          candidates: result.candidates.length, rings: result.rings.length, residualEdges: result.residualSegments.length,
          statuses: result.candidates.reduce((out, r) => { out[r.status] = (out[r.status] || 0) + 1; return out; }, {}),
          pruning: result.pruning.length, forks: result.forks.length, exploration: result.exploration });
      }
    }
  }
  // Mechanism-specific checks make plausible no-op/wrong switches fail even
  // when independent seeds recover all accepted boundaries on a sketch.
  const ranked = snapshot(ranking, {}, 'no-branch');
  const incoming = edgeKey(10, [-1, 0], [0, 0]);
  const fork = ranked.forks.find(f => f.at.lon === 0 && f.at.lat === 0 && f.prefixSegmentIds.includes(incoming));
  const tied = [edgeKey(10, [0, 0], [0, 2]), edgeKey(10, [0, 0], [0, -2])].sort();
  assert.equal(fork.selectedSegmentId, tied[0], 'Rank must use adjacent source distance and canonical tie');
  for (const edges of [asymmetric, reverse(asymmetric)]) {
    const result = snapshot(edges, {}, 'no-branch');
    const fork = result.forks.find(f => f.at.lon === 0 && f.at.lat === 0
      && f.prefixSegmentIds.includes(edgeKey(10, [-2, 0], [0, 0])));
    assert.equal(fork.selectedSegmentId, edgeKey(10, [0, 0], [1, 0]),
      'Farthest must measure previous source vertex to first outgoing source vertex');
  }
  const initial = fixtures[0];
  assert(snapshot(initial.edges).pruning.length > snapshot(initial.edges, {}, 'start-only').pruning.length);
  assert(snapshot(ranking).exploration.createdStates > ranked.exploration.createdStates, 'No-branch did not reduce extensions');
  const lenses = fixtures.find(f => f.name === 'shared-edge-sector-alternatives');
  const above = snapshot(lenses.edges, {}, 'above-sector');
  assert.deepEqual(boundarySets(above.rings), [lensBoundaries[0], lensBoundaries[5]].map(b => JSON.stringify(b)).sort());
  assert.equal(snapshot(lenses.edges, {}, 'geometry-only').rings.length, 0);
  assert.equal(snapshot(lenses.edges, { scalarSelection: 'bounded-side' }).rings.length, 0);
  const hills = fixtures.find(f => f.name === 'touching-hills');
  const depressions = fixtures.find(f => f.name === 'touching-depressions');
  assert.deepEqual(boundarySets(snapshot(hills.edges, {}, 'above-sector').rings),
    hills.accepted.map(b => JSON.stringify(b)).sort());
  const invertedAbove = snapshot(depressions.edges, {}, 'above-sector');
  assert.equal(invertedAbove.rings.length, 0);
  assert(invertedAbove.candidates.every(r => r.status === 'scalar-incompatible'));
  const open = snapshot(right.slice(0, -1)), terminated = snapshot(right.slice(0, -1), { contextComplete: true });
  assert(open.residualSegments.every(s => s.status === 'waiting-or-unresolved'));
  assert(terminated.residualSegments.every(s => s.status === 'open-or-unresolved'));
  assert(snapshot(right).rings.every(r => r.provisional));
  assert(snapshot(right, { contextComplete: true }).rings.every(r => !r.provisional));
  assert.deepEqual(snapshot([], {}), new Replay().snapshot());
  assert.deepEqual(snapshot(right), new Replay().addSegments(right).snapshot());
  assert.throws(() => snapshot(right, {}, 'typo'), /Unknown replay variant/);
  assert.throws(() => snapshot(right, { maxStates: 0 }), /maxStates/);
  assert.throws(() => replaceOnce('absent', 'anchor', 'replacement'), /source drift/);
  assert.throws(() => replaceOnce('anchor anchor', 'anchor', 'replacement'), /source drift/);
  assert.equal(JSON.stringify(expectations), frozenExpectations, 'Frozen expectations changed during controls');
  assert.equal(require(filename), Replay, 'Evaluation replaced the production module cache');
  return { scope: 'Evaluation-only supplied-segment replay controls, not scientific ground truth or performance results',
    limitations: ['Fresh snapshots model source withdrawal; they do not test persistent history reuse.',
      'Complete context distinguishes unresolved termination status, not a certified domain-boundary classifier.',
      'Enumerated valid alternatives are permissible boundaries, not a uniquely correct region selection.',
      'Discovery ablations may change candidates as well as acceptance; zero accepted-output difference is legitimate.'],
    replaySourceSHA256: hash(source), expectationsSHA256: hash(frozenExpectations),
    variants, controls: fixtures.length, snapshotsChecked, expectations, rows, passed: true };
}

module.exports = { snapshot, runControls, variants };
if (require.main === module) {
  const output = process.argv[2];
  if (process.argv.length > 3) throw new Error('Usage: node looplook_mechanism_controls.js [NEW_OUTPUT_JSON_FILE]');
  if (output && fs.existsSync(output)) throw new Error('Refusing to overwrite existing control results');
  const report = runControls();
  const json = JSON.stringify(report, null, 2) + '\n';
  if (output) {
    fs.writeFileSync(output, json, { flag: 'wx' });
    console.log(JSON.stringify({ passed: report.passed, controls: report.controls,
      snapshotsChecked: report.snapshotsChecked, output }));
  } else process.stdout.write(json);
}

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
