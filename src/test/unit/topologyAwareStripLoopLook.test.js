const Builder = require('../../algorithms/tiled/topology-aware-strip');
const Conrec = require('../../core/conrec');
const Replay = require('../../core/loopLook');

const key = s => JSON.stringify([s.level, ...[s.p1, s.p2]
  .map(p => JSON.stringify([p.lon, p.lat])).sort()]);
const signature = r => ({ candidates: r.candidates.map(c => [c.id, c.status, c.provisional]).sort(),
  residual: r.residualSegments.map(s => [s.id, s.status]).sort() });
const grid = Array.from({ length: 7 }, (_, r) => Array.from({ length: 9 }, (_, c) =>
  (r - 2.3) ** 2 + (c - 4.1) ** 2));
const levels = [3.7, 9.3];
const coverage = { minTileI: 0, maxTileI: 2, minTileJ: 0, maxTileJ: 2 };
const tile = (data, i, j) => data.slice(i * 3, i * 3 + 3).map(row => row.slice(j * 3, j * 3 + 3));

function compare(builder, available, complete) {
  const masked = grid.map((row, r) => row.map((_, c) => {
    const data = available.get(`${Math.floor(r / 3)},${Math.floor(c / 3)}`);
    return data?.[r % 3]?.[c % 3] ?? NaN;
  }));
  const expectedSegments = new Conrec({ normalizePoles: false, normalizeAntimeridian: false })
    .computeSegments(masked, levels);
  const expected = new Replay().addSegments(expectedSegments).snapshot({ contextComplete: complete });
  const actual = builder.getLoopLookSnapshot();
  expect(signature(actual)).toEqual(signature(expected));
  expect(actual.accounting).toEqual(expected.accounting);
  const geojson = builder.getIsolinesAsGeoJSON();
  const edges = new Set();
  for (const f of geojson.features) {
    const line = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates;
    for (let n = 1; n < line.length; n++) edges.add(key({ level: f.properties.level,
      p1: { lon: line[n - 1][0], lat: line[n - 1][1] }, p2: { lon: line[n][0], lat: line[n][1] } }));
  }
  expect([...edges].sort()).toEqual([...new Set(expectedSegments.map(key))].sort());
  expect(geojson.metadata.coverage.contextComplete).toBe(complete);
  expect(actual.exploration.resourceLimited).toBe(false);
  return actual;
}

test('opt-in tile arrivals match supported full-grid cells, including one-row partial tiles', () => {
  const finals = [];
  const order = [[1, 1], [0, 0], [2, 2], [0, 2], [2, 0], [1, 0], [0, 1], [1, 2], [2, 1]];
  for (const arrivals of [order, order.slice().reverse()]) {
    const builder = new Builder(levels, 3, { assemblyMode: 'looplook', expectedTileCoverage: coverage });
    const available = new Map();
    for (const [i, j] of arrivals) {
      const data = tile(grid, i, j);
      available.set(`${i},${j}`, data); builder.addTile(i, j, data);
      compare(builder, available, available.size === 9);
    }
    finals.push(signature(builder.getLoopLookSnapshot()));
    expect(builder.getLoopLookSnapshot().rings.length).toBeGreaterThan(0);
  }
  expect(finals[0]).toEqual(finals[1]);
});

test('tile replacement and eviction withdraw stale halo segments and restore exact output', () => {
  const builder = new Builder(levels, 3, { assemblyMode: 'looplook', expectedTileCoverage: coverage });
  const available = new Map();
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const data = tile(grid, i, j); available.set(`${i},${j}`, data); builder.addTile(i, j, data);
  }
  const before = compare(builder, available, true);
  const changed = tile(grid, 1, 1).map(row => row.map(() => 100));
  changed[0][1] = NaN;
  available.set('1,1', changed); builder.addTile(1, 1, changed);
  compare(builder, available, true);
  available.delete('1,1'); builder.removeTile(1, 1);
  const missing = compare(builder, available, false);
  expect(missing.rings.every(r => r.provisional)).toBe(true);
  available.set('1,1', tile(grid, 1, 1)); builder.addTile(1, 1, available.get('1,1'));
  expect(signature(compare(builder, available, true))).toEqual(signature(before));
  builder.addTile(1, 1, available.get('1,1'));
  expect(compare(builder, available, true).exploration.createdStates).toBe(0);
});

test('late tile context withdraws an accepted ring when shared-edge alternatives emerge', () => {
  const field = Array.from({ length: 7 }, (_, r) => Array.from({ length: 7 }, (_, c) =>
    Math.max(2 - (r - 2) ** 2 - (c - 2) ** 2, 2 - (r - 4) ** 2 - (c - 4) ** 2)));
  const builder = new Builder([0], 3, { assemblyMode: 'looplook', expectedTileCoverage: coverage });
  for (const [i, j] of [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1]])
    builder.addTile(i, j, tile(field, i, j));
  const earlier = builder.getLoopLookSnapshot();
  expect(earlier.rings).toHaveLength(1);
  expect(earlier.rings[0].provisional).toBe(true);
  for (const [i, j] of [[1, 2], [2, 0], [2, 1], [2, 2]])
    builder.addTile(i, j, tile(field, i, j));
  const final = builder.getLoopLookSnapshot();
  expect(final.candidates).toHaveLength(3);
  expect(final.candidates.every(c => c.status === 'conflicting')).toBe(true);
  expect(final.rings).toHaveLength(0);
  expect(final.residualSegments).toHaveLength(final.accounting.sourceEdges);
  expect(final.accounting.missingEdges).toBe(0);
  expect(earlier.rings).toHaveLength(1);
});

test('unknown coverage stays provisional and incompatible extraction conventions are rejected', () => {
  const builder = new Builder(levels, 3, { assemblyMode: 'looplook' });
  builder.addTile(0, 0, tile(grid, 0, 0));
  expect(builder.getIsolinesAsGeoJSON().metadata.coverage.status).toBe('unknown');
  expect(builder.getLoopLookSnapshot().contextComplete).toBe(false);
  for (const extra of [{ halo: 0 }, { useClampedMissingHalo: true }, { wrapLongitude: true }])
    expect(() => new Builder(levels, 3, { assemblyMode: 'looplook', ...extra })).toThrow();
});

test.each([true, 'bounded-side'])('optional evidence (%s) follows tile arrivals, eviction and restoration without added geometry', scalarSelection => {
  const evidence = { scalarSelection, nearEndpointRadius: 0.04,
    compareNearEndpoints: true, maxAssociationStates: 8, provisionalMode: 'snapping',
    scalarField: { sample: () => ({ value: null, support: { complete: false, cells: [], reason: 'unavailable' } }),
      autoProbes: true, valueTolerance: 1e-10 } };
  const builder = new Builder(levels, 3, { assemblyMode: 'looplook', expectedTileCoverage: coverage, ...evidence });
  const loaded = new Map();
  const check = () => {
    const masked = grid.map((row, r) => row.map((_, c) =>
      loaded.get(`${Math.floor(r / 3)},${Math.floor(c / 3)}`)?.[r % 3]?.[c % 3] ?? NaN));
    const segments = new Conrec({ normalizePoles: false, normalizeAntimeridian: false }).computeSegments(masked, levels);
    const actual = builder.getLoopLookSnapshot();
    const expected = new Replay().addSegments(segments).snapshot({ ...evidence, contextComplete: loaded.size === 9 });
    expect(signature(actual)).toEqual(signature(expected));
    expect(actual.evidence).toEqual(expected.evidence);
    expect(actual.accounting).toEqual(expected.accounting);
    expect(actual.nearEndpointAnalysis.hypotheses.map(h => h.associationIds))
      .toEqual(expected.nearEndpointAnalysis.hypotheses.map(h => h.associationIds));
    expect(actual.nearEndpointAnalysis.fieldComparison).toEqual(expected.nearEndpointAnalysis.fieldComparison);
    expect(actual.nearEndpointAnalysis.fieldSampling).toEqual(expected.nearEndpointAnalysis.fieldSampling);
    expect(actual.nearEndpointAnalysis.selectedHypotheses).toHaveLength(0);
    expect(builder.getProvisionalReconstructions().features).toEqual([]);
    expect(builder.getProvisionalReconstructions().metadata.status).toBe('withheld');
    expect(builder.getIsolinesAsGeoJSON().metadata.loopLook.evidence).toEqual(actual.evidence);
  };
  for (const [i, j] of [[2, 2], [0, 1], [1, 0], [0, 0], [2, 1], [1, 2], [0, 2], [2, 0], [1, 1]]) {
    const data = tile(grid, i, j);
    loaded.set(`${i},${j}`, data); builder.addTile(i, j, data); check();
  }
  loaded.delete('1,1'); builder.removeTile(1, 1); check();
  loaded.set('1,1', tile(grid, 1, 1)); builder.addTile(1, 1, tile(grid, 1, 1)); check();
});

test('scalar notifications invalidate the published tile snapshot and tile replacement refreshes versioned evidence', () => {
  const scalarRows = grid.map(row => row.slice());
  const field = { revision: 0, sample: require('../../core/scalarGrid')(7, 9, (r, c) => scalarRows[r][c]),
    valueTolerance: 1e-10, regionMode: 'bounded-below-union',
    witnesses: [{ point: { lon: 4, lat: 2 }, level: 3.7 }] };
  const builder = new Builder([3.7], 9, { assemblyMode: 'looplook', compareNearEndpoints: true,
    expectedTileCoverage: { minTileI: 0, maxTileI: 0, minTileJ: 0, maxTileJ: 0 }, scalarField: field });
  builder.addTile(0, 0, grid);
  const first = builder.getLoopLookSnapshot();
  const evidence = result => result.nearEndpointAnalysis.hypotheses[0].connectors.fieldEvidence.status;
  expect(evidence(first)).toBe('consistent-at-samples');
  const revision = first.nearEndpointAnalysis.incremental.scalarRevision;
  scalarRows[2][4] = NaN;
  builder.invalidateScalarCells(['1,3', '1,4', '2,3', '2,4'], revision + 1);
  const missing = builder.getLoopLookSnapshot();
  expect(evidence(missing)).toBe('unknown');
  expect(evidence(first)).toBe('consistent-at-samples');
  scalarRows[2][4] = grid[2][4];
  builder.invalidateScalarCells(['1,3', '1,4', '2,3', '2,4'], revision + 2);
  expect(evidence(builder.getLoopLookSnapshot())).toBe('consistent-at-samples');
  scalarRows[2][4] = NaN;
  builder.addTile(0, 0, grid); // Same contours, changed scalar availability.
  const replaced = builder.getLoopLookSnapshot();
  expect(evidence(replaced)).toBe('unknown');
  expect(replaced.nearEndpointAnalysis.incremental.scalarReads).toBeGreaterThan(0);
  expect(signature(replaced)).toEqual(signature(first));
});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
