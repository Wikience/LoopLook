const Conrec = require('../../core/conrec');
const OrientationJunctions = require('../../core/orientationJunctions');

class FullGridPolygonReference {
  constructor(levels = [], options = {}) {
    this.levels = levels;
    this.epsilon = options.epsilon ?? 1e-4;
    this.gridResolution = options.gridResolution ?? 1;
    this.mu = options.mu ?? Math.SQRT2 * this.gridResolution;
    this.muSource = options.mu === undefined ? 'paper_default_sqrt2_grid_resolution' : 'explicit';
    this.includeUnclosedLineStrings = !!options.includeUnclosedLineStrings;
    this.continuationRule = options.continuationRule || 'farthest';
    this.conrec = options.conrec || new Conrec(options.conrecOptions || {});
    this.topology = {
      wrapLongitude: !!options.wrapLongitude,
      minLongitude: options.minLongitude ?? 0,
      longitudePeriod: options.longitudePeriod ?? 360,
    };
    this.unwrapOutputLongitudes = options.unwrapOutputLongitudes ?? this.topology.wrapLongitude;
    this.strictLongitudeRange = options.strictLongitudeRange || null;
    this.splitWrappedPolygons = !!options.splitWrappedPolygons || !!this.strictLongitudeRange;
  }

  generateReference(gridData) {
    if (!gridData || gridData.length === 0) {
      throw new Error('Empty grid data');
    }

    const segments = this.conrec.computeSegments(gridData, this.levels);
    return this.buildFromSegments(segments);
  }

  generateIsolinesAsGeoJSON(gridData, scaleFactor = 1000) {
    return this.referenceToGeoJSON(this.generateReference(gridData), scaleFactor);
  }

  buildFromSegments(segments) {
    const normalizedSegments = this.normalizeSegments(segments);
    const segmentsByLevel = this.groupSegmentsByLevel(normalizedSegments);
    const uniqueSegments = [...segmentsByLevel.values()].reduce((count, group) => count + group.length, 0);
    const polygons = [];
    const unclosed = [];
    const discarded = [];
    const metadata = {
      algorithm: 'full-grid-polygon-reference',
      epsilon: this.epsilon,
      mu: this.mu,
      muSource: this.muSource,
      gridResolution: this.gridResolution,
      inputSegments: normalizedSegments.length,
      uniqueSegments,
      duplicateSegments: normalizedSegments.length - uniqueSegments,
      naturalClosedPolygons: 0,
      repairedPolygons: 0,
      unclosedParts: 0,
      discardedSmallParts: 0,
      candidateDecisionCount: 0,
      multiCandidateDecisionCount: 0,
      repairCandidateDecisionCount: 0,
      ambiguousRepairCount: 0,
      levels: {},
    };

    for (const [level, levelSegments] of segmentsByLevel.entries()) {
      const levelResult = this.buildLevelReference(level, levelSegments);
      polygons.push(...levelResult.polygons);
      unclosed.push(...levelResult.unclosed);
      discarded.push(...levelResult.discarded);

      metadata.naturalClosedPolygons += levelResult.metadata.naturalClosedPolygons;
      metadata.repairedPolygons += levelResult.metadata.repairedPolygons;
      metadata.unclosedParts += levelResult.metadata.unclosedParts;
      metadata.discardedSmallParts += levelResult.metadata.discardedSmallParts;
      metadata.candidateDecisionCount += levelResult.metadata.candidateDecisionCount;
      metadata.multiCandidateDecisionCount += levelResult.metadata.multiCandidateDecisionCount;
      metadata.repairCandidateDecisionCount += levelResult.metadata.repairCandidateDecisionCount;
      metadata.ambiguousRepairCount += levelResult.metadata.ambiguousRepairCount;
      metadata.levels[String(level)] = levelResult.metadata;
    }

    return {
      polygons,
      unclosed,
      discarded,
      metadata,
    };
  }

  buildLevelReference(level, segments) {
    const index = new EndpointSegmentIndex(segments, this.epsilon, this.topology);
    const junctions = this.continuationRule === 'high-left' ? new OrientationJunctions(segments) : null;
    const usedSegments = new Set();
    const naturallyClosed = [];
    const unclosedParts = [];
    const metadata = {
      level,
      inputSegments: segments.length,
      naturalClosedPolygons: 0,
      repairedPolygons: 0,
      unclosedParts: 0,
      discardedSmallParts: 0,
      candidateDecisionCount: 0,
      multiCandidateDecisionCount: 0,
      repairCandidateDecisionCount: 0,
      ambiguousRepairCount: 0,
    };
    if (junctions) metadata.junctionPairing = {
      policy: 'above_level_sectors', pairedNodes: junctions.pairedNodes, unsupportedNodes: junctions.unsupportedNodes,
    };

    for (const segment of segments) {
      if (usedSegments.has(segment.id)) continue;

      const chain = {
        level,
        points: [clonePoint(segment.p1), clonePoint(segment.p2)],
        segmentIds: [segment.id],
        candidateDecisions: [],
      };
      usedSegments.add(segment.id);

      this.extendChain(chain, index, usedSegments, 'forward', metadata, junctions);
      if (!chain.unresolvedJunction && !chainIsClosed(chain, this.epsilon, this.topology, junctions)) {
        this.extendChain(chain, index, usedSegments, 'backward', metadata, junctions);
      }

      if (chainIsClosed(chain, this.epsilon, this.topology, junctions)) {
        closeExactly(chain.points);
        naturallyClosed.push({
          ...chain,
          closureType: 'natural_closed_polygon',
          topologyStatus: 'final',
          repaired: false,
          ambiguous: chain.candidateDecisions.some(decision => decision.candidateCount > 1),
        });
      } else {
        unclosedParts.push({
          ...chain,
          closureType: 'unclosed_part',
          topologyStatus: 'unclosed',
          repaired: false,
          ambiguous: chain.candidateDecisions.some(decision => decision.candidateCount > 1),
        });
      }
    }

    // A geometric gap repair must not override a refused junction decision.
    const unresolved = unclosedParts.filter(part => part.unresolvedJunction)
      .map(part => ({ ...part, closureType: 'unresolved_junction_part', topologyStatus: 'ambiguous', ambiguous: true }));
    const repairResult = this.repairUnclosedParts(level,
      unclosedParts.filter(part => !part.unresolvedJunction), metadata);
    repairResult.unclosed.push(...unresolved);
    const polygons = [...naturallyClosed, ...repairResult.repaired];

    metadata.naturalClosedPolygons = naturallyClosed.length;
    metadata.repairedPolygons = repairResult.repaired.length;
    metadata.unclosedParts = repairResult.unclosed.length;
    metadata.discardedSmallParts = repairResult.discarded.length;

    return {
      polygons,
      unclosed: repairResult.unclosed,
      discarded: repairResult.discarded,
      metadata,
    };
  }

  extendChain(chain, index, usedSegments, direction, metadata, junctions = null) {
    while (!chainIsClosed(chain, this.epsilon, this.topology, junctions)) {
      const searchPoint = direction === 'forward'
        ? chain.points[chain.points.length - 1]
        : chain.points[0];
      const previousPoint = direction === 'forward'
        ? chain.points[chain.points.length - 2]
        : chain.points[1];
      const candidates = index.findCandidates(searchPoint, usedSegments);
      const node = junctions?.get(searchPoint);
      if (candidates.length === 0) {
        if (junctions && node?.arms.length > 2) chain.unresolvedJunction = true;
        return;
      }

      metadata.candidateDecisionCount++;
      if (candidates.length > 1) metadata.multiCandidateDecisionCount++;

      let selected;
      if (junctions && (node?.arms.length > 2 || candidates.length > 1)) {
        const incomingId = direction === 'forward' ? chain.segmentIds.at(-1) : chain.segmentIds[0];
        const pairedId = node?.pairs?.get(incomingId);
        selected = candidates.find(candidate => candidate.segment.id === pairedId && candidate.distance === 0);
      } else {
        selected = this.selectContinuation(candidates, previousPoint);
      }
      chain.candidateDecisions.push({
        point: clonePoint(searchPoint),
        candidateCount: candidates.length,
        selectedSegmentId: selected?.segment.id ?? null,
      });
      if (!selected) {
        chain.unresolvedJunction = true;
        return;
      }

      usedSegments.add(selected.segment.id);
      if (junctions && direction === 'backward') chain.segmentIds.unshift(selected.segment.id);
      else chain.segmentIds.push(selected.segment.id);

      const nextPoint = clonePoint(selected.nextPoint);
      if (direction === 'forward') {
        chain.points.push(nextPoint);
      } else {
        chain.points.unshift(nextPoint);
      }
    }
  }

  selectContinuation(candidates, previousPoint) {
    if (this.continuationRule !== 'farthest' || !previousPoint) {
      return candidates[0];
    }

    return candidates.reduce((best, candidate) => {
      const candidateDistance = distance(previousPoint, candidate.nextPoint, this.topology);
      const bestDistance = distance(previousPoint, best.nextPoint, this.topology);
      if (candidateDistance > bestDistance) return candidate;
      if (candidateDistance === bestDistance && candidate.segment.id < best.segment.id) return candidate;
      return best;
    }, candidates[0]);
  }

  repairUnclosedParts(level, unclosedParts, metadata) {
    const available = new Set(unclosedParts.map((_, index) => index));
    const repaired = [];
    const unclosed = [];
    const discarded = [];

    for (let index = 0; index < unclosedParts.length; index++) {
      if (!available.has(index)) continue;
      available.delete(index);

      const chain = cloneChain(unclosedParts[index]);
      chain.repairSteps = [];
      let ambiguous = !!chain.ambiguous;
      let totalRepairDistance = 0;

      while (!isClosed(chain.points, this.epsilon, this.topology)) {
        if (chain.points.length <= 2) {
          discarded.push({
            ...chain,
            closureType: 'discarded_small_part',
            topologyStatus: 'discarded',
          });
          break;
        }

        const candidates = this.findRepairCandidates(chain, unclosedParts, available);
        if (candidates.length > 0) {
          metadata.repairCandidateDecisionCount++;
          if (candidates.length > 1) {
            metadata.ambiguousRepairCount++;
            ambiguous = true;
          }

          const selected = candidates[0];
          available.delete(selected.index);
          totalRepairDistance += selected.distance;
          chain.repairSteps.push({
            type: 'glue_part',
            candidateCount: candidates.length,
            distance: selected.distance,
            mergedSegmentIds: unclosedParts[selected.index].segmentIds.slice(),
          });
          appendRepairPart(chain, unclosedParts[selected.index], selected.orientation);
          continue;
        }

        const closingDistance = distance(chain.points[chain.points.length - 1], chain.points[0], this.topology);
        if (closingDistance <= this.mu) {
          totalRepairDistance += closingDistance;
          chain.repairSteps.push({
            type: 'close_to_start',
            distance: closingDistance,
            candidateCount: 1,
          });
          chain.points.push(clonePoint(chain.points[0]));
          break;
        }

        unclosed.push({
          ...chain,
          closureType: 'unclosed_part',
          topologyStatus: 'unclosed',
          ambiguous,
          repairDistance: totalRepairDistance,
        });
        break;
      }

      if (discarded.some(part => part.segmentIds.join(',') === chain.segmentIds.join(','))) {
        continue;
      }

      if (isClosed(chain.points, this.epsilon, this.topology)) {
        closeExactly(chain.points);
        repaired.push({
          ...chain,
          level,
          closureType: 'repaired_glue_u_polygon',
          topologyStatus: 'final',
          repaired: true,
          ambiguous,
          repairDistance: totalRepairDistance,
        });
      }
    }

    return { repaired, unclosed, discarded };
  }

  findRepairCandidates(chain, unclosedParts, available) {
    const currentEnd = chain.points[chain.points.length - 1];
    const candidates = [];

    for (const index of available) {
      const part = unclosedParts[index];
      const startDistance = distance(currentEnd, part.points[0], this.topology);
      if (startDistance <= this.mu) {
        candidates.push({ index, distance: startDistance, orientation: 'forward' });
      }

      const endDistance = distance(currentEnd, part.points[part.points.length - 1], this.topology);
      if (endDistance <= this.mu) {
        candidates.push({ index, distance: endDistance, orientation: 'reverse' });
      }
    }

    return candidates.sort((left, right) => {
      if (left.distance !== right.distance) return left.distance - right.distance;
      return left.index - right.index;
    });
  }

  referenceToGeoJSON(reference, scaleFactor = 1000) {
    const features = reference.polygons.map(polygon => this.chainToFeature(polygon, scaleFactor));

    if (this.includeUnclosedLineStrings) {
      for (const chain of reference.unclosed) {
        features.push(this.chainToFeature(chain, scaleFactor));
      }
    }

    return {
      type: 'FeatureCollection',
      features,
      metadata: reference.metadata,
    };
  }

  chainToFeature(chain, scaleFactor) {
    let coordinates = chain.points.map(point => [point.lon / scaleFactor, point.lat / scaleFactor]);
    if (this.unwrapOutputLongitudes) {
      coordinates = unwrapCoordinateLongitudes(coordinates, {
        ...this.topology,
        minLongitude: this.topology.minLongitude / scaleFactor,
        longitudePeriod: this.topology.longitudePeriod / scaleFactor,
      });
    }
    const closed = !chain.unresolvedJunction && isClosed(chain.points, this.epsilon, this.topology);
    const polygonParts = closed && this.splitWrappedPolygons
      ? splitPolygonRingByLongitudeRange(coordinates, this.outputLongitudeRange(scaleFactor), this.topology.longitudePeriod / scaleFactor)
      : null;

    return {
      type: 'Feature',
      properties: {
        level: chain.level,
        algorithm: 'full-grid-polygon-reference',
        closed,
        topologyStatus: chain.topologyStatus,
        closureType: chain.closureType,
        repaired: !!chain.repaired,
        ambiguous: !!chain.ambiguous,
        repairDistance: chain.repairDistance || 0,
        segmentCount: chain.segmentIds.length,
        outputLongitudesUnwrapped: !!this.unwrapOutputLongitudes,
        outputLongitudesSplit: !!(polygonParts && polygonParts.length > 1),
      },
      geometry: this.geometryForCoordinates(closed, coordinates, polygonParts),
    };
  }

  outputLongitudeRange(scaleFactor) {
    if (this.strictLongitudeRange) {
      return {
        min: this.strictLongitudeRange.min,
        max: this.strictLongitudeRange.max,
      };
    }

    return {
      min: this.topology.minLongitude / scaleFactor,
      max: (this.topology.minLongitude + this.topology.longitudePeriod) / scaleFactor,
    };
  }

  geometryForCoordinates(closed, coordinates, polygonParts) {
    if (!closed) {
      return { type: 'LineString', coordinates };
    }

    if (polygonParts && polygonParts.length > 1) {
      return { type: 'MultiPolygon', coordinates: polygonParts.map(part => [part]) };
    }

    if (polygonParts && polygonParts.length === 1) {
      return { type: 'Polygon', coordinates: [polygonParts[0]] };
    }

    return { type: 'Polygon', coordinates: [coordinates] };
  }

  normalizeSegments(segments) {
    return (segments || [])
      .filter(segment => segment && segment.p1 && segment.p2)
      .filter(segment => isFinitePoint(segment.p1) && isFinitePoint(segment.p2))
      .map((segment, index) => ({
        ...segment,
        id: segment.id ?? index,
        p1: clonePoint(segment.p1),
        p2: clonePoint(segment.p2),
      }));
  }

  groupSegmentsByLevel(segments) {
    const grouped = new Map();
    for (const segment of segments) {
      const key = segment.level;
      if (!grouped.has(key)) grouped.set(key, new Map());
      // Shared on-level edges can be emitted by both incident cells/triangles.
      // Assemble their geometric union once; do not round or snap nearby edges.
      const endpoints = [segment.p1, segment.p2].map(p => [p.lat, p.lon])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const edgeKey = JSON.stringify(endpoints);
      const existing = grouped.get(key).get(edgeKey);
      if (!existing) grouped.get(key).set(edgeKey, segment);
      else {
        const sameDirection = existing.p1.lat === segment.p1.lat && existing.p1.lon === segment.p1.lon;
        if (typeof segment.aboveLeft !== 'boolean'
          || existing.aboveLeft !== (sameDirection ? segment.aboveLeft : !segment.aboveLeft)) existing.aboveLeft = null;
      }
    }
    return new Map([...grouped].map(([level, edges]) => [level, [...edges.values()]]));
  }
}

class EndpointSegmentIndex {
  constructor(segments, epsilon, topology = {}) {
    this.segments = segments;
    this.segmentById = new Map(segments.map(segment => [segment.id, segment]));
    this.epsilon = epsilon;
    this.topology = topology;
    this.index = new Map();
    for (const segment of segments) {
      this.addEndpoint(segment.p1, segment.id);
      this.addEndpoint(segment.p2, segment.id);
    }
  }

  addEndpoint(point, segmentId) {
    const key = this.key(point);
    if (!this.index.has(key)) this.index.set(key, new Set());
    this.index.get(key).add(segmentId);
  }

  findCandidates(point, usedSegments) {
    const seen = new Set();
    const candidates = [];
    const qLat = Math.round(point.lat / this.epsilon);
    const qLon = Math.round(canonicalLongitude(point.lon, this.topology) / this.epsilon);

    for (let dLat = -1; dLat <= 1; dLat++) {
      for (let dLon = -1; dLon <= 1; dLon++) {
        const bucket = this.index.get(`${qLat + dLat}:${qLon + dLon}`);
        if (!bucket) continue;

        for (const segmentId of bucket) {
          if (seen.has(segmentId) || usedSegments.has(segmentId)) continue;
          seen.add(segmentId);
          const segment = this.segmentById.get(segmentId);
          const p1Distance = distance(point, segment.p1, this.topology);
          const p2Distance = distance(point, segment.p2, this.topology);
          if (p1Distance <= this.epsilon) {
            candidates.push({ segment, nextPoint: segment.p2, distance: p1Distance });
          } else if (p2Distance <= this.epsilon) {
            candidates.push({ segment, nextPoint: segment.p1, distance: p2Distance });
          }
        }
      }
    }

    return candidates;
  }

  key(point) {
    return `${Math.round(point.lat / this.epsilon)}:${Math.round(canonicalLongitude(point.lon, this.topology) / this.epsilon)}`;
  }
}

function appendRepairPart(chain, part, orientation) {
  const points = orientation === 'reverse'
    ? part.points.slice().reverse()
    : part.points;
  chain.points.push(...points.slice(1).map(clonePoint));
  chain.segmentIds.push(...part.segmentIds);
  chain.candidateDecisions.push(...(part.candidateDecisions || []));
}

function cloneChain(chain) {
  return {
    ...chain,
    points: chain.points.map(clonePoint),
    segmentIds: chain.segmentIds.slice(),
    candidateDecisions: (chain.candidateDecisions || []).map(decision => ({ ...decision })),
  };
}

function closeExactly(points) {
  if (points.length < 2) return;
  points[points.length - 1] = clonePoint(points[0]);
}

function isClosed(points, epsilon, topology = {}) {
  if (!points || points.length < 4) return false;
  return distance(points[0], points[points.length - 1], topology) <= epsilon;
}

function chainIsClosed(chain, epsilon, topology, junctions) {
  if (chain.unresolvedJunction || !isClosed(chain.points, epsilon, topology)) return false;
  const node = junctions?.get(chain.points[0]);
  if (!node || node.arms.length <= 2) return true;
  // Returning to a start coordinate is insufficient if its incoming arm is
  // assigned to another outgoing arm. Complete the preassigned pairing first.
  return node.pairs?.get(chain.segmentIds.at(-1)) === chain.segmentIds[0];
}

function distance(left, right, topology = {}) {
  const dLat = left.lat - right.lat;
  let dLon = Math.abs(left.lon - right.lon);
  if (topology.wrapLongitude && topology.longitudePeriod > 0) {
    dLon = dLon % topology.longitudePeriod;
    dLon = Math.min(dLon, topology.longitudePeriod - dLon);
  }
  return Math.hypot(dLat, dLon);
}

function canonicalLongitude(lon, topology = {}) {
  if (!topology.wrapLongitude || !(topology.longitudePeriod > 0)) return lon;
  const minLongitude = topology.minLongitude ?? 0;
  const period = topology.longitudePeriod;
  const shifted = lon - minLongitude;
  return ((shifted % period) + period) % period + minLongitude;
}

function unwrapCoordinateLongitudes(coordinates, topology = {}) {
  if (!topology.wrapLongitude || !(topology.longitudePeriod > 0) || coordinates.length < 2) {
    return coordinates;
  }

  const period = topology.longitudePeriod;
  const halfPeriod = period / 2;
  const unwrapped = [coordinates[0].slice()];

  for (let index = 1; index < coordinates.length; index++) {
    const previousLon = unwrapped[index - 1][0];
    let lon = coordinates[index][0];

    while (lon - previousLon > halfPeriod) lon -= period;
    while (previousLon - lon > halfPeriod) lon += period;

    unwrapped.push([lon, coordinates[index][1]]);
  }

  return unwrapped;
}

function splitPolygonRingByLongitudeRange(coordinates, range, period) {
  if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max) || range.max <= range.min) {
    return [closeRing(coordinates)];
  }

  const ring = closeRing(coordinates);
  if (ring.length < 4) return [];

  const minLon = Math.min(...ring.map(coordinate => coordinate[0]));
  const maxLon = Math.max(...ring.map(coordinate => coordinate[0]));
  if (minLon >= range.min && maxLon <= range.max) {
    return [ring];
  }

  const offsets = longitudeCopyOffsets(minLon, maxLon, range, period);
  const parts = [];
  const seen = new Set();

  for (const offset of offsets) {
    const shifted = ring.map(([lon, lat]) => [lon + offset, lat]);
    const clipped = closeRing(cleanRing(clipRingByLongitude(shifted, range.min, range.max)));
    if (clipped.length < 4 || Math.abs(ringArea(clipped)) <= 1e-12) continue;

    const key = clipped
      .map(([lon, lat]) => `${lon.toFixed(9)},${lat.toFixed(9)}`)
      .join(';');
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(clipped);
  }

  return parts.length > 0 ? parts : [ring];
}

function longitudeCopyOffsets(minLon, maxLon, range, period) {
  if (!(period > 0)) return [0];

  const first = Math.floor((range.min - maxLon) / period) - 1;
  const last = Math.ceil((range.max - minLon) / period) + 1;
  const offsets = [];
  for (let copy = first; copy <= last; copy++) {
    const offset = copy * period;
    if (maxLon + offset < range.min || minLon + offset > range.max) continue;
    offsets.push(offset);
  }
  if (!offsets.includes(0) && maxLon >= range.min && minLon <= range.max) offsets.push(0);
  return offsets.sort((left, right) => left - right);
}

function clipRingByLongitude(ring, minLon, maxLon) {
  return clipByLongitudeBoundary(
    clipByLongitudeBoundary(ring, minLon, coordinate => coordinate[0] >= minLon),
    maxLon,
    coordinate => coordinate[0] <= maxLon,
  );
}

function clipByLongitudeBoundary(ring, boundaryLon, isInside) {
  if (!ring || ring.length === 0) return [];

  const output = [];
  for (let index = 0; index < ring.length; index++) {
    const current = ring[index];
    const previous = ring[(index + ring.length - 1) % ring.length];
    const currentInside = isInside(current);
    const previousInside = isInside(previous);

    if (currentInside) {
      if (!previousInside) output.push(intersectLongitude(previous, current, boundaryLon));
      output.push(current);
    } else if (previousInside) {
      output.push(intersectLongitude(previous, current, boundaryLon));
    }
  }

  return output;
}

function intersectLongitude(left, right, boundaryLon) {
  if (left[0] === right[0]) return [boundaryLon, left[1]];
  const ratio = (boundaryLon - left[0]) / (right[0] - left[0]);
  return [boundaryLon, left[1] + ratio * (right[1] - left[1])];
}

function closeRing(coordinates) {
  if (!coordinates || coordinates.length === 0) return [];
  const ring = coordinates.map(coordinate => coordinate.slice());
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push(first.slice());
  }
  return ring;
}

function cleanRing(ring) {
  const cleaned = [];
  for (const coordinate of ring || []) {
    const previous = cleaned[cleaned.length - 1];
    if (previous && previous[0] === coordinate[0] && previous[1] === coordinate[1]) continue;
    cleaned.push(coordinate);
  }
  return cleaned;
}

function ringArea(ring) {
  let area = 0;
  for (let index = 0; index < ring.length - 1; index++) {
    const [x1, y1] = ring[index];
    const [x2, y2] = ring[index + 1];
    area += x1 * y2 - x2 * y1;
  }
  return area / 2;
}

function clonePoint(point) {
  return { lat: point.lat, lon: point.lon };
}

function isFinitePoint(point) {
  return Number.isFinite(point.lat) && Number.isFinite(point.lon);
}

module.exports = FullGridPolygonReference;

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
