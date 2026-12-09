const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createSession, computeCell } = require("./session");
function accounted(s) {
  assert.equal(s.result.accounting.missingEdges, 0);
  assert.equal(
    s.result.accounting.sourceEdges,
    s.result.accounting.representedEdges,
  );
}
function complete(session) {
  let s = session.snapshot();
  while (s.cursor < s.total) {
    s = session.act("next");
    accounted(s);
  }
  return s;
}
const rings = (s) => s.result.rings.map((r) => r.id).sort();

test("primer cell returns interpolated CONREC segments, not midpoint approximations", () => {
  const data = computeCell({ corner: 1, level: 0.5 });
  assert.equal(data.centre, 0);
  const endpoints = data.segments.flatMap((s) => [s.p1, s.p2]);
  assert.ok(endpoints.some((p) => p.lat === 0 && p.lon === 0.25));
  assert.ok(endpoints.some((p) => p.lat === 0.25 && p.lon === 0.25));
  assert.equal(data.segments.length, 4);
});

test("only ERA5 MSL and SP are offered, with order-independent boundaries and reversible edits", () => {
  const fieldValues = [];
  for (const example of ["msl", "sp"]) {
    let reference;
    for (const order of ["row", "reverse", "shuffle"]) {
      const session = createSession({ example, order });
      let s = session.snapshot();
      assert.equal(s.rows, 46);
      assert.equal(s.cols, 90);
      assert.ok(s.grid.flat().every((v) => v === null));
      s = complete(session);
      assert.ok(s.result.rings.length > 0);
      assert.equal(s.result.contextComplete, true);
      reference ||= rings(s);
      assert.deepEqual(rings(s), reference);
      if (order === "row") fieldValues.push(s.grid);
      const expected = rings(s);
      const originalGrid = s.grid;
      const originalEdges = s.segments.map((edge) => edge.id).sort();
      s = session.act("evict", "1,2");
      accounted(s);
      assert.equal(s.result.contextComplete, false);
      assert.equal(s.grid[18][36], null);
      s = session.act("restore", "1,2");
      assert.deepEqual(rings(s), expected);
      assert.deepEqual(s.segments.map((edge) => edge.id).sort(), originalEdges);
      s = session.act("replace", "1,2");
      accounted(s);
      assert.equal(s.grid[18][36], originalGrid[18][36] + 1500);
      s = session.act("restore", "1,2");
      assert.deepEqual(rings(s), expected);
      assert.deepEqual(s.grid, originalGrid);
      assert.ok(
        s.geojson.features.every((f) =>
          ["Polygon", "LineString"].includes(f.geometry.type),
        ),
      );
    }
  }
  assert.notDeepEqual(fieldValues[0], fieldValues[1]);
  assert.throws(() => createSession({ example: "sketch" }), /Unknown example/);
});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
