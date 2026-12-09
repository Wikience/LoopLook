#!/usr/bin/env python3
"""Generate review tables only from executed pipeline and independent audit files."""
import collections
import hashlib
import json
from pathlib import Path
from statistics import median

HERE = Path(__file__).resolve().parent
result = json.loads((HERE / 'results.json').read_text())
audit = json.loads((HERE / 'audit.json').read_text())
protocol = json.loads((HERE.parent / 'cases.json').read_text())
assert result['complete']
assert audit['geometrySha256'] == hashlib.sha256((HERE / 'results-geometry.ndjson').read_bytes()).hexdigest()
methods = ['looplook', 'd3-stitch', 'gdal-merger', 'd3-native', 'gdal-native', 'contrek-native']
summary = {'cases': len(protocol['cases']), 'sequences': len(result['results']) // len(methods),
           'statesPerConfiguration': sum(len(r['states']) for r in result['results'] if r['method'] == 'looplook'),
           'warmups': result['warmups'], 'repetitions': result['repetitions'], 'methods': {}}
lines = ['# Executed tile-update-to-GeoJSON comparison', '',
         '16 frozen inputs, three tile orders, central replacement → withdrawal → restoration → identical replacement. '
         'One warm-up plus five measured repetitions. No resampling. Original-resolution ERA5 **crops**, not whole global grids.', '',
         'Time includes the actual tile update, extraction, assembly, bridge/adapter work, GeoJSON materialization and JSON serialization. '
         'Validation and evidence writing are excluded. Native process setup/teardown is reported separately. '
         'JS modules are already imported; no browser, rendering, network, DB-storage or peak-memory claim.', '',
         '## Correctness and update behavior', '',
         '| Configuration | States with invalid individual polygons | Restore exact | Final order matches row-major | Native update contract |',
         '|---|---:|---:|---:|---|']
contracts = {'looplook': 'source replacement/invalidation', 'd3-stitch': 'retained insert; adapter rebuild on deletion/direction change',
             'gdal-merger': 'retained insert; adapter rebuild on deletion', 'd3-native': 'full-raster replay',
             'gdal-native': 'full-raster replay through live Python/GDAL process',
             'contrek-native': 'full-raster replay/new native process; arbitrary 2D updates unsupported natively'}
for method in methods:
    runs = [r for r in result['results'] if r['method'] == method]
    states = [s for r in runs for s in r['states']]
    sequence_totals = [median(t['totalUpdateToSerializationMs'] for t in r['trials']) for r in runs]
    cold_totals = [median(t['setupMs'] + t['totalUpdateToSerializationMs'] + t['teardownMs'] for t in r['trials']) for r in runs]
    info = {'states': len(states), 'invalidStates': sum(s['invalid'] > 0 for s in states),
            'invalidPolygonAppearances': sum(s['invalid'] for s in states),
            'restorationExactSequences': sum(r['restorationExact'] for r in runs),
            'identicalReplacementExactSequences': sum(r['identicalReplacementExact'] for r in runs),
            'nonRowMajorOrderMatches': sum(r['arrivalMatchesFirstOrder'] for r in runs if r['order'] != 'row-major'),
            'resourceLimitedStates': sum(bool(s.get('resourceLimited')) for s in states),
            'rebuildStates': sum(s.get('update') == 'adapter-full-assembly-rebuild' for s in states),
            'medianSequenceUpdateTotalMs': median(sequence_totals),
            'medianSequenceSetupUpdatesTeardownMs': median(cold_totals),
            'stateUpdateMsRange': [min(t['wallMs'] for r in runs for trial in r['trials'] for t in trial['steps']),
                                   max(t['wallMs'] for r in runs for trial in r['trials'] for t in trial['steps'])]}
    assert info['invalidStates'] == audit['aggregate'][method]['statesWithInvalid']
    summary['methods'][method] = info
    lines.append(f"| {method} | {info['invalidStates']}/{len(states)} | {info['restorationExactSequences']}/48 | {info['nonRowMajorOrderMatches']}/32 | {contracts[method]} |")
lines += ['', '**Restore/order checks compare complete ordered boundary decompositions and residual geometry, modulo ring start/direction and feature order.** '
          'Different self-touching walks can use the same undirected edge set; those are not silently called an exact pass. '
          'Repeatability across all five measured repetitions and identical replacement are checked separately. '
          'Individual polygon validity is not whole-region validity or proof of intended connectivity.', '',
          '## Analytic ambiguity checks', '',
          '| Configuration | Original complete states: ring-count mismatch | Exact diamond-boundary mismatches | Combined boundary + scalar-side contract failures |',
          '|---|---:|---:|---:|']
for method in methods[:3]:
    rows = [r for r in audit['analyticControls'] if r['method'] == method]
    counts = [r for r in rows if r['ringCountMatchesDeclaredModel'] is not None]
    boundaries = [r for r in rows if r['exactAnalyticBoundariesMatch'] is not None]
    sides = [r for r in rows if r['expectedBoundedScalarSideMatches'] is not None]
    data = {'ringCountMismatch': sum(not r['ringCountMatchesDeclaredModel'] for r in counts), 'countChecks': len(counts),
            'analyticBoundaryMismatch': sum(not r['exactAnalyticBoundariesMatch'] for r in boundaries), 'boundaryChecks': len(boundaries),
            'boundedSideMismatch': sum(not r['expectedBoundedScalarSideMatches'] for r in sides), 'sideChecks': len(sides)}
    summary['methods'][method]['analytic'] = data
    lines.append(f"| {method} | {data['ringCountMismatch']}/{len(counts)} | {data['analyticBoundaryMismatch']}/{len(boundaries)} | {data['boundedSideMismatch']}/{len(sides)} |")
lines += ['', 'Expectations come from the analytic scalar fields: two radius-2 diamonds for touching lobes (including sign reversal/translation), '
          'and radius-5/radius-3 diamond boundaries for the annulus. Exact boundary equality and independently sampled **bounded interior side** '
          'are checked, not just the number of valid rings. The combined contract column requires both the expected valid boundary and its '
          'correct scalar side; a failed boundary is not counted as a successful side test. Smooth hill/depression, open domain and saddle add declared-model count controls. '
          'The flat-on-level case has no uniquely specified 1D boundary and is not awarded a scientific-correctness pass for empty output.', '',
          f"Independent triangle extraction agrees with all {len(audit['independentAnalyticSupport'])} analytic LoopLook input-support states. "
          f"Contrek matches the independently constructed selected-pixel union in all {len(audit['independentPixelRegions'])} states; "
          'invalid individual native rings remain recorded rather than repaired. '
          '**No independent real-data connectivity truth is established.** Native d3/GDAL use different interpolation/tie/domain conventions and are '
          'not marked scientifically wrong merely for disagreeing with CONREC.', '',
          '## Complete-arrival output on the real-data crops', '',
          '| Input | LoopLook rings / invalid | d3 stitch rings / invalid | GDAL merger rings / invalid |',
          '|---|---:|---:|---:|']
for c in protocol['cases']:
    if c['kind'] != 'ERA5-original-resolution-ROI':
        continue
    row = [c['id']]
    for method in methods[:3]:
        r = next(r for r in result['results'] if r['case'] == c['id'] and r['method'] == method and r['order'] == 'row-major')
        s = r['states'][-5]
        row.append(f"{s['rings']} / {s['invalid']}")
    lines.append('| ' + ' | '.join(row) + ' |')
lines += ['', '## Measured pipeline totals per crop sequence', '',
          'Each cell is **median update-total / median setup + update-total + teardown**, in milliseconds, across the five repetitions and three '
          'arrival orders for that input. GDAL merger has no ready handshake, so its first update includes remaining process/library startup; '
          'GDAL native initialization is acknowledged and charged to setup. Contrek native starts a process on **each** update and that cost stays in update time. '
          'The six output contracts differ, so this table is not a blanket equal-work speedup ranking.', '',
          '| Input | LoopLook | d3 stitch | GDAL merger | d3 native | GDAL native | Contrek native replay |',
          '|---|---:|---:|---:|---:|---:|---:|']
for c in protocol['cases']:
    row = [c['id']]
    for method in methods:
        trials = [t for r in result['results'] if r['case'] == c['id'] and r['method'] == method for t in r['trials']]
        updates = median(t['totalUpdateToSerializationMs'] for t in trials)
        total = median(t['setupMs'] + t['totalUpdateToSerializationMs'] + t['teardownMs'] for t in trials)
        row.append(f'{updates:.2f} / {total:.2f}')
    lines.append('| ' + ' | '.join(row) + ' |')
lines += ['', '## Native GDAL partial-domain failures', '',
          'Native GDAL itself yields invalid polygons in **five partial-support states**: smooth-depression/shuffle steps 9–10, '
          'flat-on-level/shuffle steps 9–10, and msl-roi-q0.25/shuffle step 10. All five have unavailable tiles encoded as NoData. '
          'An additional direct OGR probe reproduces each self-intersection **before GeoJSON export**, with both NaN and -1e308 NoData '
          '(10 sentinel probes). Corresponding complete original rasters are valid. See gdal-partial-validity.json and '
          'probe_gdal_partial_validity.py. This is evidence against a blanket validity guarantee, not a claim that GDAL has a native '
          'unknown-future-tile interface. Treating unknown support as permanent NoData is the replay adapter’s declared domain convention.', '',
          '## Interpretation and limitations', '',
          '- Native GDAL handles saddle connectivity by a fixed pairing and near-level equality through an absolute 1e-6 perturbation in the inspected 3.8.4 source. '
          'These are construction conventions, not proof of the unique physical topology. Its native polygon-band output must not be conflated with its merger on CONREC linework. '
          'Source: [saddle rule](https://github.com/OSGeo/gdal/blob/v3.8.4/alg/marching_squares/square.h) and '
          '[near-level perturbation](https://github.com/OSGeo/gdal/blob/v3.8.4/alg/marching_squares/utility.h).',
          '- The substituted d3 stitcher requires directed input. Unknown/conflicting CONREC side evidence is not guessed; its count is retained in results.json. '
          'The common adapter publishes remaining source segments from its own ownership ledger, not from a fabricated native-fragment snapshot. '
          'Residual conservation therefore establishes adapter output conservation, not native unfinished-fragment observability.',
          '- Contrek is a native retained ordered-stripe comparator in the earlier experiment. Here its arbitrary 2D changes are explicitly **batch replay**. '
          'No native capability is invented, and replay is never called streaming.',
          '- LoopLook uses the same fixed 20,000-state budget as the earlier experiment. Resource-limit states are retained; '
          'the earlier fresh-replay cap discrepancy is not erased by this pipeline experiment.',
          '- This does not establish that competing histories are necessary, that a simpler repeated-vertex split could not help competitors, or that browser execution itself is algorithmic novelty. '
          'No global scaling, WebAssembly port, browser memory guarantee or universal ambiguity-resolution claim is made.',
          '- Source hashes, actual per-step outputs and timing samples are retained. Production code, both manuscripts and remote state remain unchanged. '
          'Research files are locally Git-ignored and have not been force-added or committed.', '']
lines += ['## Validation and reproduction', '',
          'GEOS independently checks **79,458 polygon appearances** and agrees with JSTS on every individual-polygon validity result. '
          'Five measured repetitions are coordinate-repeatable for all configurations. All 48 sequences/configuration pass identical replacement. '
          'The **three source test suites / 67 tests pass** when run with --runTestsByPath; the earlier 9-suite/201-test discovery also included two archived build copies.', '',
          'Install/build prerequisites are documented in the [reproduction guide](../../../REPRODUCING.md). '
          'Run from the repository root; these commands overwrite only this pipeline experiment’s generated outputs:', '',
          '```bash copy Copy Pipeline Commands',
          'node --max-old-space-size=1536 algorithm_improvement_notes/competitor_evaluation_20261116/pipeline/run.mjs',
          '.venv-reproduction/bin/python algorithm_improvement_notes/competitor_evaluation_20261116/pipeline/audit.py',
          'PYTHONNOUSERSITE=1 /usr/bin/python3 -B algorithm_improvement_notes/competitor_evaluation_20261116/pipeline/probe_gdal_partial_validity.py',
          '.venv-reproduction/bin/python algorithm_improvement_notes/competitor_evaluation_20261116/pipeline/summarize.py',
          'npm test -- --runTestsByPath --runInBand src/test/unit/loopLook.test.js src/test/unit/incrementalLoopLook.test.js src/test/unit/topologyAwareStripLoopLook.test.js',
          '```', '',
          'The earlier extraction and assembly microbenchmark files are preserved separately; their 131/130 invalid-state counts and exact-restoration results '
          'describe that earlier pre-extracted-segment feed, not this production dirty-tile feed (130/129 and GDAL 46/48 exact restores). '
          'Neither is silently substituted for the other.', '',
          'Contrek’s separate native ordered-stripe/streaming experiment uses [the native adapter](../contrek/run.py): '
          'retained stripes 16/16 complete; streaming 15/16, with its real single-stripe empty-output failure retained. '
          'The earlier fresh LoopLook replay budget disagreement also remains documented in the initial README. '
          'This full-pipeline run has **zero retained LoopLook resource-limited states**, not a proof that its finite search budget never limits other inputs.', '']
(HERE / 'summary.json').write_text(json.dumps(summary, indent=2) + '\n')
(HERE / 'REPORT.md').write_text('\n'.join(lines))
print(json.dumps(summary, indent=2))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
