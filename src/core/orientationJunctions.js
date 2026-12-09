// Pair boundaries of above-level sectors at isolated, alternating degree-four
// nodes. Pairings are assigned before traversal and are symmetric, so starting
// edge and traversal direction do not select a different local pairing.
class OrientationJunctions {
  constructor(segments) {
    this.nodes = new Map();
    for (const segment of segments) {
      for (const [point, other, atStart] of [[segment.p1, segment.p2, true], [segment.p2, segment.p1, false]]) {
        const key = JSON.stringify([point.lat, point.lon]);
        if (!this.nodes.has(key)) this.nodes.set(key, { arms: [], pairs: null });
        this.nodes.get(key).arms.push({ id: segment.id,
          dx: other.lon - point.lon, dy: other.lat - point.lat,
          oriented: typeof segment.aboveLeft === 'boolean',
          outgoing: atStart === segment.aboveLeft });
      }
    }
    this.pairedNodes = 0;
    this.unsupportedNodes = 0;
    for (const node of this.nodes.values()) {
      if (node.arms.length <= 2) continue;
      const arms = node.arms;
      if (arms.length !== 4 || arms.some(a => !a.oriented || (a.dx === 0 && a.dy === 0))) {
        node.reason = 'unsupported_degree_or_scalar_side';
      } else {
        arms.sort((a, b) => Math.atan2(a.dy, a.dx) - Math.atan2(b.dy, b.dx));
        const distinct = arms.every((a, i) => arms.every((b, j) => i === j
          || a.dx * b.dy !== a.dy * b.dx || a.dx * b.dx + a.dy * b.dy <= 0));
        if (!distinct || arms.some((a, i) => a.outgoing === arms[(i + 1) % 4].outgoing)) {
          node.reason = 'nonalternating_or_coincident_arms';
        } else {
          node.pairs = new Map();
          node.belowPairs = new Map();
          arms.forEach((arm, i) => {
            if (arm.outgoing) return;
            // From the reversed incoming ray, turn clockwise along the
            // above-level sector to its outgoing boundary.
            const outgoing = arms[(i + 3) % 4];
            node.pairs.set(arm.id, outgoing.id);
            node.pairs.set(outgoing.id, arm.id);
            const below = arms[(i + 1) % 4];
            node.belowPairs.set(arm.id, below.id);
            node.belowPairs.set(below.id, arm.id);
          });
        }
      }
      if (node.pairs) this.pairedNodes++;
      else this.unsupportedNodes++;
    }
  }

  get(point) {
    return this.nodes.get(JSON.stringify([point.lat, point.lon]));
  }
}

module.exports = OrientationJunctions;

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
