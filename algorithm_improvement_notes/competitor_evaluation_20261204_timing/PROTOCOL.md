# T17 timing protocol — declared before execution

2026-12-04. No manuscript, production, historical-output, package or shared-log edits.

Paper coverage: **all 8 MSL/SP cases with `input` metadata** in the bundled
`competitor_evaluation_20261116/broader/cases.json`: original-resolution finite
49×65 MSL and SP windows, two windows and two centre-quantile levels per
variable. No selection by timing, filling, resampling, full-global or DEM claims.
Three arrival orders (row-major, reverse, seeded shuffle), the manifest seed,
then central replacement, withdrawal, restoration and identical replacement.
Tile size remains each fixture's 24 samples (nine arrivals, four revisions).

Configurations: LoopLook bounded-side scalar selection with **20,000 states**;
adapted d3 stitch with exact repeated-vertex walk splitting; adapted GDAL 3.8.4
SegmentMerger with the same splitting. The splitter never adds edges, performs
scalar selection, fixes intersections, or assigns polygon holes. d3 requires
direction evidence; unsupported edges are recorded. Competitors rebuild on
deletion (d3 also on direction changes), retain insertions otherwise. Native
unfinished fragments are not observable; residual publication uses the common
source ledger, not an invented native capability.

One whole-sequence warm-up and **five measured whole-sequence repetitions** per
case/order/configuration, method order rotated between repetitions and orders.
One benchmark process and at most one native bridge child; await each operation.
Run the entire evaluation under `flock /tmp/isolines-evaluation-20261204.lock` to
exclude the cooperating DEM benchmark. Record machine, CPU, load and memory
before/after. Other OS activity is not controlled; no CI/error-bar claim.

Primary timing: common tile-store mutation, dirty owned-cell CONREC extraction,
assembly, splitting, common GeoJSON publisher and JSON serialization. Setup and
teardown separately recorded and paired lifecycle totals retained. Validation,
hashing, edge-multiset splitting checks and evidence writes excluded. Also record
assembly snapshot elapsed time; this excludes upstream source replacement and
extraction, so is not a standalone total-assembly ranking. GDAL native insertion
time is separately reported from the complete bridge request (reset/formatting,
process/library startup on first update, pipes, native output serialization and
Node JSON parsing). Native insertion is not comparable to complete JS assembly.
The bridge remainder is not pure IPC. No raster-extractor competitors included.

Actual copied source snapshot, frozen input and hashes bind execution despite
uncommitted working-tree changes. Dependency and binary hashes retained; preserve
GDAL binary/headers and d3 source. All timings include actual repeated output work,
not pre-scripted native results. Preserve first measured full outputs, source
support, resource limits, invalidity, residuals, differing closed boundaries,
restoration/order failures and repeat differences. Independent scientific truth
for real-data connectivity is NOT established. Conservation is not topology.

Summary policy: median and min/max of **within-run sequence sums** over five
repetitions for each case/order; descriptive per-case pooling over 15 runs is
explicit. No ratio of unrelated medians called speedup or equal output assumed.
Failures remain evidence; do not silently raise the cap or exclude slow cases.
