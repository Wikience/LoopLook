# MSL/SP crop comparison

Recorded from the paper-scoped reproduction run.
Eight case labels cover four original-resolution 49×65 windows, two
per pressure variable, at two centre-quantile levels. Three tile orders
and 13 arrival/revision states give 312 states per method. Each sequence
has one warm-up and five measured repetitions.

| Method | States | Invalid states | Different decompositions from LoopLook |
| --- | ---: | ---: | ---: |
| d3-stitch-split | 312 | 0 | 0 |
| gdal-merger-split | 312 | 0 | 0 |
| looplook | 312 | 0 | 0 |

The audit checks exact closed/residual geometry and source-edge support.
Timing samples remain in the raw results and summary; they depend on
the machine and native bridge and do not establish timing superiority.
These segment-assembly adapters do not exercise native raster extraction.
Run the `crops` suite in the reproduction guide to regenerate the results.
