// Persistent exact-endpoint segment engine. Tile extraction and coverage remain caller-owned.
const path = require('node:path');
const jsts = require(require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }));
const { pointKey, storeSegments, canonicalRing, compressPaths } = require('./loopLookGraph');
const applyEvidence = require('./loopLookEvidence');
const nodeKey = (level, point) => JSON.stringify([level, point]);

class IncrementalLoopLook {
  constructor({ maxStates = 20000 } = {}) {
    if (!Number.isSafeInteger(maxStates) || maxStates < 1) throw new Error('maxStates must be a positive integer');
    this.maxStates = maxStates;
    this.sources = new Map();
    this.owners = new Map();
    this.segments = new Map();
    this.nodes = new Map();
    this.components = new Map();
    this.nodeComponents = new Map();
    this.chains = new Map();
    this.adjacency = new Map();
    this.versions = new Map();
    this.atEnd = new Map();
    this.roots = new Map();
    this.pending = [];
    this.queued = new Set();
    this.nextId = 0;
    this.liveStates = 0;
    this.revision = 0;
    this.previousVersionIds = new Set();
    this.stats = { recomputedComponents: 0, invalidatedVersions: 0, createdVersions: 0, resumedVersionIds: new Set() };
    this.reader = new jsts.io.GeoJSONReader();
    this.nearState = { hypotheses: new Map(), nextId: 0, scalarValues: new Map(),
      scalarRevision: undefined, sample: null, invalidatedSamples: 0 };
    this.provisionalIds = new Set();
  }

  // revision is the new field revision, not the segment/source revision.
  // List every changed cell (all incident cells for a changed corner sample).
  invalidateScalarCells(cells, revision) {
    const state = this.nearState;
    if (!Array.isArray(cells) || cells.some(cell => typeof cell !== 'string' || !cell.length)
      || !Number.isSafeInteger(revision) || revision < 0 || state.scalarRevision === undefined
      || revision <= state.scalarRevision) throw new Error('Scalar invalidation requires cells and a newer field revision');
    const changed = new Set(cells);
    for (const [key, result] of state.scalarValues) if (result.support.cells.some(cell => changed.has(cell))) {
      state.scalarValues.delete(key);
      state.invalidatedSamples++;
    }
    state.scalarRevision = revision;
    return this;
  }

  compareNear(segments, associations, options) {
    const state = this.nearState, field = options.scalarField, used = new Set();
    let cacheHits = 0, scalarReads = 0;
    let scalarField = field;
    const versioned = field?.revision !== undefined;
    if (versioned && (!Number.isSafeInteger(field.revision) || field.revision < 0))
      throw new Error('scalarField.revision must be a nonnegative safe integer');
    if (!versioned || state.sample !== field.sample || state.scalarRevision !== field.revision) {
      state.invalidatedSamples += state.scalarValues.size;
      state.scalarValues.clear();
    }
    state.sample = field?.sample;
    state.scalarRevision = versioned ? field.revision : undefined;
    if (field) {
      const sample = point => {
        const key = pointKey(point);
        used.add(key);
        if (state.scalarValues.has(key)) { cacheHits++; return state.scalarValues.get(key); }
        scalarReads++;
        const value = field.sample(point);
        // Untracked/unknown dependencies cannot be selectively invalidated.
        if (versioned && Number.isFinite(value?.value) && value?.support?.complete === true && Array.isArray(value.support.cells)
          && value.support.cells.length && value.support.cells.every(cell => typeof cell === 'string' && cell.length))
          state.scalarValues.set(key, structuredClone(value));
        return value;
      };
      // Area support is deliberately refreshed, even when point queries are reused.
      sample.certifyRegion = field.sample.certifyRegion;
      scalarField = { ...field, sample };
    }
    const result = require('./loopLookNear')(segments, associations,
      { ...options, scalarField, persistent: state });
    for (const key of state.scalarValues.keys()) if (!used.has(key)) state.scalarValues.delete(key);
    Object.assign(result.incremental, { scalarRevision: state.scalarRevision ?? null, scalarReads, cacheHits,
      invalidatedSamples: state.invalidatedSamples, cachedSamples: state.scalarValues.size });
    state.invalidatedSamples = 0;
    // No caller-owned snapshot may mutate the persistent geometry or sample store.
    return structuredClone(result);
  }

  // Replacing a named source is atomic with respect to input validation. Shared
  // edges survive removal of one owner; [] withdraws that source completely.
  replaceSource(sourceId, segments) {
    if (typeof sourceId !== 'string' || !sourceId.length) throw new Error('sourceId must be a nonempty string');
    const next = storeSegments(new Map(), segments);
    const previous = this.sources.get(sourceId) || new Map();
    const touched = new Set([...previous.keys(), ...next.keys()]);
    const changed = [], affected = new Set(), seeds = new Set();
    for (const id of touched) {
      const edge = next.get(id) || previous.get(id);
      const wasPresent = this.segments.has(id);
      let owners = this.owners.get(id);
      if (!owners) this.owners.set(id, owners = new Map());
      owners.delete(sourceId);
      if (next.has(id)) owners.set(sourceId, next.get(id));
      if (wasPresent !== !!owners.size) {
        changed.push({ edge, adding: !!owners.size });
        for (const p of [edge.p1, edge.p2]) {
          const key = nodeKey(edge.level, pointKey(p));
          seeds.add(key);
          if (this.nodeComponents.has(key)) affected.add(this.nodeComponents.get(key));
        }
      }
      if (owners.size) {
        const representative = storeSegments(new Map(), owners.values()).get(id);
        this.segments.set(id, { ...representative,
          sourceIds: new Set([...owners.values()].flatMap(s => [...s.sourceIds])) });
      } else {
        this.owners.delete(id);
        this.segments.delete(id);
      }
    }
    if (next.size) this.sources.set(sourceId, next); else this.sources.delete(sourceId);
    this.revision++;
    for (const { edge, adding } of changed) for (const p of
      new Map([edge.p1, edge.p2].map(point => [pointKey(point), point])).values()) {
      const key = nodeKey(edge.level, pointKey(p));
      if (adding && !this.nodes.has(key)) this.nodes.set(key, {
        key, level: edge.level, point: p, localKey: pointKey(p), edges: new Set(),
      });
      const node = this.nodes.get(key);
      if (adding) node.edges.add(edge.id); else node.edges.delete(edge.id);
      if (!node.edges.size) this.nodes.delete(key);
    }
    if (changed.length) this.updateComponents(affected, seeds);
    return this;
  }

  updateComponents(affected, seeds) {
    const oldChains = new Set(), anchors = new Set();
    for (const id of affected) {
      const component = this.components.get(id);
      for (const key of component.nodes) { seeds.add(key); this.nodeComponents.delete(key); }
      for (const chain of component.chains) {
        oldChains.add(chain);
        anchors.add(nodeKey(chain.level, chain.vertices[0]));
        anchors.add(nodeKey(chain.level, chain.vertices.at(-1)));
      }
      this.components.delete(id);
    }
    const rebuilt = [], seen = new Set(), desired = new Map();
    for (const seed of seeds) if (this.nodes.has(seed) && !seen.has(seed)) {
      const queue = [seed], keys = new Set(), edges = new Set();
      seen.add(seed);
      for (let i = 0; i < queue.length; i++) {
        const key = queue[i], node = this.nodes.get(key);
        keys.add(key);
        for (const id of node.edges) {
          edges.add(id);
          const edge = this.segments.get(id);
          for (const p of [edge.p1, edge.p2]) {
            const other = nodeKey(edge.level, pointKey(p));
            if (!seen.has(other)) { seen.add(other); queue.push(other); }
          }
        }
      }
      const level = this.nodes.get(seed).level;
      const localNodes = new Map([...keys].map(key => {
        const node = this.nodes.get(key);
        return [node.localKey, { point: node.point, edges: [...node.edges].map(id => this.segments.get(id)) }];
      }));
      const localAnchors = new Set([...keys].filter(key => anchors.has(key) || this.roots.has(key))
        .map(key => this.nodes.get(key).localKey));
      const sortedEdges = [...edges].map(id => this.segments.get(id)).sort((a, b) => a.id.localeCompare(b.id));
      const compressed = compressPaths(localNodes, sortedEdges, localAnchors);
      const component = { id: ++this.nextId, nodes: keys, chains: new Set() };
      for (const chain of compressed.chains) {
        const identity = JSON.stringify([...chain.edgeIds].sort());
        let stored = this.chains.get(identity);
        if (!stored) stored = { ...chain, id: ++this.nextId, identity, level, versions: new Set() };
        desired.set(identity, stored);
        component.chains.add(stored);
      }
      rebuilt.push(component);
    }
    for (const chain of oldChains) if (!desired.has(chain.identity)) {
      for (const version of [...chain.versions]) this.invalidate(version);
      this.chains.delete(chain.identity);
      for (const end of new Set([chain.vertices[0], chain.vertices.at(-1)])) {
        const key = nodeKey(chain.level, end);
        this.adjacency.get(key).delete(chain);
        if (!this.adjacency.get(key).size) this.adjacency.delete(key);
      }
    }
    for (const [key, root] of this.roots) if (!this.nodes.has(key)) {
      this.invalidate(root);
      this.roots.delete(key);
    }
    const added = [];
    for (const [identity, chain] of desired) if (!this.chains.has(identity)) {
      this.chains.set(identity, chain);
      added.push(chain);
      for (const end of new Set([chain.vertices[0], chain.vertices.at(-1)])) {
        const key = nodeKey(chain.level, end);
        if (!this.adjacency.has(key)) this.adjacency.set(key, new Set());
        this.adjacency.get(key).add(chain);
      }
    }
    for (const component of rebuilt) {
      this.components.set(component.id, component);
      for (const key of component.nodes) this.nodeComponents.set(key, component.id);
      if (![...component.nodes].some(key => this.roots.has(key))) {
        const chain = component.chains.values().next().value;
        const end = nodeKey(chain.level, chain.vertices[0]);
        const root = { id: ++this.nextId, end, level: chain.level, parent: null,
          chain: null, children: new Map(), alive: true, closed: false };
        this.roots.set(end, root);
        this.versions.set(root.id, root);
        this.registerEnd(root);
        for (const choice of this.choices(root)) this.enqueue(root, choice.chain, choice.reversed);
      }
    }
    this.stats.recomputedComponents += rebuilt.length;
    for (const chain of added) for (const end of new Set([chain.vertices[0], chain.vertices.at(-1)])) {
      const key = nodeKey(chain.level, end);
      for (const version of this.atEnd.get(key) || []) {
        if (this.history(version).some(step => step.chain === chain)) continue;
        for (const reversed of chain.vertices[0] === chain.vertices.at(-1)
          ? [false, true] : [chain.vertices[0] !== end]) this.enqueue(version, chain, reversed);
      }
    }
  }

  registerEnd(version) {
    if (!this.atEnd.has(version.end)) this.atEnd.set(version.end, new Set());
    this.atEnd.get(version.end).add(version);
  }

  invalidate(first) {
    const stack = [first];
    while (stack.length) {
      const version = stack.pop();
      if (!version.alive) continue;
      version.alive = false;
      for (const child of version.children.values()) stack.push(child);
      if (version.parent) version.parent.children.delete(version.childKey);
      if (version.chain) { version.chain.versions.delete(version); this.liveStates--; }
      const ends = this.atEnd.get(version.end);
      if (ends) { ends.delete(version); if (!ends.size) this.atEnd.delete(version.end); }
      this.versions.delete(version.id);
      this.stats.invalidatedVersions++;
    }
  }

  history(version) {
    const steps = [];
    for (let step = version; step.chain; step = step.parent) steps.push(step);
    return steps.reverse();
  }

  expand(steps) {
    const vertices = [], edgeIds = [];
    for (const step of steps) {
      const points = step.reversed ? [...step.chain.vertices].reverse() : step.chain.vertices;
      const ids = step.reversed ? [...step.chain.edgeIds].reverse() : step.chain.edgeIds;
      for (let i = 0; i < points.length - 1; i++) vertices.push(points[i]);
      for (const id of ids) edgeIds.push(id);
    }
    if (steps.length) vertices.push(steps.at(-1).reversed
      ? steps.at(-1).chain.vertices[0] : steps.at(-1).chain.vertices.at(-1));
    return { vertices, edgeIds };
  }

  choices(version) {
    const used = new Set(this.history(version).map(step => step.chain));
    return [...(this.adjacency.get(version.end) || [])].filter(chain => !used.has(chain)).flatMap(chain => {
      const end = this.nodes.get(version.end).localKey;
      return (chain.vertices[0] === chain.vertices.at(-1) ? [false, true] : [chain.vertices[0] !== end])
        .map(reversed => ({ chain, reversed }));
    });
  }

  enqueue(parent, chain, reversed) {
    const childKey = `${chain.id}:${reversed}`, key = `${parent.id}:${childKey}`;
    if (parent.children.has(childKey) || this.queued.has(key)) return;
    this.pending.push({ parent, chain, reversed, childKey, key });
    this.queued.add(key);
    if (parent.waiting) this.stats.resumedVersionIds.add(parent.id);
  }

  advance() {
    let created = 0, peakPending = this.pending.length;
    while (this.pending.length) {
      const action = this.pending.pop();
      this.queued.delete(action.key);
      const { parent, chain, reversed, childKey } = action;
      if (!parent.alive || this.chains.get(chain.identity) !== chain || parent.children.has(childKey)) continue;
      if (this.liveStates >= this.maxStates) {
        this.pending.push(action); this.queued.add(action.key); break;
      }
      const end = nodeKey(chain.level, reversed ? chain.vertices[0] : chain.vertices.at(-1));
      const root = parent.root || parent;
      const version = { id: ++this.nextId, parent, root, chain, reversed, end, level: chain.level,
        childKey, children: new Map(), alive: true, closed: false };
      parent.children.set(childKey, version);
      chain.versions.add(version);
      this.versions.set(version.id, version);
      this.liveStates++; created++; this.stats.createdVersions++;
      const history = this.history(version);
      const ends = [root.end, ...history.map(step => step.end)];
      const repeated = ends.slice(0, -1).indexOf(end);
      if (repeated !== -1) {
        version.closed = true;
        const { vertices, edgeIds } = this.expand(history.slice(repeated));
        if (edgeIds.length >= 3) {
          const points = vertices.map(key => this.nodes.get(nodeKey(chain.level, key)).point);
          const geometry = this.reader.read({ type: 'Polygon', coordinates: [points.map(p => [p.lon, p.lat])] });
          const validity = new jsts.operation.valid.IsValidOp(geometry);
          const valid = validity.isValid() && geometry.getArea() > 0;
          version.candidate = { id: JSON.stringify([chain.level, canonicalRing(vertices)]),
            level: chain.level, points, segmentIds: edgeIds, valid,
            validationError: valid ? null : String(validity.getValidationError() || 'Zero area') };
          version.outsideSegmentIds = this.expand(history.slice(0, repeated)).edgeIds;
        }
      } else {
        this.registerEnd(version);
        for (const choice of this.choices(version)) this.enqueue(version, choice.chain, choice.reversed);
      }
      peakPending = Math.max(peakPending, this.pending.length);
    }
    return { created, peakPending, resourceLimited: !!this.pending.length };
  }

  snapshot({ contextComplete = false, scalarSelection = false, nearEndpointRadius = 0,
    compareNearEndpoints = false, maxAssociationStates = 64, scalarField, provisionalMode } = {}) {
    const work = this.advance(), candidates = new Map(), pruning = [], forks = [], versions = [];
    for (const version of this.versions.values()) {
      if (version.candidate) {
        const c = version.candidate;
        if (!candidates.has(c.id)) candidates.set(c.id, { ...c, points: c.points.slice(),
          segmentIds: c.segmentIds.slice(), provisional: !contextComplete });
        if (c.valid && version.outsideSegmentIds.length) pruning.push({ ringId: c.id,
          outsideSegmentIds: version.outsideSegmentIds.slice(), retainedAs: 'source retained for other versions' });
      }
      const choices = version.closed ? [] : this.choices(version);
      version.waiting = !version.closed && !choices.length;
      if (choices.length > 1) forks.push({ level: version.level, at: this.nodes.get(version.end).point,
        prefixSegmentIds: this.expand(this.history(version)).edgeIds,
        candidateSegmentIds: choices.map(c => c.reversed ? c.chain.edgeIds.at(-1) : c.chain.edgeIds[0]) });
      versions.push({ id: version.id, parentId: version.parent?.id ?? null,
        level: version.level, end: this.nodes.get(version.end).point,
        status: version.closed ? 'closed-candidate' : version.waiting
          ? contextComplete ? 'open-or-unresolved' : 'waiting-or-unresolved' : 'expanded' });
    }
    const segments = [...this.segments.values()].sort((a, b) => a.id.localeCompare(b.id));
    const evidence = applyEvidence([...candidates.values()], segments, { scalarSelection, nearEndpointRadius });
    const owners = new Map(), conflicts = [], conflicting = new Set();
    for (const ring of candidates.values()) if (ring.valid && !evidence.rejected.has(ring.id)) for (const id of ring.segmentIds) {
      if (!owners.has(id)) owners.set(id, []);
      owners.get(id).push(ring.id);
    }
    for (const [segmentId, ringIds] of owners) if (ringIds.length > 1) {
      conflicts.push({ segmentId, ringIds }); ringIds.forEach(id => conflicting.add(id));
    }
    for (const ring of candidates.values()) ring.status = !ring.valid ? 'invalid'
      : evidence.rejected.has(ring.id) ? 'scalar-incompatible'
        : ring.scalarEvidence?.unknownVertices.length ? 'scalar-unknown'
        : conflicting.has(ring.id) ? 'conflicting' : work.resourceLimited ? 'resource-limited' : 'accepted';
    const rings = [...candidates.values()].filter(r => r.status === 'accepted');
    const represented = new Set(rings.flatMap(r => r.segmentIds));
    const residualSegments = segments.filter(s => !represented.has(s.id)).map(s => ({ ...s,
      sourceIds: [...s.sourceIds], status: work.resourceLimited ? 'resource-limited'
        : contextComplete ? 'open-or-unresolved' : 'waiting-or-unresolved' }));
    for (const segment of residualSegments) represented.add(segment.id);
    const retainedVersions = versions.filter(v => this.previousVersionIds.has(v.id)).length;
    this.previousVersionIds = new Set(versions.map(v => v.id));
    const result = { mode: 'persistent exact-endpoint versions', contextComplete,
      evidence: evidence.diagnostics,
      nearEndpointAnalysis: compareNearEndpoints ? this.compareNear(segments,
        evidence.diagnostics.associations, { maxAssociationStates, maxStates: this.maxStates,
          scalarField, contextComplete, provisionalMode }) : undefined,
      rings, candidates: [...candidates.values()], residualSegments, conflicts, forks, pruning,
      accounting: { sourceEdges: segments.length, representedEdges: represented.size,
        missingEdges: segments.filter(s => !represented.has(s.id)).length },
      exploration: { maxStates: this.maxStates, stateUnit: 'live oriented anchored-chain extension',
        searchChains: this.chains.size, liveStates: this.liveStates, createdStates: work.created,
        peakPendingVersions: work.peakPending, resourceLimited: work.resourceLimited },
      incremental: { revision: this.revision, sourceCount: this.sources.size,
        componentCount: this.components.size, retainedVersions,
        ...this.stats, resumedVersionIds: [...this.stats.resumedVersionIds], versions } };
    if (provisionalMode || this.provisionalIds.size) {
      const publication = result.nearEndpointAnalysis?.provisionalPublication
        || { status: 'withheld', features: [] };
      const current = new Set(publication.features.map(f => f.id));
      result.provisionalPublication = { ...publication,
        emittedIds: [...current].filter(id => !this.provisionalIds.has(id)),
        retainedIds: [...current].filter(id => this.provisionalIds.has(id)),
        retractedIds: [...this.provisionalIds].filter(id => !current.has(id)) };
      this.provisionalIds = current;
    }
    this.stats = { recomputedComponents: 0, invalidatedVersions: 0, createdVersions: 0, resumedVersionIds: new Set() };
    return result;
  }
}

module.exports = IncrementalLoopLook;

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
