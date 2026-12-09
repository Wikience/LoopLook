// Optional diagnostics/selection on unchanged source geometry. Proximity is a
// proposal, never permission to snap coordinates or insert a source edge.
const OrientationJunctions = require('./orientationJunctions');
const { pointKey } = require('./loopLookGraph');

function applyEvidence(candidates, segments, { scalarSelection = false, nearEndpointRadius = 0 } = {}) {
  if (typeof scalarSelection !== 'boolean' && scalarSelection !== 'bounded-side')
    throw new Error('scalarSelection must be boolean or bounded-side');
  if (!Number.isFinite(nearEndpointRadius) || nearEndpointRadius < 0) {
    throw new Error('nearEndpointRadius must be finite and nonnegative in source coordinate units');
  }
  const groups = new Map(), rejected = new Set(), junctions = [];
  for (const segment of segments) {
    if (!groups.has(segment.level)) groups.set(segment.level, []);
    groups.get(segment.level).push(segment);
  }
  const associations = [];
  for (const [level, edges] of groups) {
    if (scalarSelection) {
      const policy = new OrientationJunctions(edges);
      const byId = new Map(edges.map(s => [s.id, s]));
      for (const [key, node] of policy.nodes) if (node.arms.length > 2) {
        junctions.push({ level, point: JSON.parse(key), status: node.pairs ? 'supported' : 'unknown',
          reason: node.reason || 'alternating above-level sectors' });
      }
      for (const ring of candidates) if (ring.level === level && ring.valid) {
        const violations = [], unknown = [];
        let interiorSide;
        if (scalarSelection === 'bounded-side') {
          // Signed area gives geometric interior, independent of traversal
          // direction. A ring may bound either a hill or a depression.
          const origin = ring.points[0];
          const area = ring.points.slice(1).reduce((sum, b, i) => {
            const a = ring.points[i];
            return sum + (a.lon - origin.lon) * (b.lat - origin.lat)
              - (b.lon - origin.lon) * (a.lat - origin.lat);
          }, 0);
          const sides = new Set();
          ring.segmentIds.forEach((id, i) => {
            const edge = byId.get(id);
            if (typeof edge.aboveLeft !== 'boolean') { unknown.push(i); return; }
            const forward = pointKey(edge.p1) === pointKey(ring.points[i]);
            const side = (forward ? edge.aboveLeft : !edge.aboveLeft) === (area > 0);
            if (sides.size && !sides.has(side)) violations.push(i);
            sides.add(side);
          });
          interiorSide = sides.size > 1 ? 'mixed' : unknown.length || !area ? 'unknown'
            : sides.has(true) ? 'above' : 'below';
          if (!area) unknown.push(0);
        }
        for (let i = 0; i < ring.segmentIds.length; i++) {
          const node = policy.get(ring.points[i]);
          const incoming = ring.segmentIds[(i + ring.segmentIds.length - 1) % ring.segmentIds.length];
          const pairs = interiorSide === 'below' ? node?.belowPairs : node?.pairs;
          if (pairs && (!interiorSide || ['above', 'below'].includes(interiorSide))
            && pairs.get(incoming) !== ring.segmentIds[i]) violations.push(i);
          if (node?.arms.length > 2 && !node.pairs) unknown.push(i);
        }
        ring.scalarEvidence = { convention: scalarSelection === 'bounded-side'
          ? 'consistent bounded interior side and alternating degree-four sectors'
          : 'above-level sectors at alternating degree-four junctions',
          ...(interiorSide ? { interiorSide } : {}),
          incompatibleVertices: violations, unknownVertices: unknown };
        if (violations.length) rejected.add(ring.id);
      }
    }
    if (!nearEndpointRadius) continue;
    const nodes = new Map(), buckets = new Map();
    for (const edge of edges) for (const [point, atStart] of [[edge.p1, true], [edge.p2, false]]) {
      const key = pointKey(point);
      if (!nodes.has(key)) nodes.set(key, { key, point, incidences: [] });
      nodes.get(key).incidences.push({ edge, atStart });
    }
    for (const node of [...nodes.values()].filter(n => n.incidences.length === 1).sort((a, b) =>
      a.key.localeCompare(b.key))) {
      const x = Math.floor(node.point.lon / nearEndpointRadius);
      const y = Math.floor(node.point.lat / nearEndpointRadius);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const other of buckets.get(`${x + dx},${y + dy}`) || []) {
          const distance = Math.hypot(node.point.lon - other.point.lon, node.point.lat - other.point.lat);
          if (distance > nearEndpointRadius) continue;
          const a = other.incidences[0], b = node.incidences[0];
          // Never associate the two ends of the same short source edge.
          if (a.edge.id === b.edge.id) continue;
          const known = typeof a.edge.aboveLeft === 'boolean' && typeof b.edge.aboveLeft === 'boolean';
          const compatible = (a.atStart === a.edge.aboveLeft) !== (b.atStart === b.edge.aboveLeft);
          associations.push({ level, endpoints: [other.point, node.point],
            segmentIds: [a.edge.id, b.edge.id], distance,
            scalarSupport: !known ? 'unknown' : compatible ? 'compatible' : 'incompatible',
            status: 'proposal-only', geometryChanged: false });
        }
      }
      const key = `${x},${y}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(node);
    }
  }
  const partners = new Map();
  for (const a of associations) for (const p of a.endpoints) {
    const key = JSON.stringify([a.level, pointKey(p)]);
    partners.set(key, (partners.get(key) || 0) + 1);
  }
  for (const a of associations) a.competing = a.endpoints.some(p =>
    partners.get(JSON.stringify([a.level, pointKey(p)])) > 1);
  return { rejected, diagnostics: { scalarSelection, nearEndpointRadius, junctions, associations } };
}

module.exports = applyEvidence;

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
