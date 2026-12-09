# Graph recovery and same-input assembly controls

The synthetic recovery experiment uses 15 raster-generated cases in three
orders. Its six cycle-with-tail cases give 18 trials: default LoopLook
recovers all 18 loops, the adapted GDAL merger recovers three, and the
adapted d3 stitcher recovers none. The independent graph oracle and raw
results are in `raster_audit.json` and `raster_results.json`.

This is a graph-cycle recovery result, not a general scalar-region or
real-data superiority claim. Bounded-side selection is a separate policy
and can withhold a recovered cycle. No performance ranking is inferred.

The broader same-input ablation was rerun on the 77-input paper corpus.
Its aggregate counts are generated below from the independent audit.

| Configuration | States | Invalid states | Geometric partition disagreements |
| --- | ---: | ---: | ---: |
| looplook-bounded-reused | 3177 | 0 | 0 |
| legacy-first | 3177 | 1327 | 1684 |
| legacy-farthest | 3177 | 1317 | 1730 |
| same-input-default-first | 3177 | 1341 | 1414 |
| same-input-default-farthest | 3177 | 1317 | 1455 |
| same-input-fine-first | 3177 | 1323 | 1323 |
| same-input-fine-farthest | 3177 | 1293 | 1364 |
| looplook-no-scalar | 3177 | 0 | 29 |
| replay-no-branch | 462 | 0 | 0 |

The no-branch control agrees on its tested completed states, so those
controls alone do not establish a need for branching search. The small
cycle-with-tail corpus supplies the distinct recovery test. Reproduce
these comparisons with the `recovery` and `broader` suites.
