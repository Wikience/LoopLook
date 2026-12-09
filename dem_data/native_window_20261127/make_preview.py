#!/usr/bin/env python3
"""Display-only elevation preview. Does not modify either scientific GeoTIFF."""
from array import array
from pathlib import Path
import hashlib
from osgeo import gdal
from PIL import Image, ImageDraw, ImageFont

gdal.UseExceptions()
HERE = Path(__file__).resolve().parent
source = HERE / 'USGS_n59w135_native_zero_free_1363x1060.tif'
before = hashlib.sha256(source.read_bytes()).hexdigest()
dataset = gdal.Open(str(source))
w, h = dataset.RasterXSize, dataset.RasterYSize
values = array('f', dataset.GetRasterBand(1).ReadRaster(buf_type=gdal.GDT_Float32))
stops = [(0, (27, 120, 55)), (500, (166, 217, 106)), (1000, (255, 255, 191)),
         (1500, (217, 173, 101)), (2000, (152, 104, 58)), (2500, (244, 241, 235))]

def color(v):
    v = max(0, min(2500, v))
    index = min(4, int(v // 500))
    low, a = stops[index]
    high, b = stops[index + 1]
    t = (v - low) / (high - low)
    return tuple(round(x + t * (y - x)) for x, y in zip(a, b))

raster = Image.new('RGB', (w, h))
raster.putdata([color(v) for v in values])
page = Image.new('RGB', (w + 100, h + 240), 'white')
page.paste(raster, (50, 100))
draw = ImageDraw.Draw(page)
font_path = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
font = ImageFont.truetype(font_path, 24)
small = ImageFont.truetype(font_path, 20)
draw.text((50, 18), 'USGS Alaska DEM — selected native-resolution window', font=font, fill='#18222b')
draw.text((50, 56), f'{w} × {h} samples · north up · native pixel layout (not distance-corrected)', font=small, fill='#475569')
y = h + 125
bar_width = 900
for x in range(bar_width):
    draw.line((50+x, y, 50+x, y+24), fill=color(x * 2500 / (bar_width-1)))
for value in range(0, 2501, 500):
    x = 50 + round(value / 2500 * (bar_width-1))
    draw.line((x, y+24, x, y+30), fill='#18222b', width=2)
    draw.text((x, y+33), str(value), font=small, fill='#18222b', anchor='mt')
draw.text((990, y), 'Elevation (m)', font=small, fill='#18222b')
draw.text((50, h+195), 'Display colours only; not land cover. Original elevations and GeoTIFFs are unchanged.',
          font=small, fill='#475569')
output = HERE / 'DEM_elevation_preview.png'
page.save(output)
assert hashlib.sha256(source.read_bytes()).hexdigest() == before
print(output)

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
