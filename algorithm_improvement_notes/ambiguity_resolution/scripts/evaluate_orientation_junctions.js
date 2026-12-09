#!/usr/bin/env node
// Isolate continuation: full original grids, exact geometry, no gap repair or wrapping.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const Conrec = require('../../../src/core/conrec');
const Reference = require('../../../src/algorithms/standard/full-grid-polygon-reference');
const { loadGrid, chooseLevels, validateRing, calibrateValidity, shuffled, geometrySignature } = require('./full_grid_evaluation');

const output = process.argv[2];
if (!output) throw new Error('Usage: node --expose-gc evaluate_orientation_junctions.js NEW_OUTPUT_DIRECTORY');
fs.mkdirSync(output, { recursive: false });
const manifest = { startedAt: new Date().toISOString(), epsilon: 1e-4, mu: 0,
  convention: 'Above-level sectors at exact alternating degree-four junctions; unsupported junctions unresolved.',
  normalization: 'No pole averaging, seam normalization, wrapping, filling or downsampling.',
  validityCalibration: calibrateValidity(), datasets: [] };
const write = (file, value) => fs.writeFileSync(path.join(output, file), JSON.stringify(value, null, 2) + '\n');

for (const [name, file] of [['msl', 'src/tools/visualize/msl.csv'], ['sp', 'dataset/two/sp.csv']]) {
  const data = loadGrid(file);
  assert.equal(data.rows, 721);
  assert.equal(data.cols, 1440);
  const dataset = { name, file, inputHash: data.inputHash, rows: data.rows, cols: data.cols,
    missingSamples: data.missingSamples, levels: [] };
  manifest.datasets.push(dataset);
  for (const [i, level] of chooseLevels(data).entries()) {
    const segments = new Conrec({ normalizePoles: false, normalizeAntimeridian: false })
      .computeSegments(data.grid, [level.value]);
    const row = { ...level, runs: [] };
    dataset.levels.push(row);
    for (const rule of ['first', 'farthest', 'high-left']) {
      for (const order of rule === 'high-left' ? ['original', 'reverse', 'shuffle', 'flipped'] : ['original']) {
        const input = order === 'reverse' ? segments.slice().reverse()
          : order === 'shuffle' ? shuffled(segments)
            : order === 'flipped' ? segments.map(s => ({ ...s, p1: s.p2, p2: s.p1,
              aboveLeft: typeof s.aboveLeft === 'boolean' ? !s.aboveLeft : null })) : segments;
        const reference = new Reference([level.value], { continuationRule: rule, epsilon: 1e-4, mu: 0,
          includeUnclosedLineStrings: true });
        const start = performance.now();
        const result = reference.buildFromSegments(input);
        const assemblyMs = performance.now() - start;
        const chains = [...result.polygons, ...result.unclosed, ...result.discarded];
        const consumed = chains.flatMap(c => c.segmentIds);
        assert.equal(consumed.length, result.metadata.uniqueSegments);
        assert.equal(new Set(consumed).size, consumed.length);
        const geojson = reference.referenceToGeoJSON(result, 1);
        const invalid = geojson.features.filter(f => f.geometry.type === 'Polygon')
          .map(f => validateRing(f.geometry.coordinates[0])).filter(v => !v.valid);
        const stem = `${name}-${i}-${rule}-${order}`;
        write(`${stem}.geojson`, geojson);
        const run = { rule, order, assemblyMs, metadata: result.metadata, invalidPolygons: invalid,
          unresolvedJunctionParts: result.unclosed.filter(c => c.unresolvedJunction).length,
          geometrySignatureAt9Decimals: geometrySignature(result), allUniqueEdgesAccountedFor: true };
        row.runs.push(run);
      }
    }
    const variants = row.runs.filter(r => r.rule === 'high-left');
    row.highLeftOrderAndDirectionAgreement = new Set(variants.map(r => r.geometrySignatureAt9Decimals)).size === 1;
    write('manifest.json', manifest);
    console.log(JSON.stringify({ dataset: name, level: level.value, agreement: row.highLeftOrderAndDirectionAgreement,
      runs: row.runs.map(r => ({ rule: r.rule, order: r.order, natural: r.metadata.naturalClosedPolygons,
        invalid: r.invalidPolygons.length, unresolved: r.unresolvedJunctionParts,
        junctions: r.metadata.levels[String(level.value)].junctionPairing })) }));
    if (global.gc) global.gc();
  }
}
manifest.completedAt = new Date().toISOString();
write('manifest.json', manifest);

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
