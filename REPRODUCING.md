# Reproducing the LoopLook paper

All commands run from the repository root. Scientific inputs are included:
no CDS account, USGS download or API key is needed. Package installation is
separate from dataset acquisition and may require network access.

## Setup

The native-comparator workflow targets **Linux x86-64**, tested with Node.js
24.15.0, Python 3.12, GCC 13 and GDAL 3.8.4 (`libgdal.so.34`). The JavaScript
package declares Node >=20; other supported Node releases have not all been
tested. Allow at least 8 GiB of RAM and several GiB of disk for full-grid runs.
Some suites produce gigabytes and can take hours. Do not run timing experiments
concurrently with other evaluations.

1. Install Node/npm, Python 3.12+, Python venv support, Bash and a C++17 compiler.
   The broader native comparison also needs GCC and zlib development headers.
   Native GDAL suites also require GDAL 3.8.4's runtime and system Python
   bindings. Ubuntu 24.04 supplies the evaluated ABI through `libgdal34` and
   `python3-gdal`. The runner deliberately uses `/usr/bin/python3` for GDAL
   raster decoding, with user-site packages disabled. Other GDAL ABIs need a
   documented build change; they are not silently substituted.
2. Install the pinned JavaScript dependencies and an isolated GEOS checker:

   ```sh
   npm ci
   python3 -m venv .venv-reproduction
   .venv-reproduction/bin/pip install numpy==2.5.5 shapely==2.1.2
   export REPRO_PYTHON="$PWD/.venv-reproduction/bin/python"
   ```

3. Run the regression tests:

   ```sh
   npm test
   npm run test:playground
   ```

Optionally run `python3 scripts/reproduce.py verify` to check bundled files
against their recorded checksums. Experiments do not repeat this full-package
check automatically; a clean Git checkout already identifies the committed files.

The nested JSTS runtime resolves to **2.7.1**, through `@turf/jsts` 2.7.2.
Keep `package-lock.json`; installing only top-level JSTS 2.12.1 is not equivalent.
The GDAL internal merger headers, development headers and d3-contour 4.0.2
sources are bundled. The runner compiles the adapter locally without fetching
headers or using the original author's binary.

Pinned d3, GDAL merger and Contrek sources are visible under `vendor/`, with
their upstream notices intact. Generated native binaries use `build/competitor-evaluation/`.
To build the adapters directly from a checkout, run
`bash algorithm_improvement_notes/competitor_evaluation_20261116/build_gdal_adapter.sh`
and, for Contrek,
`bash algorithm_improvement_notes/competitor_evaluation_20261116/contrek/build.sh`.
The experiment runner prepares these dependencies automatically in its new workspace.

## Experiment map

Each command creates a new directory. It extracts the exact archived research
sources, uses the bundled inputs, records commands, and writes a completion
record **only after every subprocess succeeds**. A second invocation on the
same directory is rejected, not mistaken for a fresh measurement. Capturing a
log with `> run.log 2>&1` is optional.

| Paper evidence | One-command run | Main output inside the new workspace |
| --- | --- | --- |
| Analytic controls, extraction and reversible publication | `python3 scripts/reproduce.py controls new-controls` | `controls.json`, `extraction-controls.json`, `publication-controls/` |
| Synthetic closed-loop recovery, including the 18 case/order trials | `python3 scripts/reproduce.py recovery new-recovery` | `algorithm_improvement_notes/competitor_evaluation_20261116/ablation/raster_results.json` and `raster_audit.json` |
| Native DEM: 30 selected levels × three edge orders | `python3 scripts/reproduce.py dem new-dem` | `dem_data/native_window_20261127/followup_20261204/`: compressed full-level geometry, `audit.json`, `counts.csv` |
| Native DEM: 500/1000/1500 m arrival/replacement/withdrawal/restoration controls | `python3 scripts/reproduce.py dem-lifecycle new-dem-lifecycle` | `new-dem-lifecycle/`: all state records, `results.json`, reference and GEOS audits |
| MSL/SP crops: 312 update states per method, five measured repetitions | `python3 scripts/reproduce.py crops new-crops` | `algorithm_improvement_notes/competitor_evaluation_20261204_timing/`: results, geometry and GEOS/support summary |
| Broader 77-input comparison and same-input graph/assembler controls | `python3 scripts/reproduce.py broader new-broader` | `algorithm_improvement_notes/competitor_evaluation_20261116/broader/` and `ablation/` |
| Two diagnostic full pressure grids and same-input reference assemblies | `python3 scripts/reproduce.py full-grid new-full-grid` | `new-msl/`, `new-sp/` and corresponding reference directories |
| Six-case matched assemblies and no-branch ablation | `python3 scripts/reproduce.py matched new-matched-study` | `new-matched/`, `new-simpler/` |
| Post-GC retained-service memory contrasts | `python3 scripts/reproduce.py memory new-memory-study` | `new-memory/` |
| Additional dated pressure fields and independent publication checks | `python3 scripts/reproduce.py temporal new-temporal` | `results/looplook-temporal-20261107/` |
| Thirteen-level screening per pressure field | `python3 scripts/reproduce.py screening new-screening-study` | `new-screening/` |
| Completed-field shared-edge diagnostic | `python3 scripts/reproduce.py shared-edge new-shared-edge` | `new-case3/` |
| Independent audit of the bundled DEM geometry, **without rerunning extraction or assemblers** | `python3 scripts/reproduce.py audit-dem new-dem-audit` | `dem_data/native_window_20261127/followup_20261204/audit.json` |

Controls and synthetic recovery are the recommended first runs. `broader`, `dem-lifecycle`,
`full-grid`, `matched`, `memory` and `temporal` are larger jobs. Historical
timings and heap observations will not reproduce bit-for-bit on another machine.
Unexpected differences, invalid rings, resource truncation and adapter limits
must remain visible; do not change a search budget to force agreement.

For a short broader-harness integration check, use
`python3 scripts/reproduce.py broader new-broader-smoke --smoke`. This compiles
both native adapters and runs one analytic case through the eight configurations;
it does **not** reproduce the full 77-input comparison or its independent audits.

### Expected recovery results and their meaning

The six synthetic cycle-with-tail cases, each in three tile orders, give
**LoopLook 18/18, adapted GDAL 3/18, adapted d3 0/18** exact loop recoveries.
Other controls are included in the same output, so its total number of runs is
larger than 18. Read the `cycleTailTraces`/`cycleTailMatches` audit entries.
LoopLook's scalar selection is off for this comparison. The bounded-side
configuration is tested separately and must not be represented as the 18/18 row.

The DEM graph audit expects **90/90** exact independent cycle partitions for
LoopLook, **69/90** for GDAL after repeated-vertex splitting and **71/90** for
d3 after splitting. Raw callback agreement is 55/90 and 57/90 respectively.
These are selected critical levels of one unchanged terrain window, not an
estimate of how frequently ordinary terrain contours differ. The benchmark
uses the competitors' segment assemblers, **not their native raster extractors**.
Unpublished native unfinished coordinates are not claimed to have disappeared.

The MSL/SP crop comparison expects agreement of closed boundaries and
ledger-published residual geometry at **all 312 states** per method, with no
invalid individual polygons or missing/invented source edges. The runner
preserves different timings rather than comparing them to historical constants.

## Inputs and frozen evidence

| Input | Location | SHA-256 |
| --- | --- | --- |
| MSL, 721 × 1440 | `src/tools/visualize/msl.csv` | `ed8edf88c0107e86a1f3f8f6d4bf866cab108bbd42c19a48437a0c346a7a2bd7` |
| SP, 721 × 1440 | `dataset/two/sp.csv` | `a15b0a33c1a09033ba18bf1377af2253d1f1879ad8a528657c46ed7b80eb4efe` |
| Native DEM window, 1363 columns × 1060 rows | `dem_data/native_window_20261127/USGS_n59w135_native_zero_free_1363x1060.tif` | `c2d7aa1eeba0becac914f91876b2c9eb8e5a5f774b9112ddf4358c0c81efb7c4` |

The DEM contains unchanged Float32 source samples: no filling, resampling,
smoothing, snapping or gap repair. Its manifest specifies the parent USGS tile,
window, CRS, transform and sample-byte hash. The larger parent GeoTIFF is not
needed by the evaluators and is not duplicated in the release. Pressure input
provenance is preserved as previously recorded.
Additional dated pressure arrays, acquisition records and downloaded metadata
remain under `results/looplook-temporal-20261107/`.

`reproduction/SHA256SUMS.json` binds bundled inputs, frozen source archive and
evidence. Existing matched traces remain at their original paths under
`algorithm_improvement_notes/ambiguity_resolution/results/`. Later compact
records and compressed geometry are under `reproduction/evidence/`, following
the original relative directory layout. Pressure comparisons use MSL/SP.
Recorded file locations have been normalized to repository-relative paths;
historical execution hashes still identify the bytes used in those runs.
The current package checksums separately identify the relocated sources.
See [VALIDATION.md](VALIDATION.md) for the checks performed on this package.
