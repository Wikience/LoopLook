#!/usr/bin/env node
// Baseline characterization, not a claim of a faithful 2011 reproduction.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const Conrec = require('../../../src/core/conrec');
const Reference = require('../../../src/algorithms/standard/full-grid-polygon-reference');
const jsts = require(require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }));

const ROOT = path.resolve(__dirname, '../../..');
const DATASETS = {
  msl: { file: 'src/tools/visualize/msl.csv', units: 'Pa', provenance: 'Repository original-resolution CSV; archive/export chain not independently verified.' },
  sp: { file: 'dataset/two/sp.csv', units: 'Pa', metadata: 'dataset/two/sp.txt' },
  sst: { file: 'dataset/one/sst.csv', units: 'K', metadata: 'dataset/one/sst.txt' },
};
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');

function loadGrid(file) {
  const bytes = fs.readFileSync(path.resolve(ROOT, file));
  const grid = bytes.toString().trim().split(/\r?\n/).map(line => line.split(',').map(value => {
    const text = value.trim();
    return text === '' ? NaN : Number(text);
  }));
  const cols = grid[0].length;
  if (grid.some(row => row.length !== cols)) throw new Error(`Ragged CSV: ${file}`);
  const values = grid.flat().filter(Number.isFinite).sort((a, b) => a - b);
  if (!values.length) throw new Error(`No finite data: ${file}`);
  return { grid, values, inputHash: hash(bytes), rows: grid.length, cols,
    missingSamples: grid.length * cols - values.length, min: values[0], max: values.at(-1) };
}

function chooseLevels(data) {
  const levels = [];
  const add = (value, source) => {
    const existing = levels.find(item => item.value === value);
    if (existing) existing.sources.push(source);
    else levels.push({ value, sources: [source] });
  };
  for (let i = 0; i < 5; i++) add(data.min + (i + 0.5) * (data.max - data.min) / 5, `uniform-midpoint-${i}`);
  for (const q of [0.1, 0.3, 0.5, 0.7, 0.9]) add(data.values[Math.floor(q * (data.values.length - 1))], `empirical-quantile-${q}`);
  // Select centre values by a deterministic, documented rule, not by observed failures.
  const centres = [];
  for (let r = 0; r < data.rows - 1; r++) for (let c = 0; c < data.cols - 1; c++) {
    const corners = [data.grid[r][c], data.grid[r][c + 1], data.grid[r + 1][c + 1], data.grid[r + 1][c]];
    if (corners.every(Number.isFinite)) centres.push(corners.reduce((a, b) => a + b, 0) / 4);
  }
  centres.sort((a, b) => a - b);
  for (const q of [0.25, 0.5, 0.75]) add(centres[Math.floor(q * (centres.length - 1))], `valid-cell-centre-quantile-${q}`);
  return levels;
}

function levelEvents(data, level) {
  let exactSamples = 0, bandSamples = 0, exactCentres = 0, bandCentres = 0;
  let validCells = 0, missingCells = 0, affectedCells = 0, onLevelEdges = 0, flatOnLevelCells = 0;
  for (const row of data.grid) for (const value of row) if (Number.isFinite(value)) {
    if (value === level) exactSamples++;
    if (Math.abs(value - level) < 1e-4) bandSamples++;
  }
  for (let r = 0; r < data.rows - 1; r++) for (let c = 0; c < data.cols - 1; c++) {
    const z = [data.grid[r][c], data.grid[r][c + 1], data.grid[r + 1][c + 1], data.grid[r + 1][c]];
    if (!z.every(Number.isFinite)) { missingCells++; continue; }
    validCells++;
    const centre = z.reduce((a, b) => a + b, 0) / 4;
    if (centre === level) exactCentres++;
    if (Math.abs(centre - level) < 1e-4) bandCentres++;
    if (centre === level || z.includes(level)) affectedCells++;
    if (z.every(v => v === level)) flatOnLevelCells++;
    // Counts incidences in cells, not unique shared edges.
    for (let i = 0; i < 4; i++) if (z[i] === level && z[(i + 1) % 4] === level) onLevelEdges++;
  }
  return { exactSamples, bandSamples, exactCentres, bandCentres, validCells, missingCells, affectedCells,
    onLevelEdgeCellIncidences: onLevelEdges, flatOnLevelCells };
}

class TracedReference extends Reference {
  constructor(level, options) {
    super([level], options);
    this.continuationTrace = [];
    this.repairTrace = [];
  }

  selectContinuation(candidates, previousPoint) {
    const selected = super.selectContinuation(candidates, previousPoint);
    if (candidates.length > 1) this.continuationTrace.push({ previousPoint, selectedSegmentId: selected.segment.id,
      candidates: candidates.map(c => ({ id: c.segment.id, p1: c.segment.p1, p2: c.segment.p2,
        cellRow: c.segment.cellLat, cellCol: c.segment.cellLon, nextPoint: c.nextPoint,
        matchingDistance: c.distance, farthestScore: Math.hypot(previousPoint.lat - c.nextPoint.lat, previousPoint.lon - c.nextPoint.lon) })) });
    return selected;
  }

  findRepairCandidates(chain, parts, available) {
    const candidates = super.findRepairCandidates(chain, parts, available);
    if (candidates.length) this.repairTrace.push({ from: chain.points.at(-1), start: chain.points[0],
      chainSegmentIds: chain.segmentIds.slice(), candidates: candidates.map(c => ({ ...c,
        endpoints: [parts[c.index].points[0], parts[c.index].points.at(-1)], segmentIds: parts[c.index].segmentIds })) });
    return candidates;
  }
}

function validateRing(coordinates) {
  try {
    const geometry = new jsts.io.GeoJSONReader().read({ type: 'Polygon', coordinates: [coordinates] });
    const operation = new jsts.operation.valid.IsValidOp(geometry);
    const valid = operation.isValid();
    const error = valid ? null : operation.getValidationError();
    return { valid, error: error ? error.toString() : null };
  } catch (error) { return { valid: false, error: error.message }; }
}

function calibrateValidity() {
  const cases = [
    { name: 'simple-square', expected: true, ring: [[0, 0], [3, 0], [3, 2], [0, 2], [0, 0]] },
    { name: 'bow-tie', expected: false, ring: [[0, 0], [3, 2], [0, 2], [3, 0], [0, 0]] },
    { name: 'two-lobes-repeated-vertex', expected: false, ring: [[0, 0], [-2, 0], [-1, 2], [0, 0], [2, 0], [1, -2], [0, 0]] },
    { name: 'zero-area', expected: false, ring: [[0, 0], [1, 0], [2, 0], [0, 0]] },
  ];
  const results = cases.map(c => ({ ...c, observed: validateRing(c.ring) }));
  if (results.some(c => c.expected !== c.observed.valid)) throw new Error('JSTS validity calibration failed');
  return results;
}

function segmentSignature(segment) {
  return [segment.p1, segment.p2].map(p => `${p.lat.toFixed(12)},${p.lon.toFixed(12)}`).sort().join(';');
}

function summarizeSegments(segments) {
  const unique = new Set();
  let duplicateSegments = 0, zeroLength = 0;
  for (const segment of segments) {
    const key = segmentSignature(segment);
    if (unique.has(key)) duplicateSegments++;
    unique.add(key);
    if (segment.p1.lat === segment.p2.lat && segment.p1.lon === segment.p2.lon) zeroLength++;
  }
  return { count: segments.length, duplicateSegmentsAt12Decimals: duplicateSegments, exactZeroLength: zeroLength };
}

function partitionSignature(result) {
  // Source-segment membership ignores ring rotation/orientation and vertex subdivision;
  // matching partitions alone does not establish the same local pairing.
  return hash(JSON.stringify(['polygons', 'unclosed', 'discarded'].map(kind => result[kind]
    .map(chain => chain.segmentIds.slice().sort((a, b) => a - b).join(',')).sort())));
}

function geometrySignature(result) {
  const canonical = chain => {
    let points = chain.points.map(p => `${p.lat.toFixed(9)},${p.lon.toFixed(9)}`);
    if (points.length > 1 && points[0] === points.at(-1)) {
      points.pop();
      const minimum = points.reduce((best, p) => p < best ? p : best, points[0]);
      const rotations = [];
      for (let i = 0; i < points.length; i++) if (points[i] === minimum) {
        rotations.push(points.slice(i).concat(points.slice(0, i)).join(';'));
        const reversed = points.slice().reverse();
        const j = points.length - 1 - i;
        rotations.push(reversed.slice(j).concat(reversed.slice(0, j)).join(';'));
      }
      return rotations.sort()[0];
    }
    return [points.join(';'), points.slice().reverse().join(';')].sort()[0];
  };
  return hash(JSON.stringify(['polygons', 'unclosed', 'discarded'].map(kind => result[kind].map(canonical).sort())));
}

function shuffled(items, seed) {
  const result = items.slice();
  let state = seed >>> 0;
  for (let i = result.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function runAssembly(segments, level, rule, order, directory, epsilon) {
  const ordered = order === 'original' ? segments : order === 'reverse' ? segments.slice().reverse() : shuffled(segments, 20261022);
  // Coordinates are grid indices: multiply paper angular bounds by 1 / 0.25 degrees.
  const options = { epsilon, mu: Math.SQRT2, gridResolution: 1,
    continuationRule: rule, includeUnclosedLineStrings: true, wrapLongitude: false,
    conrecOptions: { normalizePoles: false, normalizeAntimeridian: false } };
  const reference = new TracedReference(level, options);
  const t = performance.now();
  const result = reference.buildFromSegments(ordered);
  const assemblyMs = performance.now() - t;
  const validity = result.polygons.map((chain, index) => ({ index, closureType: chain.closureType,
    ambiguous: chain.ambiguous, ...validateRing(chain.points.map(p => [p.lon, p.lat])) }));
  const base = `${rule}-${order}`;
  write(path.join(directory, `${base}.geojson`), { ...reference.referenceToGeoJSON(result, 1),
    coordinateSystem: 'grid indices (x=column, y=row), NOT longitude/latitude; no resampling or coordinate snapping' });
  write(path.join(directory, `${base}-trace.json`), { continuation: reference.continuationTrace,
    repair: reference.repairTrace, polygonValidity: validity,
    repairedChains: result.polygons.filter(c => c.repaired).map(c => ({ segmentIds: c.segmentIds, repairSteps: c.repairSteps })),
    unclosed: result.unclosed.map(c => ({ points: [c.points[0], c.points.at(-1)], segmentIds: c.segmentIds })),
    discarded: result.discarded });
  return { rule, order, options, metadata: result.metadata, assemblyMs,
    invalidPolygons: validity.filter(v => !v.valid).length,
    invalidNaturalPolygons: validity.filter(v => !v.valid && v.closureType === 'natural_closed_polygon').length,
    invalidRepairedPolygons: validity.filter(v => !v.valid && v.closureType === 'repaired_glue_u_polygon').length,
    ambiguousPolygons: result.polygons.filter(c => c.ambiguous).length,
    partitionSignature: partitionSignature(result), geometrySignature9Decimals: geometrySignature(result),
    continuationTraceCount: reference.continuationTrace.length,
    memoryAfterRun: process.memoryUsage(), processMaxRSSKiB: process.resourceUsage().maxRSS };
}

function runDataset(key, output, epsilon = 0.01 / 0.25) {
  const definition = DATASETS[key];
  if (!definition) throw new Error(`Unknown dataset: ${key}`);
  const data = loadGrid(definition.file);
  if (data.rows !== 721 || data.cols !== 1440) throw new Error(`Full-grid requirement failed: ${data.rows}x${data.cols}`);
  const levels = chooseLevels(data);
  const directory = path.join(output, key);
  if (fs.existsSync(directory)) throw new Error(`Refusing to overwrite existing experiment: ${directory}`);
  fs.mkdirSync(directory, { recursive: true });
  const sourcePaths = ['src/core/conrec.js', 'src/algorithms/standard/zalipynis-polygon-reference.js',
    path.relative(ROOT, __filename)];
  const manifest = { startedAt: new Date().toISOString(), dataset: key, ...definition,
    inputHash: data.inputHash, dimensions: [data.rows, data.cols], finiteSamples: data.values.length,
    matchingEpsilonGridUnits: epsilon, matchingEpsilonDegrees: epsilon * 0.25,
    missingSamples: data.missingSamples, min: data.min, max: data.max, levels, downsampleFactor: 1,
    coordinates: 'unmodified row/column grid indices; angular spacing 0.25 degrees; open rectangular domain',
    preprocessing: 'none: no zero filling, no pole averaging, no first/last column averaging; nodata cells skipped by existing extractor',
    limitations: ['Current extractor is not independently validated as faithful 2011 CONREC.',
      'Current assembly extends both ends and uses a hashed endpoint index, not the paper R-tree.',
      'Open rectangular baseline excludes the cyclic seam cell; no global/polar correctness claim.',
      'JSTS checks planar ring validity, not scalar-field correctness.',
      'Repair selection and connection geometry are current implementation behaviour, not independent truth.',
      'Instrumented single-run timings are descriptive, not repeated performance benchmarks.'],
    gitHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
    sourceHashes: Object.fromEntries(sourcePaths.map(file => [file, hash(fs.readFileSync(path.join(ROOT, file)))])),
    node: process.version, platform: process.platform, cpus: os.cpus()[0]?.model,
    command: process.argv, validityEngine: 'JSTS 2.7.1 via installed @turf/jsts dependency',
    validityCalibration: calibrateValidity(), rows: [] };
  write(path.join(directory, 'manifest.json'), manifest);
  const conrec = new Conrec({ normalizePoles: false, normalizeAntimeridian: false });
  for (let i = 0; i < levels.length; i++) {
    const selected = levels[i];
    console.log(`${key}: level ${i + 1}/${levels.length} = ${selected.value}`);
    const dir = path.join(directory, `level-${String(i + 1).padStart(2, '0')}`);
    fs.mkdirSync(dir, { recursive: true });
    const events = levelEvents(data, selected.value);
    const t = performance.now();
    const segments = conrec.computeSegments(data.grid, [selected.value]).map((s, id) => ({ ...s, id }));
    const extractionMs = performance.now() - t;
    const row = { ...selected, events, extractionMs, extractionStats: conrec.getStats(),
      segments: summarizeSegments(segments), runs: [] };
    for (const rule of ['first', 'farthest']) {
      row.runs.push(runAssembly(segments, selected.value, rule, 'original', dir, epsilon));
    }
    // Only a focused order probe at the first actual competing level in each dataset.
    if (!manifest.orderProbeLevel && row.runs.some(run => run.metadata.multiCandidateDecisionCount > 0)) {
      manifest.orderProbeLevel = selected.value;
      for (const rule of ['first', 'farthest']) for (const order of ['reverse', 'shuffle']) {
        row.runs.push(runAssembly(segments, selected.value, rule, order, dir, epsilon));
      }
    }
    write(path.join(dir, 'summary.json'), row);
    manifest.rows.push(row);
    write(path.join(directory, 'manifest.json'), manifest);
    console.log(JSON.stringify({ dataset: key, level: selected.value, segments: segments.length,
      runs: row.runs.map(r => ({ rule: r.rule, order: r.order, multi: r.metadata.multiCandidateDecisionCount,
        natural: r.metadata.naturalClosedPolygons, repaired: r.metadata.repairedPolygons,
        open: r.metadata.unclosedParts, invalid: r.invalidPolygons, ms: Math.round(r.assemblyMs) })) }));
    if (global.gc) global.gc();
  }
  manifest.completedAt = new Date().toISOString();
  write(path.join(directory, 'manifest.json'), manifest);
}

if (require.main === module) {
  const [dataset, output, epsilonText] = process.argv.slice(2);
  if (!dataset || !output) throw new Error('Usage: node --expose-gc full_grid_evaluation.js msl|sp|sst OUTPUT_DIRECTORY [EPSILON_GRID_UNITS]');
  const epsilon = epsilonText === undefined ? 0.01 / 0.25 : Number(epsilonText);
  if (!Number.isFinite(epsilon) || epsilon <= 0) throw new Error('Epsilon must be finite and positive');
  runDataset(dataset, path.resolve(output), epsilon);
}

module.exports = { loadGrid, chooseLevels, levelEvents, validateRing, calibrateValidity, shuffled,
  segmentSignature, geometrySignature, runDataset };
