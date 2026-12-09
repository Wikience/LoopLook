// Independent centre-triangle scalar queries on an unwrapped index grid.
// readSample is consulted afresh; unavailable samples must return NaN/null,
// never a fabricated zero. Coordinates are column/row indices, not degrees.
module.exports = function scalarGrid(rows, columns, readSample) {
  if (!Number.isSafeInteger(rows) || rows < 2 || !Number.isSafeInteger(columns) || columns < 2
    || typeof readSample !== 'function') throw new Error('scalarGrid requires dimensions >= 2 and readSample(row, column)');
  const sample = ({ lon: x, lat: y }) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > columns - 1 || y > rows - 1) {
      return { value: null, support: { complete: false, cells: [], reason: 'outside-grid', samples: [] } };
    }
    const r = Math.min(Math.floor(y), rows - 2), c = Math.min(Math.floor(x), columns - 2);
    const coordinates = [[r, c], [r, c + 1], [r + 1, c + 1], [r + 1, c]];
    const samples = coordinates.map(([row, column]) => {
      const value = readSample(row, column);
      return { row, column, value: Number.isFinite(value) ? value : null };
    });
    const support = { complete: samples.every(s => s.value !== null), cells: [`${r},${c}`], samples };
    if (!support.complete) return { value: null, support: { ...support, reason: 'missing-grid-samples' } };
    const z = samples.map(s => s.value), mean = z.reduce((sum, v) => sum + v, 0) / 4;
    const dx = x - c, dy = y - r;
    let value, triangle;
    if (dy <= dx && dy <= 1 - dx) {
      triangle = 0; value = (1 - dx - dy) * z[0] + (dx - dy) * z[1] + 2 * dy * mean;
    } else if (1 - dx <= dy && 1 - dx <= 1 - dy) {
      triangle = 1; value = (dx - dy) * z[1] + (dx + dy - 1) * z[2] + 2 * (1 - dx) * mean;
    } else if (1 - dy <= dx && 1 - dy <= 1 - dx) {
      triangle = 2; value = (dx + dy - 1) * z[2] + (dy - dx) * z[3] + 2 * (1 - dy) * mean;
    } else {
      triangle = 3; value = (dy - dx) * z[3] + (1 - dx - dy) * z[0] + 2 * dx * mean;
    }
    return { value, support: { ...support, triangle } };
  };
  // Conservative area support, not just support at the selected probes.
  // Touching an open domain boundary is deliberately not a closed-region certificate.
  sample.certifyRegion = (bounds, maxCells = 4096) => {
    const { minX, maxX, minY, maxY } = bounds;
    if (![minX, maxX, minY, maxY].every(Number.isFinite) || minX > maxX || minY > maxY
      || !Number.isSafeInteger(maxCells) || maxCells < 1) throw new Error('Invalid region bounds or cell budget');
    if (minX <= 0 || minY <= 0 || maxX >= columns - 1 || maxY >= rows - 1)
      return { complete: false, cells: [], reason: 'open-domain-boundary' };
    const cells = [];
    for (let r = Math.ceil(minY) - 1; r <= Math.floor(maxY); r++) {
      for (let c = Math.ceil(minX) - 1; c <= Math.floor(maxX); c++) {
        if (cells.length === maxCells) return { complete: false, cells, reason: 'context-cell-budget' };
        cells.push(`${r},${c}`);
        if ([[r, c], [r, c + 1], [r + 1, c], [r + 1, c + 1]]
          .some(([row, column]) => !Number.isFinite(readSample(row, column))))
          return { complete: false, cells, reason: 'missing-region-samples' };
      }
    }
    return { complete: true, cells, reason: 'finite-bounded-grid-area' };
  };
  return sample;
};

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
