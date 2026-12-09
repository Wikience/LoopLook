#!/usr/bin/env node
'use strict';
// Evaluation only. No changes to engines, frozen traces, or replay ablations.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { gunzipSync } = require('node:zlib');
const { spawnSync } = require('node:child_process');
// Load IDENTICAL modules in every worker, before its loaded-input baseline.
const Persistent = require('../../../src/core/incrementalLoopLook');
const controls = require('./looplook_mechanism_controls');
const root = path.resolve(__dirname, '../../..');
const frozen = path.join(root, 'algorithm_improvement_notes/ambiguity_resolution/results/looplook-matched-20261105-v3');
const defaultOutput = path.join(root, 'algorithm_improvement_notes/ambiguity_resolution/results/looplook-retained-memory-20261107');
const methods = ['persistent', 'full', 'no-branch'];
const checkpoints = new Map([[72, 'complete'], [73, 'replace'], [74, 'evict'], [75, 'restore'], [76, 'identical']]);
const maxStates = 20000;
const hash = x => crypto.createHash('sha256').update(x).digest('hex');
const fileHash = f => hash(fs.readFileSync(f));
const json = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const unzip = f => JSON.parse(gunzipSync(fs.readFileSync(f)));
const writeNew = (f, x) => fs.writeFileSync(f, JSON.stringify(x, null, 2) + '\n', { flag: 'wx' });
const turn = () => new Promise(resolve => setImmediate(resolve));
async function collect() {
  // Cross a job boundary before collection: WeakRef targets are kept alive for
  // the job in which the weak reference was made or dereferenced.
  await turn();
  for (let i = 0; i < 3; i++) { global.gc(); await turn(); }
  const m = process.memoryUsage();
  return Object.fromEntries(['heapUsed', 'external', 'arrayBuffers', 'rss'].map(k => [k, m[k]]));
}
const subtract = (a, b) => Object.fromEntries(Object.keys(a).map(k => [k, a[k] - b[k]]));

function verifyFrozen() {
  const m = json(path.join(frozen, 'manifest.json'));
  assert.equal(m.maxStates, maxStates);
  for (const [f, expected] of Object.entries(m.codeHashes))
    assert.equal(fileHash(path.join(root, f)), expected, `Frozen code drift: ${f}`);
  for (const [dataset, input, level] of m.cases) {
    assert.equal(fileHash(path.join(root, input)), m.inputHashes[dataset], `Input drift: ${input}`);
    assert(Number.isFinite(level));
  }
  const sequences = m.sequences.filter(s => s.order === 'original');
  assert.equal(sequences.length, 6);
  for (const s of sequences) {
    assert.equal(s.count, 76);
    assert.equal(fileHash(path.join(frozen, s.trace)), s.traceHash, `Trace drift: ${s.name}`);
  }
  return { manifest: m, sequences };
}

// Independent orientation/rotation-invariant boundary fingerprint. Do not use
// engine IDs or its canonicalRing helper for this check against old observations.
function ringHash(points) {
  const keys = points.slice(0, -1).map(p => JSON.stringify([p.lon, p.lat]));
  assert(keys.length >= 3);
  assert.deepEqual(points[0], points.at(-1), 'Unclosed accepted boundary');
  const minimum = keys.reduce((a, b) => a < b ? a : b);
  const forms = [keys, keys.slice().reverse()].map(a => {
    const i = a.indexOf(minimum);
    return JSON.stringify(a.slice(i).concat(a.slice(0, i)));
  });
  return hash(forms.sort()[0]);
}
const coordinateEdge = (level, a, b) => JSON.stringify([level,
  ...[JSON.stringify([a.lon, a.lat]), JSON.stringify([b.lon, b.lat])].sort()]);
const edgeKey = s => coordinateEdge(s.level, s.p1, s.p2);

function checkpointAudit(result, owners, frozenRow, method) {
  const expected = new Set();
  for (const ss of owners.values()) for (const s of ss) expected.add(edgeKey(s));
  const represented = new Set(result.residualSegments.map(edgeKey));
  for (const ring of result.rings) for (let i = 1; i < ring.points.length; i++)
    represented.add(coordinateEdge(ring.level, ring.points[i - 1], ring.points[i]));
  const missing = [...expected].filter(k => !represented.has(k)).length;
  const added = [...represented].filter(k => !expected.has(k)).length;
  assert.equal(missing, 0, 'Independent exact coordinate union: missing');
  assert.equal(added, 0, 'Independent exact coordinate union: added');
  assert.equal(result.accounting.sourceEdges, expected.size);
  assert.equal(result.accounting.missingEdges, 0);
  const boundaries = [...new Set(result.rings.map(r => ringHash(r.points)))].sort();
  const baseline = frozenRow.methods.replay.rings;
  const target = method === 'no-branch' ? frozenRow.ablations['no-branch']?.rings
    : frozenRow.methods[method === 'persistent' ? 'persistent' : 'replay'].rings;
  if (target) assert.deepEqual(boundaries, target, 'Frozen accepted-boundary hashes');
  const a = new Set(boundaries), b = new Set(baseline);
  return { sourceEdges: expected.size, representedEdges: represented.size, missing, added,
    acceptedBoundaries: boundaries.length, boundarySetSHA256: hash(JSON.stringify(boundaries)),
    frozenTarget: target ? (method === 'no-branch' ? 'no-branch' : method) : null,
    frozenBoundaryCheck: target ? 'equal' : 'no frozen no-branch observations for this case',
    versusFrozenFull: { shared: boundaries.filter(k => b.has(k)).length,
      currentOnly: boundaries.filter(k => !b.has(k)).length, frozenOnly: baseline.filter(k => !a.has(k)).length } };
}

// Inspect the maintained object, not the (much larger) serialized snapshot.
function maintained(service) {
  const p = service.persistent;
  const caller = { ownerSources: service.owners.size,
    ownerSegmentOccurrences: [...service.owners.values()].reduce((n, a) => n + a.length, 0) };
  if (!p) return { caller, persistentGraph: null,
    service: 'Caller owner map only; each replay graph/history/snapshot is discarded' };
  const maps = Object.fromEntries(Object.entries(p).filter(([, v]) => v instanceof Map).map(([k, v]) => [k, v.size]));
  return { caller, persistentGraph: { maps,
    sources: p.sources.size, sourceEdgeMemberships: [...p.sources.values()].reduce((n, m) => n + m.size, 0),
    ownerMemberships: [...p.owners.values()].reduce((n, m) => n + m.size, 0),
    edges: p.segments.size, nodes: p.nodes.size, chains: p.chains.size, components: p.components.size,
    roots: p.roots.size, versions: p.versions.size, liveStates: p.liveStates,
    versionChildrenMemberships: [...p.versions.values()].reduce((n, v) => n + v.children.size, 0),
    chainVersionMemberships: [...p.chains.values()].reduce((n, c) => n + c.versions.size, 0),
    atEndMemberships: [...p.atEnd.values()].reduce((n, s) => n + s.size, 0),
    previousVersionIds: p.previousVersionIds.size, pending: p.pending.length, queued: p.queued.size,
    nearHypotheses: p.nearState.hypotheses.size, scalarValues: p.nearState.scalarValues.size,
    provisionalIds: p.provisionalIds.size,
    history: 'Parent-linked versions and children maps; no separately maintained history map' } };
}

function reachableBuffers(object) {
  // Own-data-property walk only, no getters/prototypes/functions. Distinct
  // backing buffers count once, not once per view. This is not heap sizing.
  const seen = new Set(), buffers = new Set(), stack = [object];
  let views = 0;
  while (stack.length) {
    const x = stack.pop();
    if (!x || typeof x !== 'object' || seen.has(x)) continue;
    seen.add(x);
    if (x instanceof ArrayBuffer || x instanceof SharedArrayBuffer) { buffers.add(x); continue; }
    if (ArrayBuffer.isView(x)) { views++; buffers.add(x.buffer); continue; }
    if (x instanceof Map) { for (const [k, v] of x) stack.push(k, v); }
    else if (x instanceof Set) { for (const v of x) stack.push(v); }
    else for (const d of Object.values(Object.getOwnPropertyDescriptors(x))) if ('value' in d) stack.push(d.value);
  }
  return { distinctBackingBuffers: buffers.size, backingBufferBytes: [...buffers].reduce((n, b) => n + b.byteLength, 0),
    views, scope: 'Own reachable objects only; does not introspect native allocations or function closures' };
}

function transition(service, update, method, frozenRow) {
  for (const [id, ss] of update.deltas) {
    if (ss.length) service.owners.set(id, ss); else service.owners.delete(id);
    if (service.persistent) service.persistent.replaceSource(id, ss);
  }
  const options = { maxStates, contextComplete: update.complete, scalarSelection: 'bounded-side' };
  const result = service.persistent ? service.persistent.snapshot(options)
    : controls.snapshot([...service.owners.values()].flat(), options, method);
  assert.equal(result.exploration.maxStates, maxStates);
  assert.equal(result.exploration.resourceLimited, false, 'Truncated search');
  assert(result.exploration.createdStates <= maxStates);
  if (result.exploration.liveStates !== undefined) assert(result.exploration.liveStates <= maxStates);
  // The only returned data are small counters/hashes. No result, ring arrays,
  // materialized publication, sources, graph nodes, or closure escapes here.
  return { exploration: { ...result.exploration },
    audit: frozenRow ? checkpointAudit(result, service.owners, frozenRow, method) : null };
}

function loadedInputs(sequence) {
  const trace = unzip(path.join(frozen, sequence.trace));
  assert.equal(trace.length, 76);
  assert(trace.slice(0, 72).every((u, i) => u.action === `arrive-${Math.floor(i / 12)},${i % 12}`));
  assert.deepEqual(trace.slice(72).map(u => u.action), ['replace-centre', 'evict-centre', 'restore-centre', 'identical-centre']);
  const observations = unzip(path.join(frozen, sequence.observations));
  const expectations = observations.filter(r => checkpoints.has(r.step)).map(r => ({ step: r.step, methods: {
    persistent: { rings: r.methods.persistent.rings }, replay: { rings: r.methods.replay.rings } },
  ablations: { 'no-branch': r.ablations['no-branch'] ? { rings: r.ablations['no-branch'].rings } : undefined } }));
  assert.equal(expectations.length, 5);
  return { trace, expectations };
}

async function worker(name, method, repeat, destination) {
  assert(global.gc, 'Workers require --expose-gc');
  assert(methods.includes(method));
  const { sequences } = verifyFrozen();
  const sequence = sequences.find(s => s.name === name);
  assert(sequence);
  // Fail safely: preserve an append-only partial result even if killed/OOM.
  const fd = fs.openSync(destination, 'wx');
  const append = value => { fs.writeSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd); };
  try {
    append({ type: 'started', name, method, repeat: +repeat, pid: process.pid, startedAt: new Date().toISOString() });
    const inputs = loadedInputs(sequence);
    const beforeTraceHash = hash(JSON.stringify(inputs.trace));
    const baseline = await collect();
    append({ type: 'loaded-input-baseline', memory: baseline, traceStates: inputs.trace.length,
      traceJSONSHA256: beforeTraceHash, frozenTraceSHA256: sequence.traceHash });
    let service = { persistent: method === 'persistent' ? new Persistent({ maxStates }) : null, owners: new Map() };
    for (let i = 0; i < inputs.trace.length; i++) {
      const step = i + 1, checkpoint = checkpoints.has(step);
      const counters = transition(service, inputs.trace[i], method,
        checkpoint ? inputs.expectations.find(r => r.step === step) : null);
      if (checkpoint) {
        const counts = maintained(service), buffers = reachableBuffers(service);
        const memory = await collect();
        append({ type: 'checkpoint', step, lifecycle: checkpoints.get(step), memory,
          minusLoadedInputBaseline: subtract(memory, baseline), maintained: counts, reachableBuffers: buffers, ...counters });
      } else append({ type: 'transition', step, exploration: counters.exploration });
    }
    // No clear()/dispose API exists. Drop the entire service, including both
    // engine and caller map, rather than emptying a subset of maps and leaving
    // cyclic versions/closures alive. Verify collection of both weak targets.
    const engineRef = service.persistent ? new WeakRef(service.persistent) : null;
    const ownerRef = new WeakRef(service.owners);
    service = null;
    const released = await collect();
    const collected = { engine: engineRef ? engineRef.deref() === undefined : null,
      callerOwnerMap: ownerRef.deref() === undefined };
    assert(collected.callerOwnerMap && collected.engine !== false, 'Service retained after disposal');
    append({ type: 'released-service', step: 76, memory: released, minusLoadedInputBaseline: subtract(released, baseline),
      weakTargetsCollected: collected, traceStillAlive: inputs.trace.length === 76,
      caveat: 'Final checkpoint only; GC differences are not exact ownership or allocator-resident footprint' });
    assert.equal(hash(JSON.stringify(inputs.trace)), beforeTraceHash, 'Trace mutated');
    verifyFrozen();
    append({ type: 'complete', states: 76, checkpoints: 5, endedAt: new Date().toISOString() });
  } catch (error) { append({ type: 'failure', message: error.message, stack: error.stack }); throw error; }
  finally { fs.closeSync(fd); }
}

function readRecords(file) { return fs.readFileSync(file, 'utf8').trim().split('\n').map(s => JSON.parse(s)); }
function summarize(output, protocol) {
  const rows = [];
  for (const run of protocol.completedRuns) {
    const records = readRecords(path.join(output, run.file));
    const baseline = records.find(r => r.type === 'loaded-input-baseline').memory;
    const released = records.find(r => r.type === 'released-service');
    for (const c of records.filter(r => r.type === 'checkpoint')) rows.push({ case: run.name, method: run.method,
      repeat: run.repeat, step: c.step, lifecycle: c.lifecycle, memory: c.memory,
      minusLoadedInputBaseline: c.minusLoadedInputBaseline,
      minusReleasedService: subtract(c.memory, released.memory), baseline, released: released.memory,
      audit: c.audit, maintained: c.maintained, reachableBuffers: c.reachableBuffers });
  }
  const groups = [];
  for (const name of protocol.sequences.map(s => s.name)) for (const method of methods) for (const step of checkpoints.keys()) {
    const rs = rows.filter(r => r.case === name && r.method === method && r.step === step);
    assert.equal(rs.length, 3);
    const stats = values => { const a = values.sort((a, b) => a - b); return { min: a[0], median: a[1], max: a[2] }; };
    for (const r of rs.slice(1)) {
      assert.deepEqual(r.audit, rs[0].audit, 'Repeat output drift');
      assert.deepEqual(r.maintained, rs[0].maintained, 'Repeat maintained-count drift');
    }
    groups.push({ case: name, method, step, lifecycle: checkpoints.get(step),
      heapUsedBytes: stats(rs.map(r => r.memory.heapUsed)),
      heapMinusLoadedBytes: stats(rs.map(r => r.minusLoadedInputBaseline.heapUsed)),
      heapMinusReleasedBytes: stats(rs.map(r => r.minusReleasedService.heapUsed)),
      externalBytes: stats(rs.map(r => r.memory.external)), arrayBuffersBytes: stats(rs.map(r => r.memory.arrayBuffers)),
      rssBytes: stats(rs.map(r => r.memory.rss)), audit: rs[0].audit, maintained: rs[0].maintained,
      reachableBuffers: rs[0].reachableBuffers });
  }
  const summary = { completedRuns: protocol.completedRuns.length, transitionStates: protocol.completedRuns.length * 76,
    checkpointMeasurements: rows.length, groups, rows };
  writeNew(path.join(output, 'summary.json'), summary);
  const mib = b => (b / 1048576).toFixed(3);
  const lines = ['# Isolated retained-memory results', '',
    `${summary.completedRuns} fresh sequential children; ${summary.transitionStates} transitions; ${rows.length} checkpoint observations.`, '',
    'All memory numbers below are MiB, medians of three runs. Deltas are GC observations, NOT exact graph ownership.',
    'Released-service subtraction uses the matched final-state release in that child, not disposal at every checkpoint.', '',
    '| Case | Method | State | Heap | Heap − loaded | Heap − final released | Edges | Nodes | Chains | Components | Roots | Versions |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|'];
  for (const g of groups) {
    const p = g.maintained.persistentGraph;
    lines.push(`| ${g.case} | ${g.method} | ${g.step} | ${mib(g.heapUsedBytes.median)} | ${mib(g.heapMinusLoadedBytes.median)} | ${mib(g.heapMinusReleasedBytes.median)} | ${p?.edges ?? '—'} | ${p?.nodes ?? '—'} | ${p?.chains ?? '—'} | ${p?.components ?? '—'} | ${p?.roots ?? '—'} | ${p?.versions ?? '—'} |`);
  }
  lines.push('', 'Replay retains only caller owner-map references into the pinned trace. Dashes mean no retained graph, not an equivalent incremental service.',
    'RSS is process residency, never an engine footprint. arrayBuffers is included in external; do not add them.',
    'No branch/full semantic equivalence is assumed. Frozen no-branch targets exist for two cases only; other cases compare differences against frozen full boundaries.',
    'See README.md, summary.json and append-only per-child JSONL for all counters, hashes, ranges and limitations.', '');
  fs.writeFileSync(path.join(output, 'SUMMARY.md'), lines.join('\n'), { flag: 'wx' });
}

async function main(output) {
  if (fs.existsSync(output)) throw new Error('Refusing to overwrite existing output directory');
  fs.mkdirSync(output, { recursive: true });
  const manifestFile = path.join(output, 'manifest.json');
  const protocol = { startedAt: new Date().toISOString(), status: 'running', completedRuns: [] };
  const checkpoint = () => fs.writeFileSync(manifestFile, JSON.stringify(protocol, null, 2) + '\n');
  try {
    checkpoint();
    const { manifest, sequences } = verifyFrozen();
    Object.assign(protocol, { frozenDirectory: frozen, frozenManifestSHA256: fileHash(path.join(frozen, 'manifest.json')),
      frozenCodeHashes: manifest.codeHashes, inputHashes: manifest.inputHashes,
      evaluatorSHA256: fileHash(__filename), methods, repeats: 3, maxStates, scalarSelection: 'bounded-side',
      sequences: sequences.map(s => ({ ...s, observationsSHA256: fileHash(path.join(frozen, s.observations)) })),
      checkpoints: Object.fromEntries(checkpoints),
      environment: { node: process.version, versions: process.versions, execPath: process.execPath,
        platform: os.platform(), release: os.release(), arch: os.arch(), cpu: os.cpus()[0].model,
        cpus: os.cpus().length, totalMemory: os.totalmem(), availableMemoryAtStart: os.freemem(),
        workerExecArgv: ['--expose-gc'], nodeOptions: process.env.NODE_OPTIONS || '' },
      protocol: 'Identical modules and pinned input trace loaded first; no warmup; each update snapshots, then discards result; three forced GCs at states 72–76. Each child is a fresh method/case/repeat. Caller owner map included in each service. Final matched whole-service release verified by WeakRef. No comparative timing.' });
    checkpoint();
    fs.copyFileSync(__filename, path.join(output, 'evaluated_script.js'), fs.constants.COPYFILE_EXCL);
    const controlRun = spawnSync(process.execPath, [path.join(__dirname, 'looplook_mechanism_controls.js'),
      path.join(output, 'controls.json')], { cwd: root, encoding: 'utf8' });
    writeNew(path.join(output, 'controls-process.json'), { status: controlRun.status, signal: controlRun.signal,
      stdout: controlRun.stdout, stderr: controlRun.stderr, error: controlRun.error?.message });
    assert.equal(controlRun.status, 0, controlRun.stderr);
    for (let repeat = 1; repeat <= 3; repeat++) for (const s of sequences) {
      // Rotate order across repeats; never overlap children.
      const order = methods.slice(repeat - 1).concat(methods.slice(0, repeat - 1));
      for (const method of order) {
        const file = `${s.name}-${method}-${repeat}.jsonl`;
        protocol.currentRun = { name: s.name, method, repeat, file }; checkpoint();
        const child = spawnSync(process.execPath, ['--expose-gc', __filename, '--worker', s.name, method,
          String(repeat), path.join(output, file)], { cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024 });
        writeNew(path.join(output, `${file}.process.json`), { status: child.status, signal: child.signal,
          stdout: child.stdout, stderr: child.stderr, error: child.error?.message });
        assert.equal(child.status, 0, `${file}: ${child.stderr || child.signal}`);
        assert.equal(readRecords(path.join(output, file)).at(-1).type, 'complete');
        protocol.completedRuns.push({ ...protocol.currentRun, sha256: fileHash(path.join(output, file)) });
        checkpoint(); console.log(JSON.stringify({ completed: protocol.completedRuns.length, file }));
      }
    }
    verifyFrozen();
    assert.equal(fileHash(__filename), protocol.evaluatorSHA256, 'Evaluator changed during run');
    summarize(output, protocol);
    protocol.status = 'complete'; protocol.completedAt = new Date().toISOString(); delete protocol.currentRun; checkpoint();
  } catch (error) {
    protocol.status = 'failed'; protocol.failure = { at: new Date().toISOString(), message: error.message, stack: error.stack };
    checkpoint(); writeNew(path.join(output, 'failure.json'), protocol.failure); throw error;
  }
}

if (require.main === module) {
  const work = process.argv[2] === '--worker' ? worker(...process.argv.slice(3)) : main(path.resolve(process.argv[2] || defaultOutput));
  work.catch(error => { console.error(error.stack); process.exitCode = 1; });
}
module.exports = { ringHash, coordinateEdge, maintained, reachableBuffers, transition };

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
