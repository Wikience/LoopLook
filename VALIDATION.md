# Validation records

Fresh runs used the bundled sources and inputs in new workspaces, on Linux x64
with Node.js 24.15.0, Python 3.12, GCC 13, GDAL 3.8.4, NumPy 2.5.5 and
Shapely 2.1.2. These checks validate the reproduction package.

| Fresh check | Outcome |
| --- | --- |
| Clean `npm ci`, focused Jest and playground tests | 9 suites / 106 tests and 2 session tests passed |
| Browser companion build | Completed; no appearance changes or visual review claimed |
| Mechanism, extraction and reversible-publication controls | 340 mechanism snapshots, extraction controls and 9 publication snapshots completed |
| Synthetic raster loop recovery and independent audit | 45 traces completed; the six cycle-with-tail cases across three orders recovered 18/18 loops with LoopLook, 3/18 with adapted GDAL and 0/18 with adapted d3 |
| Native DEM comparison and independent graph/GEOS audit | All 30 levels × 3 orders completed; exact cycle-partition agreement: LoopLook 90/90, raw GDAL 55/90, split GDAL 69/90, raw d3 57/90, split d3 71/90 |
| DEM output cross-check | Fresh `counts.csv` matched the bundled historical file byte-for-byte; 22,587 ring appearances audited, including 28 invalid raw comparator appearances; no LoopLook search/enumeration truncation |
| MSL/SP crop comparison, five measured repetitions and independent audit | All 312 states per method agreed on closed/residual geometry; no invalid individual polygons, missing/invented edges or support/evidence mismatches |
| Completed-field shared-edge diagnostic | Completed successfully |
| Standalone release copy with its own `npm ci` | Synthetic recovery completed without source or data from the original research checkout |
| Input integrity and overwrite guards | Corrupted input rejected; existing output directory rejected without overwriting |
| Broader comparison and independent audit | 77 inputs, 1,848 sequence/configurations and 3,177 states per configuration; LoopLook had no invalid individual polygons; GEOS/JSTS validity disagreements were empty |
| Broader replay, graph controls and same-input ablations | Completed; bounded-side LoopLook agreed with the reused reference at all 3,177 states, with no resource-limited states or analytic boundary/count failures |

Full matched/resource, retained-memory, temporal, screening, full-grid and DEM
lifecycle matrices were **not freshly rerun during this preparation**. Their
frozen records and reproduction commands remain available. Historical hashes
for the ten matched-study source/dependency inputs were checked against the
archived source and locked dependencies.

Native comparator rebuilds can change executable hashes and timing. The
recovery and DEM comparisons exercise adapted segment assemblers, not the
competitors' native raster extractors. The crop and broader pressure comparisons
use MSL/SP, as documented in [REPRODUCING.md](REPRODUCING.md).


## Original standalone check 

The following checks were run in a standalone directory after `npm ci`, without
dependencies or source files from a parent checkout. Environment: Linux x64,
Node.js 24.15.0, npm 11.12.1. These are recorded checks, not a fresh evaluation of
every supported Node version or the entire manuscript evaluation matrix.

- Nine focused Jest suites: **106 tests passed**.
- Existing playground session tests: **2 passed**, covering both pressure
  samples, three orders and reversible lifecycle edits.
- Existing mechanism controls: **340 snapshots passed** (17 × 5 × 4).
- Independent extraction controls: 27 triangle cases, zero mismatches;
  four validity calibrations, two natural-closure controls and five near-level
  cases completed.
- Nine synthetic publication snapshots completed, including missing-context
  and source-withdrawal retraction. This is not evidence of natural climate repair.
- Existing browser companion built successfully. Browser appearance was not
  re-evaluated by this build check.
- A fresh full-resolution MSL run at 101194.7475 Pa, 128-sample tiles and
  row-major order completed **all 76 observations**. Every observation agreed
  with replay, supported-cell extraction and exact source/output edge accounting;
  no budget truncation. Completion and restoration returned 198 closed isolines
  on 52,926 unique source edges. The original full-grid reference comparison
  also completed under both continuation rules and tight/paper tolerances.
- The completed-field SP shared-edge audit at 101344.55 Pa completed; B+C was
  the exact edge-covering subset. This does not implement incremental B+C selection.
- Runtime resolution selected the packaged nested **JSTS 2.7.1**; its bundle
  hash matched the recorded temporal protocol. Its runtime build string is
  `2.7.1 (16652a2)`.

Full six-case resource reruns, all temporal sequences and all 2736 original
source states were **not rerun as part of these checks**. Their recorded summaries,
necessary code/inputs and principal reproduction commands are supplied separately.
Historical timing and GC observations remain historical, not newly validated
performance claims.
