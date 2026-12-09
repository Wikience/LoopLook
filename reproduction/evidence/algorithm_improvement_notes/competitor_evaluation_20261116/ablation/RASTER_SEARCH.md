# Bounded scalar-raster branch search

Frozen corpus SHA-256 (exact raster_cases.json bytes): `f470f5b148a44e9e48b2ac53ecf2c2c04899ac3fdd8748c0743ecb37035812bd`.

Run: `node algorithm_improvement_notes/competitor_evaluation_20261116/ablation/raster_search.js`; verify without writes with `--verify`. No assembly engine, competitor, timing, or production edits are involved.

## Exhaustive results

```json
{
  "search": "All 19683 row-major 3x3 ternary grids at level 0; first sample is least significant base-3 digit; digits 0,1,2 map to -1,0,1.",
  "selection": "Before any assembly outcomes: first six distinct structural signatures per exclusive category in order shared-edge alternatives, cycle-with-tail, other cyclic branch, acyclic branch. No backfilling. Up to 24 branches plus three controls.",
  "signature": "Exact IEEE undirected simple graph: summary, sorted elementary-cycle lengths and sorted edge cycle-membership counts. A coarse invariant, not complete graph isomorphism.",
  "normalization": {
    "normalizePoles": false,
    "normalizeAntimeridian": false
  },
  "noPerformanceAnalysis": true,
  "counts": {
    "searched": 19683,
    "branchCases": 8984,
    "degreeThree": 7516,
    "degreeFourOrHigher": 3036,
    "cycleWithTail": 3398,
    "sharedEdgeAlternatives": 0,
    "supportChecked": 19683,
    "ieeeFragmentationCases": 0
  },
  "distinctBranchSignatures": 81,
  "selectedByCategory": {
    "shared-edge-alternatives": 0,
    "cycle-with-tail": 6,
    "other-cyclic-branch": 0,
    "acyclic-branch": 6
  },
  "sourceHashes": {
    "src/core/conrec.js": "15eab1046abf49278b42988010b16fa7ba4d19ff76ea55df259fba5e70ac25e8",
    "algorithm_improvement_notes/competitor_evaluation_20261116/ablation/raster_search.js": "ffb27eaa2683160c9b6d27e0db7718dd2be003e5c1d277ffe4b1356dc7e528c1",
    "algorithm_improvement_notes/competitor_evaluation_20261116/broader/prepare_cases.js": "78e03ee8e28373924d4d7eec656c2d56ef0784682fea7ccaec85a1476d218a04",
    "algorithm_improvement_notes/competitor_evaluation_20261116/broader/graph_cases.js": "008a1287614a284fb5d231a3137c3c3c7ffb4a8d9d1f7682fde60484f9b032e7"
  }
}
```

## Selection and exact inputs

The manifest contains 15 cases. Its provenance specifies the fixed six-per-category quota; selection uses source graphs only. JSON records all exact grids, level 0 and tileSize 1 (cell stride). Structural signatures are coarse graph invariants: retained signatures are necessarily nonisomorphic, but some nonisomorphic graphs are intentionally collapsed. Counts of branch classes overlap; selection categories are exclusive. Cycle-with-tail means a bridge incident to a cycle vertex, including branches reaching the domain. Degree counts and cycles are computed after exact undirected IEEE segment deduplication, never from duplicate occurrences.

## Independent oracles

independent_oracles.json supplies every exact source edge, rational triangle-intersection support, all vertex-simple cycles and all bridges for each selected case. The separate extractor intersects triangle edges with the level plane using integer rational arithmetic, not CONREC's triangle classifier. It independently checks support for **every searched grid**, not merely selected examples. The rational comparison only tests extraction support; it does not snap vertices in source graph classification. IEEE fragmentation is explicitly counted and per-case recorded. Cycles are obtained by exhaustive simple-path enumeration, independent of LoopLook. Edges appearing in no cycle are bridges. If cycles share edges, the oracle lists competing alternatives and leaves expected partition null; there is no invented physical partition. For edge-disjoint cycles, it supplies the unique graph-cycle partition, not high/low polygon semantics.

## Limitations

This is a tiny, deliberately critical-level synthetic corpus, not representative real-data frequency evidence. Exhaustion is only over the declared 3x3 ternary domain. No general absence claim beyond that domain is justified. Centre-triangle support matches the declared CONREC convention, including omission of all-on triangles and isolated points; it is not independent evidence that this convention is physically mandatory. Plateau level sets can be two-dimensional. Graph cycles do not select region polarity, holes or jointly valid MultiPolygons. No missing data, geographic normalization, performance or competitor conclusions are tested. Source hashes bind the current working-tree extractor, not a claim of a clean checkout.
