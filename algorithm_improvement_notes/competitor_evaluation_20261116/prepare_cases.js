'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '../..');
const { controls } = require('../ambiguity_resolution/scripts/evaluate_polygonization');
const { loadGrid, chooseLevels } = require('../ambiguity_resolution/scripts/full_grid_evaluation');
const hash = x => crypto.createHash('sha256').update(x).digest('hex');
const cases = controls().filter(c => c.grid.every(row => row.every(Number.isFinite)))
  .map(c => ({ id: c.name, kind: 'analytic-control', grid: c.grid, level: c.level,
    tileSize: 4, expected: c.expected }));
const radial = (rows, cols, sign) => Array.from({length: rows}, (_, y) =>
  Array.from({length: cols}, (_, x) => sign * (20 - ((x - 8.3) ** 2 + 1.7 * (y - 7.2) ** 2))));
for (const sign of [1, -1]) cases.push({id: sign === 1 ? 'smooth-hill' : 'smooth-depression',
  kind: 'analytic-control', grid: radial(17, 19, sign), level: 0, tileSize: 6,
  expected: { rings: 1, reason: 'An interior ellipse; same zero set after scalar sign reversal.' }});
cases.push({id: 'exact-saddle', kind: 'analytic-control', grid: [[1,-1],[-1,1]], level: 0,
  tileSize: 1, expected: { rings: 0, reason: 'No bounded interior contour; connectivity depends on interpolation convention.' }});
cases.push({id: 'flat-on-level', kind: 'analytic-control', grid: Array.from({length: 5}, () => Array(7).fill(0)),
  level: 0, tileSize: 2, expected: { reason: 'Whole scalar domain at level; no unique one-dimensional isoline boundary.' }});
for (const [dataset, file] of [['msl','src/tools/visualize/msl.csv'],['sp','dataset/two/sp.csv']]) {
  const data = loadGrid(file);
  // Fixed original-resolution ROI, chosen before inspecting competitor output; no resampling.
  const rowOffset = 256, colOffset = 512, rows = 129, cols = 193;
  const grid = data.grid.slice(rowOffset,rowOffset+rows).map(row => row.slice(colOffset,colOffset+cols));
  const roi = {grid,rows,cols,values:grid.flat().sort((a,b)=>a-b)};
  roi.min=roi.values[0]; roi.max=roi.values.at(-1);
  for (const q of [0.25,0.5,0.75]) {
    const l = chooseLevels(roi).find(l => l.sources.includes(`valid-cell-centre-quantile-${q}`));
    cases.push({id:`${dataset}-roi-q${q}`, kind:'ERA5-original-resolution-ROI',grid,level:l.value,tileSize:64,
      input:{file,sha256:data.inputHash,originalRows:data.rows,originalCols:data.cols,
        rowOffset,colOffset,rows,cols,units:'Pa',levelRule:l.sources,
        provenance:'Repository input; archive/export chain not independently verified. No local resampling.'}});
  }
}
const manifest = {createdAt:new Date().toISOString(), cases,
  purpose:'Initial same-data native extraction and same-CONREC assembly comparison, not a full-resolution global benchmark.',
  conventions:'Grid indices are sample centres (x=column,y=row). No pole averaging or antimeridian normalization. Native d3/GDAL region polygons may include domain boundaries; CONREC rings do not. Contrek uses thresholded pixel regions.',
  orders:['row-major','reverse','shuffle'],seed:20261116,repetitions:5,warmups:1};
const bytes=JSON.stringify(manifest);
fs.writeFileSync(path.join(__dirname,'cases.json'),bytes+'\n',{flag:'wx'});
fs.writeFileSync(path.join(__dirname,'cases.sha256'),hash(bytes+'\n')+'  cases.json\n',{flag:'wx'});
console.log(JSON.stringify({cases:cases.length, ids:cases.map(c=>c.id), sha256:hash(bytes+'\n')}));

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
