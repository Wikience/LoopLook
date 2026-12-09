const Conrec = require('../../core/conrec');

class TopologyAwareStripBuilder {
  constructor(levels = [], tileSize = 64, options = {}) {
    this.levels = levels;
    this.tileSize = tileSize;
    this.halo = options.halo ?? options.overlap ?? 1;
    this.epsilon = options.epsilon || 1e-6;
    this.conrec = new Conrec({
      normalizePoles: false,
      normalizeAntimeridian: false,
    });
    this.continuationRule = options.continuationRule || 'first';
    this.expectedTileCoverage = options.expectedTileCoverage || null;
    this.wrapLongitude = !!options.wrapLongitude || !!this.expectedTileCoverage?.wrapLongitude;
    this.longitudeTopology = this.createLongitudeTopology(options);
    this.repairCompleteGaps = options.repairCompleteGaps ?? true;
    this.useClampedMissingHalo = options.useClampedMissingHalo ?? false;
    this.mu = options.mu ?? this.epsilon * 10;
    this.tiles = new Map();
    this.segmentCache = new Map();
    this.dirtyTileKeys = new Set();
    this.componentLifecycle = new Map();
    this.previousVisibleComponents = new Map();
    this.outputRevision = 0;
    this.resultCache = null;
    this.loopLook = null;
    if (options.assemblyMode === 'looplook') {
      if (!(this.halo >= 1) || this.useClampedMissingHalo || this.wrapLongitude) {
        throw new Error('LoopLook requires a real halo >= 1 and an open, non-clamped domain');
      }
      this.halo = 1; // One sample of actual neighbouring context completes owned cells.
      const IncrementalLoopLook = require('../../core/incrementalLoopLook');
      this.loopLook = new IncrementalLoopLook({ maxStates: options.maxStates });
      this.loopLookEvidence = { scalarSelection: options.scalarSelection ?? false,
        nearEndpointRadius: options.nearEndpointRadius ?? 0,
        compareNearEndpoints: options.compareNearEndpoints ?? false,
        maxAssociationStates: options.maxAssociationStates ?? 64,
        provisionalMode: options.provisionalMode,
        scalarField: options.scalarField };
    }
  }

  addTile(i, j, tileData) {
    if (!tileData || tileData.length === 0 || !Array.isArray(tileData[0])) {
      throw new Error('Empty tile data');
    }

    this.tiles.set(this.tileKey(i, j), {
      i,
      j,
      rows: tileData.length,
      cols: tileData[0].length,
      data: tileData.map(row => row.map(value => {
        const numericValue = Number(value);
        return Number.isFinite(numericValue) ? numericValue : NaN;
      })),
    });
    this.markAffectedTilesDirty(i, j);
    this.resultCache = null;

    return { type: 'FeatureCollection', features: [] };
  }

  removeTile(i, j) {
    const key = this.tileKey(i, j);
    if (!this.tiles.delete(key)) return;
    this.dirtyTileKeys.add(key);
    this.markAffectedTilesDirty(i, j);
    this.resultCache = null;
  }

  getIsolinesAsGeoJSON() {
    if (!this.resultCache) {
      this.resultCache = this.loopLook
        ? this.buildLoopLookIsolines() : this.buildTopologyAwareIsolines();
    }
    return this.resultCache;
  }

  getLoopLookSnapshot() {
    if (!this.loopLook) throw new Error('Select assemblyMode: looplook to request its snapshot');
    this.getIsolinesAsGeoJSON();
    return this.loopLookSnapshot;
  }

  invalidateScalarCells(cells, revision) {
    if (!this.loopLook || !this.loopLookEvidence.scalarField)
      throw new Error('Scalar invalidation requires LoopLook and a scalarField');
    this.loopLook.invalidateScalarCells(cells, revision);
    this.loopLookEvidence.scalarField = { ...this.loopLookEvidence.scalarField, revision };
    this.resultCache = null;
    return this;
  }

  getProvisionalReconstructions() {
    const result = this.getLoopLookSnapshot().provisionalPublication;
    return { type: 'FeatureCollection', features: result?.features || [],
      metadata: result ? { ...result, features: undefined } : { status: 'disabled' } };
  }

  loopLookCoverage() {
    const coverage = this.expectedTileCoverage;
    if (!coverage || !['minTileI', 'maxTileI', 'minTileJ', 'maxTileJ']
      .every(key => Number.isInteger(coverage[key]))
      || coverage.minTileI > coverage.maxTileI || coverage.minTileJ > coverage.maxTileJ) {
      return { status: 'unknown', contextComplete: false, missingTileKeys: [] };
    }
    const missingTileKeys = [];
    for (let i = coverage.minTileI; i <= coverage.maxTileI; i++) {
      for (let j = coverage.minTileJ; j <= coverage.maxTileJ; j++) {
        const key = this.tileKey(i, j);
        if (!this.tiles.has(key)) missingTileKeys.push(key);
      }
    }
    return { status: missingTileKeys.length ? 'incomplete' : 'declared-complete',
      contextComplete: missingTileKeys.length === 0, missingTileKeys,
      scope: 'Tile presence within caller-declared rectangular coverage; not finite-data completeness' };
  }

  buildLoopLookIsolines() {
    const recomputedTileKeys = this.ensureSegmentCache();
    const coverage = this.loopLookCoverage();
    const result = this.loopLook.snapshot({ contextComplete: coverage.contextComplete, ...this.loopLookEvidence });
    this.loopLookSnapshot = result;
    const features = [
      ...result.rings.map(ring => ({ type: 'Feature', properties: {
        level: ring.level, componentId: ring.id, status: ring.status,
        provisional: ring.provisional, closed: true,
      }, geometry: { type: 'Polygon', coordinates: [ring.points.map(p => [p.lon, p.lat])] } })),
      ...result.residualSegments.map(segment => ({ type: 'Feature', properties: {
        level: segment.level, componentId: segment.id, status: segment.status,
        sourceIds: segment.sourceIds, closed: false,
      }, geometry: { type: 'LineString', coordinates: [segment.p1, segment.p2].map(p => [p.lon, p.lat]) } })),
    ];
    return { type: 'FeatureCollection', features, metadata: {
      algorithm: 'topology-aware-strip-looplook', tileCount: this.tiles.size, levels: this.levels.length,
      halo: this.halo, missingHaloPolicy: 'preserve_missing_as_nan',
      extraction: 'whole cells owned by top-left sample tile; global-coordinate interpolation; no clipping',
      coverage, glueURepair: { enabled: false },
      segmentCache: { cachedTileCount: this.segmentCache.size, recomputedTileKeys },
      loopLook: { accounting: result.accounting, exploration: result.exploration,
        evidence: result.evidence,
        nearEndpointComparison: result.nearEndpointAnalysis ? {
          hypothesisCount: result.nearEndpointAnalysis.hypotheses.length,
          selectedHypotheses: 0, exploration: result.nearEndpointAnalysis.exploration,
        } : undefined,
        incremental: result.incremental, candidateCount: result.candidates.length,
        acceptedRings: result.rings.length, residualEdges: result.residualSegments.length,
        conflictCount: result.conflicts.length },
    } };
  }

  buildTopologyAwareIsolines() {
    const graph = new QuantizedSegmentGraph(this.levels, this.epsilon, {
      continuationRule: this.continuationRule,
      contextResolver: point => this.endpointContext(point),
      longitudeTopology: this.longitudeTopology,
    });
    const rawDiagnostics = new RawSegmentDiagnostics(this.levels, this.epsilon);
    const tileCount = this.tiles.size;
    let emittedSegments = 0;
    let generatedSegments = 0;
    let clippedAwaySegments = 0;
    let zeroLengthSegments = 0;
    let nonOwnerSegments = 0;

    const recomputedTileKeys = this.ensureSegmentCache();

    for (const cache of this.segmentCache.values()) {
      generatedSegments += cache.generatedSegments;
      clippedAwaySegments += cache.clippedAwaySegments;
      zeroLengthSegments += cache.zeroLengthSegments;
      nonOwnerSegments += cache.nonOwnerSegments;
      emittedSegments += cache.emittedSegments.length;

      for (const diagnostic of cache.rawDiagnosticsSegments) {
        rawDiagnostics.addSegment(diagnostic.segment, diagnostic.bounds);
      }

      for (const segment of cache.emittedSegments) {
        graph.addSegment(segment);
      }
    }

    const repairResult = this.repairCompleteOpenFeatures(graph.toGeoJSONFeatures());
    const features = repairResult.features;
    const graphStats = graph.getStats();
    const branchFeatureCount = features.filter(feature => feature.properties?.branch).length;
    const topologyStatusCounts = countFeatureProperty(features, 'topologyStatus');
    const contextStatusCounts = countFeatureProperty(features, 'contextStatus');
    const componentLifecycle = this.updateComponentLifecycle(features, tileCount);
    return {
      type: 'FeatureCollection',
      features,
      metadata: {
        algorithm: 'topology-aware-strip',
        tileCount,
        levels: this.levels.length,
        halo: this.halo,
        missingHaloPolicy: this.useClampedMissingHalo ? 'clamp_current_tile_edge' : 'preserve_missing_as_nan',
        generatedSegments,
        clippedAwaySegments,
        zeroLengthSegments,
        nonOwnerSegments,
        emittedSegments,
        ambiguityReduction: {
          clippedAwaySegments,
          zeroLengthSegments,
          nonOwnerSegments,
          removedBeforeGraph: clippedAwaySegments + zeroLengthSegments + nonOwnerSegments,
          retainedForGraph: emittedSegments,
        },
        rawSegmentDiagnostics: rawDiagnostics.getStats(),
        segmentCache: {
          cachedTileCount: this.segmentCache.size,
          recomputedTileKeys,
        },
        glueURepair: repairResult.metadata,
        topologyStatusCounts,
        contextStatusCounts,
        componentLifecycle,
        graph: {
          ...graphStats,
          branchFeatureCount,
        },
      },
    };
  }

  markAffectedTilesDirty(i, j) {
    const field = this.loopLookEvidence?.scalarField;
    if (field?.revision !== undefined) {
      // Tile changes can alter scalar support even without changing contours.
      // Refresh all point evidence unless the caller explicitly reports cells.
      this.loopLookEvidence.scalarField = { ...field, revision: field.revision + 1 };
    }
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        const tileKey = this.tileKey(i + di, j + dj);
        if (this.tiles.has(tileKey)) {
          this.dirtyTileKeys.add(tileKey);
        }
      }
    }
  }

  ensureSegmentCache() {
    const recomputedTileKeys = Array.from(this.dirtyTileKeys).sort();

    for (const tileKey of recomputedTileKeys) {
      const tile = this.tiles.get(tileKey);
      if (!tile) {
        this.segmentCache.delete(tileKey);
        if (this.loopLook) this.loopLook.replaceSource(tileKey, []);
        continue;
      }
      const cache = this.computeTileSegmentCache(tile);
      this.segmentCache.set(tileKey, cache);
      if (this.loopLook) this.loopLook.replaceSource(tileKey, cache.emittedSegments);
    }

    this.dirtyTileKeys.clear();
    return recomputedTileKeys;
  }

  computeTileSegmentCache(tile) {
    const expanded = this.assembleExpandedTile(tile);
    if (this.loopLook) {
      const segments = this.conrec.computeSegments(expanded.data, this.levels, {
        rowOffset: tile.i * this.tileSize - expanded.topOffset,
        colOffset: tile.j * this.tileSize - expanded.leftOffset,
      });
      const emittedSegments = segments.filter(segment =>
        Math.floor(segment.cellLat / this.tileSize) === tile.i
        && Math.floor(segment.cellLon / this.tileSize) === tile.j)
        .map(segment => ({ ...segment, tileId: this.tileKey(tile.i, tile.j),
          id: JSON.stringify([segment.level, segment.cellLat, segment.cellLon, segment.triangleIndex]) }));
      return { tileKey: this.tileKey(tile.i, tile.j), generatedSegments: segments.length, emittedSegments };
    }
    const segments = this.conrec.computeSegments(expanded.data, this.levels);
    const bounds = this.tileCoreBounds(tile);
    const rawDiagnosticsSegments = [];
    const emittedSegments = [];
    let clippedAwaySegments = 0;
    let zeroLengthSegments = 0;
    let nonOwnerSegments = 0;

    for (const segment of segments) {
      const globalSegment = this.toGlobalSegment(segment, tile, expanded.topOffset, expanded.leftOffset);
      rawDiagnosticsSegments.push({
        segment: { ...globalSegment, tileId: this.tileKey(tile.i, tile.j) },
        bounds,
      });
      const clipped = clipSegmentToBounds(globalSegment.p1, globalSegment.p2, bounds);
      if (!clipped) {
        clippedAwaySegments++;
        continue;
      }

      const clippedSegment = {
        level: segment.level,
        p1: clipped[0],
        p2: clipped[1],
        tileId: this.tileKey(tile.i, tile.j),
      };

      if (isZeroLength(clippedSegment.p1, clippedSegment.p2, this.epsilon, this.longitudeTopology)) {
        zeroLengthSegments++;
        continue;
      }
      if (!this.ownsSegment(clippedSegment, tile)) {
        nonOwnerSegments++;
        continue;
      }

      emittedSegments.push(clippedSegment);
    }

    return {
      tileKey: this.tileKey(tile.i, tile.j),
      generatedSegments: segments.length,
      clippedAwaySegments,
      zeroLengthSegments,
      nonOwnerSegments,
      emittedSegments,
      rawDiagnosticsSegments,
    };
  }

  assembleExpandedTile(tile) {
    // A final one-row/column tile still needs neighbours to complete owned cells.
    const halo = this.loopLook ? 1
      : Math.max(0, Math.min(this.halo, Math.floor(Math.min(tile.rows, tile.cols) / 2)));
    if (halo === 0) {
      return { data: tile.data.map(row => row.slice()), topOffset: 0, leftOffset: 0 };
    }

    const rows = tile.rows + halo * 2;
    const cols = tile.cols + halo * 2;
    const data = Array.from({ length: rows }, (_, r) => {
      const globalRow = tile.i * this.tileSize + (r - halo);
      return Array.from({ length: cols }, (_, c) => {
        const globalCol = tile.j * this.tileSize + (c - halo);
        return this.getValueAtGlobalCoordinate(globalRow, globalCol, tile);
      });
    });

    return { data, topOffset: halo, leftOffset: halo };
  }

  getValueAtGlobalCoordinate(globalRow, globalCol, fallbackTile) {
    const tileI = Math.floor(globalRow / this.tileSize);
    const tileJ = Math.floor(globalCol / this.tileSize);
    const tile = this.tiles.get(this.tileKey(tileI, tileJ));

    if (tile) {
      const localRow = globalRow - tile.i * this.tileSize;
      const localCol = globalCol - tile.j * this.tileSize;
      if (localRow >= 0 && localRow < tile.rows && localCol >= 0 && localCol < tile.cols) {
        return tile.data[localRow][localCol];
      }
    }

    if (!this.useClampedMissingHalo) {
      return NaN;
    }

    const clampedRow = Math.max(0, Math.min(fallbackTile.rows - 1, globalRow - fallbackTile.i * this.tileSize));
    const clampedCol = Math.max(0, Math.min(fallbackTile.cols - 1, globalCol - fallbackTile.j * this.tileSize));
    return fallbackTile.data[clampedRow][clampedCol];
  }

  toGlobalSegment(segment, tile, topOffset, leftOffset) {
    return {
      level: segment.level,
      p1: this.toGlobalPoint(segment.p1, tile, topOffset, leftOffset),
      p2: this.toGlobalPoint(segment.p2, tile, topOffset, leftOffset),
    };
  }

  toGlobalPoint(point, tile, topOffset, leftOffset) {
    return {
      lat: point.lat - topOffset + tile.i * this.tileSize,
      lon: point.lon - leftOffset + tile.j * this.tileSize,
    };
  }

  tileCoreBounds(tile) {
    const hasBottomNeighbor = this.tiles.has(this.tileKey(tile.i + 1, tile.j));
    const hasRightNeighbor = this.tiles.has(this.tileKey(tile.i, tile.j + 1));

    return {
      minLat: tile.i * this.tileSize,
      maxLat: tile.i * this.tileSize + tile.rows - (hasBottomNeighbor ? 0 : 1),
      minLon: tile.j * this.tileSize,
      maxLon: tile.j * this.tileSize + tile.cols - (hasRightNeighbor ? 0 : 1),
    };
  }

  ownsSegment(segment, tile) {
    const midLat = 0.5 * (segment.p1.lat + segment.p2.lat);
    const midLon = 0.5 * (segment.p1.lon + segment.p2.lon);
    const ownerI = Math.floor(midLat / this.tileSize);
    const ownerJ = Math.floor(midLon / this.tileSize);

    return ownerI === tile.i && ownerJ === tile.j;
  }

  endpointContext(point) {
    const missingNeighborTiles = new Set();
    const endpointContexts = [];

    for (const tile of this.tiles.values()) {
      const bounds = this.fullTileBounds(tile);
      if (!pointWithinBoundsWithTolerance(point, bounds, this.epsilon)) continue;

      const checks = [
        { boundary: 'top', matches: nearlyEqual(point.lat, bounds.minLat, this.epsilon), i: tile.i - 1, j: tile.j },
        { boundary: 'bottom', matches: nearlyEqual(point.lat, bounds.maxLat, this.epsilon), i: tile.i + 1, j: tile.j },
        { boundary: 'left', matches: nearlyEqual(point.lon, bounds.minLon, this.epsilon), i: tile.i, j: tile.j - 1 },
        { boundary: 'right', matches: nearlyEqual(point.lon, bounds.maxLon, this.epsilon), i: tile.i, j: tile.j + 1 },
      ];

      for (const check of checks) {
        if (!check.matches) continue;

        const neighbor = this.normalizeNeighborTile(check.i, check.j);
        if (!this.isExpectedTile(neighbor.i, neighbor.j)) continue;

        const requiredNeighbor = this.tileKey(neighbor.i, neighbor.j);
        const neighborLoaded = this.tiles.has(requiredNeighbor);
        endpointContexts.push({
          tileId: this.tileKey(tile.i, tile.j),
          boundary: check.boundary,
          requiredNeighbor,
          neighborLoaded,
        });

        if (!neighborLoaded) {
          missingNeighborTiles.add(requiredNeighbor);
        }
      }
    }

    return {
      contextStatus: missingNeighborTiles.size > 0 ? 'incomplete' : 'complete',
      missingNeighborTiles: Array.from(missingNeighborTiles).sort(),
      endpointContexts,
    };
  }

  repairCompleteOpenFeatures(features) {
    const metadata = {
      enabled: this.repairCompleteGaps,
      mu: this.mu,
      eligibleUnclosedParts: 0,
      repairedPolygons: 0,
      gluedParts: 0,
      ambiguousRepairs: 0,
      unrepairedCompleteParts: 0,
    };

    if (!this.repairCompleteGaps) {
      return { features, metadata };
    }

    const passthrough = [];
    const eligible = [];

    for (const feature of features) {
      if (this.isEligibleForGlueU(feature)) {
        eligible.push(feature);
      } else {
        passthrough.push(feature);
      }
    }

    metadata.eligibleUnclosedParts = eligible.length;

    const repaired = [];
    const available = new Set(eligible.map((_, index) => index));

    for (let index = 0; index < eligible.length; index++) {
      if (!available.has(index)) continue;
      available.delete(index);

      const source = eligible[index];
      const chain = source.geometry.coordinates.map(cloneCoordinate);
      const repairSteps = [];
      let repairDistance = 0;
      let emitted = false;

      while (chain.length >= 3 && !coordinatesClosed(chain, this.epsilon)) {
        const candidates = this.findGlueUCandidates(chain, eligible, available);
        const closeDistance = coordinateDistance(chain[chain.length - 1], chain[0]);
        if (closeDistance <= this.mu) {
          candidates.push({ type: 'close_to_start', distance: closeDistance });
        }

        candidates.sort((left, right) => {
          if (left.distance !== right.distance) return left.distance - right.distance;
          if (left.type !== right.type) return left.type === 'close_to_start' ? -1 : 1;
          return (left.index ?? -1) - (right.index ?? -1);
        });

        if (candidates.length === 0) {
          break;
        }

        if (candidates.length > 1) {
          metadata.ambiguousRepairs++;
          repaired.push(this.lineFeatureFromChain(source, chain, {
            topologyStatus: 'ambiguous',
            geometryReason: 'multiple_repair_candidates',
            repairCandidateCount: candidates.length,
            repairSteps,
            repairDistance,
          }));
          emitted = true;
          break;
        }

        const selected = candidates[0];
        repairDistance += selected.distance;
        repairSteps.push({
          type: selected.type,
          distance: selected.distance,
          mergedFeatureIndex: selected.index,
          mergedComponentId: selected.componentId,
          orientation: selected.orientation,
        });

        if (selected.type === 'close_to_start') {
          chain.push(cloneCoordinate(chain[0]));
          repaired.push(this.polygonFeatureFromChain(source, chain, repairSteps, repairDistance));
          metadata.repairedPolygons++;
          emitted = true;
          break;
        }

        available.delete(selected.index);
        metadata.gluedParts++;
        appendCoordinatePart(chain, eligible[selected.index].geometry.coordinates, selected.orientation);
      }

      if (emitted) continue;

      if (coordinatesClosed(chain, this.epsilon)) {
        if (!coordinatesEqual(chain[0], chain[chain.length - 1], 0)) {
          chain.push(cloneCoordinate(chain[0]));
        }
        repaired.push(this.polygonFeatureFromChain(source, chain, repairSteps, repairDistance));
        metadata.repairedPolygons++;
      } else {
        metadata.unrepairedCompleteParts++;
        repaired.push(this.lineFeatureFromChain(source, chain, {
          topologyStatus: 'unclosed',
          geometryReason: 'unrepairable_complete_gap',
          repairSteps,
          repairDistance,
        }));
      }
    }

    return { features: [...passthrough, ...repaired], metadata };
  }

  isEligibleForGlueU(feature) {
    return feature.geometry?.type === 'LineString'
      && feature.properties?.topologyStatus === 'unclosed'
      && feature.properties?.contextStatus === 'complete'
      && !feature.properties?.branch;
  }

  findGlueUCandidates(chain, eligible, available) {
    const candidates = [];
    const end = chain[chain.length - 1];

    for (const index of available) {
      const coordinates = eligible[index].geometry.coordinates;
      if (!coordinates || coordinates.length < 2) continue;

      const startDistance = coordinateDistance(end, coordinates[0]);
      if (startDistance <= this.mu) {
        candidates.push({
          type: 'glue_part',
          index,
          distance: startDistance,
          orientation: 'forward',
          componentId: eligible[index].properties?.componentId,
        });
      }

      const endDistance = coordinateDistance(end, coordinates[coordinates.length - 1]);
      if (endDistance <= this.mu) {
        candidates.push({
          type: 'glue_part',
          index,
          distance: endDistance,
          orientation: 'reverse',
          componentId: eligible[index].properties?.componentId,
        });
      }
    }

    return candidates;
  }

  polygonFeatureFromChain(source, chain, repairSteps, repairDistance) {
    return {
      ...source,
      properties: {
        ...source.properties,
        topologyStatus: 'repaired',
        contextStatus: 'complete',
        geometryReason: 'repair_within_mu',
        closureType: 'repaired_glue_u_polygon',
        repaired: true,
        repairDistance,
        repairSteps,
        repairedComponentIds: uniqueSorted([
          source.properties?.componentId,
          ...repairSteps.map(step => step.mergedComponentId).filter(Boolean),
        ]),
        closed: true,
      },
      geometry: {
        type: 'Polygon',
        coordinates: [chain.map(cloneCoordinate)],
      },
    };
  }

  lineFeatureFromChain(source, chain, properties) {
    return {
      ...source,
      properties: {
        ...source.properties,
        ...properties,
        repaired: false,
        closed: false,
      },
      geometry: {
        type: 'LineString',
        coordinates: chain.map(cloneCoordinate),
      },
    };
  }

  updateComponentLifecycle(features, tileCount) {
    this.outputRevision++;
    const revision = this.outputRevision;
    const visibleIds = new Set();
    const previousVisible = new Map(this.previousVisibleComponents);
    const consumedPreviousIds = new Set();
    let newlyVisible = 0;
    let reappeared = 0;
    let statusTransitions = 0;
    let resolvedProvisionalComponents = 0;
    let linkedReplacementComponents = 0;

    for (const feature of features) {
      const componentId = feature.properties?.componentId;
      if (!componentId) continue;

      visibleIds.add(componentId);
      const topologyStatus = feature.properties?.topologyStatus || 'unknown';
      const geometryType = feature.geometry?.type || 'unknown';
      const existing = this.componentLifecycle.get(componentId);
      const predecessor = existing
        ? null
        : this.findLifecyclePredecessor(feature, previousVisible, consumedPreviousIds);

      if (predecessor) {
        consumedPreviousIds.add(predecessor.componentId);
        linkedReplacementComponents++;
        if (predecessor.topologyStatus === 'provisional' && topologyStatus !== 'provisional') {
          resolvedProvisionalComponents++;
        }

        feature.properties.previousComponentIds = uniqueSorted([
          ...(feature.properties.previousComponentIds || []),
          predecessor.componentId,
        ]);
        feature.properties.lifecycleEvent = predecessor.topologyStatus === 'provisional' && topologyStatus !== 'provisional'
          ? 'resolved_previous_provisional_component'
          : 'replaced_previous_component';
        feature.properties.resolvedMissingNeighborTiles = uniqueSorted(
          (predecessor.missingNeighborTiles || [])
            .filter(tileId => (feature.properties?.sourceTileIds || []).includes(tileId))
        );
      }

      if (!existing) {
        newlyVisible++;
        this.componentLifecycle.set(componentId, {
          componentId,
          previousComponentIds: feature.properties?.previousComponentIds || [],
          firstSeenRevision: revision,
          lastSeenRevision: revision,
          firstSeenTileCount: tileCount,
          lastSeenTileCount: tileCount,
          currentlyVisible: true,
          lastTopologyStatus: topologyStatus,
          lastGeometryType: geometryType,
          statusHistory: [{ revision, tileCount, topologyStatus, geometryType }],
          sourceTileIds: feature.properties?.sourceTileIds || [],
          repairedComponentIds: feature.properties?.repairedComponentIds || [],
          resolvedMissingNeighborTiles: feature.properties?.resolvedMissingNeighborTiles || [],
        });
        continue;
      }

      if (!existing.currentlyVisible) reappeared++;
      if (existing.lastTopologyStatus !== topologyStatus || existing.lastGeometryType !== geometryType) {
        statusTransitions++;
        existing.statusHistory.push({ revision, tileCount, topologyStatus, geometryType });
      }

      existing.lastSeenRevision = revision;
      existing.lastSeenTileCount = tileCount;
      existing.currentlyVisible = true;
      existing.lastTopologyStatus = topologyStatus;
      existing.lastGeometryType = geometryType;
      existing.sourceTileIds = feature.properties?.sourceTileIds || existing.sourceTileIds;
      existing.repairedComponentIds = feature.properties?.repairedComponentIds || existing.repairedComponentIds;
      existing.previousComponentIds = feature.properties?.previousComponentIds || existing.previousComponentIds || [];
      existing.resolvedMissingNeighborTiles = feature.properties?.resolvedMissingNeighborTiles || existing.resolvedMissingNeighborTiles || [];
    }

    let disappeared = 0;
    for (const lifecycle of this.componentLifecycle.values()) {
      if (lifecycle.lastSeenRevision === revision) continue;
      if (lifecycle.currentlyVisible) disappeared++;
      lifecycle.currentlyVisible = false;
    }

    this.previousVisibleComponents = new Map(
      features
        .filter(feature => feature.properties?.componentId)
        .map(feature => [feature.properties.componentId, componentSnapshot(feature)])
    );

    return {
      revision,
      totalTrackedComponents: this.componentLifecycle.size,
      currentlyVisibleComponents: visibleIds.size,
      newlyVisibleComponents: newlyVisible,
      reappearedComponents: reappeared,
      disappearedComponents: disappeared,
      statusTransitions,
      linkedReplacementComponents,
      resolvedProvisionalComponents,
      components: Array.from(this.componentLifecycle.values()).map(lifecycle => ({
        componentId: lifecycle.componentId,
        previousComponentIds: lifecycle.previousComponentIds || [],
        firstSeenRevision: lifecycle.firstSeenRevision,
        lastSeenRevision: lifecycle.lastSeenRevision,
        firstSeenTileCount: lifecycle.firstSeenTileCount,
        lastSeenTileCount: lifecycle.lastSeenTileCount,
        currentlyVisible: lifecycle.currentlyVisible,
        lastTopologyStatus: lifecycle.lastTopologyStatus,
        lastGeometryType: lifecycle.lastGeometryType,
        statusHistory: lifecycle.statusHistory.slice(),
        sourceTileIds: lifecycle.sourceTileIds,
        repairedComponentIds: lifecycle.repairedComponentIds,
        resolvedMissingNeighborTiles: lifecycle.resolvedMissingNeighborTiles || [],
      })),
    };
  }

  findLifecyclePredecessor(feature, previousVisible, consumedPreviousIds) {
    const current = componentSnapshot(feature);
    let best = null;
    let bestScore = 0;

    for (const candidate of previousVisible.values()) {
      if (consumedPreviousIds.has(candidate.componentId)) continue;
      const score = lifecyclePredecessorScore(candidate, current);
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }

    return bestScore >= 4 ? best : null;
  }

  fullTileBounds(tile) {
    return {
      minLat: tile.i * this.tileSize,
      maxLat: tile.i * this.tileSize + tile.rows - 1,
      minLon: tile.j * this.tileSize,
      maxLon: tile.j * this.tileSize + tile.cols - 1,
    };
  }

  normalizeNeighborTile(i, j) {
    if (!this.wrapLongitude || !this.expectedTileCoverage) {
      return { i, j };
    }

    const { minTileJ, maxTileJ } = this.expectedTileCoverage;
    if (!Number.isInteger(minTileJ) || !Number.isInteger(maxTileJ) || maxTileJ < minTileJ) {
      return { i, j };
    }

    if (j < minTileJ) return { i, j: maxTileJ };
    if (j > maxTileJ) return { i, j: minTileJ };
    return { i, j };
  }

  createLongitudeTopology(options) {
    if (!this.wrapLongitude) {
      return { wrapLongitude: false };
    }

    const coverage = this.expectedTileCoverage || {};
    const minLongitude = options.minLongitude
      ?? coverage.minLongitude
      ?? (Number.isInteger(coverage.minTileJ) ? coverage.minTileJ * this.tileSize : 0);
    const longitudePeriod = options.longitudePeriod
      ?? coverage.longitudePeriod
      ?? (Number.isInteger(coverage.minTileJ) && Number.isInteger(coverage.maxTileJ) && coverage.maxTileJ >= coverage.minTileJ
        ? (coverage.maxTileJ - coverage.minTileJ + 1) * this.tileSize
        : 360);

    return {
      wrapLongitude: longitudePeriod > 0,
      minLongitude,
      longitudePeriod,
    };
  }

  isExpectedTile(i, j) {
    if (!this.expectedTileCoverage) return true;

    const { minTileI, maxTileI, minTileJ, maxTileJ } = this.expectedTileCoverage;
    if (Number.isInteger(minTileI) && i < minTileI) return false;
    if (Number.isInteger(maxTileI) && i > maxTileI) return false;
    if (Number.isInteger(minTileJ) && j < minTileJ) return false;
    if (Number.isInteger(maxTileJ) && j > maxTileJ) return false;
    return true;
  }

  tileKey(i, j) {
    return `${i},${j}`;
  }
}

class RawSegmentDiagnostics {
  constructor(levels, epsilon) {
    this.levels = levels;
    this.epsilon = epsilon;
    this.segmentCount = 0;
    this.outsideCoreSegments = 0;
    this.nodes = new Map();
    this.segmentKeys = new Map();
  }

  addSegment(segment, bounds) {
    this.segmentCount++;
    if (!pointWithinBounds(segment.p1, bounds) || !pointWithinBounds(segment.p2, bounds)) {
      this.outsideCoreSegments++;
    }

    const levelIndex = this.levelIndex(segment.level);
    const a = this.nodeKey(segment.p1, levelIndex);
    const b = this.nodeKey(segment.p2, levelIndex);
    if (a === b) return;

    this.addNodeEdge(a, this.segmentCount);
    this.addNodeEdge(b, this.segmentCount);

    const segmentKey = a < b ? `${a}|${b}` : `${b}|${a}`;
    this.segmentKeys.set(segmentKey, (this.segmentKeys.get(segmentKey) || 0) + 1);
  }

  addNodeEdge(nodeKey, edgeId) {
    if (!this.nodes.has(nodeKey)) {
      this.nodes.set(nodeKey, new Set());
    }
    this.nodes.get(nodeKey).add(edgeId);
  }

  nodeKey(point, levelIndex) {
    const qLat = Math.round(point.lat / this.epsilon);
    const qLon = Math.round(point.lon / this.epsilon);
    return `${levelIndex}:${qLat}:${qLon}`;
  }

  levelIndex(level) {
    const index = this.levels.findIndex(candidate => Math.abs(candidate - level) <= this.epsilon);
    return index === -1 ? String(level) : index;
  }

  getStats() {
    const endpointDegreeHistogram = {};
    let rawBranchNodeCount = 0;
    let rawOpenEndpointCount = 0;

    for (const edges of this.nodes.values()) {
      const degree = edges.size;
      endpointDegreeHistogram[degree] = (endpointDegreeHistogram[degree] || 0) + 1;
      if (degree === 1) rawOpenEndpointCount++;
      if (degree > 2) rawBranchNodeCount++;
    }

    let duplicateSegmentGroupCount = 0;
    let duplicateSegmentExtraCount = 0;
    for (const count of this.segmentKeys.values()) {
      if (count > 1) {
        duplicateSegmentGroupCount++;
        duplicateSegmentExtraCount += count - 1;
      }
    }

    return {
      stage: 'after-generation-before-clipping',
      segmentCount: this.segmentCount,
      outsideCoreSegments: this.outsideCoreSegments,
      endpointNodeCount: this.nodes.size,
      rawOpenEndpointCount,
      rawBranchNodeCount,
      duplicateSegmentGroupCount,
      duplicateSegmentExtraCount,
      endpointDegreeHistogram,
    };
  }
}

class QuantizedSegmentGraph {
  constructor(levels, epsilon, options = {}) {
    this.levels = levels;
    this.epsilon = epsilon;
    this.continuationRule = options.continuationRule || 'first';
    this.contextResolver = options.contextResolver || (() => ({
      contextStatus: 'complete',
      missingNeighborTiles: [],
      endpointContexts: [],
    }));
    this.longitudeTopology = options.longitudeTopology || { wrapLongitude: false };
    this.nodes = new Map();
    this.edges = [];
    this.candidateDecisionCount = 0;
    this.multiCandidateDecisionCount = 0;
    this.maxCandidateCount = 0;
    this.farthestChangedSelectionCount = 0;
    this.canonicalizedLongitudeNodeUseCount = 0;
  }

  addSegment(segment) {
    const levelIndex = this.levelIndex(segment.level);
    const a = this.nodeFor(segment.p1, levelIndex);
    const b = this.nodeFor(segment.p2, levelIndex);
    if (a === b) return;

    const edgeId = this.edges.length;
    this.edges.push({
      id: edgeId,
      a,
      b,
      level: segment.level,
      levelIndex,
      tileId: segment.tileId,
    });
    this.nodes.get(a).edges.add(edgeId);
    this.nodes.get(b).edges.add(edgeId);
  }

  nodeFor(point, levelIndex) {
    const qLat = Math.round(point.lat / this.epsilon);
    const canonicalLon = canonicalLongitude(point.lon, this.longitudeTopology);
    const qLon = Math.round(canonicalLon / this.epsilon);
    if (this.longitudeTopology.wrapLongitude && Math.round(point.lon / this.epsilon) !== qLon) {
      this.canonicalizedLongitudeNodeUseCount++;
    }
    const key = `${levelIndex}:${qLat}:${qLon}`;

    if (!this.nodes.has(key)) {
      this.nodes.set(key, {
        key,
        lat: point.lat,
        lon: point.lon,
        levelIndex,
        edges: new Set(),
        count: 1,
      });
    } else {
      const node = this.nodes.get(key);
      node.lat = (node.lat * node.count + point.lat) / (node.count + 1);
      node.lon = canonicalLongitude(
        (node.lon * node.count + nearestWrappedLongitude(point.lon, node.lon, this.longitudeTopology)) / (node.count + 1),
        this.longitudeTopology,
      );
      node.count++;
    }

    return key;
  }

  levelIndex(level) {
    const index = this.levels.findIndex(candidate => Math.abs(candidate - level) <= this.epsilon);
    return index === -1 ? String(level) : index;
  }

  toGeoJSONFeatures() {
    const features = [];
    const usedEdges = new Set();
    const nodeKeys = Array.from(this.nodes.keys());

    for (const nodeKey of nodeKeys) {
      const node = this.nodes.get(nodeKey);
      if (node.edges.size !== 1) continue;

      for (const edgeId of node.edges) {
        if (usedEdges.has(edgeId)) continue;
        const path = this.walkPath(nodeKey, edgeId, usedEdges);
        if (path.points.length >= 2) {
          features.push(this.pathToFeature(path));
        }
      }
    }

    for (const edge of this.edges) {
      if (usedEdges.has(edge.id)) continue;
      const path = this.walkPath(edge.a, edge.id, usedEdges);
      if (path.points.length >= 2) {
        features.push(this.pathToFeature(path));
      }
    }

    return features;
  }

  walkPath(startNodeKey, startEdgeId, usedEdges) {
    const points = [this.nodeToPoint(startNodeKey)];
    const nodeKeys = [startNodeKey];
    const edgeIds = [];
    const tileIds = new Set();
    const branchNodeKeys = new Set();
    const candidateDecisions = [];
    let maxBranchDegree = 0;
    let currentNodeKey = startNodeKey;
    let edgeId = startEdgeId;
    let level = this.edges[startEdgeId].level;
    let branch = false;

    while (edgeId !== null && !usedEdges.has(edgeId)) {
      const edge = this.edges[edgeId];
      usedEdges.add(edgeId);
      edgeIds.push(edgeId);
      if (edge.tileId) tileIds.add(edge.tileId);
      level = edge.level;

      const nextNodeKey = edge.a === currentNodeKey ? edge.b : edge.a;
      points.push(this.nodeToPoint(nextNodeKey));
      nodeKeys.push(nextNodeKey);
      currentNodeKey = nextNodeKey;

      const node = this.nodes.get(currentNodeKey);
      const unused = Array.from(node.edges).filter(candidate => !usedEdges.has(candidate));
      if (unused.length === 0) break;
      if (node.edges.size > 2) {
        branch = true;
        branchNodeKeys.add(currentNodeKey);
        maxBranchDegree = Math.max(maxBranchDegree, node.edges.size);
      }
      if (node.edges.size === 1) break;
      const selectedEdgeId = this.selectFarthestContinuation(currentNodeKey, points[points.length - 2], unused);
      candidateDecisions.push({
        nodeKey: currentNodeKey,
        nodeDegree: node.edges.size,
        candidateCount: unused.length,
        selectedEdgeId,
      });
      edgeId = selectedEdgeId;
    }

    return {
      level,
      points,
      branch,
      startNodeKey,
      endNodeKey: currentNodeKey,
      nodeKeys,
      edgeIds,
      tileIds: Array.from(tileIds).sort(),
      branchNodeKeys: Array.from(branchNodeKeys).sort(),
      candidateDecisions,
      maxBranchDegree,
    };
  }

  selectFarthestContinuation(currentNodeKey, previousPoint, edgeIds) {
    let bestEdgeId = edgeIds[0];
    let bestDistance = -Infinity;

    this.candidateDecisionCount++;
    this.maxCandidateCount = Math.max(this.maxCandidateCount, edgeIds.length);
    if (edgeIds.length > 1) {
      this.multiCandidateDecisionCount++;
    }

    if (this.continuationRule !== 'farthest') {
      return bestEdgeId;
    }

    for (const edgeId of edgeIds) {
      const edge = this.edges[edgeId];
      const nextNodeKey = edge.a === currentNodeKey ? edge.b : edge.a;
      const nextPoint = this.nodeToPoint(nextNodeKey);
      const distance = previousPoint ? graphPointDistance(previousPoint, nextPoint, this.longitudeTopology) : 0;

      if (distance > bestDistance || (distance === bestDistance && edgeId < bestEdgeId)) {
        bestDistance = distance;
        bestEdgeId = edgeId;
      }
    }

    if (bestEdgeId !== edgeIds[0]) {
      this.farthestChangedSelectionCount++;
    }

    return bestEdgeId;
  }

  nodeToPoint(nodeKey) {
    const node = this.nodes.get(nodeKey);
    return { lat: node.lat, lon: node.lon };
  }

  pathToFeature(path) {
    const coordinates = path.points.map(point => [point.lon, point.lat]);
    const isClosed = coordinates.length >= 4 && pointsEqual(coordinates[0], coordinates[coordinates.length - 1], this.epsilon);
    const classification = this.classifyPath(path, isClosed);
    const componentId = componentIdFromPath(path);

    if (isClosed && !pointsEqual(coordinates[0], coordinates[coordinates.length - 1], 0)) {
      coordinates.push([...coordinates[0]]);
    }

    return {
      type: 'Feature',
      properties: {
        level: path.level,
        algorithm: 'topology-aware-strip',
        componentId,
        sourceTileIds: path.tileIds,
        nodeCount: path.nodeKeys.length,
        edgeCount: path.edgeIds.length,
        openEndpointCount: isClosed ? 0 : 2,
        branchNodeCount: path.branchNodeKeys.length,
        branchNodeKeys: path.branchNodeKeys,
        maxBranchDegree: path.maxBranchDegree,
        candidateDecisionCount: path.candidateDecisions.length,
        maxCandidateCount: maxPathCandidateCount(path.candidateDecisions),
        candidateDecisions: path.candidateDecisions,
        branch: path.branch,
        closed: isClosed,
        repairCandidateCount: classification.repairCandidateCount || 0,
        topologyStatus: classification.topologyStatus,
        contextStatus: classification.contextStatus,
        geometryReason: classification.geometryReason,
        missingNeighborTiles: classification.missingNeighborTiles,
        endpointContexts: classification.endpointContexts,
      },
      geometry: isClosed
        ? { type: 'Polygon', coordinates: [coordinates] }
        : { type: 'LineString', coordinates },
    };
  }

  classifyPath(path, isClosed) {
    if (isClosed) {
      return {
        topologyStatus: 'final',
        contextStatus: 'complete',
        geometryReason: 'closed_cycle',
        repairCandidateCount: 0,
        missingNeighborTiles: [],
        endpointContexts: [],
      };
    }

    const startContext = this.contextResolver(path.points[0]);
    const endContext = this.contextResolver(path.points[path.points.length - 1]);
    const missingNeighborTiles = uniqueSorted([
      ...startContext.missingNeighborTiles,
      ...endContext.missingNeighborTiles,
    ]);
    const endpointContexts = [
      ...startContext.endpointContexts.map(context => ({ ...context, endpoint: 'start' })),
      ...endContext.endpointContexts.map(context => ({ ...context, endpoint: 'end' })),
    ];

    if (path.branch) {
      return {
        topologyStatus: 'ambiguous',
        contextStatus: missingNeighborTiles.length > 0 ? 'incomplete' : 'complete',
        geometryReason: 'branch_ambiguity',
        repairCandidateCount: 0,
        missingNeighborTiles,
        endpointContexts,
      };
    }

    if (missingNeighborTiles.length > 0) {
      return {
        topologyStatus: 'provisional',
        contextStatus: 'incomplete',
        geometryReason: 'missing_neighbor_context',
        repairCandidateCount: 0,
        missingNeighborTiles,
        endpointContexts,
      };
    }

    return {
      topologyStatus: 'unclosed',
      contextStatus: 'complete',
      geometryReason: 'open_complete_context',
      repairCandidateCount: 0,
      missingNeighborTiles,
      endpointContexts,
    };
  }

  getStats() {
    const degreeHistogram = {};
    let branchNodeCount = 0;
    const branchEdges = new Set();

    for (const node of this.nodes.values()) {
      const degree = node.edges.size;
      degreeHistogram[degree] = (degreeHistogram[degree] || 0) + 1;

      if (degree > 2) {
        branchNodeCount++;
        for (const edgeId of node.edges) {
          branchEdges.add(edgeId);
        }
      }
    }

    return {
      nodeCount: this.nodes.size,
      edgeCount: this.edges.length,
      branchNodeCount,
      branchEdgeCount: branchEdges.size,
      branchEdgeRatio: this.edges.length === 0 ? 0 : branchEdges.size / this.edges.length,
      degreeHistogram,
      longitudeTopology: {
        wrapLongitude: !!this.longitudeTopology.wrapLongitude,
        minLongitude: this.longitudeTopology.minLongitude,
        longitudePeriod: this.longitudeTopology.longitudePeriod,
        canonicalizedNodeUseCount: this.canonicalizedLongitudeNodeUseCount,
      },
      candidateDecisionCount: this.candidateDecisionCount,
      multiCandidateDecisionCount: this.multiCandidateDecisionCount,
      maxCandidateCount: this.maxCandidateCount,
      farthestChangedSelectionCount: this.farthestChangedSelectionCount,
    };
  }
}

function clipSegmentToBounds(p0, p1, bounds) {
  const x0 = p0.lon;
  const y0 = p0.lat;
  const x1 = p1.lon;
  const y1 = p1.lat;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const p = [-dx, dx, -dy, dy];
  const q = [x0 - bounds.minLon, bounds.maxLon - x0, y0 - bounds.minLat, bounds.maxLat - y0];
  let u0 = 0;
  let u1 = 1;

  for (let index = 0; index < 4; index++) {
    const pi = p[index];
    const qi = q[index];
    if (pi === 0) {
      if (qi < 0) return null;
      continue;
    }

    const t = qi / pi;
    if (pi < 0) {
      if (t > u1) return null;
      if (t > u0) u0 = t;
    } else {
      if (t < u0) return null;
      if (t < u1) u1 = t;
    }
  }

  return [
    { lat: y0 + u0 * dy, lon: x0 + u0 * dx },
    { lat: y0 + u1 * dy, lon: x0 + u1 * dx },
  ];
}

function isZeroLength(p0, p1, epsilon, topology = {}) {
  return graphPointDistance(p0, p1, topology) <= epsilon;
}

function graphPointDistance(p0, p1, topology = {}) {
  const dLat = p0.lat - p1.lat;
  let dLon = Math.abs(p0.lon - p1.lon);
  if (topology.wrapLongitude && topology.longitudePeriod > 0) {
    dLon = dLon % topology.longitudePeriod;
    dLon = Math.min(dLon, topology.longitudePeriod - dLon);
  }
  return Math.hypot(dLat, dLon);
}

function nearestWrappedLongitude(lon, referenceLon, topology = {}) {
  if (!topology.wrapLongitude || !(topology.longitudePeriod > 0)) return lon;

  const period = topology.longitudePeriod;
  let adjusted = lon;
  while (adjusted - referenceLon > period / 2) adjusted -= period;
  while (referenceLon - adjusted > period / 2) adjusted += period;
  return adjusted;
}

function canonicalLongitude(lon, topology = {}) {
  if (!topology.wrapLongitude || !(topology.longitudePeriod > 0)) return lon;
  const minLongitude = topology.minLongitude ?? 0;
  const period = topology.longitudePeriod;
  const shifted = lon - minLongitude;
  return ((shifted % period) + period) % period + minLongitude;
}

function pointWithinBounds(point, bounds) {
  return point.lon >= bounds.minLon
    && point.lon <= bounds.maxLon
    && point.lat >= bounds.minLat
    && point.lat <= bounds.maxLat;
}

function pointWithinBoundsWithTolerance(point, bounds, epsilon) {
  return point.lon >= bounds.minLon - epsilon
    && point.lon <= bounds.maxLon + epsilon
    && point.lat >= bounds.minLat - epsilon
    && point.lat <= bounds.maxLat + epsilon;
}

function nearlyEqual(left, right, epsilon) {
  return Math.abs(left - right) <= epsilon;
}

function uniqueSorted(values) {
  return Array.from(new Set(values)).sort();
}

function cloneCoordinate(coordinate) {
  return [coordinate[0], coordinate[1]];
}

function coordinateDistance(left, right) {
  return Math.hypot(left[0] - right[0], left[1] - right[1]);
}

function coordinatesEqual(left, right, epsilon) {
  return Math.abs(left[0] - right[0]) <= epsilon && Math.abs(left[1] - right[1]) <= epsilon;
}

function coordinatesClosed(coordinates, epsilon) {
  return coordinates.length >= 4 && coordinatesEqual(coordinates[0], coordinates[coordinates.length - 1], epsilon);
}

function appendCoordinatePart(chain, coordinates, orientation) {
  const part = orientation === 'reverse'
    ? coordinates.slice().reverse()
    : coordinates;
  chain.push(...part.slice(1).map(cloneCoordinate));
}

function componentIdFromPath(path) {
  const endpointKeys = [path.startNodeKey, path.endNodeKey]
    .filter(Boolean)
    .sort()
    .join('|');
  const bbox = pointBoundingBox(path.points || []);
  return [
    'component',
    String(path.level),
    endpointKeys,
    roundedNumber(bbox.minLon),
    roundedNumber(bbox.minLat),
    roundedNumber(bbox.maxLon),
    roundedNumber(bbox.maxLat),
    (path.nodeKeys || []).length,
    (path.tileIds || []).join('|'),
  ].join(':');
}

function pointBoundingBox(points) {
  if (!points.length) {
    return { minLon: 0, minLat: 0, maxLon: 0, maxLat: 0 };
  }

  return points.reduce((bbox, point) => ({
    minLon: Math.min(bbox.minLon, point.lon),
    minLat: Math.min(bbox.minLat, point.lat),
    maxLon: Math.max(bbox.maxLon, point.lon),
    maxLat: Math.max(bbox.maxLat, point.lat),
  }), {
    minLon: Infinity,
    minLat: Infinity,
    maxLon: -Infinity,
    maxLat: -Infinity,
  });
}

function roundedNumber(value) {
  return Number.isFinite(value) ? Number(value.toFixed(6)) : value;
}

function maxPathCandidateCount(candidateDecisions) {
  return candidateDecisions.reduce((max, decision) => Math.max(max, decision.candidateCount || 0), 0);
}

function countFeatureProperty(features, propertyName) {
  const counts = {};
  for (const feature of features) {
    const value = feature.properties?.[propertyName] || 'unknown';
    counts[value] = (counts[value] || 0) + 1;
  }
  return counts;
}

function componentSnapshot(feature) {
  const properties = feature.properties || {};
  return {
    componentId: properties.componentId,
    level: properties.level,
    topologyStatus: properties.topologyStatus || 'unknown',
    geometryType: feature.geometry?.type || 'unknown',
    sourceTileIds: properties.sourceTileIds || [],
    missingNeighborTiles: properties.missingNeighborTiles || [],
    bbox: geometryBoundingBox(feature.geometry),
  };
}

function lifecyclePredecessorScore(previous, current) {
  if (!previous.componentId || previous.componentId === current.componentId) return 0;
  if (previous.level !== current.level) return 0;

  let score = 0;
  const sharedSourceTiles = intersectionCount(previous.sourceTileIds, current.sourceTileIds);
  const resolvedMissingTiles = intersectionCount(previous.missingNeighborTiles, current.sourceTileIds);

  if (sharedSourceTiles > 0) score += Math.min(3, sharedSourceTiles);
  if (resolvedMissingTiles > 0) score += 4 + Math.min(2, resolvedMissingTiles);
  if (previous.topologyStatus === 'provisional' && current.topologyStatus !== 'provisional') score += 2;
  if (boundingBoxesTouchOrOverlap(previous.bbox, current.bbox, 1e-6)) score += 2;

  return score;
}

function intersectionCount(left, right) {
  const rightSet = new Set(right || []);
  return (left || []).filter(value => rightSet.has(value)).length;
}

function geometryBoundingBox(geometry) {
  const coordinates = flattenCoordinates(geometry?.coordinates || []);
  if (!coordinates.length) {
    return { minLon: 0, minLat: 0, maxLon: 0, maxLat: 0 };
  }

  return coordinates.reduce((bbox, coordinate) => ({
    minLon: Math.min(bbox.minLon, coordinate[0]),
    minLat: Math.min(bbox.minLat, coordinate[1]),
    maxLon: Math.max(bbox.maxLon, coordinate[0]),
    maxLat: Math.max(bbox.maxLat, coordinate[1]),
  }), {
    minLon: Infinity,
    minLat: Infinity,
    maxLon: -Infinity,
    maxLat: -Infinity,
  });
}

function flattenCoordinates(coordinates) {
  if (!Array.isArray(coordinates)) return [];
  if (coordinates.length >= 2 && typeof coordinates[0] === 'number' && typeof coordinates[1] === 'number') {
    return [coordinates];
  }
  return coordinates.flatMap(flattenCoordinates);
}

function boundingBoxesTouchOrOverlap(left, right, tolerance = 0) {
  return left.minLon <= right.maxLon + tolerance
    && left.maxLon + tolerance >= right.minLon
    && left.minLat <= right.maxLat + tolerance
    && left.maxLat + tolerance >= right.minLat;
}

function pointsEqual(a, b, epsilon) {
  return Math.abs(a[0] - b[0]) <= epsilon && Math.abs(a[1] - b[1]) <= epsilon;
}

module.exports = TopologyAwareStripBuilder;

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
