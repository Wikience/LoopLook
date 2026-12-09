#!/usr/bin/env node
/**
 * Quantisation / degeneracy statistics for the gridded fields in the repository.
 *
 * For each CSV grid it reports: grid size, number of finite samples, number of
 * distinct values, the smallest positive gap between consecutive distinct values
 * (the quantisation step), the fraction of CONREC cells (2x2 windows) in which
 * at least two corners are exactly equal, the fraction of cells in which all four
 * corners are equal, and how many of the repository's default contour levels
 * (min + (i+0.5)*step, 5 levels) coincide exactly with a sample value.
 *
 * Usage (from repository root):
 *   node algorithm_improvement_notes/ambiguity_resolution/scripts/quantisation_stats.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');
const FILES = [
  { name: 'ERA5 MSL (repo msl.csv, 4x downsampled, kPa)', file: 'msl.csv' },
  { name: 'ERA5 SP (dataset/two/sp.csv, full res, Pa)', file: 'dataset/two/sp.csv' },
];

function readGrid(file) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  return text.split(/\r?\n/).filter(l => l.trim().length)
    .map(l => l.split(',').map(v => (v.trim() === '' ? NaN : Number(v))));
}

function stats(grid) {
  const rows = grid.length, cols = Math.max(...grid.map(r => r.length));
  const finite = [];
  for (const r of grid) for (const v of r) if (Number.isFinite(v)) finite.push(v);
  const distinct = Array.from(new Set(finite)).sort((a, b) => a - b);
  let minGap = Infinity;
  const gapHist = new Map();
  for (let i = 1; i < distinct.length; i++) {
    const g = +(distinct[i] - distinct[i - 1]).toPrecision(6);
    if (g > 0 && g < minGap) minGap = g;
    gapHist.set(g, (gapHist.get(g) || 0) + 1);
  }
  const topGaps = [...gapHist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  let cells = 0, tie = 0, flat = 0, nanCells = 0;
  for (let i = 0; i + 1 < rows; i++) {
    for (let j = 0; j + 1 < cols; j++) {
      const c = [grid[i][j], grid[i][j + 1], grid[i + 1][j], grid[i + 1][j + 1]];
      if (c.some(v => !Number.isFinite(v))) { nanCells++; continue; }
      cells++;
      const s = new Set(c).size;
      if (s < 4) tie++;
      if (s === 1) flat++;
    }
  }
  const min = distinct[0], max = distinct[distinct.length - 1];
  const step = (max - min) / 5;
  const levels = Array.from({ length: 5 }, (_, i) => min + (i + 0.5) * step);
  const set = new Set(finite);
  const onLattice = levels.filter(l => set.has(l));
  // Also test the levels used by the DCHPC paper (kPa) if the field is MSL in kPa.
  return { rows, cols, finite: finite.length, distinct: distinct.length, minGap, topGaps, cells, tie, flat, nanCells, levels, onLattice, min, max };
}

for (const f of FILES) {
  const g = readGrid(f.file);
  const s = stats(g);
  console.log(`\n${f.name}`);
  console.log(`  grid ${s.rows} x ${s.cols}; finite samples ${s.finite}; distinct ${s.distinct}`);
  console.log(`  range [${s.min}, ${s.max}]; smallest gap ${s.minGap}; commonest gaps ${JSON.stringify(s.topGaps)}`);
  console.log(`  cells ${s.cells} (+${s.nanCells} with NaN); >=2 equal corners ${s.tie} (${(100 * s.tie / s.cells).toFixed(1)}%); all 4 equal ${s.flat} (${(100 * s.flat / s.cells).toFixed(1)}%)`);
  console.log(`  default levels ${s.levels.map(v => +v.toFixed(4)).join(', ')}; exactly equal to a sample: ${s.onLattice.length ? s.onLattice.map(v => +v.toFixed(4)).join(', ') : 'none'}`);
}

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
