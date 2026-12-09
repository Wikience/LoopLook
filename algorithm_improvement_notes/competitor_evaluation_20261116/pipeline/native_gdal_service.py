#!/usr/bin/python3
"""Persistent tile inputs; actual GDAL polygon extraction by full raster replay."""
import json
import math
import sys
import time

import numpy as np
from osgeo import gdal, ogr

gdal.UseExceptions()
# Native diagnostics must not corrupt the NDJSON stream. Exceptions are returned.
gdal.PushErrorHandler("CPLQuietErrorHandler")


def integer(value, name, minimum=0):
    if type(value) is not int or value < minimum:
        raise ValueError(f"{name} must be an integer >= {minimum}")
    return value


def finite(value, name):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite number")
    value = float(value)
    if not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number")
    return value


class Service:
    def __init__(self):
        self.tiles = {}
        self.initialized = False

    def extract(self):
        # Unknown/not-arrived cells are explicitly outside the valid-data domain.
        raster = np.full((self.rows, self.cols), np.nan, dtype=np.float64)
        for (i, j), tile in self.tiles.items():
            y, x = i * self.tile_size, j * self.tile_size
            raster[y:y + tile.shape[0], x:x + tile.shape[1]] = tile
        ds = gdal.GetDriverByName("MEM").Create(
            "", self.cols, self.rows, 1, gdal.GDT_Float64)
        ds.SetGeoTransform((-.5, 1, 0, -.5, 0, 1))
        band = ds.GetRasterBand(1)
        band.WriteArray(raster)
        band.SetNoDataValue(float("nan"))
        out = ogr.GetDriverByName("Memory").CreateDataSource("")
        layer = out.CreateLayer("contours", geom_type=ogr.wkbMultiPolygon)
        for name in ("min", "max"):
            layer.CreateField(ogr.FieldDefn(name, ogr.OFTReal))
        options = [f"FIXED_LEVELS={self.level:.17g}", "NODATA=nan",
                   "POLYGONIZE=YES", "ELEV_FIELD_MIN=0", "ELEV_FIELD_MAX=1"]
        start = time.perf_counter_ns()
        result = gdal.ContourGenerateEx(band, layer, options=options)
        native_ms = (time.perf_counter_ns() - start) / 1e6
        if result != 0:
            raise RuntimeError(f"ContourGenerateEx failed with code {result}")
        features = []
        for feature in layer:
            geometry = feature.GetGeometryRef()
            if geometry is None:
                raise RuntimeError("Native contour feature has no geometry")
            features.append({
                "type": "Feature",
                "properties": {"min": feature.GetField("min"),
                               "max": feature.GetField("max")},
                "geometry": json.loads(geometry.ExportToJson()),
            })
        upper = [f for f in features if f["properties"]["min"] == self.level
                 and f["properties"]["max"] > self.level]
        return {"features": upper, "allBands": features, "nativeMs": native_ms,
                "mode": "full-raster-rebuild"}

    def handle(self, request):
        command = request.get("command")
        if command == "close":
            return {}, True
        if command == "init":
            rows = integer(request.get("rows"), "rows", 1)
            cols = integer(request.get("cols"), "cols", 1)
            tile_size = integer(request.get("tileSize"), "tileSize", 1)
            level = finite(request.get("level"), "level")
            self.rows, self.cols, self.tile_size, self.level = rows, cols, tile_size, level
            self.tiles = {}
            self.initialized = True
            return {}, False
        if command not in ("put", "remove"):
            raise ValueError("Unknown command")
        if not self.initialized:
            raise ValueError("init is required before tile updates")
        i = integer(request.get("i"), "i")
        j = integer(request.get("j"), "j")
        y, x = i * self.tile_size, j * self.tile_size
        if y >= self.rows or x >= self.cols:
            raise ValueError("Tile index is outside raster")
        key = (i, j)
        old = self.tiles.get(key)
        if command == "put":
            values = request.get("values")
            height = min(self.tile_size, self.rows - y)
            width = min(self.tile_size, self.cols - x)
            if not isinstance(values, list) or len(values) != height:
                raise ValueError(f"values must have {height} rows")
            if any(not isinstance(row, list) or len(row) != width for row in values):
                raise ValueError(f"values rows must have {width} columns")
            tile = np.array([[finite(v, "tile value") for v in row] for row in values],
                            dtype=np.float64)
            self.tiles[key] = tile
        else:
            self.tiles.pop(key, None)
        try:
            return self.extract(), False
        except Exception:
            # A failed update must not silently change the retained input state.
            if old is None:
                self.tiles.pop(key, None)
            else:
                self.tiles[key] = old
            raise


def main():
    service = Service()
    for line in sys.stdin:
        request_id = None
        close = False
        try:
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError("Command must be a JSON object")
            request_id = request.get("id")
            if "id" not in request:
                raise ValueError("Command requires id")
            payload, close = service.handle(request)
            response = {"id": request_id, "status": "ok", **payload}
            encoded = json.dumps(response, allow_nan=False, separators=(",", ":"))
        except Exception as error:
            encoded = json.dumps({"id": request_id, "status": "error",
                                  "error": str(error)}, allow_nan=False)
        print(encoded, flush=True)
        if close:
            break


if __name__ == "__main__":
    main()

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
