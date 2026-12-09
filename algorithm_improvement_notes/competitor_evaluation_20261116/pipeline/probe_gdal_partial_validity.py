#!/usr/bin/python3
"""Reproduce the measured native GDAL partial-domain failures before JSON export."""
import json
from pathlib import Path

import numpy as np
from osgeo import gdal, ogr

gdal.UseExceptions()
HERE = Path(__file__).resolve().parent
cases = {c['id']: c for c in json.loads((HERE.parent / 'cases.json').read_text())['cases']}
measured = json.loads((HERE / 'results.json').read_text())
failed = {(r['case'], r['order'], s['step']) for r in measured['results']
          if r['method'] == 'gdal-native' for s in r['states'] if s['invalid']}


def extract(grid, level, sentinel):
    values = np.asarray(grid, dtype=np.float64)
    values[~np.isfinite(values)] = sentinel
    ds = gdal.GetDriverByName('MEM').Create('', values.shape[1], values.shape[0], 1, gdal.GDT_Float64)
    ds.SetGeoTransform((-.5, 1, 0, -.5, 0, 1))
    band = ds.GetRasterBand(1)
    band.WriteArray(values)
    band.SetNoDataValue(sentinel)
    output = ogr.GetDriverByName('Memory').CreateDataSource('')
    layer = output.CreateLayer('bands', geom_type=ogr.wkbMultiPolygon)
    for name in ('min', 'max'):
        layer.CreateField(ogr.FieldDefn(name, ogr.OFTReal))
    assert gdal.ContourGenerateEx(band, layer, options=[f'FIXED_LEVELS={level:.17g}',
        f'NODATA={sentinel}', 'POLYGONIZE=YES', 'ELEV_FIELD_MIN=0', 'ELEV_FIELD_MAX=1']) == 0
    result = []
    for feature in layer:
        if feature.GetField('min') != level or feature.GetField('max') <= level:
            continue
        geometry = feature.GetGeometryRef()
        native_valid = bool(geometry.IsValid())
        text = geometry.ExportToJson()
        exported_valid = bool(ogr.CreateGeometryFromJson(text).IsValid())
        result.append({'nativeValidBeforeExport': native_valid, 'exportedValid': exported_valid,
                       'geometry': json.loads(text)})
    return result


output = []
for line in (HERE / 'results-geometry.ndjson').open():
    row = json.loads(line)
    key = row['case'], row['order'], row['step']
    if row['method'] != 'gdal-native' or key not in failed:
        continue
    c = cases[row['case']]
    grid = [r[:] for r in c['grid']]
    z = c['tileSize']
    assert row['action'] == 'arrival', 'This probe intentionally reconstructs original arrival masks only'
    for tile in row['metadata']['coverage']['missingTileKeys']:
        i, j = map(int, tile.split(','))
        for y in range(i * z, min((i + 1) * z, len(grid))):
            for x in range(j * z, min((j + 1) * z, len(grid[0]))):
                grid[y][x] = None
    for sentinel_name, sentinel in [('nan', float('nan')), ('-1e308', -1e308)]:
        partial = extract(grid, c['level'], sentinel)
        complete = extract(c['grid'], c['level'], sentinel)
        assert any(not f['nativeValidBeforeExport'] for f in partial), (key, sentinel_name)
        assert all(f['nativeValidBeforeExport'] for f in complete), (key, sentinel_name, 'complete counterpart')
        assert all(f['nativeValidBeforeExport'] == f['exportedValid'] for f in partial)
        output.append({'case': row['case'], 'order': row['order'], 'step': row['step'],
                       'missingTiles': row['metadata']['coverage']['missingTileKeys'],
                       'noData': sentinel_name, 'partial': partial, 'complete': complete})
assert len(output) == len(failed) * 2
(HERE / 'gdal-partial-validity.json').write_text(json.dumps({'gdal': gdal.VersionInfo('--version'),
    'failures': output, 'scope': 'Actual native polygon feature validity before export. Both NaN and finite NoData sentinels reproduce each measured invalid partial-domain state; complete original-raster counterparts are valid. This is the unknown-as-NoData replay adapter, not a native arbitrary-arrival interface.'}, indent=2) + '\n')
print(json.dumps({'failedStates': len(failed), 'sentinelProbes': len(output), 'allNativeFailuresReproducedBeforeExport': True}))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
