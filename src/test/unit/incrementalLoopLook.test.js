const LoopLook = require('../../core/loopLook');
const IncrementalLoopLook = require('../../core/incrementalLoopLook');
const edge = (id, a, b, level = 10) => ({ id, level,
  p1: { lon: a[0], lat: a[1] }, p2: { lon: b[0], lat: b[1] } });
const triangle = (x = 0, level = 10) => [edge('a', [x, 0], [x + 3, 0], level),
  edge('b', [x + 3, 0], [x, 2], level), edge('c', [x, 2], [x, 0], level)];
const signature = result => ({
  candidates: result.candidates.map(r => [r.id, r.status]).sort(),
  residual: result.residualSegments.map(s => [s.id, s.status, [...s.sourceIds].sort()]).sort(),
});
const expectReplay = (result, sources, complete = false) => {
  const expected = new LoopLook().addSegments(sources.flat()).snapshot({ contextComplete: complete });
  expect(result.exploration.resourceLimited).toBe(false);
  expect(signature(result)).toEqual(signature(expected));
  expect(result.accounting).toEqual(expected.accounting);
};

test('waiting histories really persist and resume; unrelated updates do not rebuild them', () => {
  const t = triangle();
  const engine = new IncrementalLoopLook().replaceSource('path', t.slice(0, 1));
  const first = engine.snapshot();
  const waiting = first.incremental.versions.find(v => v.status === 'waiting-or-unresolved');
  expect(waiting).toBeDefined();

  const separate = triangle(20);
  const unrelated = engine.replaceSource('other', separate).snapshot();
  expectReplay(unrelated, [t.slice(0, 1), separate]);
  expect(unrelated.incremental.versions.some(v => v.id === waiting.id)).toBe(true);
  expect(unrelated.incremental.invalidatedVersions).toBe(0);
  expect(unrelated.incremental.recomputedComponents).toBe(1);

  const extended = engine.replaceSource('path', t.slice(0, 2)).snapshot();
  expectReplay(extended, [t.slice(0, 2), separate]);
  expect(extended.incremental.resumedVersionIds).toContain(waiting.id);
  expect(extended.incremental.versions.some(v => v.parentId === waiting.id)).toBe(true);

  const closed = engine.replaceSource('path', t).snapshot({ contextComplete: true });
  expectReplay(closed, [t, separate], true);
  expect(closed.rings).toHaveLength(2);
  const unchanged = engine.snapshot({ contextComplete: true });
  expect(unchanged.exploration.createdStates).toBe(0);
  expect(unchanged.incremental.recomputedComponents).toBe(0);
  expect(signature(unchanged)).toEqual(signature(closed));
});

test('late interior branch invalidates dependent histories and reopens accepted output', () => {
  const square = [edge('ab', [0, 0], [4, 0]), edge('bc', [4, 0], [3, 3]),
    edge('cd', [3, 3], [0, 2]), edge('da', [0, 2], [0, 0])];
  const engine = new IncrementalLoopLook().replaceSource('square', square);
  expect(engine.snapshot().rings).toHaveLength(1);
  const chord = [edge('chord', [4, 0], [0, 2])];
  const branched = engine.replaceSource('chord', chord).snapshot();
  expectReplay(branched, [square, chord]);
  expect(branched.incremental.invalidatedVersions).toBeGreaterThan(0);
  expect(branched.candidates).toHaveLength(3);
  expect(branched.rings).toHaveLength(0);
  const restored = engine.replaceSource('chord', []).snapshot();
  expectReplay(restored, [square]);
  expect(restored.rings).toHaveLength(1);
});

test('source withdrawal respects shared ownership and withdraws stale polygons', () => {
  const t = triangle();
  const engine = new IncrementalLoopLook().replaceSource('one', t).replaceSource('two', t);
  expect(engine.snapshot().rings).toHaveLength(1);
  const shared = engine.replaceSource('one', []).snapshot();
  expectReplay(shared, [t]);
  expect(shared.incremental.invalidatedVersions).toBe(0);
  const replacement = [edge('a', [0, 0], [3, 0]), edge('b', [3, 0], [0, 2]),
    edge('c', [0, 2], [0, 1e-12])];
  const open = engine.replaceSource('two', replacement).snapshot({ contextComplete: true });
  expectReplay(open, [replacement], true);
  expect(open.rings).toHaveLength(0);
  expect(open.residualSegments).toHaveLength(3);
  expectReplay(engine.replaceSource('two', []).snapshot(), []);
});

test('component merge, split, separate levels and invalid replacement preserve replay semantics', () => {
  const a = triangle(), b = triangle(12), upper = triangle(0, 11);
  const engine = new IncrementalLoopLook().replaceSource('a', a).replaceSource('b', b)
    .replaceSource('upper', upper);
  expectReplay(engine.snapshot(), [a, b, upper]);
  const bridge = [edge('bridge', [0, 0], [12, 0])];
  expectReplay(engine.replaceSource('bridge', bridge).snapshot(), [a, b, upper, bridge]);
  expectReplay(engine.replaceSource('bridge', []).snapshot(), [a, b, upper]);
  expect(() => engine.replaceSource('a', [...a.slice(0, 1), edge('bad', [NaN, 0], [1, 1])]))
    .toThrow('finite');
  expectReplay(engine.snapshot(), [a, b, upper]);
});

test('replacements before a snapshot discard stale queued work and retain zero-length diagnostics', () => {
  const t = triangle(), zero = [edge('zero', [7, 4], [7, 4])];
  const engine = new IncrementalLoopLook().replaceSource('ring', t)
    .replaceSource('ring', []).replaceSource('ring', t).replaceSource('zero', zero);
  const first = engine.snapshot();
  expectReplay(first, [t, zero]);
  expect(first.rings).toHaveLength(1);
  expect(first.residualSegments).toHaveLength(1);
  expectReplay(engine.replaceSource('zero', []).snapshot(), [t]);
  // Later updates must not mutate a previously published snapshot.
  expect(first.residualSegments).toHaveLength(1);
  expect(first.accounting.sourceEdges).toBe(4);
});

test('truncated exploration remains explicit and recovers after dependent input is removed', () => {
  const t = triangle();
  const engine = new IncrementalLoopLook({ maxStates: 1 }).replaceSource('ring', t);
  const limited = engine.snapshot();
  expect(limited.exploration.resourceLimited).toBe(true);
  expect(limited.rings).toHaveLength(0);
  expect(limited.residualSegments).toHaveLength(3);
  expect(limited.residualSegments.every(s => s.status === 'resource-limited')).toBe(true);
  const empty = engine.replaceSource('ring', []).snapshot();
  expect(empty.exploration.resourceLimited).toBe(false);
  expect(empty.candidates).toHaveLength(0);
  expect(empty.residualSegments).toHaveLength(0);
});

describe('persistent near reconstructions and scalar dependencies', () => {
  const setup = () => {
    const grid = Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, (_, c) =>
      2 - (r - 2) ** 2 - (c - 2) ** 2));
    const source = new (require('../../core/conrec'))({ normalizePoles: false, normalizeAntimeridian: false })
      .computeSegments(grid, [0.3]);
    const edges = source.map((s, i) => i ? s : { ...s, p1: { ...s.p1, lon: s.p1.lon + 1e-6 } });
    const sample = require('../../core/scalarGrid')(5, 5, (r, c) => grid[r][c]);
    const field = { sample, revision: 0, autoProbes: true, valueTolerance: 1e-10, regionMode: 'bounded-above-union' };
    const options = { contextComplete: true, nearEndpointRadius: 1.5e-6, compareNearEndpoints: true, scalarField: field };
    return { grid, edges, field, options, engine: new IncrementalLoopLook().replaceSource('input', edges) };
  };
  const withoutPersistence = analysis => {
    const { incremental, ...rest } = analysis;
    return { ...rest, hypotheses: rest.hypotheses.map(({ persistentId, componentHypotheses, ...h }) => h) };
  };
  const check = (engine, edges, options) => {
    const result = engine.snapshot(options).nearEndpointAnalysis;
    const replay = new LoopLook({ maxStates: engine.maxStates }).addSegments(edges).snapshot(options).nearEndpointAnalysis;
    expect(withoutPersistence(result)).toEqual(replay);
    expect(result.selectedHypotheses).toEqual([]);
    return result;
  };

  test('reuses hypotheses and only refreshes scalar queries dependent on notified cells', () => {
    const { grid, edges, field, options, engine } = setup();
    const first = check(engine, edges, options);
    expect(first.fieldComparison.snapping.status).toBe('distinguished-at-samples');
    expect(first.incremental.scalarReads).toBeGreaterThan(0);
    const ids = first.hypotheses.map(h => h.persistentId);
    const warm = check(engine, edges, options);
    expect(warm.hypotheses.map(h => h.persistentId)).toEqual(ids);
    expect(warm.incremental).toMatchObject({ createdHypotheses: 0, scalarReads: 0 });
    expect(warm.incremental.cacheHits).toBeGreaterThan(0);

    const original = grid[0][1];
    grid[0][1] = NaN;
    field.revision = 1;
    engine.invalidateScalarCells(['0,0', '0,1'], 1);
    const missing = check(engine, edges, options);
    expect(missing.fieldComparison.snapping.status).toBe('unresolved');
    expect(missing.hypotheses.map(h => h.persistentId)).toEqual(ids);
    expect(missing.incremental.invalidatedSamples).toBeGreaterThan(0);
    expect(missing.incremental.scalarReads).toBeGreaterThan(0);
    expect(missing.incremental.cacheHits).toBeGreaterThan(0);
    expect(first.fieldComparison.snapping.status).toBe('distinguished-at-samples');

    grid[0][1] = original;
    field.revision = 2;
    engine.invalidateScalarCells(['0,0', '0,1'], 2);
    const restored = check(engine, edges, options);
    expect(restored.fieldComparison).toEqual(first.fieldComparison);
    // Returned geometry/support are not aliases into persistent storage.
    restored.hypotheses[1].snapping.candidates[0].points[0].lon = 999;
    restored.hypotheses[1].snapping.fieldEvidence.boundary[0].support.cells.push('fake');
    check(engine, edges, options);
  });

  test('revision changes, sampler replacement, budgets and source withdrawal stay replay-equivalent', () => {
    const { grid, edges, field, options, engine } = setup();
    check(engine, edges, options);
    grid[0][1] = 100;
    field.revision++; // No notification: discard every cached scalar query.
    const refreshed = check(engine, edges, options);
    expect(refreshed.incremental.cacheHits).toBe(0);
    expect(refreshed.incremental.invalidatedSamples).toBeGreaterThan(0);
    field.sample = require('../../core/scalarGrid')(5, 5, (r, c) => grid[r][c]);
    expect(check(engine, edges, options).incremental.cacheHits).toBe(0);
    for (const override of [{ maxAssociationStates: 1 }, { contextComplete: false },
      { scalarField: { ...field, maxSamples: 1 } }, { nearEndpointRadius: 0 }])
      check(engine, edges, { ...options, ...override });
    engine.replaceSource('input', []);
    const withdrawn = check(engine, [], options);
    expect(withdrawn.incremental.invalidatedHypotheses).toBeGreaterThan(0);
    expect(withdrawn.incremental.cachedSamples).toBe(0);
    engine.replaceSource('input', edges);
    expect(check(engine, edges, options).incremental.createdHypotheses).toBeGreaterThan(0);
    expect(() => engine.invalidateScalarCells([null], 99)).toThrow();
    expect(() => engine.invalidateScalarCells([], field.revision)).toThrow();
    check(engine, edges, options);
  });

  test('unversioned fields refresh and area scans catch unqueried missing context with warm point caches', () => {
    const { grid, edges, field, options, engine } = setup();
    delete field.revision;
    check(engine, edges, options);
    expect(check(engine, edges, options).incremental.cacheHits).toBe(0);
    grid[0][1] = 100;
    expect(check(engine, edges, options).fieldComparison.snapping.status).toBe('unresolved');
    grid[0][1] = -3;
    field.revision = 0;
    field.context = { bounds: { minX: 0.1, maxX: 3.9, minY: 0.1, maxY: 3.9 }, maxCells: 16 };
    const complete = check(engine, edges, options);
    expect(complete.fieldComparison.snapping.status).toBe('distinguished-at-samples');
    grid[4][4] = NaN;
    field.revision = 1;
    engine.invalidateScalarCells(['3,3'], 1);
    const missing = check(engine, edges, options);
    expect(missing.incremental.scalarReads).toBe(0);
    expect(missing.fieldComparison.snapping.status).toBe('unresolved');
    grid[4][4] = -6;
    field.revision = 2;
    engine.invalidateScalarCells(['3,3'], 2);
    expect(check(engine, edges, options).fieldComparison).toEqual(complete.fieldComparison);
  });

  test('local replacements, arrivals, merges and splits preserve unrelated reconstruction IDs', () => {
    const broken = x => [edge('a', [x, 0], [x + 3, 0]), edge('b', [x + 3, 0], [x, 2]),
      edge('c', [x, 2], [x, 0.01])];
    let a = broken(0);
    const b = broken(10), other = broken(30);
    const engine = new IncrementalLoopLook().replaceSource('a', a).replaceSource('b', b);
    const options = { contextComplete: true, nearEndpointRadius: 0.04, compareNearEndpoints: true };
    const before = check(engine, [...a, ...b], options);
    const components = result => result.hypotheses[0].componentHypotheses;
    const bPart = components(before).find(c => c.sourceSegmentIds.some(id => id.includes('[10,0]')));
    expect(components(before)).toHaveLength(2);
    a = [a[0], edge('b', [3, 0], [-1, 2]), edge('c', [-1, 2], [0, 0.01])];
    engine.replaceSource('a', a);
    const replaced = check(engine, [...a, ...b], options);
    expect(components(replaced)).toContainEqual(bPart);
    expect(replaced.incremental).toMatchObject({ retainedComponents: 1, createdComponents: 1, invalidatedComponents: 1 });
    engine.replaceSource('other', other);
    const arrived = check(engine, [...a, ...b, ...other], options);
    expect(arrived.incremental.retainedComponents).toBe(2);
    expect(components(arrived)).toContainEqual(bPart);
    const otherPart = components(arrived).find(c => c.sourceSegmentIds.some(id => id.includes('[30,0]')));
    const bridge = [edge('bridge', [0, 0], [10, 0])];
    engine.replaceSource('bridge', bridge);
    const merged = check(engine, [...a, ...b, ...other, ...bridge], options);
    expect(components(merged)).toHaveLength(2);
    expect(components(merged)).toContainEqual(otherPart);
    engine.replaceSource('bridge', []);
    const split = check(engine, [...a, ...b, ...other], options);
    expect(components(split)).toHaveLength(3);
    expect(components(split)).toContainEqual(otherPart);
    expect(before.hypotheses[0].componentHypotheses).toHaveLength(2);
  });

  test('near proposals group disconnected exact components even in the no-association hypothesis', () => {
    const edges = [edge('a', [0, 0], [2, 0]), edge('b', [2.02, 0.01], [4, 1]),
      edge('separate-level', [2, 0], [2.02, 0.01], 11)];
    const engine = new IncrementalLoopLook().replaceSource('input', edges);
    const options = { contextComplete: true, nearEndpointRadius: 0.04, compareNearEndpoints: true };
    const joined = check(engine, edges, options);
    expect(joined.hypotheses[0].componentHypotheses.map(c => c.sourceSegmentIds.length).sort()).toEqual([1, 2]);
    const separate = joined.hypotheses[0].componentHypotheses.find(c => c.sourceSegmentIds.length === 1);
    const split = check(engine, edges, { ...options, nearEndpointRadius: 0 });
    expect(split.hypotheses[0].componentHypotheses).toHaveLength(3);
    expect(split.hypotheses[0].componentHypotheses).toContainEqual(separate);
    check(engine, edges, { ...options, maxAssociationStates: 1 });
    check(engine, edges, options);
  });

  test('nested disconnected rings reuse geometry but recompute global region evidence', () => {
    const square = size => {
      const v = [[-size, -size], [size, -size], [size, size], [-size, size], [-size, -size]];
      return v.slice(1).map((p, i) => edge(`s-${size}-${i}`, v[i], p, 0));
    };
    const outer = square(3), inner = square(1);
    const engine = new IncrementalLoopLook().replaceSource('outer', outer);
    const options = { contextComplete: true, compareNearEndpoints: true, scalarField: {
      valueTolerance: 1e-10, regionMode: 'bounded-above-even-odd',
      sample: ({ lon: x, lat: y }) => Math.min(3 - Math.max(Math.abs(x), Math.abs(y)),
        Math.max(Math.abs(x), Math.abs(y)) - 1),
      witnesses: [[0, 0], [2, 0], [4, 0]].map(([lon, lat]) => ({ point: { lon, lat }, level: 0 })) } };
    const before = check(engine, outer, options);
    expect(before.hypotheses[0].connectors.fieldEvidence.status).toBe('contradicted');
    const outerPart = before.hypotheses[0].componentHypotheses[0];
    engine.replaceSource('inner', inner);
    const annulus = check(engine, [...outer, ...inner], options);
    expect(annulus.hypotheses[0].componentHypotheses).toContainEqual(outerPart);
    expect(annulus.hypotheses[0].connectors.fieldEvidence.status).toBe('consistent-at-samples');
    engine.replaceSource('inner', []);
    expect(check(engine, outer, options).hypotheses[0].connectors.fieldEvidence.status).toBe('contradicted');
  });

  test('component reuse cannot convert the global traversal budget into per-component budgets', () => {
    const edges = [...triangle(), ...triangle(20)];
    for (const maxStates of [1, 3, 4, 100]) {
      const engine = new IncrementalLoopLook({ maxStates }).replaceSource('input', edges);
      const options = { contextComplete: true, compareNearEndpoints: true };
      const first = check(engine, edges, options);
      expect(first.incremental.globalBudgetFallbacks).toBe(maxStates < 4 ? 1 : 0);
      check(engine, edges, options);
    }
  });

  test('provisional reconstruction is separate, retractable and withheld without its evidence safeguards', () => {
    const { grid, edges, field, options, engine } = setup();
    field.context = { bounds: { minX: 0.1, maxX: 3.9, minY: 0.1, maxY: 3.9 }, maxCells: 16 };
    const opts = { ...options, provisionalMode: 'snapping' };
    const first = engine.snapshot(opts), publication = first.provisionalPublication;
    expect(publication.status).toBe('provisional');
    expect(publication.features).toHaveLength(1);
    expect(publication.emittedIds).toHaveLength(1);
    expect(publication.features[0].properties.scientificStatus).toBe('sampled-supported-not-verified');
    expect(first.rings).toEqual(new LoopLook().addSegments(edges).snapshot().rings);
    expect(first.nearEndpointAnalysis.selectedHypotheses).toEqual([]);
    expect(engine.snapshot(opts).provisionalPublication.retainedIds).toEqual(publication.emittedIds);
    const original = grid[4][4];
    grid[4][4] = NaN; field.revision = 1;
    engine.invalidateScalarCells(['3,3'], 1);
    const missing = engine.snapshot(opts).provisionalPublication;
    expect(missing.features).toEqual([]);
    expect(missing.retractedIds).toEqual(publication.emittedIds);
    grid[4][4] = original; field.revision = 2;
    engine.invalidateScalarCells(['3,3'], 2);
    expect(engine.snapshot(opts).provisionalPublication.emittedIds).toEqual(publication.emittedIds);
    for (const override of [{ contextComplete: false }, { maxAssociationStates: 1 },
      { scalarField: { ...field, context: undefined } }, { scalarField: { ...field, maxSamples: 1 } },
      { provisionalMode: undefined }, { compareNearEndpoints: false }]) {
      const result = engine.snapshot({ ...opts, ...override });
      expect(result.provisionalPublication.features).toEqual([]);
      expect(result.provisionalPublication.retractedIds).toEqual(publication.emittedIds);
      expect(engine.snapshot(opts).provisionalPublication.emittedIds).toEqual(publication.emittedIds);
    }
    engine.replaceSource('input', []);
    expect(engine.snapshot(opts).provisionalPublication.retractedIds).toEqual(publication.emittedIds);
    expect(publication.features).toHaveLength(1);
  });
});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
