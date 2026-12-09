#!/usr/bin/env node
'use strict';
// Reread saved geometry against frozen source traces, independently of engine IDs.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const root = path.resolve(__dirname, '..');
const directory = path.resolve(process.argv[2] || path.join(root, 'results/looplook-temporal-20261107'));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const read = file => JSON.parse(fs.readFileSync(path.join(directory, file)));
const unzip = file => JSON.parse(gunzipSync(fs.readFileSync(path.join(directory, file))));
const edge = (a, b) => JSON.stringify([JSON.stringify(a), JSON.stringify(b)].sort());
const expected = segments => new Set(segments.map(s => edge([s.p1.lon, s.p1.lat], [s.p2.lon, s.p2.lat])));
const lines = g => g.type === 'Polygon' ? g.coordinates : [g.coordinates];
const union = geometries => {
  const result = new Set();
  for (const g of geometries) for (const line of lines(g)) for (let i = 1; i < line.length; i++)
    result.add(edge(line[i - 1], line[i]));
  return [...result].sort();
};
const ring = coordinates => {
  assert.deepEqual(coordinates[0], coordinates.at(-1));
  const keys = coordinates.slice(0, -1).map(JSON.stringify), first = keys.slice().sort()[0];
  const representations = [keys, keys.slice().reverse()].map(k => {
    const i = k.indexOf(first); return JSON.stringify(k.slice(i).concat(k.slice(0, i)));
  });
  return hash(representations.sort()[0]);
};

const destination = path.join(directory, 'publication-audit.json');
assert(!fs.existsSync(destination), 'Refusing to overwrite publication audit');
const summary = read('summary.json'), protocol = read('protocol.json');
assert(summary.completedAt && !summary.failures.length && summary.controlsStatus === 0);
assert.equal(summary.states, 1368);
const jsts = require(require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }));
const reader = new jsts.io.GeoJSONReader();
let publications = 0, completeStates = 0;
const scalarSamples = {}, sourceHashes = {};
for (const sequence of summary.sequences) {
  const name = sequence.name, manifest = read(`${name}/trace-manifest.json`);
  const traceFile = `${name}/${manifest.file}`;
  assert.equal(hash(fs.readFileSync(path.join(directory, traceFile))), manifest.sha256);
  const trace = unzip(traceFile), owners = new Map();
  const observations = fs.readFileSync(path.join(directory, name, 'states.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(trace.length, 76); assert.equal(observations.length, 76);
  for (let i = 0; i < trace.length; i++) {
    for (const [id, segments] of trace[i].deltas)
      if (segments.length) owners.set(id, segments); else owners.delete(id);
    const observation = observations[i];
    const different = !observation.persistentReplayEqual || !observation.persistentReplayBoundaryEqual
      || !observation.noBranchSignatureEqual || !observation.noBranchBoundaryEqual;
    if (i < 71 && !different) continue;
    completeStates++;
    const source = [...expected([...owners.values()].flat())].sort();
    for (const method of protocol.methods) {
      const file = `${name}/state-${i + 1}-${method}.json.gz`;
      sourceHashes[file] = hash(fs.readFileSync(path.join(directory, file)));
      const publication = unzip(file), metrics = observation.methods[method];
      assert.deepEqual(union(Object.values(publication.native).flat()), source, `${file}: native source union`);
      assert.deepEqual(union(publication.diagnostic.features.map(f => f.geometry)), source, `${file}: export source union`);
      assert.equal(publication.reconciledEdges, 0, `${file}: hidden residual repair`);
      const hashes = [...new Set(publication.native.polygons.flatMap(g => g.coordinates.map(ring)))].sort();
      assert.deepEqual(hashes, metrics.rings, `${file}: saved boundary hashes`);
      for (const geometry of publication.native.polygons)
        assert(new jsts.operation.valid.IsValidOp(reader.read(geometry)).isValid(), `${file}: polygon validity`);
      const samples = scalarSamples[method] ||= {};
      for (const r of publication.samples) for (const s of r.samples)
        samples[s.status] = (samples[s.status] || 0) + 1;
      publications++;
    }
  }
}
assert(completeStates >= 90); assert.equal(publications, completeStates * protocol.methods.length);
const report = { completedAt: new Date().toISOString(), evaluatorSHA256: hash(fs.readFileSync(__filename)),
  protocolSHA256: hash(fs.readFileSync(path.join(directory, 'protocol.json'))),
  summarySHA256: hash(fs.readFileSync(path.join(directory, 'summary.json'))),
  publications, sourceStates: completeStates, scalarSamples, sourceHashes,
  checks: 'Native and exported exact coordinate union, no reconciliation, independent canonical boundaries, JSTS validity, trace hashes. Local scalar samples recur across lifecycle states; not global connectivity certification.' };
fs.writeFileSync(destination, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ publications, completeStates, scalarSamples }));

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
