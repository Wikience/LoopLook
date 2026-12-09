# T19 native DEM follow-up — finite selection declared before comparisons

This is an additional, deliberately critical-level-enriched correctness search on
the unchanged 1363 × 1060 native Alaska window, not a timing benchmark, random
terrain sample, second DEM, or update experiment. Preserve the earlier null result:
500/1000/1500 m, all four assemblers agreeing, degree ≤2, 927 retention/replay checks.

## Finite rule

Before extracting any comparative output, select and save `selection.json`:

1. Include 500, 1000, 1500 m controls.
2. Sort all original samples by (elevation,row,column); take nine order statistics
   at fractions 1/10 through 9/10 (index floor(fraction × (N−1))).
3. Among cells whose four corners strictly alternate above/below their arithmetic
   mean, sort by (mean,row,column); take the same nine order statistics. These are
   natural critical values of the actual CONREC piecewise-linear interpolant,
   not necessarily represented raster samples or physical terrain saddles.
4. Among interior samples with no equal-valued fan neighbor and ≥4 sign changes
   around the eight-neighbor triangulation fan (cardinal samples interleaved with
   four adjacent cell means), sort by (elevation,row,column); take the same nine
   order statistics. These are represented critical vertex values.

Deduplicate equal levels, retain every selection reason/location, never replace
a selected level based on comparative outcomes. At most 30 levels. Empty candidate
families contribute none. No raster edits, filling, resampling, snapping or repair.

## Evaluation and interpretation

Screen exact full-grid CONREC source graphs, with regional normalization disabled,
then compare actual replay LoopLook (scalar selection off; 20,000-state cap) and
the existing actual d3 4.0.2 stitch-body / GDAL 3.8.4 polygon-merger same-segment
adapters. These are assembly comparisons, not native raster-extractor comparisons.
Feed source deduplicated by exact endpoint equality in CONREC discovery order;
also test reverse and fixed LCG seed 20261204 shuffle. No tolerance is introduced.
Record duplicate incidences, degree distribution, branch components and directions.
Unknown/contradictory direction makes d3 unsupported, not failed. GDAL scanline
release is off. Record both raw callbacks and exact repeated-vertex splitting;
splitting must conserve callback edge multiplicities. Native unfinished coordinates
are not exposed and must not be manufactured as competitor output. Report source
edges not in closed callbacks as *unpublished*, not lost.

LoopLook polygons plus actual residuals must conserve every source edge exactly.
Record resource limits and conflicts; capped output is not completeness evidence.
Compare exact ring edge-multisets, invariant to start/direction/order, not counts
alone. Save actual full source segments and emitted rings for independent audit.

Independently enumerate source cycles in Python (no production graph helper):
compress degree-two paths, enumerate vertex-simple cycles on the resulting
multigraph, retaining parallel-path and self-loop cycles. Bound each component
at 100,000 DFS states and 10,000 cycles; cap exhaustion is explicitly incomplete.
On nonbranching components, direct traversal gives the exact cycle partition.
For branching components report all simple cycles and edge-sharing conflicts;
do not presume a unique physical partition. Compare independently valid,
edge-exclusive graph cycles to accepted outputs; report other cycles separately.
Calibrate Shapely/GEOS with valid rectangle/invalid crossing controls and validate
all raw/split emitted rings. No scalar-region, shell/hole or joint coverage truth
is claimed. A source component is a targeted component, not a full-grid benchmark.

All heavy runs use `flock /tmp/isolines-evaluation-20261204.lock`. Save hashes and
source snapshots, including pre-existing uncommitted core changes. No production,
historical results, dependencies, manuscript, logs or TODO edits; no commit/push.
