// Exact source geometry and search compression shared by replay and incremental traversal.
const pointKey = point => JSON.stringify([point.lon, point.lat]);

function storeSegments(store, segments) {
  for (const segment of segments) {
    if (!Number.isFinite(segment.level) || ![segment.p1, segment.p2].every(p =>
      p && Number.isFinite(p.lon) && Number.isFinite(p.lat))) {
      throw new Error('Segments require finite level, lon and lat values');
    }
    const ends = [pointKey(segment.p1), pointKey(segment.p2)].sort();
    const key = JSON.stringify([segment.level, ...ends]);
    if (!store.has(key)) store.set(key, { ...segment, id: key,
      p1: Object.freeze({ ...segment.p1 }), p2: Object.freeze({ ...segment.p2 }), sourceIds: new Set() });
    const stored = store.get(key);
    const side = typeof segment.aboveLeft === 'boolean'
      ? (pointKey(segment.p1) === pointKey(stored.p1) ? segment.aboveLeft : !segment.aboveLeft) : null;
    // An unknown or contradictory duplicate cannot supply reliable scalar-side
    // evidence. Reversing a segment reverses its left/right convention.
    if (typeof stored.aboveLeft !== 'boolean' || stored.aboveLeft !== side) stored.aboveLeft = null;
    stored.sourceIds.add(segment.id ?? key);
  }
  return store;
}

function canonicalRing(keys) {
  const vertices = keys.slice(0, -1);
  const minimum = vertices.reduce((a, b) => a < b ? a : b);
  const variants = [];
  for (const direction of [vertices, [...vertices].reverse()]) {
    const start = direction.indexOf(minimum);
    variants.push(JSON.stringify(direction.slice(start).concat(direction.slice(0, start))));
  }
  return variants.sort()[0];
}

// Compression is search-only. Incremental endpoints may remain as anchors so
// their waiting histories can resume without changing the represented geometry.
function compressPaths(nodes, edges, anchors = new Set()) {
  const chains = [], adjacency = new Map(), visited = new Set();
  function walk(start, first) {
    const vertices = [start], edgeIds = [];
    let current = start, edge = first;
    while (edge && !visited.has(edge.id)) {
      visited.add(edge.id);
      edgeIds.push(edge.id);
      current = pointKey(edge.p1) === current ? pointKey(edge.p2) : pointKey(edge.p1);
      vertices.push(current);
      if (current === start || nodes.get(current).edges.length !== 2 || anchors.has(current)) break;
      edge = nodes.get(current).edges.find(candidate => !visited.has(candidate.id));
    }
    const chain = { id: chains.length, vertices, edgeIds };
    chains.push(chain);
    for (const end of new Set([start, current])) {
      if (!adjacency.has(end)) adjacency.set(end, []);
      adjacency.get(end).push(chain);
    }
  }
  for (const key of [...nodes.keys()].sort()) if (nodes.get(key).edges.length !== 2 || anchors.has(key)) {
    for (const edge of nodes.get(key).edges) if (!visited.has(edge.id)) walk(key, edge);
  }
  for (const edge of edges) if (!visited.has(edge.id)) walk(pointKey(edge.p1), edge);
  return { chains, adjacency };
}

module.exports = { pointKey, storeSegments, canonicalRing, compressPaths };

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
