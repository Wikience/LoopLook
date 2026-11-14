# LoopLook
LoopLook: Incremental, Tile by Tile Construction of Isoline Polygons for Web GIS

LoopLook incrementally constructs isoline polygons from tiled scalar fields.
It includes CONREC extraction, replay and persistent assembly engines, a browser
playground, evaluation tools, pressure datasets and selected experimental results.

## Quick start

Use Node.js 20 or newer. From this directory:

```sh
npm ci
npm test
npm run test:playground
npm run test:controls -- controls.json
```

The control command writes a new output file and refuses an existing one.
`npm run build:playground` builds the included companion into `build/playground/`.
`npm run playground` serves it locally on port 4173. Neither command publishes or
deploys a site. No API key or backend is needed for the bundled demonstration.
See [REPRODUCING.md](REPRODUCING.md) for evaluation commands and resource limits.

## Contents

- `src/core/`: CONREC extraction, replay and persistent LoopLook engines, source
  graph and scalar-side selection.
- `src/algorithms/`: complete-grid references and the incremental tile pipeline.
- `src/tools/playground/`: browser companion and reduced input samples.
- `src/test/`: focused engine and lifecycle regression tests.
- `algorithm_improvement_notes/ambiguity_resolution/scripts/` and `scripts/`:
  evaluation, acquisition and independent auditing tools.
- `dataset/`, `results/` and `evidence/`: bundled pressure inputs, frozen traces
  and selected historical evaluation records. Large generated geometry exports
  are not included; reproduction commands are supplied instead.

The evaluated engines resolve JSTS **2.7.1** through `@turf/jsts`; the top-level
JSTS 2.12.1 dependency preserves that nested resolution layout. Keep the supplied
lockfile when installing.

## Research scope

The software retains source geometry through tile arrivals, replacement, eviction
and restoration, with bounded-side selection for hill/depression boundaries.
Individual polygon validity, collection compatibility and scalar-region meaning
are distinct contracts. Existing null ablations do not establish that branching
is necessary. Automatic incremental shared-edge reconciliation, general
shell/hole interpretation, seams/poles and general near-endpoint repair remain
outside the demonstrated scope. See [VALIDATION.md](VALIDATION.md) for historical
checks.
