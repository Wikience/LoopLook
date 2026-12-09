const TopologyAwareStripBuilder = require('../../algorithms/tiled/topology-aware-strip');

function feature(componentId, topologyStatus, geometry, properties = {}) {
  return {
    type: 'Feature',
    properties: {
      componentId,
      level: 10,
      topologyStatus,
      contextStatus: topologyStatus === 'provisional' ? 'incomplete' : 'complete',
      sourceTileIds: ['0,0'],
      missingNeighborTiles: [],
      ...properties,
    },
    geometry,
  };
}

describe('TopologyAwareStripBuilder component lifecycle', () => {
  test('tracks components across output revisions', () => {
    const builder = new TopologyAwareStripBuilder([1.5], 4, {
      epsilon: 1e-6,
      repairCompleteGaps: false,
      expectedTileCoverage: { minTileI: 0, maxTileI: 0, minTileJ: 0, maxTileJ: 1 },
    });

    builder.addTile(0, 0, [
      [0, 1, 2, 3],
      [0, 1, 2, 3],
      [0, 1, 2, 3],
      [0, 1, 2, 3],
    ]);
    const first = builder.getIsolinesAsGeoJSON();

    expect(first.metadata.componentLifecycle.revision).toBe(1);
    expect(first.metadata.componentLifecycle.currentlyVisibleComponents).toBe(first.features.length);
    expect(first.metadata.componentLifecycle.newlyVisibleComponents).toBe(first.features.length);

    builder.addTile(0, 1, [
      [3, 4, 5, 6],
      [3, 4, 5, 6],
      [3, 4, 5, 6],
      [3, 4, 5, 6],
    ]);
    const second = builder.getIsolinesAsGeoJSON();

    expect(second.metadata.componentLifecycle.revision).toBe(2);
    expect(second.metadata.componentLifecycle.totalTrackedComponents).toBeGreaterThanOrEqual(
      second.metadata.componentLifecycle.currentlyVisibleComponents
    );
    expect(second.metadata.componentLifecycle.components.length).toBe(
      second.metadata.componentLifecycle.totalTrackedComponents
    );
  });

  test('links a final component to the provisional component resolved by an arriving neighbor tile', () => {
    const builder = new TopologyAwareStripBuilder([10], 4, { epsilon: 1e-6 });

    builder.updateComponentLifecycle([
      feature('component-open-before-neighbor', 'provisional', {
        type: 'LineString',
        coordinates: [[0, 0], [1, 0], [2, 0]],
      }, {
        missingNeighborTiles: ['0,1'],
      }),
    ], 1);

    const finalFeature = feature('component-closed-after-neighbor', 'final', {
      type: 'Polygon',
      coordinates: [[[0, 0], [1, 0], [2, 0], [2, 1], [0, 0]]],
    }, {
      sourceTileIds: ['0,0', '0,1'],
    });
    const second = builder.updateComponentLifecycle([finalFeature], 2);

    expect(finalFeature.properties.previousComponentIds).toEqual(['component-open-before-neighbor']);
    expect(finalFeature.properties.lifecycleEvent).toBe('resolved_previous_provisional_component');
    expect(finalFeature.properties.resolvedMissingNeighborTiles).toEqual(['0,1']);
    expect(second.linkedReplacementComponents).toBe(1);
    expect(second.resolvedProvisionalComponents).toBe(1);

    const closedLifecycle = second.components.find(
      component => component.componentId === 'component-closed-after-neighbor'
    );
    expect(closedLifecycle.previousComponentIds).toEqual(['component-open-before-neighbor']);
    expect(closedLifecycle.resolvedMissingNeighborTiles).toEqual(['0,1']);
  });

  test('recomputes cached segments only for tiles affected by new tile arrival', () => {
    const builder = new TopologyAwareStripBuilder([10], 4, {
      epsilon: 1e-6,
      halo: 0,
      repairCompleteGaps: false,
    });
    const computedMarkers = [];
    builder.conrec = {
      computeSegments(data) {
        computedMarkers.push(data[0][0]);
        return [];
      },
    };

    builder.addTile(0, 0, [
      [1, 1, 1, 1],
      [1, 1, 1, 1],
      [1, 1, 1, 1],
      [1, 1, 1, 1],
    ]);
    const first = builder.getIsolinesAsGeoJSON();
    const second = builder.getIsolinesAsGeoJSON();

    expect(first.metadata.segmentCache.recomputedTileKeys).toEqual(['0,0']);
    expect(second.metadata.segmentCache.recomputedTileKeys).toEqual(['0,0']);
    expect(computedMarkers).toEqual([1]);

    builder.addTile(0, 1, [
      [2, 2, 2, 2],
      [2, 2, 2, 2],
      [2, 2, 2, 2],
      [2, 2, 2, 2],
    ]);
    const third = builder.getIsolinesAsGeoJSON();

    expect(third.metadata.segmentCache.recomputedTileKeys).toEqual(['0,0', '0,1']);
    expect(third.metadata.segmentCache.cachedTileCount).toBe(2);
    expect(computedMarkers).toEqual([1, 1, 2]);
  });
});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
