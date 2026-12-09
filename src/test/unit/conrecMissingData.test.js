const Conrec = require('../../core/conrec');
const TopologyAwareStripBuilder = require('../../algorithms/tiled/topology-aware-strip');

describe('CONREC extraction', () => {
  test.each([2, -2])('retains an on-level edge with third vertices on either side (%s)', value => {
    const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
    const segments = conrec.computeSegments([[0, 0], [value, value]], [0]);

    expect(segments).toHaveLength(1);
    expect([segments[0].p1, segments[0].p2]).toEqual([
      { lat: 0, lon: 0 }, { lat: 0, lon: 1 },
    ]);
  });

  test.each([1, 0.00005, 0.000001, -0.000001])('preserves a linear crossing when scalar values are scaled by %s', scale => {
    const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
    // The field is scale * (4*x - 1), so its zero set is x = 1/4.
    const segments = conrec.computeSegments([[-scale, 3 * scale], [-scale, 3 * scale]], [0]);
    expect(segments).toHaveLength(3);
    const intervals = segments.map(({ p1, p2 }) => {
      expect(p1.lon).toBeCloseTo(0.25, 12);
      expect(p2.lon).toBeCloseTo(0.25, 12);
      return [Math.min(p1.lat, p2.lat), Math.max(p1.lat, p2.lat)];
    }).sort((a, b) => a[0] - b[0]);
    const expected = [[0, 0.25], [0.25, 0.75], [0.75, 1]];
    intervals.forEach((interval, i) => interval.forEach((value, j) => {
      expect(value).toBeCloseTo(expected[i][j], 12);
    }));
  });

  test.each([[[0, 1], [1, 1]], [[0, 0], [0, 0]]])('does not emit point-only or fully flat intersections', (...rows) => {
    const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
    expect(conrec.computeSegments(rows, [0])).toEqual([]);
  });

  test('skips cells with missing values instead of treating missing as zero', () => {
    const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
    const segments = conrec.computeSegments([
      [0, 2],
      [2, NaN],
    ], [1]);

    expect(segments).toHaveLength(0);
    expect(conrec.getStats().processedCells).toBe(1);
    expect(conrec.getStats().skippedMissingCells).toBe(1);
  });

  test('topology-aware strip preserves missing tile values as NaN', () => {
    const builder = new TopologyAwareStripBuilder([1], 2);
    builder.addTile(0, 0, [
      [0, 2],
      [2, NaN],
    ]);

    expect(Number.isNaN(builder.tiles.get('0,0').data[1][1])).toBe(true);
  });
});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
