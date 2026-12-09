# Broader correctness comparison — protocol frozen before results

## Questions being answered

1. Can each competitor be substituted into the existing pipeline, and which extraction, assembly, adapter and publication components change?
2. Can it retain/extend contours as spatial tiles arrive, and form closed polygons on the same data without inventing domain closure?
4. Does it recover the independently specified boundaries in the ambiguity cases, or explicitly leave cases unresolved?

Performance (question 3) is deliberately excluded. No browser deployment, global-scale result, scientific real-data connectivity truth or universal ambiguity-resolution claim is inferred.

## Claims and discriminating cases

- Ordinary contours versus exact touching-junction ambiguity: retain the original controls; relocate tile boundaries and transpose axes. Expected boundaries are analytic radius-2 diamonds and radius-3/radius-5 annulus boundaries, not another implementation's output.
- Scalar conventions versus actual assembly: apply exactly representable binary affine rescalings/offsets/sign reversal and sample both sides of critical levels. The native GDAL absolute scalar perturbation is not assumed scale-invariant. Native d3/GDAL extraction and CONREC assembly remain separate experiments.
- Saddle/domain behavior: exercise all sixteen binary square sign patterns. No complete interior ring is expected from a single cell; native region polygons may legitimately include the raster frame and must not be mislabeled closed isolines.
- Plateaus: distinguish a field entirely on the level from a unique 1D curve. The declared CONREC omission convention can be checked, but an empty output is not awarded a physical-uniqueness certificate.
- Arrival order and lifecycle: row-major, reverse, and seeded shuffle; central-tile replacement, withdrawal, restoration, identical replacement. Record exact boundary/decomposition restoration rather than only source-edge union. Retain failures and budget exhaustion.
- Evidence beyond validity: independent triangle-intersection source support, complete analytic boundary equality, local bounded-interior scalar-side probes, per-feature GEOS validity, and explicit residual accounting. No `make_valid`, snapping, boundary insertion or silent selection of an arbitrary face.
- Real data: fixed original-resolution MSL and SP crops at two centre-value quantiles. Compare geometry, residuals, native vs adapter operations and lifecycle behavior; do not equate agreement or ring counts with physical truth.
- Stronger competing baseline: split native d3/GDAL closed walks at repeated exact vertices, preserving every edge with multiplicity. This is an explicit adapter, not upstream functionality and not LoopLook. Test whether it closes the earlier figure-eight gap before claiming that competing histories are necessary.
- Graph-only limits: separate direct graph probes cover shared-edge alternatives, tails/late branches, unknown/conflicting evidence, higher-degree junctions, near endpoints and unnoded crossings. These are not attributed to CONREC-produced raster inputs without evidence. Contrek is not an arbitrary-segment assembler; those probes are not applicable to it.

## Execution and preservation

Use pinned d3-contour 4.0.2, GDAL 3.8.4 and Contrek 1.4.8 from the earlier setup. Run actual production tile/CONREC/publisher components and actual competitor implementations. The fixed prior pipeline harness is instantiated with asserted, saved evaluation-only substitutions; its original source/results remain unchanged. Store the generated runner and source hashes. No mocks replace the native libraries.

Run one correctness pass per configuration/order; unlike the earlier timing study, five timed repetitions are unnecessary. Preserve raw output geometry and state metadata, native failures, support conventions and source hashes. Independent checks happen after execution. If a declared expectation fails, retain the finding and diagnose it; do not change the expectation to match the output. Broader results live in this directory and never overwrite the prior 16-case experiment.

The scalar-grid matrix is frozen in `cases.json` with `cases.sha256`. Supplied tile values are finite; missing future support is tested through arrivals and withdrawal. Permanent within-tile NoData, pole normalization and periodic seams are outside this run rather than silently coerced or fabricated.
