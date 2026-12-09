// Shared demo state, executed in a browser worker or directly in tests.
const Builder = require("../../algorithms/tiled/topology-aware-strip");
const Conrec = require("../../core/conrec");
const fields = {
  msl: require("./era5-sample.json"),
  sp: require("./era5-sp-sample.json"),
};

function createSession({ example = "msl", order = "row" } = {}) {
  if (
    !["msl", "sp"].includes(example) ||
    !["row", "reverse", "shuffle"].includes(order)
  )
    throw new Error("Unknown example or arrival order");
  const field = fields[example],
    grid = field.grid;
  const rows = grid.length,
    cols = grid[0].length;
  const size = 18;
  const level = example === "msl" ? 101194.7475 : 95000;
  const tiles = Array.from(
    { length: Math.ceil(rows / size) * Math.ceil(cols / size) },
    (_, index) => {
      const i = Math.floor(index / Math.ceil(cols / size)),
        j = index % Math.ceil(cols / size);
      return {
        key: `${i},${j}`,
        i,
        j,
        x: j * size,
        y: i * size,
        width: Math.min(size, cols - j * size),
        height: Math.min(size, rows - i * size),
      };
    },
  );
  const arrivals = tiles.slice();
  if (order === "reverse") arrivals.reverse();
  if (order === "shuffle") {
    let seed = 20261103;
    for (let i = arrivals.length - 1; i > 0; i--) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const j = seed % (i + 1);
      [arrivals[i], arrivals[j]] = [arrivals[j], arrivals[i]];
    }
  }
  const builder = new Builder([level], size, {
    assemblyMode: "looplook",
    scalarSelection: "bounded-side",
    expectedTileCoverage: {
      minTileI: 0,
      maxTileI: Math.ceil(rows / size) - 1,
      minTileJ: 0,
      maxTileJ: Math.ceil(cols / size) - 1,
    },
  });
  const loaded = new Set(),
    changed = new Set();
  let cursor = 0,
    revision = 0,
    lastTile = null,
    message = "Ready. Step through arrivals or click Play.";
  const values = grid.flat();
  const min = Math.min(...values),
    max = Math.max(...values);
  function put(tile, replace = false) {
    builder.addTile(
      tile.i,
      tile.j,
      grid
        .slice(tile.y, tile.y + tile.height)
        .map((row) =>
          row
            .slice(tile.x, tile.x + tile.width)
            .map((v) => (replace ? v + 1500 : v)),
        ),
    );
    loaded.add(tile.key);
    if (replace) changed.add(tile.key);
    else changed.delete(tile.key);
  }
  function snapshot() {
    const result = builder.getLoopLookSnapshot();
    const segments = [...builder.loopLook.segments.values()];
    return {
      example,
      order,
      rows,
      cols,
      level,
      revision,
      cursor,
      total: tiles.length,
      message,
      lastTile,
      tiles: tiles.map((t) => ({
        ...t,
        loaded: loaded.has(t.key),
        changed: changed.has(t.key),
      })),
      // Only reveal samples whose tiles have actually arrived.
      grid: grid.map((row, r) =>
        row.map((v, c) => {
          const key = `${Math.floor(r / size)},${Math.floor(c / size)}`;
          return loaded.has(key) ? v + (changed.has(key) ? 1500 : 0) : null;
        }),
      ),
      min,
      max,
      segments,
      result,
      provenance: field.provenance,
      geojson: builder.getIsolinesAsGeoJSON(),
    };
  }
  return {
    snapshot,
    act(action, tileKey) {
      const tile = tiles.find((t) => t.key === tileKey);
      if (action === "next") {
        if (cursor < arrivals.length) {
          const next = arrivals[cursor++];
          put(next);
          lastTile = next.key;
          message = `Tile ${next.key} arrived. Neighbour-dependent geometry refreshed.`;
        }
      } else if (["replace", "evict", "restore"].includes(action)) {
        if (!tile || (!loaded.has(tile.key) && action !== "restore"))
          throw new Error("Select an available tile");
        if (action === "evict") {
          builder.removeTile(tile.i, tile.j);
          loaded.delete(tile.key);
          changed.delete(tile.key);
        } else put(tile, action === "replace");
        lastTile = tile.key;
        message =
          action === "replace"
            ? "Tile values raised by 1500 Pa. Dependent source edges and histories revised."
            : action === "evict"
              ? "Source evicted. Unsupported closures withdrawn; remaining edges retained."
              : "Original source restored. The engine recomputes affected dependencies.";
      } else throw new Error("Unknown action");
      revision++;
      return snapshot();
    },
  };
}

function computeCell({ level, corner }) {
  if (![level, corner].every((v) => Number.isFinite(v) && Math.abs(v) <= 1))
    throw new Error("Cell values must be between -1 and 1");
  const grid = [
    [corner, -1],
    [-1, 1],
  ];
  const conrec = new Conrec({
    normalizePoles: false,
    normalizeAntimeridian: false,
  });
  return {
    grid,
    centre: (corner - 1) / 4,
    segments: conrec.computeSegments(grid, [level]),
  };
}
module.exports = { createSession, computeCell };

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
