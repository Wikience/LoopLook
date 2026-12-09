#!/usr/bin/env node
// Exact connected-component audit of the retained tight-reference differences.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const Conrec = require('../../../src/core/conrec');
const Replay = require('../../../src/core/loopLook');
const Reference = require('../../../src/algorithms/standard/full-grid-polygon-reference');
const { canonicalRing } = require('../../../src/core/loopLookGraph');
const { loadGrid, validateRing } = require('./full_grid_evaluation');
const root = path.resolve(__dirname, '../results');
const output = process.argv[2];
if (!output || fs.existsSync(output)) throw new Error('Provide a NEW output directory');
fs.mkdirSync(output, { recursive: true });
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const pointKey = p => JSON.stringify(p);
const edgeKey = (a, b) => JSON.stringify([pointKey(a), pointKey(b)].sort());
const coords = s => [[s.p1.lon, s.p1.lat], [s.p2.lon, s.p2.lat]];
const ringKey = points => hash(canonicalRing(points.map(pointKey)));
const lineEdges = points => points.slice(1).map((p, i) => edgeKey(points[i], p));
const write = (name, data) => fs.writeFileSync(path.join(output, name), JSON.stringify(data, null, 2) + '\n');
const report = [];
for (const dataset of ['msl', 'sp']) {
  const previous = JSON.parse(fs.readFileSync(path.join(root, `looplook-full-grid-${dataset}-20261104/comparison.json`)));
  const data = loadGrid(previous.input);
  assert.equal(data.inputHash, previous.inputHash);
  const source = new Conrec({ normalizePoles: false, normalizeAntimeridian: false })
    .computeSegments(data.grid, [previous.level]);
  const nodes = new Map(), owner = new Map(), components = [];
  for (const s of source) {
    const ends = coords(s);
    for (const p of ends) {
      const key = pointKey(p);
      if (!nodes.has(key)) nodes.set(key, []);
      nodes.get(key).push(s);
    }
  }
  for (const seed of nodes.keys()) if (!owner.has(seed)) {
    const component = { id: components.length, vertices: [], edges: new Set() }, queue = [seed];
    owner.set(seed, component); components.push(component);
    for (let i = 0; i < queue.length; i++) {
      const at = queue[i]; component.vertices.push(at);
      for (const s of nodes.get(at)) {
        const ends = coords(s); component.edges.add(edgeKey(...ends));
        for (const p of ends) if (!owner.has(pointKey(p))) {
          owner.set(pointKey(p), component); queue.push(pointKey(p));
        }
      }
    }
  }
  const tiled = JSON.parse(fs.readFileSync(path.join(root, `looplook-policy-${dataset}-20261104`,
    `${dataset}-128-original-final-polygons.geojson`))).features;
  const tiledKeys = new Set(tiled.map(f => ringKey(f.geometry.coordinates[0])));
  const replay = new Replay().addSegments(source);
  const exact = replay.snapshot({ contextComplete: true });
  const selected = replay.snapshot({ contextComplete: true, scalarSelection: true });
  assert.equal(exact.exploration.resourceLimited, false);
  assert.equal(selected.exploration.resourceLimited, false);
  assert.deepEqual([...new Set(exact.rings.map(c => ringKey(c.points.map(p => [p.lon, p.lat]))))].sort(),
    [...tiledKeys].sort());
  const selectedCandidates = new Map(selected.candidates.map(c => [ringKey(c.points.map(p => [p.lon, p.lat])), c]));
  const features = [], records = [];
  for (const old of previous.references.filter(r => r.name.endsWith('tight-no-repair'))) {
    const reference = new Reference([previous.level], old.options);
    const result = reference.buildFromSegments(source);
    const referenceKeys = new Set(result.polygons.map(c => ringKey(c.points.map(p => [p.lon, p.lat]))));
    assert.deepEqual([...referenceKeys].filter(k => !tiledKeys.has(k)), old.referenceOnlyRings);
    assert.deepEqual([...tiledKeys].filter(k => !referenceKeys.has(k)), old.tiledOnlyRings);
    const chains = ['polygons', 'unclosed', 'discarded'].flatMap(kind => result[kind].map(c => ({
      ...c, kind, coordinates: c.points.map(p => [p.lon, p.lat]) })));
    const differences = tiled.filter(f => !referenceKeys.has(ringKey(f.geometry.coordinates[0])));
    const affected = new Set(differences.map(f => owner.get(pointKey(f.geometry.coordinates[0][0]))));
    for (const component of affected) {
      const localRings = differences.filter(f => owner.get(pointKey(f.geometry.coordinates[0][0])) === component);
      const localChains = chains.filter(c => owner.get(pointKey(c.coordinates[0])) === component);
      const nonDegreeTwo = component.vertices.filter(p => nodes.get(p).length !== 2).map(p => {
        const point = JSON.parse(p), cells = new Map();
        for (const s of nodes.get(p)) {
          const r = s.cellLat, c = s.cellLon, corners = [data.grid[r][c], data.grid[r][c + 1],
            data.grid[r + 1][c + 1], data.grid[r + 1][c]];
          cells.set(`${r},${c}`, { row: r, column: c, corners,
            centre: corners.reduce((a, b) => a + b, 0) / 4 });
        }
        return { point, degree: nodes.get(p).length, cells: [...cells.values()],
          sectorEvidence: selected.evidence.junctions.find(n => n.point[0] === point[1] && n.point[1] === point[0]) };
      });
      const chainEdgeSets = new Map(localChains.map(c => [c, new Set(lineEdges(c.coordinates))]));
      const ringRecords = localRings.map(f => {
        const points = f.geometry.coordinates[0], ringEdges = lineEdges(points), wanted = new Set(ringEdges);
        const containing = localChains.filter(c => ringEdges.every(e => chainEdgeSets.get(c).has(e)));
        const referenceUnion = new Set(localChains.flatMap(c => [...chainEdgeSets.get(c)]));
        assert(ringEdges.every(e => component.edges.has(e) && referenceUnion.has(e)), 'No invented or lost ring edge');
        const candidate = selectedCandidates.get(ringKey(points));
        return { hash: ringKey(points), edges: wanted.size, validity: validateRing(points),
          allEdgesPresentInSourceAndReference: true,
          sectorSelection: { status: candidate.status, evidence: candidate.scalarEvidence },
          coveringParts: localChains.map(c => ({ kind: c.kind, edges: c.coordinates.length - 1,
            sharedEdges: [...chainEdgeSets.get(c)].filter(e => wanted.has(e)).length })).filter(c => c.sharedEdges),
          containedIn: containing.map(c => ({ kind: c.kind, closureType: c.closureType,
            totalEdges: c.coordinates.length - 1, ringEdgeOccurrences: lineEdges(c.coordinates).filter(e => wanted.has(e)).length })) };
      });
      const chainRecords = localChains.map(c => {
        const seen = new Map(), repeated = [];
        c.coordinates.forEach((p, i) => {
          const key = pointKey(p);
          if (seen.has(key) && !(i === c.coordinates.length - 1 && key === pointKey(c.coordinates[0])))
            repeated.push({ point: p, first: seen.get(key), again: i });
          else seen.set(key, i);
        });
        const represented = new Set(localRings.flatMap(f => lineEdges(f.geometry.coordinates[0])));
        return { kind: c.kind, closureType: c.closureType, edges: c.coordinates.length - 1,
          validity: c.kind === 'polygons' ? validateRing(c.coordinates) : null, repeatedVertices: repeated,
          edgesInDifferingTiledRings: lineEdges(c.coordinates).filter(e => represented.has(e)).length,
          decisions: c.candidateDecisions.filter(d => d.candidateCount > 1 || d.selectedSegmentId === null) };
      });
      records.push({ policy: old.name, component: component.id, sourceEdges: component.edges.size,
        nonDegreeTwo, tiledRings: ringRecords, referenceChains: chainRecords });
      for (const f of localRings) features.push({ ...f, properties: { ...f.properties,
        auditPolicy: old.name, auditComponent: component.id, auditLayer: 'tiled-ring' } });
      for (const c of localChains) features.push({ type: 'Feature', properties: {
        auditPolicy: old.name, auditComponent: component.id, auditLayer: `reference-${c.kind}` },
        geometry: { type: c.kind === 'polygons' ? 'Polygon' : 'LineString',
          coordinates: c.kind === 'polygons' ? [c.coordinates] : c.coordinates } });
    }
  }
  write(`${dataset}-differences.geojson`, { type: 'FeatureCollection', features });
  report.push({ dataset, input: previous.input, inputHash: data.inputHash, level: previous.level,
    defaultRings: exact.rings.length, sectorSelectedRings: selected.rings.length,
    sectorPolicy: 'Optional source-side above-level-sector convention, not independent scientific ground truth', records });
  console.log(JSON.stringify({ dataset, cases: records.map(r => ({ policy: r.policy,
    sourceEdges: r.sourceEdges, nodes: r.nonDegreeTwo.map(n => [n.point, n.degree]),
    rings: r.tiledRings.map(t => [t.edges, t.containedIn]),
    chains: r.referenceChains.map(c => [c.kind, c.edges, c.repeatedVertices]) })) }));
}
write('audit.json', { completedAt: new Date().toISOString(),
  scriptHash: hash(fs.readFileSync(__filename)),
  scope: 'All differing rings at the two previously selected MSL/SP levels; exact component/edge audit', report });

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
