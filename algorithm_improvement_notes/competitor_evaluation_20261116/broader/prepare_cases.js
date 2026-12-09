// Freeze a broader CORRECTNESS-only matrix before inspecting competitor outputs.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { loadGrid, chooseLevels } = require('../../ambiguity_resolution/scripts/full_grid_evaluation');
const HERE = __dirname, old = JSON.parse(fs.readFileSync(path.join(HERE, '../cases.json')));
const hash = x => crypto.createHash('sha256').update(x).digest('hex');
const cases = [];
for (const c of old.cases.filter(c => c.kind === 'analytic-control')) cases.push({ ...c, family: 'original-control', oracle: { base: c.id, scale: 1, offset: 0, transpose: false } });
const bases = old.cases.filter(c => ['touching-positive', 'touching-negative', 'shifted-positive', 'nested-annulus', 'inverted-annulus'].includes(c.id));
for (const c of bases) {
 for (const [label, scale, offset] of [['tiny-binary', 2 ** -24, 0], ['large-offset-binary', 2 ** 20, 2 ** 28], ['sign-offset', -4, 32]]) {
  cases.push({ ...c, id: `${c.id}-${label}`, family: 'affine-scalar-metamorphism', grid: c.grid.map(r => r.map(v => scale * v + offset)),
   level: scale * c.level + offset, oracle: { base: c.id, scale, offset, transpose: false } });
 }
 for (const tileSize of [3, 5]) cases.push({ ...c, id: `${c.id}-tile${tileSize}`, tileSize, family: 'tile-boundary-placement',
  oracle: { base: c.id, scale: 1, offset: 0, transpose: false } });
}
for (const c of bases.filter(c => ['touching-positive', 'touching-negative', 'nested-annulus'].includes(c.id))) {
 cases.push({ ...c, id: `${c.id}-transpose`, family: 'axis-metamorphism', grid: c.grid[0].map((_, x) => c.grid.map(r => r[x])),
  oracle: { base: c.id, scale: 1, offset: 0, transpose: true } });
}
for (const c of bases.filter(c => ['touching-positive', 'nested-annulus'].includes(c.id))) {
 for (const delta of [-(2 ** -26), 2 ** -26, -(2 ** -20), 2 ** -20, -.125, .125]) {
  cases.push({ ...c, id: `${c.id}-level${delta > 0 ? '+' : ''}${delta}`, family: 'critical-level-neighborhood',
   level: c.level + delta, expected: { rings: c.id === 'touching-positive' ? delta > 0 ? 2 : 1 : 2,
    reason: 'On opposite sides of the two-lobe touching transition, separate regions versus joined region; annulus remains two bounded boundaries. Boundary coordinates are independently evaluated in the declared centre-triangle field, not assumed identical to critical-level diamonds.' },
   oracle: { base: c.id, scale: 1, offset: 0, transpose: false, delta } });
 }
}
for (let mask = 0; mask < 16; mask++) {
 const z = [0, 1, 2, 3].map(i => mask & (1 << i) ? 1 : -1);
 cases.push({ id: `single-cell-class-${mask.toString(2).padStart(4, '0')}`, family: 'all-cell-sign-classes', kind: 'analytic-control',
  grid: [[z[0], z[1]], [z[3], z[2]]], level: 0, tileSize: 1,
  expected: { rings: 0, reason: 'One cell: any nondegenerate level branches end on the domain, not a bounded interior loop.' } });
}
for (const [label, value, level] of [['on', 0, 0], ['above', 1, 0], ['below', -1, 0]]) {
 cases.push({ id: `constant-${label}`, family: 'constant-and-plateau', kind: 'analytic-control',
  grid: Array.from({ length: 7 }, () => Array(9).fill(value)), level, tileSize: 3,
  expected: { rings: 0, reason: label === 'on' ? 'Declared CONREC convention omits all-on triangles; the physical level set is 2D, so empty line output is not a unique-topology certificate.' : 'No level intersection inside the scalar domain.' } });
}
// Deterministically placed original-resolution crops, selected without looking
// at competitor outputs. Additional pressure regions.
for (const [name, file] of [['msl', 'src/tools/visualize/msl.csv'], ['sp', 'dataset/two/sp.csv']]) {
 const data = loadGrid(file), rows = 49, cols = 65;
 const origins = [[96, 128], [400, 960]];
 for (const [rowOffset, colOffset] of origins) {
  const grid = data.grid.slice(rowOffset, rowOffset + rows).map(r => r.slice(colOffset, colOffset + cols));
  if (grid.length !== rows || grid.some(r => r.length !== cols || !r.every(Number.isFinite))) throw new Error('Invalid fixed crop');
  const values = grid.flat().sort((a, b) => a - b), roi = { grid, rows, cols, values, min: values[0], max: values.at(-1) };
  for (const q of [.25, .5]) {
   const level = chooseLevels(roi).find(l => l.sources.includes(`valid-cell-centre-quantile-${q}`)).value;
   cases.push({ id: `${name}-r${rowOffset}c${colOffset}-q${q}`, family: 'additional-original-resolution-real-data',
    kind: 'ERA5-original-resolution-ROI', grid, level, tileSize: 24,
    input: { file, sha256: data.inputHash, originalRows: data.rows, originalCols: data.cols, rowOffset, colOffset, rows, cols,
     units: 'Pa', selection: 'Fixed offsets declared before outcomes.',
     levelRule: `valid-cell-centre-quantile-${q}`, provenance: 'Repository original-resolution CSV; archive/export chain not independently established.' } });
  }
 }
}
const manifest = { createdAt: new Date().toISOString(), cases, seed: 20261117, orders: ['row-major', 'reverse', 'shuffle'], repetitions: 1, warmups: 0,
 purpose: 'Broader correctness and contract comparison only; no performance ranking. Native extractor semantics remain separate from fixed-CONREC assembly.',
 controls: 'Binary-exact affine transforms, tile boundary relocation, transpose, both sides of critical thresholds, every binary cell sign class, constant/plateau controls, additional original-resolution MSL/SP crops.',
 scope: 'All supplied tiles contain finite scalars; unavailable/withdrawn support is not permanent NoData. Native replay adapters explicitly classify unavailable samples as their own mask/domain convention. Permanent within-tile NoData is not silently coerced through the finite-input worker.' };
const bytes = JSON.stringify(manifest) + '\n';
fs.writeFileSync(path.join(HERE, 'cases.json'), bytes, { flag: 'wx' });
fs.writeFileSync(path.join(HERE, 'cases.sha256'), hash(bytes) + '  cases.json\n', { flag: 'wx' });
console.log(JSON.stringify({ cases: cases.length, families: Object.fromEntries([...new Set(cases.map(c => c.family))].map(f => [f, cases.filter(c => c.family === f).length])), sha256: hash(bytes) }, null, 2));

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
