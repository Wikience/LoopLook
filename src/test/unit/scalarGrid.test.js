const scalarGrid = require('../../core/scalarGrid');

test('independent asymmetric centre-triangle interpolation records actual cell samples', () => {
  const grid = [[2, 8], [12, 30]], sample = scalarGrid(2, 2, (r, c) => grid[r][c]);
  // Corner mean is 13; weights derived independently for each triangle.
  for (const [x, y, expected, triangle] of [[0.7, 0.1, 7.8, 0], [0.9, 0.6, 20, 1],
    [0.4, 0.9, 17.6, 2], [0.1, 0.4, 7.2, 3]]) {
    const result = sample({ lon: x, lat: y });
    expect(result.value).toBeCloseTo(expected, 12);
    expect(result.support).toMatchObject({ complete: true, cells: ['0,0'], triangle });
    expect(result.support.samples.map(s => [s.row, s.column, s.value]))
      .toEqual([[0, 0, 2], [0, 1, 8], [1, 1, 30], [1, 0, 12]]);
  }
  expect(sample({ lon: 0.5, lat: 0.5 }).value).toBe(13);
  expect(sample({ lon: 1, lat: 1 }).value).toBe(30);
});

test('missing and replaced samples are read afresh, while zero remains finite', () => {
  const grid = [[0, 8], [12, 30]], sample = scalarGrid(2, 2, (r, c) => grid[r][c]);
  expect(sample({ lon: 0, lat: 0 }).value).toBe(0);
  grid[1][1] = NaN;
  expect(sample({ lon: 0.2, lat: 0.1 })).toMatchObject({ value: null,
    support: { complete: false, cells: ['0,0'], reason: 'missing-grid-samples' } });
  grid[1][1] = 10;
  expect(sample({ lon: 0.5, lat: 0.5 }).value).toBe(7.5);
});

test('grid-edge cell ownership is deterministic and out-of-domain points are unsupported', () => {
  const sample = scalarGrid(3, 4, (r, c) => r * 10 + c);
  expect(sample({ lon: 1, lat: 1 }).support.cells).toEqual(['1,1']);
  expect(sample({ lon: 3, lat: 2 }).support.cells).toEqual(['1,2']);
  for (const point of [{ lon: -1e-8, lat: 1 }, { lon: 3 + 1e-8, lat: 1 }, { lon: 1, lat: NaN }])
    expect(sample(point)).toMatchObject({ value: null, support: { complete: false, reason: 'outside-grid' } });
  expect(() => scalarGrid(1, 4, () => 0)).toThrow();
});

test('area certificates include both sides of integer boundaries and bound cell reads', () => {
  let reads = 0;
  const sample = scalarGrid(6, 7, () => { reads++; return 0; });
  const box = { minX: 2, maxX: 3, minY: 1, maxY: 2 };
  expect(sample.certifyRegion(box, 9)).toEqual({ complete: true,
    cells: ['0,1', '0,2', '0,3', '1,1', '1,2', '1,3', '2,1', '2,2', '2,3'],
    reason: 'finite-bounded-grid-area' });
  expect(reads).toBe(36);
  reads = 0;
  expect(sample.certifyRegion(box, 8)).toMatchObject({ complete: false, reason: 'context-cell-budget' });
  expect(reads).toBe(32);
  reads = 0;
  expect(sample.certifyRegion({ ...box, maxX: 6 })).toMatchObject({ complete: false, reason: 'open-domain-boundary' });
  expect(reads).toBe(0);
  expect(() => sample.certifyRegion({ ...box, minX: NaN })).toThrow();
  expect(() => sample.certifyRegion(box, 0)).toThrow();
});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
