const FullGridPolygonReference = require('../../algorithms/standard/full-grid-polygon-reference');
const Conrec = require('../../core/conrec');

function segment(id, p1, p2, level = 10) {
  return { id, p1, p2, level };
}

describe('FullGridPolygonReference', () => {
  test('pairs touching above-level lobes consistently without losing or repairing edges', () => {
    const grid = Array.from({ length: 9 }, (_, r) => Array.from({ length: 9 }, (_, c) =>
      Math.max(0, 3 - Math.min(Math.abs(r - 4) + Math.abs(c - 2), Math.abs(r - 4) + Math.abs(c - 6)))));
    const options = { normalizePoles: false, normalizeAntimeridian: false };
    const segments = new Conrec(options).computeSegments(grid, [1]);
    const reversed = segments.map(s => ({ ...s, p1: s.p2, p2: s.p1, aboveLeft: !s.aboveLeft }));
    const atJunction = segments.findIndex(s => [s.p1, s.p2].some(p => p.lat === 4 && p.lon === 4));
    for (const input of [segments, [...segments].reverse(), reversed,
      [...segments.slice(atJunction), ...segments.slice(0, atJunction)]]) {
      const reference = new FullGridPolygonReference([1], { continuationRule: 'high-left', mu: 0 });
      const result = reference.buildFromSegments(input);
      expect(result.polygons).toHaveLength(2);
      expect(result.unclosed).toHaveLength(0);
      expect(result.discarded).toHaveLength(0);
      expect(result.metadata.repairedPolygons).toBe(0);
      expect(result.polygons.reduce((n, p) => n + p.segmentIds.length, 0)).toBe(result.metadata.uniqueSegments);
      const centres = result.polygons.map(p => {
        expect(p.points).toHaveLength(17);
        expect(p.points[0]).toEqual(p.points.at(-1));
        expect(new Set(p.points.slice(0, -1).map(q => JSON.stringify(q))).size).toBe(16);
        const centre = Math.min(...p.points.map(q => q.lon)) + 2;
        for (const q of p.points) expect(Math.abs(q.lat - 4) + Math.abs(q.lon - centre)).toBe(2);
        return centre;
      });
      expect(centres.sort((a, b) => a - b)).toEqual([2, 6]);
    }
  });

  test('retains unsupported junctions as ambiguous diagnostic lines rather than repairing them', () => {
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 2 }, { lat: 1, lon: 1 },
      { lat: 0, lon: 0 }, { lat: 0, lon: -2 }, { lat: -1, lon: -1 }, { lat: 0, lon: 0 }];
    const segments = points.slice(1).map((p, i) => segment(i, points[i], p));
    const reference = new FullGridPolygonReference([10], {
      continuationRule: 'high-left', mu: 100, includeUnclosedLineStrings: true,
    });
    const result = reference.buildFromSegments(segments);
    expect(result.polygons).toHaveLength(0);
    expect(result.discarded).toHaveLength(0);
    expect(result.unclosed.reduce((n, p) => n + p.segmentIds.length, 0)).toBe(6);
    for (const feature of reference.referenceToGeoJSON(result, 1).features) {
      expect(feature.geometry.type).toBe('LineString');
      expect(feature.properties.ambiguous).toBe(true);
      expect(feature.properties.closureType).toBe('unresolved_junction_part');
    }
  });

  test('scales the paper repair threshold with grid spacing and permits explicit override', () => {
    const reference = new FullGridPolygonReference([10], { gridResolution: 0.25 });

    expect(reference.mu).toBeCloseTo(Math.SQRT2 * 0.25);
    expect(reference.muSource).toBe('paper_default_sqrt2_grid_resolution');
    expect(new FullGridPolygonReference([10], { mu: 0 }).mu).toBe(0);
  });

  test('assembles each exact shared edge once without merging nearby edges or levels', () => {
    const square = [
      segment('ab', { lat: 0, lon: 0 }, { lat: 0, lon: 2 }),
      segment('bc', { lat: 0, lon: 2 }, { lat: 1, lon: 2 }),
      segment('cd', { lat: 1, lon: 2 }, { lat: 1, lon: 0 }),
      segment('da', { lat: 1, lon: 0 }, { lat: 0, lon: 0 }),
    ];
    const duplicate = segment('shared-ab', square[0].p2, square[0].p1);
    const nearby = square.map(s => segment(`near-${s.id}`,
      { lat: s.p1.lat + 1e-8, lon: s.p1.lon }, { lat: s.p2.lat + 1e-8, lon: s.p2.lon }));
    const otherLevel = square.map(s => ({ ...s, id: `other-${s.id}`, level: 20 }));
    for (const input of [[duplicate, ...square, ...nearby, ...otherLevel],
      [...otherLevel, ...nearby, ...square, duplicate].reverse()]) {
      const result = new FullGridPolygonReference([10, 20], { epsilon: 1e-10, mu: 0 }).buildFromSegments(input);
      expect(result.polygons).toHaveLength(3);
      expect(result.unclosed).toHaveLength(0);
      expect(result.discarded).toHaveLength(0);
      expect(result.polygons.map(p => p.points.length)).toEqual([5, 5, 5]);
      expect(result.metadata.inputSegments).toBe(13);
      expect(result.metadata.uniqueSegments).toBe(12);
      expect(result.metadata.duplicateSegments).toBe(1);
    }
  });

  test('preserves the analytic diamond when extraction repeats shared on-level edges', () => {
    const result = new FullGridPolygonReference([0], {
      mu: 0, conrecOptions: { normalizePoles: false, normalizeAntimeridian: false },
    }).generateReference([[2, 0, 2], [0, -2, 0], [2, 0, 2]]);

    expect(result.polygons).toHaveLength(1);
    expect(result.unclosed).toHaveLength(0);
    expect(result.discarded).toHaveLength(0);
    const points = result.polygons[0].points;
    expect(points).toHaveLength(9);
    expect(points[0]).toEqual(points.at(-1));
    for (const p of points) expect(Math.abs(p.lat - 1) + Math.abs(p.lon - 1)).toBe(1);
    expect(result.metadata.multiCandidateDecisionCount).toBe(0);
    expect(result.metadata.duplicateSegments).toBe(8);
  });

  test('assembles naturally closed polygon from connected segments', () => {
    const reference = new FullGridPolygonReference([10], { epsilon: 1e-6, mu: 0.25 });
    const result = reference.buildFromSegments([
      segment('ab', { lat: 0, lon: 0 }, { lat: 0, lon: 1 }),
      segment('bc', { lat: 0, lon: 1 }, { lat: 1, lon: 1 }),
      segment('cd', { lat: 1, lon: 1 }, { lat: 1, lon: 0 }),
      segment('da', { lat: 1, lon: 0 }, { lat: 0, lon: 0 }),
    ]);

    expect(result.polygons).toHaveLength(1);
    expect(result.polygons[0].closureType).toBe('natural_closed_polygon');
    expect(result.polygons[0].repaired).toBe(false);
    expect(result.unclosed).toHaveLength(0);
    expect(result.metadata.naturalClosedPolygons).toBe(1);
    expect(result.metadata.repairedPolygons).toBe(0);
  });

  test('repairs an unclosed part by closing endpoints within mu', () => {
    const reference = new FullGridPolygonReference([10], { epsilon: 1e-6, mu: 1.1 });
    const result = reference.buildFromSegments([
      segment('ab', { lat: 0, lon: 0 }, { lat: 0, lon: 1 }),
      segment('bc', { lat: 0, lon: 1 }, { lat: 1, lon: 1 }),
      segment('da', { lat: 1, lon: 0 }, { lat: 0, lon: 0 }),
    ]);

    expect(result.polygons).toHaveLength(1);
    expect(result.polygons[0].closureType).toBe('repaired_glue_u_polygon');
    expect(result.polygons[0].repaired).toBe(true);
    expect(result.polygons[0].repairDistance).toBeCloseTo(1);
    expect(result.metadata.repairedPolygons).toBe(1);
  });

  test('keeps unclosed parts when endpoints are outside mu', () => {
    const reference = new FullGridPolygonReference([10], { epsilon: 1e-6, mu: 0.25 });
    const result = reference.buildFromSegments([
      segment('ab', { lat: 0, lon: 0 }, { lat: 0, lon: 1 }),
      segment('bc', { lat: 0, lon: 1 }, { lat: 1, lon: 1 }),
      segment('da', { lat: 1, lon: 0 }, { lat: 0, lon: 0 }),
    ]);

    expect(result.polygons).toHaveLength(0);
    expect(result.unclosed).toHaveLength(1);
    expect(result.unclosed[0].closureType).toBe('unclosed_part');
    expect(result.metadata.unclosedParts).toBe(1);
  });

  test('marks repaired polygons ambiguous when several repair candidates exist', () => {
    const reference = new FullGridPolygonReference([10], { epsilon: 1e-6, mu: 1.1 });
    const result = reference.buildFromSegments([
      segment('ab', { lat: 0, lon: 0 }, { lat: 0, lon: 1 }),
      segment('bc', { lat: 0, lon: 1 }, { lat: 1, lon: 1 }),
      segment('da', { lat: 1, lon: 0 }, { lat: 0, lon: 0 }),
      segment('xa', { lat: 1, lon: 0.1 }, { lat: 0, lon: 0 }),
    ]);

    expect(result.polygons).toHaveLength(1);
    expect(result.polygons[0].ambiguous).toBe(true);
    expect(result.metadata.multiCandidateDecisionCount).toBe(1);
  });

  test('exports closed output as GeoJSON polygons with closure metadata', () => {
    const reference = new FullGridPolygonReference([10], { epsilon: 1e-6, mu: 0.25 });
    const result = reference.buildFromSegments([
      segment('ab', { lat: 0, lon: 0 }, { lat: 0, lon: 1 }),
      segment('bc', { lat: 0, lon: 1 }, { lat: 1, lon: 1 }),
      segment('cd', { lat: 1, lon: 1 }, { lat: 1, lon: 0 }),
      segment('da', { lat: 1, lon: 0 }, { lat: 0, lon: 0 }),
    ]);

    const geojson = reference.referenceToGeoJSON(result, 1);

    expect(geojson.features).toHaveLength(1);
    expect(geojson.features[0].geometry.type).toBe('Polygon');
    expect(geojson.features[0].properties.closureType).toBe('natural_closed_polygon');
    expect(geojson.metadata.algorithm).toBe('full-grid-polygon-reference');
  });

  test('matches antimeridian endpoints when longitude wrapping is enabled', () => {
    const reference = new FullGridPolygonReference([10], {
      epsilon: 1e-6,
      mu: 0.25,
      wrapLongitude: true,
      minLongitude: 0,
      longitudePeriod: 360,
    });
    const result = reference.buildFromSegments([
      segment('ab', { lat: 0, lon: 360 }, { lat: 1, lon: 360 }),
      segment('bc', { lat: 1, lon: 360 }, { lat: 1, lon: 10 }),
      segment('cd', { lat: 1, lon: 10 }, { lat: 0, lon: 10 }),
      segment('da', { lat: 0, lon: 10 }, { lat: 0, lon: 0 }),
    ]);

    expect(result.polygons).toHaveLength(1);
    expect(result.polygons[0].closureType).toBe('natural_closed_polygon');
    expect(result.unclosed).toHaveLength(0);
  });

  test('unwraps wrapped output longitudes to avoid long display edges', () => {
    const reference = new FullGridPolygonReference([10], {
      epsilon: 1e-6,
      mu: 0.25,
      wrapLongitude: true,
      minLongitude: 0,
      longitudePeriod: 360,
    });
    const result = reference.buildFromSegments([
      segment('ab', { lat: 0, lon: 350 }, { lat: 1, lon: 350 }),
      segment('bc', { lat: 1, lon: 350 }, { lat: 1, lon: 10 }),
      segment('cd', { lat: 1, lon: 10 }, { lat: 0, lon: 10 }),
      segment('da', { lat: 0, lon: 10 }, { lat: 0, lon: 350 }),
    ]);
    const coordinates = reference.referenceToGeoJSON(result, 1).features[0].geometry.coordinates[0];

    for (let index = 1; index < coordinates.length; index++) {
      expect(Math.abs(coordinates[index][0] - coordinates[index - 1][0])).toBeLessThanOrEqual(180);
    }
    expect(coordinates.some(coordinate => coordinate[0] > 360)).toBe(true);
  });

  test('splits wrapped polygon output into the configured longitude range', () => {
    const reference = new FullGridPolygonReference([10], {
      epsilon: 1e-6,
      mu: 0.25,
      wrapLongitude: true,
      minLongitude: 0,
      longitudePeriod: 360,
      strictLongitudeRange: { min: 0, max: 360 },
    });
    const result = reference.buildFromSegments([
      segment('ab', { lat: 0, lon: 350 }, { lat: 1, lon: 350 }),
      segment('bc', { lat: 1, lon: 350 }, { lat: 1, lon: 10 }),
      segment('cd', { lat: 1, lon: 10 }, { lat: 0, lon: 10 }),
      segment('da', { lat: 0, lon: 10 }, { lat: 0, lon: 350 }),
    ]);
    const feature = reference.referenceToGeoJSON(result, 1).features[0];

    expect(feature.geometry.type).toBe('MultiPolygon');
    expect(feature.geometry.coordinates).toHaveLength(2);
    expect(feature.properties.outputLongitudesSplit).toBe(true);

    const longitudes = feature.geometry.coordinates.flat(2).map(coordinate => coordinate[0]);
    expect(Math.min(...longitudes)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...longitudes)).toBeLessThanOrEqual(360);
  });
});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
