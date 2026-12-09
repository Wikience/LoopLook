# native-resolution DEM 

## Finding

**There are native-window cases where LoopLook publishes an independently valid
source loop absent from both merger adapters' closed output, even after exact
repeated-vertex splitting.** This is a critical-level-enriched correctness search,
not a prevalence or performance study. It does not overturn the earlier null
result at 500/1000/1500 m: those controls still agree exactly, and the historical
927 update/replay/retention checks remain separate, unchanged evidence.

All work is confined to this new directory and `build/validation/dem-followup-20261204/`.
No production, manuscript, dependency, historical-output, TODO or research-log
changes, and no commit/push. CPU-heavy commands used the shared exclusive lock.

## Input and selection, fixed before outcomes

The same **1363 × 1060**, 1,444,780-sample original-resolution Alaska window was
loaded directly from its GeoTIFF. No filling, smoothing, resampling, snapping,
gap repair, synthetic terrain edits or new dataset were introduced. Contour
coordinates are exact `(column,row)` indices in the full window, southward rows;
they are **not geographic GeoJSON**. Geographic sample centres follow the parent
transform with a half-pixel offset. Regional CONREC pole/antimeridian normalization
is disabled.

`PROTOCOL.md` was written before comparison; `selection.json` was saved before
any comparative output. The finite rule is three prior controls plus nine deciles
each of (a) all represented sample values, (b) strictly alternating cells' means,
and (c) represented interior samples with ≥4 sign changes in their triangulation
fan. Sort keys are `(value,row,column)`; rank is `floor(k*(N−1)/10)`, k=1…9.
Candidate populations were **1,444,780 samples, 8,721 critical cells and 7,873
critical samples**. There were **30 distinct selected levels**, with no outcome-
driven additions/replacements. Every exact value, rank and location is in
`selection.json`; all 90 level/order rows are in `counts.csv`.

Cell means are natural critical values of **CONREC's four-triangle interpolant**;
they are not claimed to be measured raster values or certified physical saddles.
Represented critical levels are unchanged Float32 samples promoted to doubles.

## Evaluation and independent checks

- Actual production replay `LoopLook`, scalar selection off, **20,000-state cap**,
  no near-endpoint hypotheses. This is not a fresh persistent tile/update trial.
- Actual upstream **d3-contour 4.0.2 stitch body**, exact-coordinate index adapter,
  using supplied scalar-side direction. Actual compiled **GDAL 3.8.4 polygon
  SegmentMerger**, no scanline release. Both receive exactly the same CONREC
  source edges; neither is its native raster extractor or public full contour API.
- CONREC discovery order, reversed order, and Fisher–Yates shuffle with the fixed
  LCG seed **20261204**. Deduplication is exact endpoint equality; all **1,089,409
  level-specific source edges** have zero duplicate incidences in this selection.
- **90/90** LoopLook runs conserve the exact source-edge **multiset** as accepted
  ring edges plus its actual residual segments (asserted before saving each run).
  All raw/split comparator closed edges are source-supported; repeated-vertex
  splitting preserves the callback edge multiset, with no validity filtering.
- There are **zero unknown-direction edges**, hence no unsupported d3 comparisons.
  The evaluator explicitly refuses such comparisons if direction is unknown.
- No LoopLook search cap is hit; maximum created/explored states is **264/20,000**.
  No conflicts occur. These counters are not timings or browser-memory results.
- Independent Python graph traversal agrees with every source degree histogram
  and component count. It compresses degree-two paths without using production
  graph helpers, then enumerates vertex-simple cycles, including self-loop chains
  and parallel paths. The independent limits are 100,000 DFS states and 10,000
  cycles **per component**; **zero components reach either limit**.
- Across the 30 fields there are **18 branching components**, each with exactly
  one degree-four junction; all other vertices have degree one or two. Seven
  components contain two point-touching cycles, eleven contain one cycle plus
  two open tails. All **1,513 level-specific cycles** are GEOS-valid and edge-
  exclusive; this selection contains no competing shared-edge cycle partition.
  LoopLook equals this independently derived partition in **90/90** runs.
- **Shapely 2.1.2 / GEOS 3.13.1** validates 22,587 ring appearances, including
  repeated appearances across orders/methods—not that many independent polygons.
  Calibration includes a valid rectangle, invalid crossing, touching cycles with
  a tail and a theta graph with three conflicting cycles. LoopLook and both
  split comparators have zero invalid rings; each raw comparator has 14 invalid
  figure-eight appearances. No invalid raw ring is silently discarded.

### Exact full-window geometry agreement

Agreement uses complete sorted **per-ring undirected edge multisets**, invariant
to ring starting point, direction and ring ordering—not merely equal counts.
Independent Python comparisons use exact source-edge indices separately from
the evaluator's SHA-256 geometry signatures.

| Output | Exact independent cycle partition, out of 90 | Ring appearances | GEOS-invalid appearances |
|---|---:|---:|---:|
| LoopLook | **90** | 4,539 | 0 |
| GDAL raw callbacks | 55 | 4,504 | 14 |
| GDAL repeated-vertex split | **69** | 4,518 | 0 |
| d3 raw callbacks | 57 | 4,506 | 14 |
| d3 repeated-vertex split | **71** | 4,520 | 0 |

Splitting removes an important apparent advantage: **28 recovered-loop
appearances per comparator** were simply embedded in closed figure-eight walks
and become exact after splitting. Do **not** count those as a robust advantage
over split-aware merger output. Remaining misses are **21** GDAL-split and **19**
d3-split loop appearances, across **9** and **8 distinct selected levels**,
respectively. Each is one independently valid, edge-exclusive loop per affected
run. These repeat across orders and are not 21/19 independent terrain examples.

| Exact selected level (m) | GDAL-split orders missing a loop | d3-split orders missing a loop |
|---|---|---|
| 65.0463924407959 | original, reverse, shuffle | original, reverse, shuffle |
| 173.0889129638672 | shuffle | shuffle |
| 191.3305206298828 | shuffle | none |
| 397.8332824707031 | original, reverse, shuffle | original, reverse, shuffle |
| 398.3427047729492 | shuffle | shuffle |
| 634.0750732421875 | original, reverse, shuffle | original, reverse, shuffle |
| 816.3655090332031 | original, reverse, shuffle | original, reverse, shuffle |
| 1124.2625732421875 | original, reverse, shuffle | original, reverse |
| 1773.008056640625 | original, reverse, shuffle | original, reverse, shuffle |

All other split comparisons agree exactly. In particular, the controls retain
**19, 26 and 105 loops** with **23,796, 49,307 and 47,733 source edges** at
500/1000/1500 m, respectively, in all three orders. Historical repository-reference
agreement is preserved; this follow-up does not rerun that fourth assembler.

## Concrete full-window positive case: 65.0463924407959 m

This was selected by the predeclared **first critical-cell-mean decile**, rank
872 of 8,721, not by examining merger outcomes. The real source cell at full-window
`(row,column)=(1047,247)` has corners in CONREC order TL,TR,BR,BL:

```
64.07479095458984, 66.01168060302734,
64.53516387939453, 65.56393432617188
```

Their exact arithmetic mean is **65.0463924407959**. Four source segments meet
at `(247.5,1047.5)`. The relevant full-grid component has **941 vertices, 941
edges**, one degree-four junction and two degree-one boundary ends. Independent
enumeration finds **exactly one eight-edge simple cycle**, plus open tails; no
cycle conflict or oracle cap is involved.

In **each of all three full-window orders**:

- LoopLook emits **35** rings, including that exact eight-edge ring.
- Both GDAL and d3 emit **34**, before **and after splitting**. None of the eight
  target edges appears in any of their closed callbacks, so this is not merely
  a figure-eight splitting issue.
- LoopLook has **622 closed edges + 6,291 actual residual edges = 6,913 source
  edges**, exactly. Both comparators have 614 closed edges and 6,299 source edges
  **not published in closed callbacks**. Those unpublished edges are **not
  described as lost**: native unfinished coordinates are not exposed by the
  reused adapters. GDAL reports 14 final open fragments but not their geometry.

Exact independent cycle source indices in `level-01.json.gz` are:
`6065,6066,6067,6068,6130,6131,6132,6135`. The compact sorted-coordinate-edge
boundary SHA-256 (encoding documented in the artifact) is
`49d29e4ecec3ab5260c338c50059ea35ac473594b8c86da5b912aaaaa4597c03`.

`targeted_65m_component.json.gz` is a **labelled post-selected diagnostic**: the
lowest preselected level where both split adapters miss a loop in all orders.
It retains the entire 941-edge source component, independent cycle, actual
full-window output references and a **5 × 5 unchanged source-sample context**
at pixel window `[245,1045,5,5]`. Source values/coordinates and parent transform
are retained; sample corners are checked against saved CONREC source records.
The context is not a separately evaluated crop or a full-grid benchmark.

## Evidence, hashes and reproduction

Primary input GeoTIFF SHA-256:
`c2d7aa1eeba0becac914f91876b2c9eb8e5a5f774b9112ddf4358c0c81efb7c4`.
Unchanged Float32 sample-byte SHA-256:
`d2057c712309685befe801999d275aaba46ff5bc5ca5ec2b6cd7f621bddc8a56`.

`provenance.json` and `source_snapshot/` bind actual working-tree sources,
**including pre-existing uncommitted/untracked core work**, not just HEAD
`a463f0f2fc08dd53e231c5e72c3bce2fec30f1a4`. Loaded core files, exact evaluator,
protocol, auditor, splitter, d3 source, GDAL executable/headers, parent manifest
and lockfile are snapshotted. Supplemental snapshots include the existing GDAL
wrapper/build script and d3 package metadata. Binary reused, not rebuilt here.
`evidence_manifest.json` verifies zero source drift at completion and hashes all
compact artifacts; `completed.json` hashes every compressed full-level record.

- `level-00.json.gz` … `level-29.json.gz`: actual exact source records and all
  raw/split ring coordinates for each order, per-ring geometry-signature audits,
  LoopLook accounting/search diagnostics and GDAL final-open count.
- `audit.json`: independent full comparisons, validity diagnostics and exact
  source-edge lists of every missed eligible cycle.
- `branch_cycles.json.gz`: independent branching-component cycle coordinates,
  edge indices and component classifications.
- `counts.csv`: all 90 compact count rows for downstream figures; this report
  deliberately makes no manuscript/figure changes.
- Console captures: `build/validation/dem-followup-20261204/{evaluate,audit,summarize}.log`.

From repository root, with the already-installed isolated environment:

```bash
flock /tmp/isolines-evaluation-20261204.lock \
  node --max-old-space-size=6144 \
  dem_data/native_window_20261127/followup_20261204/evaluate.cjs
flock /tmp/isolines-evaluation-20261204.lock \
  .venv-reproduction/bin/python \
  dem_data/native_window_20261127/followup_20261204/audit.py
flock /tmp/isolines-evaluation-20261204.lock \
  .venv-reproduction/bin/python \
  dem_data/native_window_20261127/followup_20261204/summarize.py
```

The evaluator resumes by skipping existing level files and checks snapshot/source
hashes; invoking it on this completed corpus is **not** a fresh rerun. For a fresh
reproduction use a separate repository copy with these exact snapshotted sources,
the unchanged parent GeoTIFF/manifest, and only `PROTOCOL.md`, `evaluate.cjs`,
`audit.py`, `summarize.py` in a fresh follow-up directory at the same relative path.
Do not delete or overwrite this evidence corpus. Existing isolated d3/GDAL/JSTS
runtime dependencies are required; no dependency install was performed here.

## Limits and remaining work

The search deliberately enriches exact degeneracies. It estimates **no frequency**
under ordinary contour-level selection, other DEMs, noises or measurement error.
No claim that these exact saddle loops have a uniquely correct physical high/low
region assignment follows. Independent checks certify source graph cycles and
individual ring geometry, not physical terrain, independent CONREC extraction,
shell/hole assignment or jointly valid region coverage. GEOS is independent of
LoopLook's JSTS validity test, but both consume the same extracted source geometry.

Only these three edge orders and replay assembly were tested: no browser run,
new tile-arrival/replacement/retention traces, native GDAL/d3 raster extraction,
repository-reference rerun, resource-saturation study or performance comparison.
LoopLook residual conservation is the evaluator's assertion on actual residuals;
the independent auditor validates saved source/ring partitions, not separately
saved residual-coordinate arrays. Timing and manuscript/figures remain with the
other owners. No positive-case claim is made beyond this finite, hashed corpus.
