// Independent field queries: no use of source aboveLeft labels or LoopLook's
// continuation decisions as an oracle. Finite probes can refute, not prove,
// reconstructed boundaries or a caller-declared bounded above-region union.
function automaticWitnesses(segments, proposals, maxProbes) {
  const probes = new Map();
  const samePoint = (a, b) => a.lon === b.lon && a.lat === b.lat;
  for (const proposal of proposals) {
    const incident = segments.filter(s => s.level === proposal.level
      && proposal.endpoints.some(p => samePoint(p, s.p1) || samePoint(p, s.p2)));
    const points = [...proposal.endpoints, ...incident.flatMap(s => [s.p1, s.p2])];
    const xs = points.map(p => p.lon), ys = points.map(p => p.lat);
    const box = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    const local = [...segments.filter(s => s.level === proposal.level),
      ...proposals.filter(a => a.level === proposal.level).map(a => ({ p1: a.endpoints[0], p2: a.endpoints[1] }))]
      .filter(s => Math.max(s.p1.lon, s.p2.lon) >= box.minX && Math.min(s.p1.lon, s.p2.lon) <= box.maxX
        && Math.max(s.p1.lat, s.p2.lat) >= box.minY && Math.min(s.p1.lat, s.p2.lat) <= box.maxY);
    const cuts = [...new Set([box.minY, box.maxY, ...local.flatMap(s => [s.p1.lat, s.p2.lat])
      .filter(y => y > box.minY && y < box.maxY)])].sort((a, b) => a - b);
    for (let row = 1; row < cuts.length; row++) {
      const y = cuts[row - 1] + (cuts[row] - cuts[row - 1]) / 2;
      const crossings = [box.minX, box.maxX];
      for (const s of local) {
        const [a, b] = [s.p1, s.p2].sort((p, q) => p.lat - q.lat || p.lon - q.lon);
        if (y <= a.lat || y >= b.lat) continue;
        const x = a.lon + (y - a.lat) * (b.lon - a.lon) / (b.lat - a.lat);
        if (x > box.minX && x < box.maxX) crossings.push(x);
      }
      const columns = [...new Set(crossings)].sort((a, b) => a - b);
      for (let col = 1; col < columns.length; col++) {
        const point = { lon: columns[col - 1] + (columns[col] - columns[col - 1]) / 2, lat: y };
        const key = JSON.stringify([proposal.level, point.lon, point.lat]);
        if (probes.has(key)) continue;
        if (probes.size === maxProbes) return { witnesses: [...probes.values()], resourceLimited: true };
        probes.set(key, { point, level: proposal.level, origin: 'automatic-local-scanline',
          associationId: proposal.id, patch: box });
      }
    }
  }
  return { witnesses: [...probes.values()], resourceLimited: false };
}

function createFieldCheck(field, segments = [], proposals = []) {
  if (!field) return null;
  const { sample, valueTolerance, witnesses = [], regionMode,
    maxSamples = 10000, autoProbes = false, context } = field;
  const maxProbes = autoProbes === true ? 256 : autoProbes?.maxProbes ?? 256;
  if (typeof sample !== 'function' || !Number.isFinite(valueTolerance) || valueTolerance < 0
    || !Number.isSafeInteger(maxSamples) || maxSamples < 1
    || (autoProbes !== false && autoProbes !== true && (typeof autoProbes !== 'object' || autoProbes === null))
    || !Number.isSafeInteger(maxProbes) || maxProbes < 1
    || (regionMode !== undefined && !['bounded-above-union', 'bounded-below-union',
      'bounded-above-even-odd', 'bounded-below-even-odd'].includes(regionMode))
    || !Array.isArray(witnesses) || witnesses.some(w => !Number.isFinite(w.level)
      || !Number.isFinite(w.point?.lon) || !Number.isFinite(w.point?.lat))) {
    throw new Error('scalarField needs sample(point), a nonnegative valueTolerance, valid witnesses and sample budget');
  }
  const automatic = autoProbes && regionMode ? automaticWitnesses(segments, proposals, maxProbes)
    : { witnesses: [], resourceLimited: false };
  const allWitnesses = [...witnesses, ...automatic.witnesses];
  let regionContext = null;
  if (context) {
    if (typeof sample.certifyRegion !== 'function' || !context.bounds)
      throw new Error('scalarField.context requires bounds and sample.certifyRegion');
    regionContext = { ...sample.certifyRegion(context.bounds, context.maxCells), bounds: context.bounds };
    const { minX, maxX, minY, maxY } = context.bounds;
    const points = [...segments.flatMap(s => [s.p1, s.p2]), ...allWitnesses.map(w => w.point)];
    if (points.some(p => p.lon < minX || p.lon > maxX || p.lat < minY || p.lat > maxY))
      regionContext = { ...regionContext, complete: false, reason: 'linework-or-witness-outside-context' };
  }
  const cache = new Map();
  const cells = new Set(regionContext?.cells || []);
  let samples = 0, resourceLimited = false;
  const query = point => {
    const key = JSON.stringify([point.lon, point.lat]);
    if (cache.has(key)) return cache.get(key);
    if (samples >= maxSamples) {
      resourceLimited = true;
      return { value: null, support: { complete: false, cells: [], reason: 'sample-budget' } };
    }
    samples++;
    const result = sample(point);
    const structured = result !== null && typeof result === 'object';
    const support = structured ? result.support : { complete: null, cells: [], reason: 'untracked' };
    if (structured && (!support || !Array.isArray(support.cells)
      || support.cells.some(c => typeof c !== 'string') || typeof support.complete !== 'boolean')) {
      throw new Error('Structured scalar samples require support.complete and string support.cells');
    }
    for (const cell of support.cells) cells.add(cell);
    const value = structured ? result.value : result;
    const queryResult = { value: Number.isFinite(value) && support.complete !== false
      && (!autoProbes || support.complete === true) ? value : null, support };
    cache.set(key, queryResult);
    return queryResult;
  };
  // Independent ray crossing; null means exactly on the sampled boundary.
  const contains = (point, ring) => {
    let inside = false;
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i];
      const cross = (point.lon - a.lon) * (b.lat - a.lat) - (point.lat - a.lat) * (b.lon - a.lon);
      if (cross === 0 && point.lon >= Math.min(a.lon, b.lon) && point.lon <= Math.max(a.lon, b.lon)
        && point.lat >= Math.min(a.lat, b.lat) && point.lat <= Math.max(a.lat, b.lat)) return null;
      if ((a.lat > point.lat) !== (b.lat > point.lat)
        && point.lon < a.lon + (point.lat - a.lat) * (b.lon - a.lon) / (b.lat - a.lat)) inside = !inside;
    }
    return inside;
  };
  return {
    evaluate(replay, changedEdges, contextComplete) {
      const boundary = [], regions = [], reasons = [];
      // Probe only invented connectors / moved segments. The existing source
      // linework has not been independently certified by this operation.
      for (const edge of changedEdges) for (const fraction of [0.25, 0.5, 0.75]) {
        const point = { lon: edge.p1.lon + fraction * (edge.p2.lon - edge.p1.lon),
          lat: edge.p1.lat + fraction * (edge.p2.lat - edge.p1.lat) };
        const { value, support } = query(point);
        boundary.push({ point, level: edge.level, value, support,
          status: value === null ? 'unknown' : Math.abs(value - edge.level) <= valueTolerance
            ? 'consistent-at-sample' : 'contradicted' });
      }
      if (regionMode) for (const witness of allWitnesses) {
        const { value, support } = query(witness.point);
        const membership = replay.rings.filter(r => r.level === witness.level)
          .map(r => contains(witness.point, r.points));
        const inside = membership.includes(null) ? null : regionMode.endsWith('even-odd')
          ? membership.filter(Boolean).length % 2 === 1 : membership.includes(true);
        const above = value === null || Math.abs(value - witness.level) <= valueTolerance
          ? null : value > witness.level;
        const expectedInside = above === null ? null : regionMode.startsWith('bounded-below') ? !above : above;
        regions.push({ ...witness, value, support, inside, above,
          expectedInside, status: expectedInside === null || inside === null ? 'unknown'
            : expectedInside === inside ? 'consistent-at-sample' : 'contradicted' });
      }
      if (!contextComplete) reasons.push('context-incomplete');
      if (regionContext && !regionContext.complete) reasons.push(regionContext.reason);
      if (replay.exploration.resourceLimited) reasons.push('traversal-resource-limited');
      if (replay.candidates.some(c => !c.valid || c.status === 'conflicting')) reasons.push('invalid-or-conflicting-rings');
      if (regionMode && !allWitnesses.length) reasons.push('no-region-witnesses');
      if (automatic.resourceLimited) reasons.push('automatic-probe-budget');
      if (!regionMode) reasons.push('no-region-contract');
      if (!boundary.length && !regions.length) reasons.push('no-probes');
      if ([...boundary, ...regions].some(p => p.status === 'unknown')) reasons.push('unknown-samples');
      // An incomplete graph cannot refute a region by failing to enclose an
      // above-level witness. Keep its sampled discrepancies, but abstain.
      const contradicted = boundary.some(p => p.status === 'contradicted')
        || (contextComplete && (!regionContext || regionContext.complete) && !replay.exploration.resourceLimited
          && !reasons.includes('invalid-or-conflicting-rings') && regions.some(p => p.status === 'contradicted'));
      return { status: contradicted ? 'contradicted' : reasons.length ? 'unknown' : 'consistent-at-samples',
        regionMode: regionMode || null, regionContext, valueTolerance, boundary, regions, reasons,
        dependencyCells: [...new Set([...(regionContext?.cells || []),
          ...[...boundary, ...regions].flatMap(p => p.support.cells)])].sort(),
        scope: 'Finite sampled evidence under the supplied field and region contract, not a proof of topology' };
    },
    diagnostics: () => ({ samples, maxSamples, resourceLimited: resourceLimited || automatic.resourceLimited,
      automaticProbes: automatic.witnesses.length, automaticProbeLimit: maxProbes,
      automaticProbeResourceLimited: automatic.resourceLimited, dependencyCells: [...cells].sort() }),
  };
}

module.exports = createFieldCheck;

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
