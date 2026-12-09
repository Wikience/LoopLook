#!/usr/bin/env python3
"""Export the audited native pixel window, then verify unchanged sample bytes."""
from array import array
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import xml.etree.ElementTree as ET
from osgeo import gdal

gdal.UseExceptions()
HERE = Path(__file__).resolve().parent
SOURCE = HERE / 'USGS_2_n59w135_20250513.tif'
OUTPUT = HERE / 'USGS_n59w135_native_zero_free_1363x1060.tif'
EXPECTED = '5e950c183a0e2484a53cba50a7a56218843a79af91c9b4274fd968d529f53b2d'
WINDOW = [441, 0, 1363, 1060]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


assert digest(SOURCE) == EXPECTED, 'Source differs from the audited original'
metadata = ET.parse(HERE / 'USGS_2_n59w135_20250513.xml').getroot()
assert metadata.findtext('./idinfo/citation/citeinfo/title') == 'USGS 2 Arc Second n59w135 20250513'
source = gdal.Open(str(SOURCE))
band = source.GetRasterBand(1)
x, y, width, height = WINDOW
original = band.ReadRaster(x, y, width, height, buf_type=gdal.GDT_Float32)
source_mask = band.GetMaskBand().ReadRaster(x, y, width, height, buf_type=gdal.GDT_Byte)
values = array('f', original)
assert len(values) == width * height
assert all(math.isfinite(v) and v != 0 and v != band.GetNoDataValue() for v in values)
assert all(source_mask)
out = gdal.Translate(str(OUTPUT), source, format='GTiff', srcWin=WINDOW,
                     creationOptions=['TILED=YES', 'COMPRESS=DEFLATE', 'PREDICTOR=3'])
# Translate may copy source statistics; do not leave full-tile statistics on a crop.
out_band = out.GetRasterBand(1)
for key in list(out_band.GetMetadata()):
    if key.startswith('STATISTICS_'):
        out_band.SetMetadataItem(key, None)
out_band.ComputeStatistics(False)
out = None
crop = gdal.Open(str(OUTPUT))
cb = crop.GetRasterBand(1)
assert [crop.RasterXSize, crop.RasterYSize] == [width, height]
assert cb.DataType == band.DataType
assert cb.ReadRaster(buf_type=gdal.GDT_Float32) == original
assert cb.GetMaskBand().ReadRaster(buf_type=gdal.GDT_Byte) == source_mask
assert crop.GetProjection() == source.GetProjection()
assert cb.GetNoDataValue() == band.GetNoDataValue()
gt = source.GetGeoTransform()
expected_gt = (gt[0] + x * gt[1] + y * gt[2], gt[1], gt[2],
               gt[3] + x * gt[4] + y * gt[5], gt[4], gt[5])
assert crop.GetGeoTransform() == expected_gt
report = {
    'verified_utc': datetime.now(timezone.utc).isoformat(),
    'gdal_version': gdal.VersionInfo('--version'),
    'source_url': 'https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/2/TIFF/historical/n59w135/USGS_2_n59w135_20250513.tif',
    'metadata_url': 'https://thor-f5.er.usgs.gov/ngtoc/metadata/waf/elevation/2_arc-second/geotiff/AK_Juneau_Landslide_2021_D21/USGS_2_n59w135_20250513.xml',
    'pixel_window_xywh': WINDOW,
    'geotransform': crop.GetGeoTransform(),
    'crs': crop.GetSpatialRef().GetAuthorityCode(None),
    'nodata': cb.GetNoDataValue(),
    'samples': len(values),
    'range_m': [min(values), max(values)],
    'sample_bytes_sha256': hashlib.sha256(original).hexdigest(),
    'source_sample_bytes_equal': True,
    'source_mask_bytes_equal': True,
    'zeros_nonfinite_nodata_or_mask_invalid': 0,
    'processing': 'Pixel-window selection only; unchanged Float32 samples, CRS and pixel spacing. Lossless DEFLATE storage. No resampling, filling or geometry repair.',
    'limits': 'Zero-free, not a certified inland mask. Near-zero elevations remain. Published validity is not independent physical ground truth.',
    'files': {p.name: {'sha256': digest(p), 'bytes': p.stat().st_size}
              for p in [SOURCE, HERE / 'USGS_2_n59w135_20250513.xml', OUTPUT, Path(__file__)]},
}
(HERE / 'manifest.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report, indent=2))

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
