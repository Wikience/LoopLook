class Conrec {
  constructor(options = {}) {
    this.normalizePoles = options.normalizePoles !== false;
    this.normalizeAntimeridian = options.normalizeAntimeridian !== false;
    this.stats = this.createStats();
  }

  createStats() {
    return {
      processedCells: 0,
      skippedMissingCells: 0,
    };
  }

  resetStats() {
    this.stats = this.createStats();
  }

  getStats() {
    return { ...this.stats };
  }

  createFlatGrid(grid) {
    if (grid && Number.isInteger(grid.rows) && Number.isInteger(grid.cols) && grid.values instanceof Float64Array) {
      return {
        rows: grid.rows,
        cols: grid.cols,
        values: new Float64Array(grid.values),
      };
    }

    if (!Array.isArray(grid) || grid.length === 0 || !Array.isArray(grid[0]) || grid[0].length === 0) {
      return null;
    }

    const rows = grid.length;
    const cols = grid[0].length;
    const values = new Float64Array(rows * cols);

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        values[row * cols + col] = grid[row][col];
      }
    }

    return { rows, cols, values };
  }

  preprocessGrid(grid) {
    const flatGrid = this.createFlatGrid(grid);
    if (!flatGrid) {
      return null;
    }

    const { rows, cols } = flatGrid;
    const processedGrid = {
      rows,
      cols,
      values: new Float64Array(flatGrid.values),
    };

    const getValue = (row, col) => processedGrid.values[row * cols + col];
    const setValue = (row, col, value) => {
      processedGrid.values[row * cols + col] = value;
    };

    // Normalize poles
    if (this.normalizePoles && rows > 0) {
      const validTop = [];
      for (let col = 0; col < cols; col++) {
        const value = getValue(0, col);
        if (typeof value === 'number' && !isNaN(value)) {
          validTop.push(value);
        }
      }

      if (validTop.length > 0) {
        const northPoleValue = validTop.reduce((sum, val) => sum + val, 0) / validTop.length;
        for (let col = 0; col < cols; col++) {
          setValue(0, col, northPoleValue);
        }
      }
    }

    if (this.normalizePoles && rows > 1) {
      const validBottom = [];
      for (let col = 0; col < cols; col++) {
        const value = getValue(rows - 1, col);
        if (typeof value === 'number' && !isNaN(value)) {
          validBottom.push(value);
        }
      }

      if (validBottom.length > 0) {
        const southPoleValue = validBottom.reduce((sum, val) => sum + val, 0) / validBottom.length;
        for (let col = 0; col < cols; col++) {
          setValue(rows - 1, col, southPoleValue);
        }
      }
    }

    // Normalize antimeridian wrap
    if (this.normalizeAntimeridian && cols > 1) {
      for (let row = 0; row < rows; row++) {
        const left = getValue(row, 0);
        const right = getValue(row, cols - 1);
        const leftOk = typeof left === 'number' && !isNaN(left);
        const rightOk = typeof right === 'number' && !isNaN(right);

        if (leftOk && rightOk) {
          const avg = (left + right) / 2;
          setValue(row, 0, avg);
          setValue(row, cols - 1, avg);
        } else if (leftOk && !rightOk) {
          setValue(row, cols - 1, left);
        } else if (!leftOk && rightOk) {
          setValue(row, 0, right);
        }
      }
    }

    return processedGrid;
  }

  computeSegments(grid, levels, { rowOffset = 0, colOffset = 0 } = {}) {
    this.resetStats();
    const processedGrid = this.preprocessGrid(grid);

    if (
      !processedGrid ||
      processedGrid.rows < 2 ||
      processedGrid.cols < 2 ||
      !Array.isArray(levels) ||
      levels.length === 0
    ) {
      return [];
    }

    const segments = [];
    const { rows, cols } = processedGrid;

    // Process each cell for each level
    for (const level of levels) {
      for (let lat = 0; lat < rows - 1; lat++) {
        for (let lon = 0; lon < cols - 1; lon++) {
          const cellSegments = this.processCell(
            processedGrid,
            level,
            lat,
            lon,
            rowOffset,
            colOffset
          );
          
          for (const seg of cellSegments) {
            segments.push({
              p1: seg.p1,
              p2: seg.p2,
              level: level,
              caseIndex: seg.caseIndex,
              z: seg.z,
              cellLat: lat + rowOffset,
              cellLon: lon + colOffset,
              triangleIndex: seg.triangleIndex,
              aboveLeft: seg.aboveLeft,
            });
          }
        }
      }
    }

    return segments;
  }

  /**
   * Process a single cell using proper Conrec algorithm
   * Divides cell into 4 triangles using diagonals and center point
   */
  processCell(grid, level, lat, lon, rowOffset = 0, colOffset = 0) {
    const segments = [];
    const { cols, values } = grid;
    const index = lat * cols + lon;
    this.stats.processedCells++;
    
    // Get 4 corner values
    const z0 = values[index];                // top-left
    const z1 = values[index + 1];            // top-right
    const z2 = values[index + cols + 1];     // bottom-right
    const z3 = values[index + cols];         // bottom-left

    if (![z0, z1, z2, z3].every(Number.isFinite)) {
      this.stats.skippedMissingCells++;
      return segments;
    }

    // Calculate center point value (average of 4 corners)
    const zc = (z0 + z1 + z2 + z3) / 4;

    // Interpolate in global coordinates for tile extraction. Translating local
    // interpolated points afterwards can round differently at tile boundaries.
    lat += rowOffset;
    lon += colOffset;

    // Corner coordinates
    const c0 = { lat, lon };
    const c1 = { lat, lon: lon + 1 };
    const c2 = { lat: lat + 1, lon: lon + 1 };
    const c3 = { lat: lat + 1, lon };
    const cc = { lat: lat + 0.5, lon: lon + 0.5 };

    const z = [z0, z1, z2, z3];
    const caseIndex = this.getCaseIndex(z, level);

    // Retain scalar-side evidence from each source triangle. Coordinates use
    // x=longitude index, y=latitude index; this is not a geographic bearing.
    const triangles = [
      [z0, z1, zc, c0, c1, cc], [z1, z2, zc, c1, c2, cc],
      [z2, z3, zc, c2, c3, cc], [z3, z0, zc, c3, c0, cc],
    ];
    triangles.forEach((triangle, triangleIndex) => {
      for (const segment of this.processTriangle(...triangle, level)) {
        let strongestCross = 0;
        let aboveLeft = null;
        for (let i = 0; i < 3; i++) {
          if (triangle[i] === level) continue;
          const point = triangle[i + 3];
          const cross = (segment.p2.lon - segment.p1.lon) * (point.lat - segment.p1.lat)
            - (segment.p2.lat - segment.p1.lat) * (point.lon - segment.p1.lon);
          if (Math.abs(cross) > Math.abs(strongestCross)) {
            strongestCross = cross;
            aboveLeft = (cross > 0) === (triangle[i] > level);
          }
        }
        segments.push({ ...segment, triangleIndex, aboveLeft });
      }
    });

    // Attach metadata to all segments
    segments.forEach(seg => {
      seg.z = z;
      seg.caseIndex = caseIndex;
    });

    return segments;
  }

  /**
   * Process a single triangle (3 vertices)
   * 10 cases: a, b, c, d, e, f, g, h, i, j
   */
  processTriangle(z0, z1, z2, c0, c1, c2, level) {
    const segments = [];

    // Determine case: count how many vertices are below level
    const below = [
      z0 < level,
      z1 < level,
      z2 < level
    ];

    const countBelow = below.filter(b => b).length;
    
    // Classify the sampled field exactly. A scalar tolerance would change
    // its topology depending on units and could overlap the below predicate.
    const onLevel = [
      z0 === level,
      z1 === level,
      z2 === level
    ];

    const countOn = onLevel.filter(b => b).length;

    // All 3 vertices are on the contour level; ignore this degenerate local case.
    if (countOn === 3) {
      return segments;
    }

    // An on-level edge exists regardless of which side contains vertex three.
    if (countOn === 2) {
      const pts = [c0, c1, c2].filter((point, i) => onLevel[i]);
      return [{ p1: pts[0], p2: pts[1] }];
    }

    // Determine topological case
    // Cases a, j: all below or all above (no intersection) - skip
    if (countBelow === 0 || countBelow === 3) {
      return segments;
    }

    // A single on-level vertex with the other two below is point-only.
    // The corresponding all-above case was handled by countBelow === 0.
    if (countBelow === 2 && countOn === 1) {
      return segments;
    }

    // Case e: 1 below, 1 on, 1 above
    if (countBelow === 1 && countOn === 1) {
      const belowIdx = below.findIndex(b => b);
      const onIdx = onLevel.findIndex(b => b);
      const aboveIdx = [0, 1, 2].find(i => !below[i] && !onLevel[i]);

      const belowPt = [c0, c1, c2][belowIdx];
      const onPt = [c0, c1, c2][onIdx];
      const abovePt = [c0, c1, c2][aboveIdx];
      const zBelow = [z0, z1, z2][belowIdx];
      const zAbove = [z0, z1, z2][aboveIdx];

      // Interpolate on edge between below and above vertices
      const interpPt = this.interpolate(zBelow, zAbove, level, belowPt, abovePt);
      segments.push({
        p1: onPt,
        p2: interpPt
      });
      return segments;
    }

    // Cases c, f: 2 below + 1 above, or 1 below + 2 above (most common)
    if (countBelow === 2) {
      // 2 below, 1 above
      const aboveIdx = below.findIndex(b => !b);
      const belowIdx = [0, 1, 2].filter(i => below[i]);

      const abovePt = [c0, c1, c2][aboveIdx];
      const zAbove = [z0, z1, z2][aboveIdx];

      // Interpolate on edges from below vertices to above vertex
      const z1Below = [z0, z1, z2][belowIdx[0]];
      const z2Below = [z0, z1, z2][belowIdx[1]];
      const c1Below = [c0, c1, c2][belowIdx[0]];
      const c2Below = [c0, c1, c2][belowIdx[1]];

      const p1 = this.interpolate(z1Below, zAbove, level, c1Below, abovePt);
      const p2 = this.interpolate(z2Below, zAbove, level, c2Below, abovePt);

      segments.push({ p1, p2 });
    } else if (countBelow === 1) {
      // 1 below, 2 above
      const belowIdx = below.findIndex(b => b);
      const aboveIdx = [0, 1, 2].filter(i => !below[i]);

      const belowPt = [c0, c1, c2][belowIdx];
      const zBelow = [z0, z1, z2][belowIdx];

      // Interpolate on edges from below vertex to above vertices
      const z1Above = [z0, z1, z2][aboveIdx[0]];
      const z2Above = [z0, z1, z2][aboveIdx[1]];
      const c1Above = [c0, c1, c2][aboveIdx[0]];
      const c2Above = [c0, c1, c2][aboveIdx[1]];

      const p1 = this.interpolate(zBelow, z1Above, level, belowPt, c1Above);
      const p2 = this.interpolate(zBelow, z2Above, level, belowPt, c2Above);

      segments.push({ p1, p2 });
    }

    return segments;
  }

  /**
   * Linear interpolation on an edge
   */
  interpolate(z1, z2, level, c1, c2) {
    if (z1 === z2) {
      return c1;
    }

    const t = (level - z1) / (z2 - z1);
    return {
      lat: c1.lat + t * (c2.lat - c1.lat),
      lon: c1.lon + t * (c2.lon - c1.lon)
    };
  }

  /**
   * Get case index for the cell (for metadata)
   */
  getCaseIndex(z, level) {
    let caseIndex = 0;
    for (let i = 0; i < 4; i++) {
      if (z[i] < level) {
        caseIndex |= (1 << i);
      }
    }
    return caseIndex;
  }

  normalizeAntimeridian(lon) {
    while (lon > 180) lon -= 360;
    while (lon < -180) lon += 360;
    return lon;
  }
}

module.exports = Conrec;

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
