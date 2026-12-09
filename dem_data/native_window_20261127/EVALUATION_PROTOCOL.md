# First native-resolution DEM trial

This protocol is intentionally a bounded first trial, not a complete terrain benchmark or a performance study. The input is the previously selected 1363-column × 1060-row window. No input values are filled, smoothed or resampled; no nonzero-distance contour repair is applied.

## Fixed design

- Native source: `USGS_n59w135_native_zero_free_1363x1060.tif`, verified against `manifest.json` before loading.
- Levels: **500, 1000, 1500 metres**. These are fixed round-number terrain bands, not levels selected after inspecting recovery outcomes. Each level is tested separately, with the same 20,000-state limit.
- Tiles: 128 × 128 samples, with clipped eastern/southern tiles; **9 × 11 = 99 tiles**.
- Extraction: actual production CONREC and the topology-aware strip builder, one-sample real halo, cells owned by their top-left sample's tile. Pole and antimeridian normalization are disabled for this regional input. No clipping or coordinate snapping is added.
- Coordinates: exact grid indices `(column,row)` with row increasing southward. These records are not geographic GeoJSON; their coordinates are for algorithm comparison. Actual geographic sample centres are recoverable using the crop's GeoTIFF transform and the half-pixel offset.
- LoopLook: persistent exact-endpoint assembly, optional scalar-side selection **off**, near-endpoint hypotheses/connector publication **off**, strip GLUE-U **off**. This tests graph-loop recovery, not region polarity or holes.
- Orders: row-major, reversed row-major, deterministic shuffle with seed **20261103**.
- At every tile arrival: publish and check a snapshot, not merely batch all tiles and inspect the end.

## Checks at each snapshot

1. Whole-grid CONREC extraction is computed independently of the tile cache. Restrict its linework to cells whose four samples are supplied by loaded tiles. Compare the complete sorted segment multiset to actual cached tiled extraction, catching missing and duplicate extraction.
2. Rebuild fresh LoopLook from the actual current tile-cache segments. Compare exact closed-ring edge lists to persistent output; flag resource-limited cases rather than treating limited agreement as completeness.
3. Compare the exact source-edge set with the union of published polygons and residual lines. No ledger-only geometry is injected into native LoopLook output.
4. Record closed-ring counts, residual edges, conflicts, created/live states and resource-limit status. These counters are not timing or browser-memory measurements.
5. Save compressed closed and residual geometry for every state, plus source and code hashes.

A returned ring need not represent a uniquely certified high/low region; output edge preservation does not prove all output is correctly assigned to polygons.

## Updates after full arrival

Choose the tile owning the most extracted segment incidences, with lexical tile-key tie breaking. This selects a tile affected by contours using extraction only, not comparative recovery outcomes. Apply the same choice for each arrival order at a given level:

1. Add **100 m** to all samples in that tile; independently re-extract the changed full grid and check the update. This is a controlled mutation, not a real measured terrain change or a claim of typical user edits.
2. Withdraw the changed tile; check against the original full-grid source restricted to supported cells. The original and changed fields differ only inside the now-absent tile, so no supported cell can depend on its changed samples.
3. Restore the original tile; verify exact agreement with the earlier complete state.
4. Replace it with identical original input; verify no new search states are created.

Thus there are **103 snapshots per level/order**, **927 overall**, if all nine traces complete. Completion, resource-limit status and passed checks must be read from actual results, not assumed from this protocol.

## Comparators

Final complete states are fed to existing same-CONREC-segment adapters:

- The actual upstream **d3-contour 4.0.2 stitch body**, with exact-coordinate indexing and supplied direction evidence. Unknown direction makes a comparison unsupported, not a competitor failure.
- The compiled **GDAL 3.8.4 polygon segment merger**, with scanline release disabled. Its native closed callbacks are recorded. This is not native GDAL raster contour extraction.
- A separate pass uses the repository's **full-grid polygon reference**, with farthest continuation, endpoint tolerance 1e-10 and repair distance `mu=0`. It is a repository implementation, not an independently reproduced historical implementation. Residual/discarded path records are retained for accounting.

Compare exact closed-ring edge lists, independent ring validity and source-edge support. Native GDAL/d3 unfinished geometry is not published by these adapter interfaces and is not invented from a ledger or called lost. No claim that these competitors cannot be adapted for updates is justified by final-state comparisons.

## Independent audit

Use Shapely/GEOS, independently of LoopLook's JSTS checks, on all saved snapshot rings and final comparator rings; first calibrate validity checks with a valid rectangle and an invalid crossing ring. Classify the full exact source graph by vertex degrees and connected components. Where no branching exists, an independent component traversal identifies every degree-two closed cycle and every open path; compare that cycle partition to LoopLook. Also reconstruct the graph from each snapshot's polygons and residuals (whose exact equality to independently restricted source linework was already asserted by the main harness), and check that all available nonbranching cycle components are published. Count degree-one endpoints of the full grid on the outer domain boundary separately from interior endpoints. No tolerance is introduced in this graph audit.

## Reproduce

From the repository root, using the existing isolated comparator environment:

```bash
node dem_data/native_window_20261127/evaluate.js NEW_OUTPUT_DIRECTORY
node dem_data/native_window_20261127/compare_reference.js NEW_OUTPUT_DIRECTORY
.venv-reproduction/bin/python \
  dem_data/native_window_20261127/audit_evaluation.py NEW_OUTPUT_DIRECTORY
```

`NEW_OUTPUT_DIRECTORY` must not already exist for the first command. The latter commands audit/supplement that completed run. Existing native adapter build instructions and provenance are under `algorithm_improvement_notes/competitor_evaluation_20261116/`. The system Python GDAL loader avoids the existing system-GDAL/NumPy ABI conflict by using `ReadRaster`, not `ReadAsArray`; no dependencies are changed.

## Interpretation limits

This is one spatial subset of the original Alaska DEM, three fixed levels and one tile size—not a second independent DEM dataset. Success supports construction consistency on this terrain input. Agreement does not establish scientific region correctness or an advantage over competitors. Absence of branches at a tested level is not evidence that terrain never creates ambiguities. Larger native rasters, different levels, additional terrain, boundary cases, browser memory and comparative performance remain outside this first trial. Do not insert results into the manuscript until the run and independent audit have finished and their limits have been reviewed.
