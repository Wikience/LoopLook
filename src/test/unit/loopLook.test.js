const LoopLook = require('../../core/loopLook');

const point = (lon, lat) => ({ lon, lat });
const segment = (id, a, b, level = 10) => ({ id, p1: point(...a), p2: point(...b), level });
// Analytic sketch analogue: a two-edge tail enters O; a right-hand triangle
// closes first. A later left-hand triangle incorporates the SAME tail.
const initial = [segment('tail-1', [-3, -1], [-1, -1]), segment('tail-2', [-1, -1], [0, 0]),
  segment('right-1', [0, 0], [3, 0]), segment('right-2', [3, 0], [1, 2]),
  segment('right-3', [1, 2], [0, 0]), segment('left-1', [0, 0], [-3, 2])];
const later = [segment('left-2', [-3, 2], [-3, -1])];
const signature = result => result.rings.map(r => r.id).sort();

test('sketch: pruning an interior loop retains the shared tail until a later loop uses it', () => {
  const engine = new LoopLook().addSegments(initial);
  const first = engine.snapshot();
  expect(first.rings).toHaveLength(1);
  expect(first.rings[0].points.map(p => [p.lon, p.lat])).toEqual(expect.arrayContaining([[0, 0], [3, 0], [1, 2]]));
  expect(first.residualSegments.flatMap(s => s.sourceIds).sort()).toEqual(['left-1', 'tail-1', 'tail-2']);
  expect(first.pruning.some(event => event.outsideSegmentIds.length === 2)).toBe(true);
  expect(first.forks.length).toBeGreaterThan(0);
  expect(first.accounting).toEqual({ sourceEdges: 6, representedEdges: 6, missingEdges: 0 });
  expect(first.rings[0].provisional).toBe(true);

  const final = engine.addSegments(later).snapshot({ contextComplete: true });
  expect(final.rings).toHaveLength(2);
  expect(final.rings.map(r => r.segmentIds.length).sort()).toEqual([3, 4]);
  expect(final.residualSegments).toHaveLength(0);
  expect(final.conflicts).toHaveLength(0);
  expect(final.accounting).toEqual({ sourceEdges: 7, representedEdges: 7, missingEdges: 0 });
  expect(final.rings.every(r => r.valid && !r.provisional)).toBe(true);
  const retainedTail = first.pruning.find(event => event.outsideSegmentIds.length === 2);
  expect(retainedTail).toBeDefined();
  expect(retainedTail.retainedAs).toBe('source retained for other versions');
  expect(final.rings.some(ring => ring.id !== retainedTail.ringId &&
    retainedTail.outsideSegmentIds.every(id => ring.segmentIds.includes(id)))).toBe(true);
});

test('same-batch, reversed directions/order and duplicate arrivals preserve both rings', () => {
  const complete = [...initial, ...later];
  const expected = signature(new LoopLook().addSegments(complete).snapshot());
  const flipped = [...complete].reverse().map(s => ({ ...s, p1: s.p2, p2: s.p1 }));
  const engine = new LoopLook().addSegments(flipped).addSegments(complete).addSegments(later);
  expect(signature(engine.snapshot())).toEqual(expected);
  expect(engine.snapshot().accounting.sourceEdges).toBe(7);
});

test('missing required edge leaves diagnostics rather than an invented closing chord', () => {
  const result = new LoopLook().addSegments(initial.filter(s => s.id !== 'right-2')).snapshot({ contextComplete: true });
  expect(result.rings).toHaveLength(0);
  expect(result.residualSegments).toHaveLength(5);
  expect(result.residualSegments.every(s => s.status === 'open-or-unresolved')).toBe(true);
});

test('shared-edge cycles remain conflicts; no first-closed-version wins', () => {
  const edges = [segment('ab', [0, 0], [3, 0]), segment('bc', [3, 0], [2, 2]),
    segment('cd', [2, 2], [0, 1]), segment('da', [0, 1], [0, 0]), segment('ac', [0, 0], [2, 2])];
  const result = new LoopLook().addSegments(edges).snapshot({ contextComplete: true });
  expect(result.candidates).toHaveLength(3); // Two triangles and the outer quadrilateral.
  expect(result.candidates.every(r => r.status === 'conflicting')).toBe(true);
  expect(result.rings).toHaveLength(0);
  expect(result.residualSegments).toHaveLength(5);
  expect(result.accounting.missingEdges).toBe(0);
});

test('crossing and zero-area closed paths are retained as invalid, not accepted', () => {
  for (const vertices of [[[0, 0], [3, 2], [0, 2], [3, 0], [0, 0]],
    [[0, 0], [1, 0], [3, 0], [0, 0]]]) {
    const edges = vertices.slice(1).map((p, i) => segment(i, vertices[i], p));
    const result = new LoopLook().addSegments(edges).snapshot();
    expect(result.rings).toHaveLength(0);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].status).toBe('invalid');
    expect(result.residualSegments).toHaveLength(edges.length);
  }
});

test('exact matching preserves short edges, nearby independent rings and distinct levels', () => {
  const triangle = [segment(0, [0, 0], [1e-10, 0]), segment(1, [1e-10, 0], [0, 1]), segment(2, [0, 1], [0, 0])];
  const shifted = triangle.map(s => ({ ...s, p1: point(s.p1.lon + 1e-8, s.p1.lat), p2: point(s.p2.lon + 1e-8, s.p2.lat) }));
  const otherLevel = triangle.map(s => ({ ...s, level: 10 + 1e-8 }));
  const result = new LoopLook().addSegments([...triangle, ...shifted, ...otherLevel]).snapshot();
  expect(result.rings).toHaveLength(3);
  expect(result.accounting.sourceEdges).toBe(9);
  expect(result.residualSegments).toHaveLength(0);
});

test('exact-endpoint contract: a near closure stays unresolved without moving or adding edges', () => {
  const edges = [segment('a', [0, 0], [2, 0]), segment('b', [2, 0], [0, 2]),
    segment('c', [0, 2], [0, 1e-12])];
  const result = new LoopLook().addSegments(edges).snapshot({ contextComplete: true });
  expect(result.rings).toHaveLength(0);
  expect(result.candidates).toHaveLength(0);
  expect(result.residualSegments).toHaveLength(3);
  for (const edge of edges) {
    expect(result.residualSegments.find(s => s.sourceIds.includes(edge.id))).toMatchObject({
      p1: edge.p1, p2: edge.p2, status: 'open-or-unresolved',
    });
  }
  // Exact closure is the positive control; complete context alone must not bridge the gap.
  const closed = new LoopLook().addSegments([...edges.slice(0, 2),
    segment('c', [0, 2], [0, 0])]).snapshot({ contextComplete: true });
  expect(closed.rings).toHaveLength(1);
  expect(closed.residualSegments).toHaveLength(0);
});

test('current validation limit: unnoded crossing rings pass individual checks, not joint topology', () => {
  // Their boundaries cross away from vertices, but neither ring self-intersects.
  // This characterizes the prototype limit, not a desired final region-selection rule.
  const triangles = [[[0, 0], [4, 0], [2, 4], [0, 0]],
    [[0, 3], [4, 3], [2, -1], [0, 3]]];
  const edges = triangles.flatMap((vertices, t) => vertices.slice(1).map((p, i) =>
    segment(`${t}-${i}`, vertices[i], p)));
  const result = new LoopLook().addSegments(edges).snapshot({ contextComplete: true });
  expect(result.rings).toHaveLength(2);
  expect(result.rings.every(ring => ring.valid && ring.status === 'accepted')).toBe(true);
  expect(result.conflicts).toHaveLength(0);
  expect(result.residualSegments).toHaveLength(0);
  const coordinates = result.rings.map(ring => ring.points.map(p => [p.lon, p.lat]));
  for (const vertices of triangles) {
    expect(coordinates.some(points => points.length === vertices.length &&
      vertices.every(v => points.some(p => p[0] === v[0] && p[1] === v[1])))).toBe(true);
  }
});

test('budget exhaustion keeps all source geometry and does not claim resolution', () => {
  const result = new LoopLook({ maxStates: 2 }).addSegments([...initial, ...later]).snapshot();
  expect(result.exploration.resourceLimited).toBe(true);
  expect(result.exploration.exploredStates).toBeLessThanOrEqual(2);
  expect(result.rings).toHaveLength(0);
  expect(result.residualSegments).toHaveLength(7);
  expect(result.accounting.missingEdges).toBe(0);
});

test('long paths preserve exact geometry and expose alternatives after a late branch', () => {
  const vertices = Array.from({ length: 1000 }, (_, i) =>
    [3 * Math.cos(i * 2 * Math.PI / 1000), 2 * Math.sin(i * 2 * Math.PI / 1000)]);
  const edges = vertices.map((p, i) => segment(`ring-${i}`, p, vertices[(i + 1) % vertices.length]));
  const engine = new LoopLook().addSegments(edges.slice(0, -1));
  const open = engine.snapshot();
  expect(open.exploration.resourceLimited).toBe(false);
  expect(open.rings).toHaveLength(0);
  expect(open.residualSegments).toHaveLength(999);

  const closed = engine.addSegments(edges.slice(-1)).snapshot({ contextComplete: true });
  expect(closed.exploration.resourceLimited).toBe(false);
  expect(closed.rings).toHaveLength(1);
  expect(closed.rings[0].points).toHaveLength(1001);
  expect(new Set(closed.rings[0].points.map(p => JSON.stringify([p.lon, p.lat]))))
    .toEqual(new Set(vertices.map(p => JSON.stringify(p))));
  const edgeKey = (a, b) => JSON.stringify([a, b].sort());
  expect(new Set(closed.rings[0].points.slice(1).map((p, i) =>
    edgeKey([closed.rings[0].points[i].lon, closed.rings[0].points[i].lat], [p.lon, p.lat]))))
    .toEqual(new Set(vertices.map((p, i) => edgeKey(p, vertices[(i + 1) % vertices.length]))));
  expect(closed.residualSegments).toHaveLength(0);

  // A later chord splits existing degree-two chains. Replaying must reopen
  // the previously accepted result, not hide the new compatible-looking cycles.
  const branched = engine.addSegments([segment('chord', vertices[0], vertices[417])]).snapshot();
  expect(branched.exploration.resourceLimited).toBe(false);
  expect(branched.candidates.map(r => r.segmentIds.length).sort((a, b) => a - b)).toEqual([418, 584, 1000]);
  expect(branched.candidates.every(r => r.valid && r.status === 'conflicting')).toBe(true);
  expect(branched.rings).toHaveLength(0);
  expect(branched.residualSegments).toHaveLength(1001);
});

describe.each(['replay', 'persistent'])('%s evidence policies', mode => {
  const create = edges => mode === 'replay' ? new LoopLook().addSegments(edges)
    : new (require('../../core/incrementalLoopLook'))().replaceSource('input', edges);
  // Four noncrossing paths between A and B, bounding alternating high/low
  // sectors. High sectors are exactly the lower and upper narrow lenses.
  const paths = [-3, -1, 1, 3].map((y, i) => [
    { ...segment(`${i}a`, [0, 0], [3, y]), aboveLeft: i % 2 === 0 },
    { ...segment(`${i}b`, [3, y], [6, 0]), aboveLeft: i % 2 === 0 },
  ]);
  const edges = paths.flat();

  test('bounded-side selection preserves touching hills and depressions without choosing a fixed high side', () => {
    const Conrec = require('../../core/conrec');
    for (const sign of [1, -1]) {
      const grid = Array.from({ length: 9 }, (_, r) => Array.from({ length: 9 }, (_, c) =>
        sign * (3 - Math.min(Math.abs(r - 4) + Math.abs(c - 2), Math.abs(r - 4) + Math.abs(c - 6)))));
      const source = new Conrec({ normalizePoles: false, normalizeAntimeridian: false }).computeSegments(grid, [sign]);
      for (const input of [source, [...source].reverse().map(s => ({ ...s,
        p1: s.p2, p2: s.p1, aboveLeft: !s.aboveLeft }))]) {
        const engine = create(input);
        const result = engine.snapshot({ contextComplete: true, scalarSelection: 'bounded-side' });
        expect(result.rings).toHaveLength(2);
        expect(result.residualSegments).toHaveLength(0);
        for (const ring of result.rings) {
          expect(ring.scalarEvidence.interiorSide).toBe(sign > 0 ? 'above' : 'below');
          const centre = Math.min(...ring.points.map(p => p.lon)) + 2;
          expect([2, 6]).toContain(centre);
          // Independent analytic boundary equation, not a reference polygon count.
          for (const p of ring.points) expect(Math.abs(p.lat - 4) + Math.abs(p.lon - centre)).toBe(2);
        }
        expect(engine.snapshot({ contextComplete: false, scalarSelection: 'bounded-side' })
          .rings.every(r => r.provisional)).toBe(true);
        expect(engine.snapshot().accounting.missingEdges).toBe(0);
      }
    }
  });

  test('bounded-side selection does not choose among adjacent high/low rings sharing edges', () => {
    const result = create(edges).snapshot({ scalarSelection: 'bounded-side', contextComplete: true });
    expect(result.rings).toHaveLength(0);
    expect(result.candidates.filter(r => r.status === 'conflicting')).toHaveLength(3);
    expect(result.candidates.filter(r => r.status === 'scalar-incompatible')).toHaveLength(3);
    expect(result.accounting.missingEdges).toBe(0);
    const unknown = create(edges.map(s => ({ ...s, aboveLeft: null })))
      .snapshot({ scalarSelection: 'bounded-side', contextComplete: true });
    expect(unknown.rings).toHaveLength(0);
    expect(unknown.candidates.every(r => r.status === 'scalar-unknown')).toBe(true);
  });

  test('scalar sectors select two compatible lenses rather than all six valid cycles', () => {
    const engine = create(edges);
    expect(engine.snapshot().rings).toHaveLength(0);
    const result = engine.snapshot({ scalarSelection: true });
    expect(result.candidates).toHaveLength(6);
    expect(result.candidates.filter(r => r.status === 'scalar-incompatible')).toHaveLength(4);
    expect(result.rings.map(r => r.points.filter(p => p.lon === 3).map(p => p.lat).sort((a,b) => a-b))
      .sort((a,b) => a[0]-b[0])).toEqual([[-3, -1], [1, 3]]);
    expect(result.residualSegments).toHaveLength(0);
    expect(result.accounting).toEqual({ sourceEdges: 8, representedEdges: 8, missingEdges: 0 });
    const reversed = create([...edges].reverse().map(s => ({ ...s, p1: s.p2, p2: s.p1,
      aboveLeft: !s.aboveLeft }))).snapshot({ scalarSelection: true });
    expect(signature(reversed)).toEqual(signature(result));
    // Disabling the policy restores all alternatives; selection is not destructive.
    expect(engine.snapshot().candidates.every(r => r.status === 'conflicting')).toBe(true);
  });

  test('unknown/contradictory duplicate side evidence cannot select a continuation', () => {
    for (const aboveLeft of [null, !edges[0].aboveLeft]) {
      const result = create([...edges, { ...edges[0], aboveLeft }]).snapshot({ scalarSelection: true });
      expect(result.evidence.junctions.some(j => j.status === 'unknown')).toBe(true);
      expect(result.rings).toHaveLength(0);
      expect(result.accounting.missingEdges).toBe(0);
    }
    const reversedDuplicates = edges.map(s => ({ ...s, p1: s.p2, p2: s.p1, aboveLeft: !s.aboveLeft }));
    expect(create([...edges, ...reversedDuplicates]).snapshot({ scalarSelection: true }).rings).toHaveLength(2);
  });

  test('near closure proposes association without inventing geometry, including a competing distractor', () => {
    const input = [segment('a', [0, 0], [2, 0]), segment('b', [2, 0], [0, 2]),
      segment('c', [0, 2], [0, 0.01]), segment('distractor', [0.005, 0], [-2, 0])]
      .map(s => ({ ...s, aboveLeft: true }));
    const result = create(input).snapshot({ nearEndpointRadius: 0.011, contextComplete: true });
    expect(result.rings).toHaveLength(0);
    expect(result.evidence.associations).toHaveLength(2);
    expect(result.evidence.associations.every(a => a.competing && !a.geometryChanged && a.status === 'proposal-only')).toBe(true);
    expect(result.evidence.associations.map(a => a.scalarSupport).sort()).toEqual(['compatible', 'incompatible']);
    expect(result.residualSegments).toHaveLength(4);
    for (const s of input) expect(result.residualSegments.find(r => r.sourceIds.includes(s.id)))
      .toMatchObject({ p1: s.p1, p2: s.p2 });
    expect(create(input).snapshot({ nearEndpointRadius: 0.004 }).evidence.associations).toHaveLength(0);
    expect(create([segment('short', [0, 0], [0.001, 0])])
      .snapshot({ nearEndpointRadius: 1 }).evidence.associations).toHaveLength(0);
    expect(create([input[0], { ...input[3], level: 11 }])
      .snapshot({ nearEndpointRadius: 0.011 }).evidence.associations).toHaveLength(0);
    // Even when BOTH choices have compatible scalar sides, neither is truth
    // merely because it is nearby. Preserve both alternatives without repair.
    const ambiguous = create(input.map(s => s.id === 'distractor' ? { ...s, aboveLeft: false } : s))
      .snapshot({ nearEndpointRadius: 0.011 });
    expect(ambiguous.evidence.associations.map(a => a.scalarSupport)).toEqual(['compatible', 'compatible']);
    expect(ambiguous.rings).toHaveLength(0);
    const boundary = [segment('left', [-2, 0], [-0.5, 0]), segment('right', [0.5, 0], [2, 0])];
    expect(create(boundary).snapshot({ nearEndpointRadius: 1 }).evidence.associations).toHaveLength(1);
    expect(create(boundary).snapshot({ nearEndpointRadius: 0.999 }).evidence.associations).toHaveLength(0);
  });
});

test('persistent side-only replacement and duplicate-owner withdrawal re-evaluate selection', () => {
  const Engine = require('../../core/incrementalLoopLook');
  const edges = [-3, -1, 1, 3].flatMap((y, i) => [
    { ...segment(`${i}a`, [0, 0], [3, y]), aboveLeft: i % 2 === 0 },
    { ...segment(`${i}b`, [3, y], [6, 0]), aboveLeft: i % 2 === 0 },
  ]);
  const engine = new Engine().replaceSource('main', edges);
  expect(engine.snapshot({ scalarSelection: true }).rings).toHaveLength(2);
  engine.replaceSource('contradictory', [{ ...edges[0], aboveLeft: !edges[0].aboveLeft }]);
  expect(engine.snapshot({ scalarSelection: true }).rings).toHaveLength(0);
  engine.replaceSource('contradictory', []);
  expect(engine.snapshot({ scalarSelection: true }).rings).toHaveLength(2);
  engine.replaceSource('main', edges.map(s => ({ ...s, aboveLeft: !s.aboveLeft })));
  // Sign inversion changes local sectors, not geometry; no cached selection persists.
  const inverted = engine.snapshot({ scalarSelection: true });
  expect(inverted.rings.map(r => r.points.filter(p => p.lon === 3).map(p => p.lat).sort((a,b) => a-b))
    .sort((a,b) => a[0]-b[0])).toEqual([[-3, 3], [-1, 1]]);
  expect(signature(inverted)).toEqual(signature(new LoopLook().addSegments(edges.map(s =>
    ({ ...s, aboveLeft: !s.aboveLeft }))).snapshot({ scalarSelection: true })));
  expect(inverted.accounting.missingEdges).toBe(0);
});

describe.each(['replay', 'persistent'])('%s near-endpoint reconstruction comparison', mode => {
  const create = edges => mode === 'replay' ? new LoopLook().addSegments(edges)
    : new (require('../../core/incrementalLoopLook'))().replaceSource('input', edges);
  const gap = [segment('a', [0, 0], [2, 0]), segment('b', [2, 0], [0, 2]),
    segment('c', [0, 2], [0, 0.01])];
  const options = { nearEndpointRadius: 0.04, compareNearEndpoints: true };

  test('compares abstract closure, connector and snapping without changing exact output', () => {
    const result = create(gap).snapshot(options), analysis = result.nearEndpointAnalysis;
    expect(result.rings).toHaveLength(0);
    expect(result.residualSegments).toHaveLength(3);
    expect(analysis.hypotheses).toHaveLength(2); // Keep the no-association hypothesis too.
    expect(analysis.selectedHypotheses).toEqual([]);
    const closed = analysis.hypotheses.find(h => h.associationIds.length === 1);
    expect(closed.associationOnly.geometryChanged).toBe(false);
    expect(closed.associationOnly.cycles).toHaveLength(1);
    expect(closed.associationOnly.cycles[0].sourceSegmentIds).toHaveLength(3);
    expect(closed.connectors.addedEdges).toBe(1);
    expect(closed.connectors.addedLength).toBeCloseTo(0.01, 14);
    expect(closed.connectors.candidates[0].valid).toBe(true);
    expect(closed.connectors.candidates[0].points).toHaveLength(5);
    expect(closed.snapping.displacedEndpoints).toHaveLength(1);
    expect(closed.snapping.displacedEndpoints[0]).toMatchObject({ original: point(0, 0.01), reconstructed: point(0, 0) });
    expect(closed.snapping.maxDisplacement).toBeCloseTo(0.01, 14);
    expect(closed.snapping.lengthChange).toBeCloseTo(0.01, 14);
    expect(closed.snapping.candidates[0].valid).toBe(true);
    expect(closed.snapping.candidates[0].points).toHaveLength(4);
    const reversed = create([...gap].reverse().map(s => ({ ...s, p1: s.p2, p2: s.p1 }))).snapshot(options);
    expect(reversed.nearEndpointAnalysis.hypotheses.map(h => h.associationIds).sort())
      .toEqual(analysis.hypotheses.map(h => h.associationIds).sort());
    expect(reversed.nearEndpointAnalysis.hypotheses.find(h => h.associationIds.length).snapping.totalDisplacement)
      .toBeCloseTo(0.01, 14);
    expect(result.accounting.missingEdges).toBe(0);
  });

  test('retains valid but incorrect joined-loop alternatives alongside two separate loops', () => {
    // Independent construction: upper and lower broken contours belong to two
    // separate objects. Cross-associations also close a valid single ring.
    const vertices = [[[0, 0], [-2, 3], [2, 3], [0.02, 0]],
      [[0.005, -0.005], [-2, -3], [2, -3], [0.025, -0.005]]];
    const edges = vertices.flatMap((v, t) => v.slice(1).map((p, i) =>
      ({ ...segment(`${t}-${i}`, v[i], p), aboveLeft: t === 1 })));
    const result = create(edges).snapshot(options), analysis = result.nearEndpointAnalysis;
    expect(analysis.proposals).toHaveLength(6);
    expect(analysis.hypotheses).toHaveLength(10); // All matchings of four endpoints.
    const full = analysis.hypotheses.filter(h => h.associationIds.length === 2);
    expect(full).toHaveLength(3);
    expect(full.some(h => h.selectionStatus === 'unresolved' && h.connectors.candidates.length === 2
      && h.connectors.candidates.every(c => c.valid))).toBe(true);
    expect(full.some(h => h.selectionStatus === 'unresolved' && h.connectors.candidates.length === 1
      && h.connectors.candidates[0].valid)).toBe(true);
    expect(analysis.exploration.resourceLimited).toBe(false);
    expect(analysis.selectedHypotheses).toHaveLength(0); // Validity and compatible sides cannot decide.
    expect(result.accounting).toEqual({ sourceEdges: 6, representedEdges: 6, missingEdges: 0 });
  });

  test('invalid geometry and exhausted search do not become accepted repairs', () => {
    const v = [[0, 0], [3, 2], [0, 2], [3, 0], [0.001, 0]];
    const edges = v.slice(1).map((p, i) => segment(i, v[i], p));
    const result = create(edges).snapshot(options);
    const closed = result.nearEndpointAnalysis.hypotheses.find(h => h.associationIds.length);
    expect(closed.associationOnly.cycles).toHaveLength(1);
    expect(closed.connectors.candidates[0].valid).toBe(false);
    expect(closed.snapping.candidates[0].valid).toBe(false);
    expect(result.rings).toHaveLength(0);
    const limited = create(gap).snapshot({ ...options, maxAssociationStates: 1 });
    expect(limited.nearEndpointAnalysis.exploration.resourceLimited).toBe(true);
    expect(limited.nearEndpointAnalysis.hypotheses).toHaveLength(1);
    expect(limited.residualSegments).toHaveLength(3);
    expect(create(gap).snapshot({ ...options, maxAssociationStates: 2 })
      .nearEndpointAnalysis.exploration.resourceLimited).toBe(false);
    expect(() => create(gap).snapshot({ ...options, maxAssociationStates: 0 })).toThrow();
  });

  test('snapping reports edge coalescence rather than calling it exact source preservation', () => {
    const edges = [segment('left', [0, 0], [0, 2]), segment('right', [0.01, 0], [0, 2])];
    const result = create(edges).snapshot(options);
    const closure = result.nearEndpointAnalysis.hypotheses.find(h => h.associationIds.length);
    expect(closure.connectors.candidates[0].valid).toBe(true);
    expect(closure.snapping.coalescedSourceEdges).toBe(1);
    expect(closure.snapping.candidates).toHaveLength(0);
    expect(result.residualSegments).toHaveLength(2);
    expect(result.accounting.missingEdges).toBe(0);
  });
});

test('persistent near analysis retracts on exact completion/withdrawal and returns on restoration', () => {
  const Engine = require('../../core/incrementalLoopLook');
  const edges = [segment('a', [0, 0], [2, 0]), segment('b', [2, 0], [0, 2]),
    segment('c', [0, 2], [0, 0.01])];
  const engine = new Engine().replaceSource('input', edges);
  const options = { nearEndpointRadius: 0.04, compareNearEndpoints: true };
  const open = engine.snapshot(options);
  expect(open.nearEndpointAnalysis.proposals).toHaveLength(1);
  engine.replaceSource('input', [...edges.slice(0, 2), segment('c', [0, 2], [0, 0])]);
  const exact = engine.snapshot(options);
  expect(exact.rings).toHaveLength(1);
  expect(exact.nearEndpointAnalysis.proposals).toHaveLength(0);
  engine.replaceSource('input', []);
  expect(engine.snapshot(options).nearEndpointAnalysis.sourceEdges).toBe(0);
  engine.replaceSource('input', edges);
  expect(engine.snapshot(options).nearEndpointAnalysis.proposals.map(p => p.id))
    .toEqual(open.nearEndpointAnalysis.proposals.map(p => p.id));
});

describe.each(['replay', 'persistent'])('%s independent field evidence', mode => {
  const create = edges => mode === 'replay' ? new LoopLook().addSegments(edges)
    : new (require('../../core/incrementalLoopLook'))().replaceSource('input', edges);
  const vertices = [[[0, 0], [-2, 3], [2, 3], [0.02, 0]],
    [[0.005, -0.005], [-2, -3], [2, -3], [0.025, -0.005]]];
  const edges = vertices.flatMap((v, t) => v.slice(1).map((p, i) =>
    ({ ...segment(`${t}-${i}`, v[i], p), aboveLeft: t === 1 })));
  // Independent implicit trapezoid fields, not membership in LoopLook output.
  // Their maximum is positive in either object and negative in the gap.
  const sample = ({ lon: x, lat: y }) => 10 + Math.max(
    Math.min(y, 3 - y, 3 * x + 2 * y, 0.06 - 3 * x + 1.98 * y),
    Math.min(-0.005 - y, y + 3, 2.995 * (x - 0.005) - 2.005 * (y + 0.005),
      2.995 * (0.025 - x) - 1.975 * (y + 0.005)));
  const scalarField = { sample, valueTolerance: 1e-10, regionMode: 'bounded-above-union',
    witnesses: [[0, 1], [0, -1], [0.0125, -0.0025]].map(p => ({ point: point(...p), level: 10 })) };
  const options = { contextComplete: true, nearEndpointRadius: 0.04, compareNearEndpoints: true, scalarField };

  test('distinguishes two objects from a valid false join using the underlying field', () => {
    expect(sample(point(0, 1))).toBeGreaterThan(10);
    expect(sample(point(0, -1))).toBeGreaterThan(10);
    expect(sample(point(0.0125, -0.0025))).toBeLessThan(10);
    const result = create(edges).snapshot(options), analysis = result.nearEndpointAnalysis;
    expect(analysis.fieldComparison.connectors).toMatchObject({ status: 'distinguished-at-samples',
      unknownHypotheses: 0, contradictedHypotheses: 9 });
    const supported = analysis.hypotheses.filter(h => h.connectors.fieldEvidence.status === 'consistent-at-samples');
    expect(supported).toHaveLength(1);
    expect(supported[0].associationIds).toHaveLength(2);
    expect(supported[0].connectors.candidates).toHaveLength(2);
    const falseJoin = analysis.hypotheses.find(h => h.associationIds.length === 2
      && h.selectionStatus === 'unresolved' && h.connectors.candidates.length === 1
      && h.connectors.candidates[0].valid);
    expect(falseJoin.connectors.fieldEvidence.regions[2]).toMatchObject({ inside: true, above: false,
      status: 'contradicted' });
    // Field support distinguishes a hypothesis; it does not silently repair output.
    expect(analysis.selectedHypotheses).toEqual([]);
    expect(result.rings).toEqual(create(edges).snapshot().rings);
    expect(result.accounting.missingEdges).toBe(0);
    const flipped = edges.slice().reverse().map(s => ({ ...s, p1: s.p2, p2: s.p1, aboveLeft: !s.aboveLeft }));
    expect(create(flipped).snapshot(options).nearEndpointAnalysis.fieldComparison).toEqual(analysis.fieldComparison);
  });

  test('missing, on-level, incomplete or budget-limited evidence cannot distinguish', () => {
    const engine = create(edges);
    for (const override of [{ scalarField: { ...scalarField, sample: () => null } },
      { scalarField: { ...scalarField, sample: () => 10 } },
      { contextComplete: false }, { maxAssociationStates: 1 },
      { scalarField: { ...scalarField, maxSamples: 1 } },
      { scalarField: { ...scalarField, regionMode: undefined } }]) {
      const analysis = engine.snapshot({ ...options, ...override }).nearEndpointAnalysis;
      expect(analysis.fieldComparison.connectors.status).not.toBe('distinguished-at-samples');
      expect(analysis.selectedHypotheses).toEqual([]);
    }
    expect(engine.snapshot({ ...options, scalarField: { ...scalarField, maxSamples: 1 } })
      .nearEndpointAnalysis.fieldSampling.resourceLimited).toBe(true);
  });

  test('field replacement is rechecked and inverted region semantics are not assumed', () => {
    const engine = create(edges), before = engine.snapshot(options).nearEndpointAnalysis;
    const inverted = engine.snapshot({ ...options, scalarField: { ...scalarField,
      sample: p => 20 - sample(p) } }).nearEndpointAnalysis;
    expect(inverted.fieldComparison.connectors.status).toBe('unresolved');
    expect(inverted.fieldComparison.connectors.consistentHypotheses).toEqual([]);
    expect(engine.snapshot(options).nearEndpointAnalysis.fieldComparison).toEqual(before.fieldComparison);
    expect(() => engine.snapshot({ ...options, scalarField: { ...scalarField, valueTolerance: -1 } })).toThrow();
  });

  test('zero is a finite scalar value; boundary witnesses and unmodelled holes remain inconclusive', () => {
    const triangle = [segment('a', [0, 0], [2, 0], 0), segment('b', [2, 0], [0, 2], 0),
      segment('c', [0, 2], [0, 0.01], 0)];
    const field = { sample: ({ lon: x, lat: y }) => Math.min(x, y, 2 - x - y),
      valueTolerance: 1e-10, regionMode: 'bounded-above-union',
      witnesses: [{ point: point(0.5, 0.5), level: 0 }, { point: point(2, 2), level: 0 }] };
    const result = create(triangle).snapshot({ ...options, scalarField: field }).nearEndpointAnalysis;
    expect(result.fieldComparison.connectors.status).toBe('distinguished-at-samples');
    expect(result.fieldComparison.snapping.status).toBe('distinguished-at-samples');
    const exact = create([...triangle.slice(0, 2), segment('c', [0, 2], [0, 0], 0)])
      .snapshot({ ...options, scalarField: field }).nearEndpointAnalysis;
    expect(exact.hypotheses[0].connectors.fieldEvidence.status).toBe('consistent-at-samples');
    expect(exact.fieldComparison.connectors.status).toBe('unresolved'); // No alternative to distinguish.
    const onBoundary = create(triangle).snapshot({ ...options, scalarField: { ...field,
      witnesses: [...field.witnesses, { point: point(1, 0), level: 0 }] } }).nearEndpointAnalysis;
    expect(onBoundary.fieldComparison.connectors.status).toBe('unresolved');
    const nested = [3, 1].flatMap((size, j) => {
      const v = [[-size, -size], [size, -size], [size, size], [-size, size], [-size, -size]];
      return v.slice(1).map((p, i) => segment(`${j}-${i}`, v[i], p, 0));
    });
    const annulus = create(nested).snapshot({ ...options, scalarField: { ...field,
      sample: ({ lon: x, lat: y }) => Math.min(9 - Math.max(x * x, y * y), Math.max(x * x, y * y) - 1),
      witnesses: [{ point: point(0, 0), level: 0 }] } }).nearEndpointAnalysis;
    expect(annulus.hypotheses[0].connectors.fieldEvidence.regions[0])
      .toMatchObject({ inside: true, above: false, status: 'contradicted' });
    expect(annulus.fieldComparison.connectors.status).toBe('unresolved');
  });

  test('explicit below-side and even-odd contracts handle nested rings without changing geometry', () => {
    const nested = [3, 1].flatMap((size, j) => {
      const v = [[-size, -size], [size, -size], [size, size], [-size, size], [-size, -size]];
      return v.slice(1).map((p, i) => segment(`${j}-${i}`, v[i], p, 0));
    });
    const engine = create(nested);
    const field = { valueTolerance: 1e-10,
      sample: ({ lon: x, lat: y }) => Math.min(3 - Math.max(Math.abs(x), Math.abs(y)),
        Math.max(Math.abs(x), Math.abs(y)) - 1),
      witnesses: [[0, 0], [2, 0], [4, 0]].map(p => ({ point: point(...p), level: 0 })) };
    const evidence = scalar => engine.snapshot({ ...options, scalarField: scalar }).nearEndpointAnalysis
      .hypotheses[0].connectors.fieldEvidence;
    expect(evidence({ ...field, regionMode: 'bounded-above-even-odd' }).status).toBe('consistent-at-samples');
    expect(evidence({ ...field, regionMode: 'bounded-above-union' }).status).toBe('contradicted');
    expect(evidence({ ...field, sample: p => -field.sample(p), regionMode: 'bounded-below-even-odd' }).status)
      .toBe('consistent-at-samples');
    expect(evidence({ ...field, regionMode: 'bounded-below-even-odd' }).status).toBe('contradicted');
    const outer = create(nested.slice(0, 4));
    const below = outer.snapshot({ ...options, scalarField: { ...field,
      regionMode: 'bounded-below-union', sample: ({ lon: x, lat: y }) => Math.max(Math.abs(x), Math.abs(y)) - 3,
      witnesses: [[0, 0], [4, 0]].map(p => ({ point: point(...p), level: 0 })) } });
    expect(below.nearEndpointAnalysis.hypotheses[0].connectors.fieldEvidence.status).toBe('consistent-at-samples');
    expect(below.rings).toEqual(outer.snapshot(options).rings);
  });

  test('bounded area support detects an unprobed gap and abstains at open boundaries', () => {
    const grid = Array.from({ length: 9 }, () => Array(9).fill(-1));
    grid[2][2] = 1;
    const v = [[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]];
    const engine = create(v.slice(1).map((p, i) => segment(`square-${i}`, v[i], p, 0)));
    const field = { sample: require('../../core/scalarGrid')(9, 9, (r, c) => grid[r][c]),
      valueTolerance: 1e-10, regionMode: 'bounded-above-union',
      witnesses: [{ point: point(2, 2), level: 0 }],
      context: { bounds: { minX: 0.5, maxX: 6.5, minY: 0.5, maxY: 6.5 }, maxCells: 49 } };
    const read = scalar => engine.snapshot({ ...options, scalarField: scalar }).nearEndpointAnalysis
      .hypotheses[0].connectors.fieldEvidence;
    const before = read(field);
    expect(before.status).toBe('consistent-at-samples');
    expect(before.regionContext.cells).toHaveLength(49);
    grid[6][6] = NaN; // Far from the only witness and contour.
    expect(read(field)).toMatchObject({ status: 'unknown',
      regionContext: { complete: false, reason: 'missing-region-samples' } });
    grid[6][6] = -1;
    expect(read(field)).toEqual(before);
    expect(read({ ...field, context: { ...field.context, maxCells: 48 } }).status).toBe('unknown');
    expect(read({ ...field, context: { bounds: { ...field.context.bounds, minX: 0 } } }))
      .toMatchObject({ status: 'unknown', regionContext: { reason: 'open-domain-boundary' } });
    expect(read({ ...field, context: { bounds: { minX: 1.5, maxX: 6.5, minY: 0.5, maxY: 6.5 } } }))
      .toMatchObject({ status: 'unknown', regionContext: { reason: 'linework-or-witness-outside-context' } });
    expect(engine.snapshot({ ...options, contextComplete: false, scalarField: field }).nearEndpointAnalysis
      .hypotheses[0].connectors.fieldEvidence.status).toBe('unknown');
  });

  test('automatic probes distinguish the false join without supplied witness coordinates', () => {
    const automatic = { ...scalarField, witnesses: [], autoProbes: true,
      sample: p => ({ value: sample(p), support: { complete: true, cells: [], model: 'analytic-trapezoids' } }) };
    const engine = create(edges), analysis = engine.snapshot({ ...options, scalarField: automatic }).nearEndpointAnalysis;
    expect(analysis.fieldSampling.automaticProbes).toBeGreaterThan(3);
    expect(analysis.fieldComparison.connectors).toMatchObject({ status: 'distinguished-at-samples',
      contradictedHypotheses: 9, unknownHypotheses: 0 });
    const falseJoin = analysis.hypotheses.find(h => h.associationIds.length === 2 && h.selectionStatus === 'unresolved'
      && h.connectors.candidates.length === 1 && h.connectors.candidates[0].valid);
    expect(falseJoin.connectors.fieldEvidence.regions.some(p => p.origin === 'automatic-local-scanline'
      && p.inside === true && p.above === false && p.status === 'contradicted')).toBe(true);
    const flipped = create(edges.slice().reverse().map(s => ({ ...s, p1: s.p2, p2: s.p1, aboveLeft: !s.aboveLeft })))
      .snapshot({ ...options, scalarField: automatic }).nearEndpointAnalysis;
    expect(flipped.fieldComparison).toEqual(analysis.fieldComparison);
    const inverted = engine.snapshot({ ...options, scalarField: { ...automatic,
      sample: p => ({ value: 20 - sample(p), support: { complete: true, cells: [], model: 'inverted' } }) } })
      .nearEndpointAnalysis;
    expect(inverted.hypotheses[0].connectors.fieldEvidence.regions.map(p => p.point))
      .toEqual(analysis.hypotheses[0].connectors.fieldEvidence.regions.map(p => p.point)); // No scalar-guided placement.
    expect(engine.snapshot({ ...options, scalarField: { ...automatic,
      autoProbes: { maxProbes: analysis.fieldSampling.automaticProbes } } }).nearEndpointAnalysis.fieldComparison)
      .toEqual(analysis.fieldComparison); // Exactly enough probe capacity is not exhaustion.
    const unsupported = engine.snapshot({ ...options, scalarField: { ...automatic,
      sample: () => ({ value: 12, support: { complete: false, cells: ['absent-cell'] } }) } }).nearEndpointAnalysis;
    expect(unsupported.hypotheses.every(h => h.connectors.fieldEvidence.status === 'unknown')).toBe(true);
    for (const scalar of [{ ...automatic, autoProbes: { maxProbes: 1 } },
      { ...automatic, sample }]) {
      const incomplete = engine.snapshot({ ...options, scalarField: scalar }).nearEndpointAnalysis;
      expect(incomplete.fieldComparison.connectors.status).not.toBe('distinguished-at-samples');
    }
    expect(analysis.selectedHypotheses).toEqual([]);
  });

  test('grid support withdrawal, change and restoration retract automatic evidence', () => {
    const grid = Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, (_, c) =>
      2 - (r - 2) ** 2 - (c - 2) ** 2));
    const source = new (require('../../core/conrec'))({ normalizePoles: false, normalizeAntimeridian: false })
      .computeSegments(grid, [0.3]);
    const target = source[0], moved = { ...target.p1, lon: target.p1.lon + 1e-6 };
    const engine = create(source.map(s => s === target ? { ...s, p1: moved } : s));
    const scalar = { sample: require('../../core/scalarGrid')(5, 5, (r, c) => grid[r][c]),
      autoProbes: true, valueTolerance: 1e-10, regionMode: 'bounded-above-union' };
    const opts = { ...options, nearEndpointRadius: 1.5e-6, scalarField: scalar };
    const before = engine.snapshot(opts).nearEndpointAnalysis;
    expect(before.fieldComparison.snapping.status).toBe('distinguished-at-samples');
    const bounded = { ...opts, scalarField: { ...scalar,
      context: { bounds: { minX: 0.1, maxX: 3.9, minY: 0.1, maxY: 3.9 }, maxCells: 16 } } };
    const complete = engine.snapshot(bounded).nearEndpointAnalysis;
    expect(complete.fieldComparison.snapping.status).toBe('distinguished-at-samples');
    const unqueried = grid[4][4];
    grid[4][4] = NaN;
    expect(engine.snapshot(opts).nearEndpointAnalysis.fieldComparison.snapping.status).toBe('distinguished-at-samples');
    expect(engine.snapshot(bounded).nearEndpointAnalysis.fieldComparison.snapping.status).toBe('unresolved');
    grid[4][4] = unqueried;
    expect(engine.snapshot(bounded).nearEndpointAnalysis.fieldComparison).toEqual(complete.fieldComparison);
    const supported = before.hypotheses.find(h => h.snapping.fieldEvidence.status === 'consistent-at-samples');
    expect(supported.snapping.fieldEvidence.dependencyCells.length).toBeGreaterThan(0);
    const [r, c] = supported.snapping.fieldEvidence.dependencyCells[0].split(',').map(Number), original = grid[r][c];
    grid[r][c] = NaN;
    const missing = engine.snapshot(opts).nearEndpointAnalysis;
    expect(missing.fieldComparison.snapping.status).toBe('unresolved');
    expect(missing.hypotheses.some(h => h.snapping.fieldEvidence.regions.some(p =>
      p.support.complete === false && p.support.cells.includes(`${r},${c}`)))).toBe(true);
    grid[r][c] = 100;
    expect(engine.snapshot(opts).nearEndpointAnalysis.fieldComparison.snapping.status).toBe('unresolved');
    grid[r][c] = original;
    expect(engine.snapshot(opts).nearEndpointAnalysis.fieldComparison).toEqual(before.fieldComparison);
    expect(engine.snapshot({ ...opts, contextComplete: false }).nearEndpointAnalysis.fieldComparison.snapping.status)
      .toBe('unresolved');
  });
});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
