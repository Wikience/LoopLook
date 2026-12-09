const TopologyAwareStripBuilder = require('../../algorithms/tiled/topology-aware-strip');

describe('TopologyAwareStripBuilder endpoint context', () => {
  test('marks tile-boundary endpoint provisional when required neighbor is missing', () => {
    const builder = new TopologyAwareStripBuilder([10], 4, {
      epsilon: 1e-6,
      expectedTileCoverage: { minTileI: 0, maxTileI: 0, minTileJ: 0, maxTileJ: 1 },
    });

    builder.addTile(0, 0, [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);

    const context = builder.endpointContext({ lat: 1.5, lon: 3 });

    expect(context.contextStatus).toBe('incomplete');
    expect(context.missingNeighborTiles).toEqual(['0,1']);
    expect(context.endpointContexts).toEqual(expect.arrayContaining([
      expect.objectContaining({ boundary: 'right', requiredNeighbor: '0,1', neighborLoaded: false }),
    ]));
  });

  test('marks endpoint complete when expected neighbor is loaded', () => {
    const builder = new TopologyAwareStripBuilder([10], 4, {
      epsilon: 1e-6,
      expectedTileCoverage: { minTileI: 0, maxTileI: 0, minTileJ: 0, maxTileJ: 1 },
    });
    const tile = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];

    builder.addTile(0, 0, tile);
    builder.addTile(0, 1, tile);

    const context = builder.endpointContext({ lat: 1.5, lon: 3 });

    expect(context.contextStatus).toBe('complete');
    expect(context.missingNeighborTiles).toEqual([]);
  });

  test('preserves missing halo context as NaN instead of clamping by default', () => {
    const builder = new TopologyAwareStripBuilder([10], 4, {
      epsilon: 1e-6,
      halo: 1,
    });

    builder.addTile(0, 0, [
      [5, 5, 5, 5],
      [5, 5, 5, 5],
      [5, 5, 5, 5],
      [5, 5, 5, 5],
    ]);

    expect(Number.isNaN(builder.getValueAtGlobalCoordinate(0, -1, builder.tiles.get('0,0')))).toBe(true);

    const geojson = builder.getIsolinesAsGeoJSON();
    expect(geojson.metadata.missingHaloPolicy).toBe('preserve_missing_as_nan');
  });

  test('can use legacy clamped halo values when explicitly requested', () => {
    const builder = new TopologyAwareStripBuilder([10], 4, {
      epsilon: 1e-6,
      halo: 1,
      useClampedMissingHalo: true,
    });

    builder.addTile(0, 0, [
      [5, 6, 7, 8],
      [5, 6, 7, 8],
      [5, 6, 7, 8],
      [5, 6, 7, 8],
    ]);

    expect(builder.getValueAtGlobalCoordinate(0, -1, builder.tiles.get('0,0'))).toBe(5);

    const geojson = builder.getIsolinesAsGeoJSON();
    expect(geojson.metadata.missingHaloPolicy).toBe('clamp_current_tile_edge');
  });

  test('uses wrapped longitude neighbors when expected coverage is global', () => {
    const builder = new TopologyAwareStripBuilder([10], 4, {
      epsilon: 1e-6,
      expectedTileCoverage: { minTileI: 0, maxTileI: 0, minTileJ: 0, maxTileJ: 1, wrapLongitude: true },
    });

    builder.addTile(0, 0, [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);

    const context = builder.endpointContext({ lat: 1.5, lon: 0 });

    expect(context.contextStatus).toBe('incomplete');
    expect(context.missingNeighborTiles).toEqual(['0,1']);
    expect(context.endpointContexts).toEqual(expect.arrayContaining([
      expect.objectContaining({ boundary: 'left', requiredNeighbor: '0,1', neighborLoaded: false }),
    ]));
  });

  test('canonicalizes endpoint graph nodes across wrapped longitude boundaries', () => {
    const builder = new TopologyAwareStripBuilder([10], 4, {
      epsilon: 1e-6,
      halo: 0,
      repairCompleteGaps: false,
      expectedTileCoverage: { minTileI: 0, maxTileI: 0, minTileJ: 0, maxTileJ: 1, wrapLongitude: true },
    });
    builder.conrec = {
      computeSegments(data) {
        if (data[0][0] === 0) {
          return [{ level: 10, p1: { lat: 0, lon: 0 }, p2: { lat: 1, lon: 0 } }];
        }
        return [{ level: 10, p1: { lat: 1, lon: 4 }, p2: { lat: 1.5, lon: 3.5 } }];
      },
    };

    builder.addTile(0, 0, Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]));
    builder.addTile(0, 1, Array.from({ length: 5 }, () => [1, 1, 1, 1, 1]));
    const geojson = builder.getIsolinesAsGeoJSON();

    expect(geojson.features).toHaveLength(1);
    expect(geojson.features[0].geometry.type).toBe('LineString');
    expect(geojson.features[0].properties.nodeCount).toBe(3);
    expect(geojson.metadata.graph.nodeCount).toBe(3);
    expect(geojson.metadata.graph.edgeCount).toBe(2);
    expect(geojson.metadata.graph.longitudeTopology.wrapLongitude).toBe(true);
    expect(geojson.metadata.graph.longitudeTopology.longitudePeriod).toBe(8);
    expect(geojson.metadata.graph.longitudeTopology.canonicalizedNodeUseCount).toBeGreaterThan(0);
  });
});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
