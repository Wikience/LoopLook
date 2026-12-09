#!/usr/bin/env node
'use strict';
// Matched, non-consuming deterministic traversal; not a region-truth oracle.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { gzipSync, gunzipSync } = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { snapshot } = require('./looplook_mechanism_controls');
const { publish, measure } = require('./evaluate_looplook_matched');
const root = path.resolve(__dirname, '../../..');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file));
const unzip = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value) + '\n', { flag: 'wx' });
const zip = (file, value) => fs.writeFileSync(file, gzipSync(JSON.stringify(value)), { flag: 'wx' });
const difference = (a, b) => { const other = new Set(b); return a.filter(key => !other.has(key)); };

function checkHashes(hashes) {
  for (const [file, expected] of Object.entries(hashes))
    assert.equal(hash(fs.readFileSync(path.join(root, file))), expected, `Source drift: ${file}`);
}

function sequence(input, descriptor, output) {
  const raw = fs.readFileSync(path.join(input, descriptor.trace));
  assert.equal(hash(raw), descriptor.traceHash);
  const trace = JSON.parse(gunzipSync(raw));
  const observations = unzip(path.join(input, descriptor.observations));
  assert.equal(trace.length, 76); assert.equal(observations.length, trace.length);
  const sources = new Map(), rows = [];
  for (let i = 0; i < trace.length; i++) {
    const update = trace[i];
    for (const [owner, segments] of update.deltas)
      if (segments.length) sources.set(owner, segments); else sources.delete(owner);
    const segments = [...sources.values()].flat();
    const before = hash(JSON.stringify(segments));
    const started = performance.now();
    const result = snapshot(segments, { contextComplete: update.complete,
      scalarSelection: 'bounded-side', maxStates: 20000 }, 'no-branch');
    const assemblyMs = performance.now() - started;
    const publication = publish('replay', result, segments, update.level);
    const metrics = measure(publication, segments);
    assert.equal(hash(JSON.stringify(segments)), before, 'Source mutation');
    assert.equal(metrics.invalid, 0, 'Invalid accepted polygon');
    assert.equal(metrics.nativeMissingEdges, 0, 'Lost source edge');
    assert.equal(metrics.nativeAddedEdges, 0, 'Invented source edge');
    assert.equal(publication.reconciledEdges, 0, 'Native output required reconciliation');
    assert.equal(update.action, observations[i].action);
    const baseline = observations[i].methods.replay;
    const row = { step: i + 1, action: update.action, complete: update.complete,
      ...metrics, assemblyMs, exploration: result.exploration,
      statuses: result.candidates.reduce((a, c) => { a[c.status] = (a[c.status] || 0) + 1; return a; }, {}),
      baselineOnly: difference(baseline.rings, metrics.rings),
      simplerOnly: difference(metrics.rings, baseline.rings),
      baselineCreatedStates: baseline.exploration.createdStates };
    rows.push(row);
    // Retain geometry for changed outputs and all completed/lifecycle states.
    // Accepted-set equality is not candidate-set or scientific equivalence.
    if (i >= 71 || row.baselineOnly.length || row.simplerOnly.length) {
      const file = `${descriptor.name}-${i + 1}-no-branch.json.gz`;
      zip(path.join(output, file), { ...publication, summary: row,
        candidates: result.candidates.map(c => ({ id: hash(c.id), status: c.status,
          valid: c.valid, provisional: c.provisional, segments: c.segmentIds.length })) });
      // Independently reread the exported coordinate union.
      const exported = unzip(path.join(output, file));
      assert.deepEqual(measure(exported, segments), metrics);
    }
    if ((i + 1) % 12 === 0 || i >= 72) console.log(JSON.stringify({ name: descriptor.name,
      step: i + 1, rings: metrics.rings.length, differing: !!(row.baselineOnly.length || row.simplerOnly.length) }));
  }
  zip(path.join(output, `${descriptor.name}-observations.json.gz`), rows);
  return { name: descriptor.name, states: rows.length,
    differingStates: rows.filter(r => r.baselineOnly.length || r.simplerOnly.length).length,
    baselineOnly: rows.reduce((n, r) => n + r.baselineOnly.length, 0),
    simplerOnly: rows.reduce((n, r) => n + r.simplerOnly.length, 0),
    resourceLimited: rows.filter(r => r.exploration.resourceLimited).length,
    invalid: rows.reduce((n, r) => n + r.invalid, 0),
    missingEdges: rows.reduce((n, r) => n + r.nativeMissingEdges, 0),
    addedEdges: rows.reduce((n, r) => n + r.nativeAddedEdges, 0),
    createdStates: rows.reduce((n, r) => n + r.exploration.createdStates, 0),
    baselineCreatedStates: rows.reduce((n, r) => n + r.baselineCreatedStates, 0),
    finalRings: rows.at(-1).rings.length };
}

function main(input, output) {
  assert(input && output, 'Usage: evaluate_looplook_simpler.js FROZEN_MATCHED_DIRECTORY NEW_OUTPUT_DIRECTORY');
  assert(!fs.existsSync(output), 'Refusing existing output directory');
  const source = read(path.join(input, 'manifest.json'));
  assert(source.completedAt, 'Incomplete input experiment');
  assert.equal(source.sequences.length, 18);
  checkHashes(source.codeHashes);
  for (const [dataset, file] of source.cases)
    assert.equal(hash(fs.readFileSync(path.join(root, file))), source.inputHashes[dataset]);
  fs.mkdirSync(output, { recursive: true });
  const protocol = { startedAt: new Date().toISOString(), source: path.resolve(input),
    sourceManifestHash: hash(fs.readFileSync(path.join(input, 'manifest.json'))),
    evaluatorHash: hash(fs.readFileSync(__filename)), codeHashes: source.codeHashes,
    variant: 'no-branch', scalarSelection: 'bounded-side', maxStates: 20000,
    node: process.version, cases: source.cases, orders: source.orders,
    semantics: 'Both orientations of every compressed-chain seed; one farthest continuation at each fork; no global edge consumption. Internal revisit handling and identical scalar selector retained. Not a new persistent implementation.',
    selection: 'All 18 previously fixed traces, 76 states each; no post-result case selection.',
    timing: 'Correctness-run observations only, not isolated comparative benchmarks.' };
  save(path.join(output, 'protocol.json'), protocol);
  const control = spawnSync(process.execPath, [path.join(__dirname, 'looplook_mechanism_controls.js'),
    path.join(output, 'controls.json')], { encoding: 'utf8', cwd: root });
  assert.equal(control.status, 0, control.stderr || control.stdout);
  const summaries = [];
  for (const descriptor of source.sequences) {
    const child = spawnSync(process.execPath, ['--expose-gc', __filename, '--sequence', input,
      descriptor.name, output], { cwd: root, stdio: 'inherit' });
    assert.equal(child.status, 0, `Failed sequence ${descriptor.name}`);
    summaries.push(read(path.join(output, `${descriptor.name}-summary.json`)));
  }
  checkHashes(source.codeHashes);
  assert.equal(hash(fs.readFileSync(__filename)), protocol.evaluatorHash);
  const summary = { ...protocol, completedAt: new Date().toISOString(), sequences: summaries };
  for (const key of ['states', 'differingStates', 'baselineOnly', 'simplerOnly', 'resourceLimited',
    'invalid', 'missingEdges', 'addedEdges', 'createdStates', 'baselineCreatedStates'])
    summary[key] = summaries.reduce((n, s) => n + s[key], 0);
  assert.equal(summary.states, 1368);
  save(path.join(output, 'summary.json'), summary);
  console.log(JSON.stringify({ completed: true, states: summary.states, differingStates: summary.differingStates }));
}

if (require.main === module) {
  try {
    if (process.argv[2] === '--sequence') {
      const [input, name, output] = process.argv.slice(3);
      const descriptor = read(path.join(input, 'manifest.json')).sequences.find(s => s.name === name);
      assert(descriptor, 'Unknown frozen sequence');
      save(path.join(output, `${name}-summary.json`), sequence(input, descriptor, output));
    } else main(...process.argv.slice(2));
  } catch (error) { console.error(error); process.exitCode = 1; }
}

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
