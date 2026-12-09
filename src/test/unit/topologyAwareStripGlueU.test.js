const TopologyAwareStripBuilder = require('../../algorithms/tiled/topology-aware-strip');

function line(coordinates, properties = {}) {
  return {
    type: 'Feature',
    properties: {
      level: 10,
      algorithm: 'topology-aware-strip',
      componentId: `component-${coordinates.flat().join('-')}`,
      branch: false,
      closed: false,
      topologyStatus: 'unclosed',
      contextStatus: 'complete',
      geometryReason: 'open_complete_context',
      missingNeighborTiles: [],
      endpointContexts: [],
      ...properties,
    },
    geometry: {
      type: 'LineString',
      coordinates,
    },
  };
}

describe('TopologyAwareStripBuilder GLUE-U repair', () => {
  test('repairs only complete-context open output within mu', () => {
    const builder = new TopologyAwareStripBuilder([10], 4, { epsilon: 1e-6, mu: 1.1 });
    const result = builder.repairCompleteOpenFeatures([
      line([[0, 0], [0, 1], [1, 1], [1, 0]]),
    ]);

    expect(result.features).toHaveLength(1);
    expect(result.features[0].geometry.type).toBe('Polygon');
    expect(result.features[0].properties.topologyStatus).toBe('repaired');
    expect(result.features[0].properties.closureType).toBe('repaired_glue_u_polygon');
    expect(result.features[0].properties.repairedComponentIds).toEqual([
      'component-0-0-0-1-1-1-1-0',
    ]);
    expect(result.metadata.repairedPolygons).toBe(1);
  });

  test('does not repair provisional output with missing neighbor context', () => {
    const builder = new TopologyAwareStripBuilder([10], 4, { epsilon: 1e-6, mu: 1.1 });
    const result = builder.repairCompleteOpenFeatures([
      line([[0, 0], [0, 1], [1, 1], [1, 0]], {
        topologyStatus: 'provisional',
        contextStatus: 'incomplete',
        geometryReason: 'missing_neighbor_context',
        missingNeighborTiles: ['0,1'],
      }),
    ]);

    expect(result.features).toHaveLength(1);
    expect(result.features[0].geometry.type).toBe('LineString');
    expect(result.features[0].properties.topologyStatus).toBe('provisional');
    expect(result.metadata.eligibleUnclosedParts).toBe(0);
  });

  test('marks complete repair ambiguous when multiple candidates are available', () => {
    const builder = new TopologyAwareStripBuilder([10], 4, { epsilon: 1e-6, mu: 1.1 });
    const result = builder.repairCompleteOpenFeatures([
      line([[0, 0], [0, 1], [1, 1]]),
      line([[1, 0], [0, 0]]),
      line([[1, 0.1], [0, 0]]),
    ]);

    expect(result.features.some(feature => feature.properties.topologyStatus === 'ambiguous')).toBe(true);
    expect(result.metadata.ambiguousRepairs).toBe(1);
    expect(result.metadata.repairedPolygons).toBe(0);
  });
});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
