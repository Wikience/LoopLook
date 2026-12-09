#!/usr/bin/env python3
"""Run frozen paper evaluators in a new, self-contained workspace."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[1]
COMPETITOR = Path('algorithm_improvement_notes/competitor_evaluation_20261116')
TIMING = Path('algorithm_improvement_notes/competitor_evaluation_20261204_timing')
DEM = Path('dem_data/native_window_20261127')
SCRIPTS = Path('algorithm_improvement_notes/ambiguity_resolution/scripts')
SUITES = ('controls', 'recovery', 'dem', 'dem-lifecycle', 'crops', 'matched',
          'memory', 'temporal', 'full-grid', 'shared-edge', 'screening', 'broader', 'audit-dem')


def verify():
    manifest = json.loads((ROOT / 'reproduction/SHA256SUMS.json').read_text())
    for name, expected in manifest.items():
        h = hashlib.sha256()
        with (ROOT / name).open('rb') as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b''):
                h.update(block)
        if h.hexdigest() != expected:
            raise RuntimeError('Checksum mismatch: ' + name)
    print(f'Verified {len(manifest)} bundled input/evidence files.', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('suite', choices=('verify',) + SUITES)
    parser.add_argument('output', nargs='?', help='NEW workspace directory; never an existing result directory')
    parser.add_argument('--smoke', action='store_true', help='broader only: one analytic case, not the full study')
    args = parser.parse_args()
    if args.smoke and args.suite != 'broader':
        parser.error('--smoke is supported only for broader.')
    if args.suite == 'verify':
        verify()
        return
    if not args.output:
        parser.error('Provide a new output directory.')
    work = Path(args.output).resolve()
    if work.exists():
        parser.error('Output already exists; choose a new directory. Nothing was overwritten.')
    if not (ROOT / 'node_modules/@turf/jsts').is_dir():
        parser.error('Run npm ci in the repository first.')
    work.mkdir(parents=True)
    with tarfile.open(ROOT / 'reproduction/frozen-sources.tar.gz') as archive:
        archive.extractall(work, filter='data')
    shutil.copytree(ROOT / 'vendor', work / 'vendor', ignore=shutil.ignore_patterns('gdal-dev'))
    # Immutable data can be shared; evaluators write only inside the new workspace.
    (work / 'node_modules').symlink_to(ROOT / 'node_modules', target_is_directory=True)
    (work / 'dataset').symlink_to(ROOT / 'dataset', target_is_directory=True)
    (work / 'src/tools/visualize').mkdir(parents=True, exist_ok=True)
    (work / 'src/tools/visualize/msl.csv').symlink_to(ROOT / 'src/tools/visualize/msl.csv')
    shutil.copytree(ROOT / 'results', work / 'results')
    shutil.copytree(ROOT / 'algorithm_improvement_notes/ambiguity_resolution/results',
                    work / 'algorithm_improvement_notes/ambiguity_resolution/results')
    shutil.copytree(ROOT / 'algorithm_improvement_notes/ambiguity_resolution/figures',
                    work / 'algorithm_improvement_notes/ambiguity_resolution/figures')
    for name in ('USGS_n59w135_native_zero_free_1363x1060.tif', 'USGS_2_n59w135_20250513.xml'):
        (work / DEM / name).symlink_to(ROOT / DEM / name)
    # The evaluators record Git metadata. Point read-only Git queries at this release.
    env = {**os.environ, 'GIT_DIR': str(ROOT / '.git'), 'GIT_WORK_TREE': str(work)}
    python = os.environ.get('REPRO_PYTHON', sys.executable)
    commands = []

    def run(*command):
        command = [str(x) for x in command]
        print('+ ' + ' '.join(command), flush=True)
        commands.append(command)
        (work / 'reproduction-commands.json').write_text(json.dumps(commands, indent=2) + '\n')
        subprocess.run(command, cwd=work, env=env, check=True)

    def node(script, *extra):
        run('node', '--expose-gc', '--max-old-space-size=6144', script, *extra)

    if args.suite in ('recovery', 'dem', 'dem-lifecycle', 'crops', 'broader'):
        with tarfile.open(ROOT / 'reproduction/vendor/gdal-development-headers.tar.gz') as archive:
            archive.extractall(work / 'vendor/gdal-dev', filter='data')
        env['GDAL_INCLUDE_DIR'] = str(work / 'vendor/gdal-dev/include/gdal')
        run('bash', COMPETITOR / 'build_gdal_adapter.sh')

    if args.suite == 'controls':
        node(SCRIPTS / 'looplook_mechanism_controls.js', 'controls.json')
        node(SCRIPTS / 'controlled_evaluation.js', 'extraction-controls.json')
        node(SCRIPTS / 'evaluate_looplook_publication.js', 'publication-controls')
    elif args.suite == 'recovery':
        shutil.copy2(ROOT / 'reproduction/evidence' / COMPETITOR / 'ablation/RASTER_SEARCH.md',
                     work / COMPETITOR / 'ablation/RASTER_SEARCH.md')
        node(COMPETITOR / 'ablation/raster_search.js', '--verify')
        node(COMPETITOR / 'ablation/raster_compare.js')
        run(python, COMPETITOR / 'ablation/raster_audit.py')
    elif args.suite in ('dem', 'audit-dem'):
        followup = work / DEM / 'followup_20261204'
        if args.suite == 'dem':
            node(DEM / 'followup_20261204/evaluate.cjs')
        else:
            evidence = ROOT / 'reproduction/evidence' / DEM / 'followup_20261204'
            for p in evidence.glob('level-*.json.gz'):
                shutil.copy2(p, followup / p.name)
        run(python, DEM / 'followup_20261204/audit.py')
        # Summarize needs live GDAL and generated provenance; audit-only does not.
        if args.suite == 'dem':
            run(python, DEM / 'followup_20261204/summarize.py')
    elif args.suite == 'dem-lifecycle':
        node(DEM / 'evaluate.js', 'new-dem-lifecycle')
        node(DEM / 'compare_reference.js', 'new-dem-lifecycle')
        run(python, DEM / 'audit_evaluation.py', 'new-dem-lifecycle')
    elif args.suite == 'crops':
        (work / TIMING / 'gdal-segment-adapter').symlink_to(work / 'build/competitor-evaluation/gdal-segment-adapter')
        node(TIMING / 'run.mjs')
        run(python, TIMING / 'audit_summarize.py')
    elif args.suite == 'matched':
        node(SCRIPTS / 'evaluate_looplook_matched.js', 'new-matched')
        node(SCRIPTS / 'evaluate_looplook_simpler.js', 'new-matched', 'new-simpler')
    elif args.suite == 'memory':
        node(SCRIPTS / 'evaluate_looplook_retained_memory.js', 'new-memory')
    elif args.suite == 'temporal':
        node('scripts/evaluate_looplook_temporal.js')
        node('scripts/audit_looplook_temporal.js')
    elif args.suite == 'shared-edge':
        node(SCRIPTS / 'evaluate_looplook_case3.js', 'new-case3')
    elif args.suite == 'screening':
        node(SCRIPTS / 'evaluate_looplook_bounded.js', 'new-screening')
    elif args.suite == 'broader':
        core = work / 'vendor/contrek/PolygonFinder/src/polygon'
        build = work / 'build/competitor-evaluation/contrek/build'
        build.mkdir(parents=True)
        run('gcc', '-std=c11', '-O2', '-DNDEBUG', '-c', core / 'bitmaps/spng.c', '-o', build / 'spng.o')
        includes = ['-I' + str(core.parent), '-I' + str(core)] + ['-I' + str(p) for p in sorted(core.rglob('*')) if p.is_dir()]
        cpp = [p for p in sorted(core.rglob('*.cpp')) if p.name != 'TiffSource.cpp']
        run('g++', '-std=c++17', '-O2', '-DNDEBUG', '-pthread', *includes,
            COMPETITOR / 'contrek/native.cpp', *cpp, build / 'spng.o', '-lz', '-o', build / 'native')
        node(COMPETITOR / 'broader/run.mjs', *(['--smoke'] if args.smoke else []))
        if not args.smoke:
            run(python, COMPETITOR / 'broader/audit.py')
            node(COMPETITOR / 'broader/replay_check.js')
            node(COMPETITOR / 'broader/graph_cases.js')
            node(COMPETITOR / 'ablation/run.js')
            run(python, COMPETITOR / 'ablation/audit.py')
    elif args.suite == 'full-grid':
        for field, level in [('msl', '101194.7475'), ('sp', '100551.55')]:
            node(SCRIPTS / 'evaluate_looplook_tiles.js', 'new-' + field,
                 '--dataset=' + field, '--bounded-side', '--orders=original,reverse,shuffle',
                 '--level=' + level, '128')
            node(SCRIPTS / 'compare_looplook_full_grid.js', 'new-' + field, 'new-' + field + '-reference')
    (work / 'REPRODUCTION_COMPLETE.json').write_text(json.dumps({
        'suite': args.suite, 'smoke': args.smoke, 'commands': commands,
        'node': subprocess.check_output(['node', '--version'], text=True).strip(),
        'scope': 'Fresh execution except audit-dem, which rechecks explicitly bundled frozen geometry.'
    }, indent=2) + '\n')
    print('Completed ' + args.suite + ': ' + str(work), flush=True)


if __name__ == '__main__':
    main()

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
