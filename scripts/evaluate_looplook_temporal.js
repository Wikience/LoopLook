#!/usr/bin/env node
'use strict';
// Temporal correctness only: no comparative timing or scientific connectivity oracle.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'results/looplook-temporal-20261107');
const DIR = path.join(ROOT, 'algorithm_improvement_notes/ambiguity_resolution/scripts');
const { loadGrid, chooseLevels } = require(path.join(DIR, 'full_grid_evaluation'));
const { extractTrace, publish, measure, signature, sampleBoundaries } = require(path.join(DIR, 'evaluate_looplook_matched'));
const ablation = require(path.join(DIR, 'looplook_mechanism_controls'));
const Persistent = require('../src/core/incrementalLoopLook');
const Replay = require('../src/core/loopLook');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const zip = (file, value) => fs.writeFileSync(file, gzipSync(JSON.stringify(value), { level: 1 }), { flag: 'wx' });
const methods = ['persistent', 'replay', 'no-branch'];
const options = { scalarSelection: 'bounded-side', maxStates: 20000 };

function dependencies() {
  // Every loaded project module plus the actual external JSTS runtime is frozen.
  return Object.fromEntries(Object.keys(require.cache).sort().map(f => [path.relative(ROOT, f), hash(fs.readFileSync(f))]));
}

function verify(protocol) {
  for (const [file, expected] of Object.entries(protocol.codeHashes))
    assert.equal(hash(fs.readFileSync(path.join(ROOT, file))), expected, `Dependency changed: ${file}`);
  for (const c of protocol.cases) assert.equal(hash(fs.readFileSync(path.join(ROOT, c.input))), c.inputHash);
}

function worker(protocolFile, caseIndex, order) {
  const protocol = JSON.parse(fs.readFileSync(protocolFile));
  verify(protocol);
  const c = protocol.cases[Number(caseIndex)], data = loadGrid(c.input);
  const name = `${c.dataset}-${c.level}-${order}`, directory = path.join(OUT, name);
  fs.mkdirSync(directory); // Refuse reusing any partial or complete sequence.
  const observations = [];
  try {
    const extracted = extractTrace(data, c.dataset, c.level, order, directory);
    assert.equal(extracted.trace.length, 76);
    write(path.join(directory, 'trace-manifest.json'), { file: extracted.file, sha256: extracted.sha256 });
    const persistent = new Persistent({ maxStates: options.maxStates }), sources = new Map();
    const modified = data.grid.map(row => row.slice());
    for (let r = 384; r < 512; r++) for (let col = 768; col < 896; col++) modified[r][col] += 500;
    let completedSignature;
    for (const [i, update] of extracted.trace.entries()) {
      for (const [id, ss] of update.deltas) {
        persistent.replaceSource(id, ss);
        if (ss.length) sources.set(id, ss); else sources.delete(id);
      }
      const segments = [...sources.values()].flat();
      const settings = { contextComplete: update.complete, scalarSelection: options.scalarSelection };
      const row = { step: i + 1, action: update.action, complete: update.complete,
        loadedTiles: update.loaded.length, modified: update.modified, extractionEqual: update.extractionEqual,
        methods: {} };
      const publications = {}, signatures = {};
      let supportedGrid;
      if (i >= 71) {
        const loaded = new Set(update.loaded), grid = update.modified ? modified : data.grid;
        supportedGrid = grid.map((r, y) => r.map((v, x) => loaded.has(`${Math.floor(y / 128)},${Math.floor(x / 128)}`) ? v : NaN));
      }
      // Fresh replay instances and common budget/policy at EVERY state.
      for (const method of methods) {
        const result = method === 'persistent' ? persistent.snapshot(settings)
          : method === 'replay' ? new Replay({ maxStates: options.maxStates }).addSegments(segments).snapshot(settings)
            : ablation.snapshot(segments, { ...settings, maxStates: options.maxStates }, 'no-branch');
        const publication = publish(method === 'no-branch' ? 'replay' : method, result, segments, c.level);
        const metrics = measure(publication, segments);
        const samples = supportedGrid ? sampleBoundaries(publication.native, supportedGrid, c.level, true) : [];
        const statusCounts = result.candidates.reduce((a, candidate) => {
          a[candidate.status] = (a[candidate.status] || 0) + 1; return a;
        }, {});
        signatures[method] = signature(result);
        row.methods[method] = { ...metrics, signature: signatures[method], boundaryHash: hash(JSON.stringify(metrics.rings)),
          candidateStatuses: statusCounts, exploration: result.exploration,
          scalarSupport: supportedGrid ? samples.flatMap(s => s.samples).reduce((a, s) => {
            a[s.status] = (a[s.status] || 0) + 1; return a;
          }, {}) : null };
        // IDs may embed huge coordinate lists: no repeated full conflict IDs.
        publications[method] = { ...publication, samples, candidateStatuses: statusCounts,
          exploration: result.exploration, signature: signatures[method] };
      }
      row.persistentReplayEqual = signatures.persistent === signatures.replay;
      row.persistentReplayBoundaryEqual = row.methods.persistent.boundaryHash === row.methods.replay.boundaryHash;
      row.noBranchSignatureEqual = signatures['no-branch'] === signatures.replay;
      row.noBranchBoundaryEqual = row.methods['no-branch'].boundaryHash === row.methods.replay.boundaryHash;
      if (i === 71) completedSignature = signatures.persistent;
      row.restorationEqual = i >= 74 ? signatures.persistent === completedSignature : null;
      const different = !row.persistentReplayEqual || !row.persistentReplayBoundaryEqual
        || !row.noBranchSignatureEqual || !row.noBranchBoundaryEqual;
      if (i >= 71 || different) for (const method of methods)
        zip(path.join(directory, `state-${i + 1}-${method}.json.gz`), publications[method]);
      fs.appendFileSync(path.join(directory, 'states.jsonl'), JSON.stringify(row) + '\n');
      observations.push(row);
      // A completed state is an immutable checkpoint; keep all failures visible.
      if ((i + 1) % 12 === 0 || i >= 72) {
        write(path.join(directory, `checkpoint-${i + 1}.json`), { state: i + 1, action: update.action,
          persistentReplayEqual: row.persistentReplayEqual, rss: process.memoryUsage().rss });
        console.log(JSON.stringify({ name, step: i + 1, equal: row.persistentReplayEqual }));
      }
      if (global.gc && (i + 1) % 12 === 0) global.gc();
    }
    verify(protocol);
    const summary = { name, dataset: c.dataset, level: c.level, order, states: observations.length,
      extractionEqual: observations.filter(r => r.extractionEqual).length,
      persistentReplayEqual: observations.filter(r => r.persistentReplayEqual).length,
      persistentReplayBoundaryEqual: observations.filter(r => r.persistentReplayBoundaryEqual).length,
      noBranchSignatureDifferences: observations.filter(r => !r.noBranchSignatureEqual).length,
      noBranchBoundaryDifferences: observations.filter(r => !r.noBranchBoundaryEqual).length,
      restorationChecks: observations.filter(r => r.restorationEqual !== null).map(r => ({ step: r.step, equal: r.restorationEqual })),
      methods: Object.fromEntries(methods.map(m => [m, {
        invalid: observations.reduce((n, r) => n + r.methods[m].invalid, 0),
        nativeMissingEdges: observations.reduce((n, r) => n + r.methods[m].nativeMissingEdges, 0),
        nativeAddedEdges: observations.reduce((n, r) => n + r.methods[m].nativeAddedEdges, 0),
        truncatedStates: observations.filter(r => r.methods[m].exploration?.resourceLimited).length,
        complete: observations[71].methods[m], restored: observations[74].methods[m],
      }])) };
    write(path.join(directory, 'summary.json'), summary);
  } catch (error) {
    write(path.join(directory, 'failure.json'), { message: error.message, stack: error.stack,
      completedStates: observations.length, at: new Date().toISOString() });
    throw error;
  }
}

function main() {
  const acquisition = JSON.parse(fs.readFileSync(path.join(OUT, 'acquisition.json')));
  const cases = [];
  // Freeze ALL levels before any trace/output is inspected. Preserve every source on deduplication.
  for (const field of acquisition.fields) {
    const data = loadGrid(field.csv);
    assert.equal(data.inputHash, field.csvSha256);
    assert.deepEqual([data.rows, data.cols, data.missingSamples], [721, 1440, 0]);
    const levels = chooseLevels(data).filter(l => l.sources.some(s => /^valid-cell-centre-quantile-(0\.25|0\.5|0\.75)$/.test(s)));
    for (const l of levels) cases.push({ dataset: field.dataset, input: field.csv, inputHash: data.inputHash,
      level: l.value, levelSources: l.sources });
  }
  const protocol = { startedAt: new Date().toISOString(), validTime: acquisition.validTime, cases,
    orders: ['original', 'reverse', 'shuffle'], seed: 20261103, tileSize: 128, tiles: 72, statesPerSequence: 76,
    methods, options, acquisitionSha256: hash(fs.readFileSync(path.join(OUT, 'acquisition.json'))),
    codeHashes: { ...dependencies(), 'scripts/acquire_looplook_temporal.py': hash(fs.readFileSync(path.join(ROOT, 'scripts/acquire_looplook_temporal.py'))),
      'package-lock.json': hash(fs.readFileSync(path.join(ROOT, 'package-lock.json'))) },
    environment: { node: process.version, v8: process.versions.v8, platform: process.platform,
      memoryAvailableAtStart: fs.readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:.*|SwapFree:.*/g) },
    semantics: 'Imported extractTrace with its independent supported-cell extraction oracle, +500 Pa centre replacement, eviction, original restoration, identical replacement. Same bounded-side/maxStates20000. Scalar midpoint support is local only, not scientific connectivity truth. Provider regridded ERA5; no local resampling or CDS-identity assertion. Old MSL timestamp unverified.',
    retention: 'All per-state metrics and sorted boundary hashes; gzip native plus reconciled-residual publications at states72-76 or any signature/boundary difference. No comparative timing claims. Sequential fresh per-sequence children, 2304MiB V8 heap cap.' };
  const protocolFile = path.join(OUT, 'protocol.json');
  write(protocolFile, protocol);
  write(path.join(OUT, 'protocol-sha256.json'), { sha256: hash(fs.readFileSync(protocolFile)) });
  const control = spawnSync(process.execPath, [path.join(DIR, 'looplook_mechanism_controls.js'), path.join(OUT, 'controls.json')],
    { cwd: ROOT, encoding: 'utf8' });
  write(path.join(OUT, 'controls-execution.json'), { status: control.status, signal: control.signal, stdout: control.stdout, stderr: control.stderr });
  const sequences = [], failures = [];
  for (let c = 0; c < cases.length; c++) for (const order of protocol.orders) {
    const name = `${cases[c].dataset}-${cases[c].level}-${order}`;
    const log = fs.openSync(path.join(OUT, `${name}.log`), 'wx');
    const child = spawnSync(process.execPath, ['--expose-gc', '--max-old-space-size=2304', __filename,
      '--worker', protocolFile, String(c), order], { cwd: ROOT, stdio: ['ignore', log, log] });
    fs.closeSync(log);
    if (child.status === 0) sequences.push(JSON.parse(fs.readFileSync(path.join(OUT, name, 'summary.json'))));
    else failures.push({ name, status: child.status, signal: child.signal, error: child.error?.message });
    write(path.join(OUT, `progress-${sequences.length + failures.length}.json`), { completed: sequences.map(s => s.name), failures });
    console.log(JSON.stringify({ sequence: name, status: child.status, completed: sequences.length, failures: failures.length }));
  }
  verify(protocol);
  write(path.join(OUT, 'summary.json'), { completedAt: new Date().toISOString(), expectedSequences: cases.length * 3,
    expectedStates: cases.length * 3 * 76, states: sequences.reduce((n, s) => n + s.states, 0),
    controlsStatus: control.status, sequences, failures });
  if (failures.length) process.exitCode = 1;
}

if (require.main === module) {
  if (process.argv[2] === '--worker') worker(...process.argv.slice(3)); else main();
}

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
