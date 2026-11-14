# Reproducing the experiments

Run from the repository root after `npm ci`. Use a **new output path** for every
run. Full-grid runs can take hours and produce gigabytes of results. The repository
includes code, inputs, selected frozen traces and compact evidence, **not** all
generated outputs. Installation requires access to the npm registry.
Subsequent Node evaluations use bundled inputs without network access. Timing
and GC results depend on machine, Node/V8 and OS; recorded values are not promises.

## 1. Controls and small regressions

```sh
npm test
npm run test:playground
node algorithm_improvement_notes/ambiguity_resolution/scripts/looplook_mechanism_controls.js controls.json
node algorithm_improvement_notes/ambiguity_resolution/scripts/controlled_evaluation.js extraction-controls.json
node algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_looplook_publication.js publication-controls
```

Publication controls use an explicitly perturbed synthetic endpoint. They do
not demonstrate naturally occurring ERA5 repair. The historical tests and their
assertions are preserved, not rewritten to match new results.

## 2. Original full-resolution pressure inputs and incremental comparison

The exact CSV exports are bundled at their original paths:

| Input | SHA-256 | Provenance limitation |
| --- | --- | --- |
| `src/tools/visualize/msl.csv` | `ed8edf88c0107e86a1f3f8f6d4bf866cab108bbd42c19a48437a0c346a7a2bd7` | Original export timestamp not independently verified |
| `dataset/two/sp.csv` | `a15b0a33c1a09033ba18bf1377af2253d1f1879ad8a528657c46ed7b80eb4efe` | Source NetCDF verified 2025-08-04 14:00 UTC; CSV rounded to two decimals |

Both are 721 × 1440 with no missing samples. Metadata and a copy of the SP
NetCDF are bundled to allow the timestamp/export relationship to be inspected.
No downsampling, gap filling or seam/pole normalization is applied in the main
comparison. ERA5 dataset: https://doi.org/10.24381/cds.adbb2d47 . Confirm applicable
Copernicus attribution/redistribution terms before sharing data. The provider's
data are not independent physical truth for the connectivity decision.

```sh
node --expose-gc --max-old-space-size=3072 algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_looplook_tiles.js new-msl --dataset=msl --bounded-side --orders=original,reverse,shuffle --level=101194.7475 128
node --expose-gc --max-old-space-size=3072 algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_looplook_tiles.js new-sp --dataset=sp --bounded-side --orders=original,reverse,shuffle --level=100551.55 128
node algorithm_improvement_notes/ambiguity_resolution/scripts/compare_looplook_full_grid.js new-msl new-msl-references
node algorithm_improvement_notes/ambiguity_resolution/scripts/compare_looplook_full_grid.js new-sp new-sp-references
```

The tile runner compares every observation with fresh replay and an independent
supported-cell extraction check. The reference comparison uses the same full-grid
segments with different assembly rules; neither reference is scientific truth.

## 3. Six-case matched comparison and mechanism ablation

```sh
node --expose-gc --max-old-space-size=3072 algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_looplook_matched.js new-matched
node --expose-gc algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_looplook_simpler.js algorithm_improvement_notes/ambiguity_resolution/results/looplook-matched-20261105-v3 new-simpler
node algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_looplook_retained_memory.js new-memory
```

All 18 original matched traces and observations, the original manifest, compact
summary and resource JSON records are bundled at their original paths. The full
matched runner can regenerate traces from the bundled CSVs. The no-branch and
retained-memory runners use the included frozen traces; original hashes remain
unchanged. Multi-gigabyte per-method/per-state publication exports are omitted;
regenerate them with the matched runner. No existing result should be deleted or
silently reused as a new measurement. Memory contrasts are post-GC service-minus-
released-service observations, not peaks or browser bounds.

## 4. Additional dated ERA5 fields

The verified ARCO-ERA5 fields for **2024-01-15 12:00 UTC**, acquisition manifest,
retrieval records and original downloaded metadata/chunks are included under
`results/looplook-temporal-20261107/`. This directory initially contains inputs
only, not evaluation outputs, so the fixed-output runner can execute once:

```sh
node --expose-gc --max-old-space-size=1024 scripts/evaluate_looplook_temporal.js
node --expose-gc scripts/audit_looplook_temporal.js
```

Earlier evaluation summaries/protocols are separate under `evidence/temporal/`;
they are not mistaken for a completed new run. Fresh runs record the standalone
package lock/hash and local environment rather than overwrite old provenance.
The runner currently reads Linux `/proc/meminfo`; use Linux for this experiment.
It launches sequential children with a 2304-MiB V8 heap allowance.

For independent reacquisition, use another fresh extraction and rename the
bundled temporal input directory before running:

```sh
mv results/looplook-temporal-20261107 results/looplook-temporal-bundled
python3 scripts/acquire_looplook_temporal.py
```

Acquisition requires Python 3, NumPy, requests, system libblosc and public HTTPS
access; it needs no credentials. ARCO supplies **provider-regridded** regular
0.25° ERA5. No local resampling is performed and identity with CDS/Panoply
exports is not claimed. Original bytes, URLs, time and coordinate verification
and decoded hashes are retained. Source documentation:
https://github.com/google-research/arco-era5#analysis-ready-data .

## 5. Completed-field shared-edge audit

```sh
node algorithm_improvement_notes/ambiguity_resolution/scripts/evaluate_looplook_case3.js new-case3
```

The frozen diagnostic geometry file is included solely because this runner uses
it to identify the original A/B/C candidates. It also contains historical SST
references; SST inputs and exploratory SST runs are **not** part of this pressure-
focused code release. B+C is a completed-field below-region interpretation, not
an implemented automatic incremental selection rule. Historical compact audit
results are in `evidence/case3/`.

## Deliberate exclusions

Early SST screening, old near-endpoint studies, correspondence, manuscript
typesetting and figure-export tools are not included. Main-method source,
public-contract regressions, the two pressure matrices, comparator mechanisms
and their principal runners are included. Historical JSON records may mention
absolute paths or excluded exports: they are unaltered provenance, not guaranteed
available files.
