# Independent segment-graph correctness probes

## Scope and reproduction

Run from repository root:

```sh
node algorithm_improvement_notes/competitor_evaluation_20261116/broader/graph_cases.js
sha256sum algorithm_improvement_notes/competitor_evaluation_20261116/broader/graph_results.json
```

Executed successfully: **18 cases × 3 insertion orders = 54 traces, 327 snapshots per implementation**. Two consecutive final runs produced identical JSON SHA-256:
`3e4f188866d71caaf62da16d6ae6a67f549088f68a311b84ceba2946e561151f`.
The JSON records exact inputs, declared expected decompositions and their independent geometric rationale, every source update, full persistent LoopLook snapshots, native d3/GDAL ring coordinates before and after splitting, independent JSTS audits, executable/source hashes, and replayable GDAL protocol strings. Six standalone splitter examples and every competitor callback at every snapshot assert exact **undirected edge multiset**, not just unique-edge-set, conservation. Repeated copies, backtracking and zero-length edges are retained. Open input rejection is tested.

These are deliberately constructed **graph-level contract probes**, not claims of CONREC-produced raster failures. Parent experiments cover scalar grids. There are no performance results: the existing native bridge internally produces an elapsed-time field, which this harness discards without recording or analysis. No production code or older experiments were changed.

## Implementations and explicit adapter boundaries

* **LoopLook:** actual `src/core/incrementalLoopLook.js`; a retained engine per trace, `replaceSource` for individual edge sources and native snapshots after each update. Default traversal cap 20,000 states; one intentional cap-1 case. Geometry, candidate/conflict diagnostics, native residuals and resource-limited flags are retained, including negative results. Selection defaults off except explicitly named evidence cases.
* **d3-contour 4.0.2:** the upstream `stitch` function body is extracted verbatim from pinned `src/contours.js`. Its fragment tables persist between insertions. As in the existing pipeline harness, an exact-coordinate key replaces its native regular-half-grid endpoint index; translation is zero. Directed edges follow supplied `aboveLeft` evidence. This is **not the d3 public contour API** and arbitrary graphs are outside its normal marching-squares input contract. Unorientable edges are counted and skipped, not guessed: unknown/contradictory evidence is an unsupported orientation contract, not a d3 correctness failure.
* **GDAL 3.8.4:** the actual existing compiled `gdal-segment-adapter`, built around unmodified pinned `SegmentMerger`, runs once per trace, with successive STEP commands in that same native process. Polygon mode is used without scanline release. Native closed-ring callbacks are retained. The pinned merger header hash is recorded and equals the hash in `build_gdal_adapter.sh`. This probes the merger, **not GDAL's public raster contour pipeline**. A compiled binary hash records the exact executable used; the harness does not rebuild or independently re-attest its build provenance.
* **Exact source deduplication:** the common source ledger used by `pipeline/run.mjs` deduplicates exact undirected geometry and merges side evidence. Contradictory/unknown duplicate evidence becomes unknown; it is not treated as another geometric edge. Splitter multiset tests, in contrast, deliberately retain duplicate edge occurrences in a walk. Source-support and ring-decomposition audits use independent coordinate edge keys and JSTS, not LoopLook ring decisions.
* **Updates:** d3/GDAL insertions retain native state. Withdrawal or evidence-signature changes trigger an **adapter full rebuild**, explicitly labelled at each snapshot. This deliberately uses the existing pipeline contract (including rebuilding GDAL when side evidence changes although GDAL itself ignores it). Such rebuilds are not claimed as native replacement/retraction capabilities. LoopLook changes use its actual persistent source interface.
* **Residuals:** LoopLook residual geometry is native output. Competitor `sourceEdgesAbsentFromClosedOutput` is only an independent source ledger audit, **not** proof that the native merger retained or lost unfinished coordinates. GDAL's END response supplies only an open-fragment count for the final merger instance, not coordinates or all pre-rebuild instances. d3 unfinished fragments are not exported.
* **Contrek: NOT APPLICABLE.** Its binary raster-mask API cannot consume these arbitrary segment graphs. No graph failure is assigned to it.

## The simple splitter is a substantive alternative

`split_walk.cjs` exports `{ splitClosedWalk }`. It uses a stack of exact coordinate vertices; revisiting one emits the closed suffix and retains the prefix for subsequent edges. It creates no connectors, moves no coordinates, selects no scalar side, does not call LoopLook, does not form geometry objects and does not reject/throw away degenerate cycles. It assumes ordinary finite numerical coordinate arrays, as used by these adapters. Input must already be closed. It does **not** node crossings or recover rings trapped inside unfinished native fragments. No claim of uniqueness of decomposition for every arbitrary walk is made.

The splitter closes the apparent gap on all tested **already-emitted self-touching closed walks**:

* Shuffled asymmetric touching loops: each native merger emits one invalid walk; splitting yields the exact two declared simple rings.
* Shuffled degree-six touching control: each emits one invalid walk; splitting yields the exact three declared simple rings.
* The late-second-loop/sketch case: both mergers emit one invalid walk in each order; splitting yields the exact two declared rings in **all three** orders.

These are counterexamples to any assertion that those outputs require LoopLook's version machinery to obtain the desired decomposition. Simple splitting is sufficient here. It is not sufficient for every other contract below.

## Final ring counts

Triples are **original / reversed / seeded-shuffled**. Reversed order also reverses every edge endpoint direction and flips boolean side evidence, preserving its meaning. Shuffle seed is 20261117. `raw → split` reports counts, not validity or scientific correctness.

| Case | LoopLook accepted | d3 raw → split | GDAL raw → split |
|---|---:|---:|---:|
| Ordinary cycle | 1/1/1 | 1/1/1 → 1/1/1 | 1/1/1 → 1/1/1 |
| Disjoint cycles | 2/2/2 | 2/2/2 → 2/2/2 | 2/2/2 → 2/2/2 |
| Asymmetric touching | 2/2/2 | 2/2/1 → 2/2/2 | 2/2/1 → 2/2/2 |
| Degree-six touching | 3/3/3 | 3/3/1 → 3/3/3 | 3/3/1 → 3/3/3 |
| Loop with tail | 1/1/1 | 1/1/0 → 1/1/0 | 1/0/0 → 1/0/0 |
| Late second loop | 2/2/2 | 1/1/1 → 2/2/2 | 1/1/1 → 2/2/2 |
| Degree-three theta | 0/0/0 | 0/0/0 → 0/0/0 | 1/1/0 → 1/1/0 |
| Shared-edge conflict | 0/0/0 | 1/0/1 → 1/0/1 | 1/0/0 → 1/0/0 |
| Late branch, then withdrawn | 1/1/1 | 1/1/1 → 1/1/1 | 1/1/1 → 1/1/1 |
| Four paths, no selection | 0/0/0 | 2/2/0 → 2/2/0 | 2/2/2 → 2/2/2 |
| Four paths, supplied sectors | 2/2/2 | 2/2/0 → 2/2/0 | 2/2/2 → 2/2/2 |
| Four paths, bounded-side policy | 0/0/0 | 2/2/0 → 2/2/0 | 2/2/2 → 2/2/2 |
| Unknown sides | 0/0/0 | unsupported orientation | 2/2/2 → 2/2/2 |
| Contradictory duplicate side | 0/0/0 | partial unsupported orientation | 2/1/1 → 2/2/2 |
| Near but not equal closure | 0/0/0 | 0/0/0 → 0/0/0 | 0/0/0 → 0/0/0 |
| Bowtie | 0/0/0 | 1/1/1 → 1/1/1 (invalid) | 1/1/1 → 1/1/1 (invalid) |
| Unnoded crossing rings | 2/2/2 | 2/2/2 → 2/2/2 | 2/2/2 → 2/2/2 |
| Budget 1, ordinary cycle | 0/0/0 (limited) | 1/1/1 → 1/1/1 | 1/1/1 → 1/1/1 |

Counts alone conceal important outcomes. In supplied-sector shuffled order GDAL's two individually valid output rings do **not** match the two analytically declared lenses and fail joint MultiPolygon validity. Splitting does not change them. Original and reversed GDAL/d3 outputs do match the lenses. d3 shuffled emits none. LoopLook matches both declared lenses in every order under the explicit scalar-sector policy, but withholds everything under the weaker bounded-side policy. Geometry-only no-selection and bounded-side cases have no independently declared intended decomposition; no first-emitted ring is labelled physical truth.

## Conservative withholding is not validity post-filtering

The audit separately records individual JSTS validity, joint MultiPolygon validity, exact expected decomposition matches, and the count/match that **merely filtering invalid individual rings** would produce. No filtering is applied to recorded native output or to the splitter.

* Degree-three theta and shared-edge chord: LoopLook retains three individually valid but conflicting candidates, emits no rings and retains all six/five source edges as native residuals, respectively. Where GDAL/d3 emit a valid ring, an invalid-ring filter leaves that ring intact; it cannot infer the unresolved shared-edge alternatives. Where d3/GDAL emit no rings, that alone is **not** evidence of conflict detection or conservative withholding.
* Late branch: in all orders the closed square is initially accepted by all implementations. After adding the chord, LoopLook exposes three conflicting valid candidates and withdraws the accepted square. Both retained competitor callback lists still contain the individually valid square. After chord withdrawal, LoopLook accepts the square again; competitor withdrawal is handled by the explicitly labelled adapter rebuild. This distinction is observable before final-state counts collapse back to the same answer.
* Unknown evidence: LoopLook retains six `scalar-unknown` candidates and eight native residual edges. Contradictory duplicate evidence yields unknown/incompatible candidate statuses, no accepted rings and eight residual geometric edges. d3 cannot orient all these inputs without guessing; GDAL does not consume the side evidence.
* Bowtie: LoopLook keeps its invalid candidate and four native residual edges. Both competitors emit one invalid ring; exact repeated-vertex splitting cannot remove its crossing (the crossing is not a repeated supplied vertex). A post-filter can withhold it but that is an added validation policy, not merger-native candidate diagnostics or residual preservation.

## Negative LoopLook results and limits

* **Budget cap:** the ordinary triangle at `maxStates: 1` produces no LoopLook ring in every order, sets `resourceLimited: true`, and retains three residual edges. The expected single ring is intentionally recorded as **not matched**, not redefined away. The competitors close it. At default cap none of the other probes reports budget exhaustion.
* **Joint validity:** all three implementations emit two individually valid but geometrically crossing rings in every order on the unnoded-crossing case. JSTS rejects their joint MultiPolygon; LoopLook reports accepted rings and no shared-edge conflict. Its present graph checks do not establish joint arrangement correctness. The splitter does not fix it.
* **Exact near endpoints:** all implementations leave the 1e-12 gap open. Complete context is not permission to snap. This is the specified exact-graph contract, not a failed recovery of a supposedly true contour.
* **Source support:** across all 327 snapshots, each implementation's closed output has zero invented coordinate edges. All splitter outputs preserve native closed-output edge multiplicities exactly. This does **not** mean every source edge was published as a ring: tails, open paths, conflicts and exhausted searches remain. LoopLook reports no missing source edges in its native ring-plus-residual accounting; competitor absence from closed callbacks is not claimed as native data loss.

## Qualified conclusion

Repeated-exact-vertex splitting is enough to recover all declared touching-loop decompositions tested **when the native merger has emitted the encompassing closed walk**. The broader graph probes still distinguish LoopLook's explicit alternative/conflict/evidence retention and retractable publication from simple merging plus splitting, especially valid shared-edge alternatives, late branches, and cycles not exposed by closed callbacks. Neither result establishes universal necessity, novelty, physical correctness or a raster-specific superiority claim. Arbitrary-graph contracts unsupported by d3's normal marching-squares pipeline or Contrek's raster API are not promoted into public-API failures.
