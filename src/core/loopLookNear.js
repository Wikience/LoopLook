// Experimental reconstruction comparison. Exact LoopLook output is untouched;
// these hypotheses are not selected scientific isolines. Called lazily by the
// engines so replay can also serve as the bounded comparison implementation.
const LoopLook = require('./loopLook');
const { pointKey, storeSegments, canonicalRing } = require('./loopLookGraph');

// Exact connectivity plus every possible near association defines the geometry
// dependency groups. Region evidence is NOT partitioned by these groups.
function dependencyGroups(segments, proposals) {
  const nodes = new Map();
  const node = (level, p) => JSON.stringify([level, pointKey(p)]);
  const join = (a, b) => {
    if (!nodes.has(a)) nodes.set(a, new Set());
    if (!nodes.has(b)) nodes.set(b, new Set());
    nodes.get(a).add(b); nodes.get(b).add(a);
  };
  for (const s of segments) join(node(s.level, s.p1), node(s.level, s.p2));
  for (const a of proposals) join(...a.endpoints.map(p => node(a.level, p)));
  const owners = new Map(), groups = [];
  for (const seed of nodes.keys()) if (!owners.has(seed)) {
    const group = { segments: [], proposals: [] }, queue = [seed];
    groups.push(group); owners.set(seed, group);
    for (let i = 0; i < queue.length; i++) for (const next of nodes.get(queue[i])) if (!owners.has(next)) {
      owners.set(next, group); queue.push(next);
    }
  }
  for (const s of segments) owners.get(node(s.level, s.p1)).segments.push(s);
  for (const a of proposals) owners.get(node(a.level, a.endpoints[0])).proposals.push(a);
  return groups;
}

function reconstruct(segments, chosen, maxStates) {
  const endpointKey = (a, p) => JSON.stringify([a.level, pointKey(p)]);
  const connectors = chosen.map(a => ({ id: `association:${a.id}`, nearAssociationId: a.id,
    level: a.level, p1: a.endpoints[0], p2: a.endpoints[1] }));
  const augmented = storeSegments(new Map(), [...segments, ...connectors]);
  const associationEdges = new Map([...augmented.values()].filter(s => s.nearAssociationId)
    .map(s => [s.id, s.nearAssociationId]));
  const replay = new LoopLook({ maxStates }).addSegments(augmented.values()).snapshot();
  const associatedCycles = replay.candidates.filter(c => c.segmentIds.some(id => associationEdges.has(id)))
    .sort((a, b) => a.id.localeCompare(b.id));
  const moves = new Map();
  for (const a of chosen) {
    // Pairwise, not transitive snapping; retain the existing deterministic anchor.
    const [anchor, other] = [...a.endpoints].sort((p, q) => p.lon - q.lon || p.lat - q.lat);
    moves.set(endpointKey(a, other), anchor);
  }
  const snapped = segments.map(s => ({ ...s,
    p1: moves.get(endpointKey(s, s.p1)) || s.p1, p2: moves.get(endpointKey(s, s.p2)) || s.p2 }));
  const displaced = segments.flatMap((s, i) => ['p1', 'p2'].filter(end =>
    pointKey(s[end]) !== pointKey(snapped[i][end])).map(end => ({ segmentId: s.id,
    sourceIds: [...s.sourceIds], endpoint: end, original: s[end], reconstructed: snapped[i][end],
    displacement: Math.hypot(s[end].lon - snapped[i][end].lon, s[end].lat - snapped[i][end].lat) })));
  const collapsed = snapped.filter(s => pointKey(s.p1) === pointKey(s.p2)).map(s => s.id);
  const uniqueSnapped = storeSegments(new Map(), snapped);
  const snapReplay = new LoopLook({ maxStates }).addSegments(snapped).snapshot();
  const changed = new Set(displaced.map(d => d.segmentId));
  const changedReconstructed = new Set([...uniqueSnapped.values()].filter(s => [...s.sourceIds].some(id => changed.has(id)))
    .map(s => s.id));
  const snapCandidates = snapReplay.candidates.filter(c => c.segmentIds.some(id => changedReconstructed.has(id)))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { connectors, associationEdges, replay, associatedCycles, snapped, displaced, collapsed,
    uniqueSnapped, snapReplay, changed, snapCandidates };
}

function combine(parts, segments, chosen, maxStates) {
  // A per-component budget would change the baseline's GLOBAL cutoff. Fall
  // back to its original traversal whenever local work cannot certify adequacy.
  if (['replay', 'snapReplay'].some(mode => parts.some(p => p[mode].exploration.resourceLimited)
    || parts.reduce((sum, p) => sum + p[mode].exploration.createdStates, 0) > maxStates))
    return { ...reconstruct(segments, chosen, maxStates), globalFallback: true };
  const ordered = key => parts.flatMap(p => p[key]).sort((a, b) => a.id.localeCompare(b.id));
  const snapshot = mode => ({ rings: parts.flatMap(p => p[mode].rings).sort((a, b) => a.id.localeCompare(b.id)),
    candidates: parts.flatMap(p => p[mode].candidates).sort((a, b) => a.id.localeCompare(b.id)),
    exploration: { resourceLimited: false } });
  const snapped = ordered('snapped');
  return { connectors: parts.flatMap(p => p.connectors).sort((a, b) =>
    chosen.findIndex(c => c.id === a.nearAssociationId) - chosen.findIndex(c => c.id === b.nearAssociationId)),
    associationEdges: new Map(parts.flatMap(p => [...p.associationEdges])),
    replay: snapshot('replay'), snapReplay: snapshot('snapReplay'),
    associatedCycles: ordered('associatedCycles'), snapCandidates: ordered('snapCandidates'), snapped,
    displaced: parts.flatMap(p => p.displaced).sort((a, b) => a.segmentId.localeCompare(b.segmentId)
      || a.endpoint.localeCompare(b.endpoint)), collapsed: parts.flatMap(p => p.collapsed).sort(),
    uniqueSnapped: storeSegments(new Map(), snapped), changed: new Set(parts.flatMap(p => [...p.changed])) };
}

function compareNearEndpoints(segments, associations, { maxAssociationStates = 64, maxStates = 20000,
  scalarField, contextComplete = false, persistent, provisionalMode } = {}) {
  if (provisionalMode !== undefined && !['connectors', 'snapping'].includes(provisionalMode))
    throw new Error('provisionalMode must be connectors or snapping');
  if (!Number.isSafeInteger(maxAssociationStates) || maxAssociationStates < 1) {
    throw new Error('maxAssociationStates must be a positive integer');
  }
  const proposals = associations.map(a => ({ ...a,
    id: JSON.stringify([a.level, ...a.endpoints.map(pointKey).sort()]) })).sort((a, b) => a.id.localeCompare(b.id));
  const geometrySignature = JSON.stringify([maxStates, segments.map(s =>
    [s.id, s.p1, s.p2, [...s.sourceIds].sort(), s.aboveLeft]), proposals.map(a => a.id)]);
  let invalidated = 0, retained = 0;
  if (persistent && persistent.signature !== geometrySignature) {
    invalidated = persistent.hypotheses.size;
    persistent.hypotheses.clear();
    persistent.signature = geometrySignature;
  }
  const active = new Set();
  const groupStats = { retainedComponents: 0, createdComponents: 0, invalidatedComponents: 0,
    createdComponentHypotheses: 0, retainedComponentHypotheses: 0, globalBudgetFallbacks: 0 };
  let groups = [];
  const usedVariants = new Map();
  if (persistent) {
    const previous = persistent.groups || new Map(), current = new Map();
    groups = dependencyGroups(segments, proposals).map(group => {
      const key = JSON.stringify([maxStates, group.segments.map(s =>
        [s.id, s.p1, s.p2, [...s.sourceIds].sort(), s.aboveLeft]), group.proposals.map(a => a.id)]);
      let stored = previous.get(key);
      if (stored) groupStats.retainedComponents++;
      else { stored = { ...group, id: ++persistent.nextId, variants: new Map() }; groupStats.createdComponents++; }
      current.set(key, stored); usedVariants.set(stored, new Set());
      return stored;
    });
    groupStats.invalidatedComponents = [...previous.keys()].filter(key => !current.has(key)).length;
    persistent.groups = current;
  }
  const field = require('./loopLookField')(scalarField, segments, proposals);
  const endpointKey = (a, p) => JSON.stringify([a.level, pointKey(p)]);
  const length = s => Math.hypot(s.p1.lon - s.p2.lon, s.p1.lat - s.p2.lat);
  const sourceLength = segments.reduce((sum, s) => sum + length(s), 0);
  const pending = [{ chosen: [], next: 0, used: new Set() }], hypotheses = [];
  let createdStates = 1, resourceLimited = false;
  while (pending.length) {
    const state = pending.pop();
    const chosen = state.chosen.map(i => proposals[i]);
    const key = JSON.stringify(chosen.map(a => a.id));
    active.add(key);
    let geometry = persistent?.hypotheses.get(key);
    if (geometry) retained++;
    if (!geometry) {
      if (persistent) {
        const componentHypotheses = [];
        const parts = groups.map(group => {
          const ids = new Set(group.proposals.map(a => a.id));
          const local = chosen.filter(a => ids.has(a.id));
          const localKey = JSON.stringify(local.map(a => a.id));
          usedVariants.get(group).add(localKey);
          let part = group.variants.get(localKey);
          if (!part) {
            part = { ...reconstruct(group.segments, local, maxStates), id: ++persistent.nextId };
            group.variants.set(localKey, part); groupStats.createdComponentHypotheses++;
          } else groupStats.retainedComponentHypotheses++;
          componentHypotheses.push({ componentId: group.id, persistentId: part.id,
            sourceSegmentIds: group.segments.map(s => s.id), associationIds: local.map(a => a.id) });
          return part;
        });
        geometry = { ...combine(parts, segments, chosen, maxStates), componentHypotheses, id: ++persistent.nextId };
        if (geometry.globalFallback) groupStats.globalBudgetFallbacks++;
      } else geometry = reconstruct(segments, chosen, maxStates);
      persistent?.hypotheses.set(key, geometry);
    }
    // Also retain dependencies when a whole global hypothesis was reused.
    for (const group of groups) {
      const ids = new Set(group.proposals.map(a => a.id));
      usedVariants.get(group).add(JSON.stringify(chosen.filter(a => ids.has(a.id)).map(a => a.id)));
    }
    const { connectors, associationEdges, replay, associatedCycles, snapped, displaced, collapsed,
      uniqueSnapped, snapReplay, changed, snapCandidates } = geometry;
    hypotheses.push({ associationIds: chosen.map(a => a.id),
      ...(persistent ? { persistentId: geometry.id, componentHypotheses: geometry.componentHypotheses } : {}),
      selectionStatus: chosen.some(a => a.scalarSupport === 'incompatible') ? 'scalar-incompatible' : 'unresolved',
      associationOnly: { geometryChanged: false, cycles: associatedCycles.map(c => ({
        sourceSegmentIds: c.segmentIds.filter(id => !associationEdges.has(id)),
        associationIds: c.segmentIds.filter(id => associationEdges.has(id)).map(id => associationEdges.get(id)),
        topologicallyClosed: true })) },
      connectors: { addedEdges: connectors.length, addedLength: connectors.reduce((sum, s) => sum + length(s), 0),
        sourceGeometryChanged: false, segments: connectors,
        fieldEvidence: field?.evaluate(replay, connectors, contextComplete),
        candidates: associatedCycles.map(c => ({ level: c.level, points: c.points, valid: c.valid, validationError: c.validationError })) },
      snapping: { addedEdges: 0, displacedEndpoints: displaced,
        totalDisplacement: displaced.reduce((sum, d) => sum + d.displacement, 0),
        maxDisplacement: displaced.reduce((max, d) => Math.max(max, d.displacement), 0),
        lengthChange: snapped.reduce((sum, s) => sum + length(s), 0) - sourceLength,
        collapsedSourceEdges: collapsed, coalescedSourceEdges: snapped.length - uniqueSnapped.size,
        fieldEvidence: field?.evaluate(snapReplay, snapped.filter(s => changed.has(s.id)), contextComplete),
        candidates: snapCandidates.map(c => ({ level: c.level, points: c.points, valid: c.valid, validationError: c.validationError,
          sourceSegmentIds: c.segmentIds.flatMap(id => [...uniqueSnapped.get(id).sourceIds]) })) },
      traversalResourceLimited: replay.exploration.resourceLimited || snapReplay.exploration.resourceLimited });
    for (let i = proposals.length - 1; i >= state.next; i--) {
      const keys = proposals[i].endpoints.map(p => endpointKey(proposals[i], p));
      if (keys.some(key => state.used.has(key))) continue;
      if (createdStates >= maxAssociationStates) { resourceLimited = true; continue; }
      pending.push({ chosen: [...state.chosen, i], next: i + 1, used: new Set([...state.used, ...keys]) });
      createdStates++;
    }
  }
  const limited = resourceLimited || hypotheses.some(h => h.traversalResourceLimited);
  if (persistent) for (const key of persistent.hypotheses.keys()) if (!active.has(key)) {
    persistent.hypotheses.delete(key);
    invalidated++;
  }
  for (const group of groups) for (const key of group.variants.keys())
    if (!usedVariants.get(group).has(key)) group.variants.delete(key);
  const fieldComparison = field ? Object.fromEntries(['connectors', 'snapping'].map(mode => {
    const consistent = hypotheses.filter(h => h[mode].fieldEvidence.status === 'consistent-at-samples');
    const unknown = hypotheses.filter(h => h[mode].fieldEvidence.status === 'unknown');
    return [mode, { status: limited || field.diagnostics().resourceLimited ? 'resource-limited'
      : hypotheses.length > 1 && consistent.length === 1 && !unknown.length ? 'distinguished-at-samples' : 'unresolved',
      consistentHypotheses: consistent.map(h => h.associationIds), unknownHypotheses: unknown.length,
      contradictedHypotheses: hypotheses.length - consistent.length - unknown.length }];
  })) : undefined;
  let provisionalPublication;
  if (provisionalMode) {
    const supported = hypotheses.find(h => h[provisionalMode].fieldEvidence?.status === 'consistent-at-samples');
    const evidence = supported?.[provisionalMode].fieldEvidence;
    const eligible = fieldComparison?.[provisionalMode].status === 'distinguished-at-samples'
      && contextComplete && scalarField.autoProbes && evidence?.regionContext?.complete === true
      && supported.selectionStatus !== 'scalar-incompatible' && supported.associationIds.length > 0
      && supported[provisionalMode].candidates.length > 0
      && supported[provisionalMode].candidates.every(c => c.valid);
    provisionalPublication = { mode: provisionalMode, status: eligible ? 'provisional' : 'withheld',
      justification: 'Unique sampled support with explicit region meaning and bounded context; not verified topology',
      features: eligible ? supported[provisionalMode].candidates.map(c => ({ type: 'Feature',
        id: JSON.stringify([provisionalMode, supported.associationIds, c.level, canonicalRing(c.points.map(pointKey))]),
        properties: { level: c.level, mode: provisionalMode, provisional: true, scientificStatus: 'sampled-supported-not-verified',
          associationIds: supported.associationIds, dependencyCells: evidence.dependencyCells },
        geometry: { type: 'Polygon', coordinates: [c.points.map(p => [p.lon, p.lat])] } })) : [] };
  }
  return { mode: 'snapshot comparison of pairwise associations, connectors and deterministic snapping',
    sourceEdges: segments.length, proposals, hypotheses, selectedHypotheses: [],
    ...(provisionalPublication ? { provisionalPublication } : {}),
    fieldComparison, fieldSampling: field?.diagnostics(),
    selection: 'No automatic acceptance: closure and local side compatibility do not establish a correct match',
    ...(persistent ? { incremental: { retainedHypotheses: retained,
      createdHypotheses: hypotheses.length - retained, invalidatedHypotheses: invalidated, ...groupStats } } : {}),
    exploration: { maxAssociationStates, createdStates, exploredStates: hypotheses.length,
      resourceLimited: limited } };
}

module.exports = compareNearEndpoints;

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
