# Broader correctness comparison

Recorded from the paper-scoped reproduction run.
The corpus contains 69 analytic/metamorphic inputs and eight MSL/SP
crop cases. Three orders give 231 sequences and 3,177 states per method.
Eight configurations give 1,848 sequence/configurations. Performance
is not assessed in this correctness experiment.

| Method | States | Invalid individual-polygon states | Polygon appearances |
| --- | ---: | ---: | ---: |
| contrek-native | 3177 | 147 | 6210 |
| d3-native | 3177 | 367 | 5947 |
| d3-stitch | 3177 | 197 | 2241 |
| d3-stitch-split | 3177 | 0 | 2438 |
| gdal-merger | 3177 | 201 | 2241 |
| gdal-merger-split | 3177 | 0 | 2442 |
| gdal-native | 3177 | 13 | 3944 |
| looplook | 3177 | 0 | 2459 |

GEOS and JSTS validity counts agree. Individual polygon validity does not
establish intended connectivity or collection-wide scalar-region meaning.
Native raster extractors use different output conventions from the
same-CONREC segment assemblers; these lanes are not equivalent outputs.

The exact fixture checksum is recorded in `results.json`; raw geometry
and the independent audit are bundled alongside it. Run the `broader`
suite in the repository reproduction guide to regenerate the results.
