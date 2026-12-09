// Experimental exact-endpoint LoopLook. Each snapshot replays all available
// segments; this is not yet a persistent incremental tile builder.
const path = require('node:path');
const jsts = require(require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }));
const { pointKey, storeSegments, canonicalRing, compressPaths } = require('./loopLookGraph');
const applyEvidence = require('./loopLookEvidence');

class LoopLook {
  constructor({ maxStates = 20000 } = {}) {
    if (!Number.isSafeInteger(maxStates) || maxStates < 1) throw new Error('maxStates must be a positive integer');
    this.maxStates = maxStates;
    this.segments = new Map();
  }

  addSegments(segments) {
    storeSegments(this.segments, segments);
    return this;
  }

  snapshot({ contextComplete = false, scalarSelection = false, nearEndpointRadius = 0,
    compareNearEndpoints = false, maxAssociationStates = 64, scalarField, provisionalMode } = {}) {
    const segments = [...this.segments.values()].sort((a, b) => a.id.localeCompare(b.id));
    const groups = new Map();
    for (const segment of segments) {
      if (!groups.has(segment.level)) groups.set(segment.level, []);
      groups.get(segment.level).push(segment);
    }
    const candidates = new Map(), forks = [], pruning = [];
    let exploredStates = 0, createdStates = 0, peakPendingVersions = 0, resourceLimited = false;
    let searchChains = 0;
    const reader = new jsts.io.GeoJSONReader();

    for (const [level, edges] of groups) {
      const nodes = new Map();
      for (const edge of edges) for (const point of [edge.p1, edge.p2]) {
        const key = pointKey(point);
        if (!nodes.has(key)) nodes.set(key, { point, edges: [] });
        if (!nodes.get(key).edges.includes(edge)) nodes.get(key).edges.push(edge);
      }
      const { chains, adjacency } = compressPaths(nodes, edges);
      searchChains += chains.length;
      // Explore both orientations of each chain, not every edge within it.
      // Parent links share history within this replay; they do not persist
      // between snapshots. Outside tails remain in the source store.
      for (const seed of chains) for (const reversed of [false, true]) {
        if (createdStates >= this.maxStates) { resourceLimited = true; continue; }
        const first = reversed ? seed.vertices.at(-1) : seed.vertices[0];
        const pending = [{ chain: seed, reversed, parent: null }];
        createdStates++;
        while (pending.length) {
          peakPendingVersions = Math.max(peakPendingVersions, pending.length);
          const version = pending.pop();
          exploredStates++;
          const history = [];
          for (let step = version; step; step = step.parent) history.push(step);
          history.reverse();
          const ends = [first, ...history.map(step => step.reversed
            ? step.chain.vertices[0] : step.chain.vertices.at(-1))];
          const end = ends.at(-1);
          const repeated = ends.slice(0, -1).indexOf(end);
          const expand = steps => {
            const vertices = [], edgeIds = [];
            for (const step of steps) {
              const points = step.reversed ? [...step.chain.vertices].reverse() : step.chain.vertices;
              for (let i = 0; i < points.length - 1; i++) vertices.push(points[i]);
              const ids = step.reversed ? [...step.chain.edgeIds].reverse() : step.chain.edgeIds;
              // Avoid argument-count limits for long source chains.
              for (const id of ids) edgeIds.push(id);
            }
            if (steps.length) vertices.push(steps.at(-1).reversed
              ? steps.at(-1).chain.vertices[0] : steps.at(-1).chain.vertices.at(-1));
            return { vertices, edgeIds };
          };
          if (repeated !== -1) {
            const { vertices, edgeIds } = expand(history.slice(repeated));
            const outsideSegmentIds = expand(history.slice(0, repeated)).edgeIds;
            if (edgeIds.length < 3) continue; // No reversal/zero-length polygon.
            const key = JSON.stringify([level, canonicalRing(vertices)]);
            if (!candidates.has(key)) {
              const points = vertices.map(v => nodes.get(v).point);
              const geometry = reader.read({ type: 'Polygon', coordinates: [points.map(p => [p.lon, p.lat])] });
              const validity = new jsts.operation.valid.IsValidOp(geometry);
              const valid = validity.isValid() && geometry.getArea() > 0;
              candidates.set(key, { id: key, level, points, segmentIds: edgeIds,
                valid, validationError: valid ? null : String(validity.getValidationError() || 'Zero area'),
                provisional: !contextComplete });
            }
            if (candidates.get(key).valid && outsideSegmentIds.length) pruning.push({ ringId: key, outsideSegmentIds,
              retainedAs: 'source retained for other versions' });
            continue;
          }
          const used = new Set(history.map(step => step.chain.id));
          const choices = adjacency.get(end).filter(chain => !used.has(chain.id)).flatMap(chain => {
            // A self-loop chain has two orientations at the same endpoint.
            const directions = chain.vertices[0] === chain.vertices.at(-1)
              ? [false, true] : [chain.vertices[0] !== end];
            return directions.map(direction => ({ chain, reversed: direction, parent: version }));
          });
          if (choices.length > 1) forks.push({ level, at: nodes.get(end).point,
            prefixSegmentIds: expand(history).edgeIds,
            candidateSegmentIds: choices.map(choice => choice.reversed
              ? choice.chain.edgeIds.at(-1) : choice.chain.edgeIds[0]) });
          for (const choice of choices) {
            if (createdStates >= this.maxStates) { resourceLimited = true; continue; }
            pending.push(choice);
            createdStates++;
          }
        }
      }
    }

    // Point-touching rings are compatible in this prototype. Shared edges are
    // left as explicit conflicts; closure does not justify selecting a region.
    const evidence = applyEvidence([...candidates.values()], segments, { scalarSelection, nearEndpointRadius });
    const owners = new Map(), conflicts = [];
    for (const ring of candidates.values()) if (ring.valid && !evidence.rejected.has(ring.id)) for (const id of ring.segmentIds) {
      if (!owners.has(id)) owners.set(id, []);
      owners.get(id).push(ring.id);
    }
    const conflicting = new Set();
    for (const [segmentId, ringIds] of owners) if (ringIds.length > 1) {
      conflicts.push({ segmentId, ringIds });
      ringIds.forEach(id => conflicting.add(id));
    }
    for (const ring of candidates.values()) ring.status = !ring.valid ? 'invalid'
      : evidence.rejected.has(ring.id) ? 'scalar-incompatible'
        : ring.scalarEvidence?.unknownVertices.length ? 'scalar-unknown'
        : conflicting.has(ring.id) ? 'conflicting' : resourceLimited ? 'resource-limited' : 'accepted';
    const rings = [...candidates.values()].filter(ring => ring.status === 'accepted');
    const represented = new Set(rings.flatMap(ring => ring.segmentIds));
    const residualSegments = segments.filter(segment => !represented.has(segment.id)).map(segment => ({
      ...segment, sourceIds: [...segment.sourceIds], status: resourceLimited ? 'resource-limited'
        : contextComplete ? 'open-or-unresolved' : 'waiting-or-unresolved',
    }));
    residualSegments.forEach(segment => represented.add(segment.id));
    return { mode: 'exact-endpoint snapshot/replay', contextComplete,
      evidence: evidence.diagnostics,
      nearEndpointAnalysis: compareNearEndpoints ? require('./loopLookNear')(segments,
        evidence.diagnostics.associations, { maxAssociationStates, maxStates: this.maxStates,
          scalarField, contextComplete, provisionalMode }) : undefined,
      rings, candidates: [...candidates.values()], residualSegments, conflicts, forks, pruning,
      accounting: { sourceEdges: segments.length, representedEdges: represented.size,
        missingEdges: segments.filter(segment => !represented.has(segment.id)).length },
      exploration: { maxStates: this.maxStates, stateUnit: 'oriented degree-two chain extension',
        searchChains, createdStates, exploredStates, peakPendingVersions, resourceLimited } };
  }
}

module.exports = LoopLook;

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
