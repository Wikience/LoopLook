#!/usr/bin/env python3
"""Run unmodified native Contrek; Shapely is only an independent geometry checker."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import statistics
import subprocess
import sys
import time

import numpy
import shapely
from shapely.geometry import Polygon, box
from shapely.ops import unary_union
from shapely.validation import explain_validity

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
SCRATCH = ROOT / "build/competitor-evaluation/contrek"
PIN = "cb6424a6b5bb00255a0ce06c90f4f36a5843eb0d"


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def ring_key(ring):
    # Compare every supplied vertex, modulo only starting vertex and direction.
    points = tuple(map(tuple, ring))
    if points and points[0] == points[-1]:
        points = points[:-1]
    if not points:
        return ()
    smallest = min(points)
    candidates = []
    for sequence in (points, points[::-1]):
        candidates.extend(sequence[i:] + sequence[:i] for i, p in enumerate(sequence) if p == smallest)
    return min(candidates)


def polygon_keys(polygons):
    return sorted((ring_key(p[0]), tuple(sorted(ring_key(r) for r in p[1:]))) for p in polygons)


def check_geometry(polygons, expected):
    geometries = [Polygon(p[0], p[1:]) for p in polygons]
    validity = [explain_validity(p) for p in geometries]
    merged = unary_union(geometries)
    holes = sum(len(p.interiors) for p in geometries)
    return {
        "polygon_count": len(polygons),
        "hole_count": holes,
        "ring_count": len(polygons) + holes,
        "euler_components_minus_holes": len(polygons) - holes,
        "coordinates_including_closure": sum(len(r) for p in polygons for r in p),
        "per_polygon_validity": validity,
        "all_polygons_valid": all(p.is_valid for p in geometries),
        "union_valid": merged.is_valid,
        "union_validity": explain_validity(merged),
        "area": merged.area,
        "matches_threshold_pixel_union": merged.equals(expected),
        "pixel_union_symmetric_difference_area": merged.symmetric_difference(expected).area,
    }, merged


def run_native(binary, mask_text, mode, stream_path, timeout):
    start = time.perf_counter()
    try:
        proc = subprocess.run([str(binary), mode, str(stream_path)], input=mask_text,
                              capture_output=True, text=True, timeout=timeout)
        result = {"returncode": proc.returncode, "stderr": proc.stderr,
                  "subprocess_wall_ms": (time.perf_counter() - start) * 1000}
        if proc.returncode:
            return {**result, "status": "native_error", "stdout": proc.stdout}
        try:
            payload = json.loads(proc.stdout)
        except ValueError as error:
            return {**result, "status": "native_json_error", "error": str(error), "stdout": proc.stdout}
        result.update(payload)
        if mode == "streaming":
            raw_stream = stream_path.read_text()
            try:
                geojson = json.loads(raw_stream)
                result["polygons"] = [f["geometry"]["coordinates"] for f in geojson["features"]]
                result["stream_geojson"] = str(stream_path.relative_to(HERE))
            except ValueError as error:
                return {**result, "status": "stream_json_error", "error": str(error),
                        "stream_bytes": len(raw_stream), "stream_raw": raw_stream,
                        "native_remaining_polygons": payload["result"]["polygons"]}
        else:
            result["polygons"] = payload["result"]["polygons"]
        result["status"] = "ok"
        return result
    except subprocess.TimeoutExpired as error:
        return {"status": "timeout", "timeout_seconds": timeout, "error": str(error)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cases", type=Path, default=HERE.parent / "cases.json")
    parser.add_argument("--binary", type=Path, default=SCRATCH / "build/native")
    parser.add_argument("--output", type=Path, default=HERE / "results.json")
    parser.add_argument("--timeout", type=int, default=60)
    args = parser.parse_args()
    data_bytes = args.cases.read_bytes()
    data = json.loads(data_bytes)
    warmups = data.get("warmups", 1)
    repetitions = data.get("repetitions", 5)
    source = ROOT / "vendor/contrek"
    actual_pin = (source / "REVISION").read_text().strip()
    if actual_pin != PIN:
        raise RuntimeError("Bundled Contrek revision does not match the evaluated revision")
    output = {
        "adapter": "native Contrek raw-buffer region polygonization",
        "source": {"url": "https://github.com/runout77/contrek", "revision": actual_pin, "version": "1.4.8"},
        "runtime": {"platform": platform.platform(), "machine": platform.machine(),
                    "python": sys.version, "g++": command("g++", "--version").splitlines()[0],
                    "shapely": shapely.__version__, "geos": shapely.geos_version_string,
                    "numpy": numpy.__version__, "compile_flags": "-std=c++17 -O2 -DNDEBUG -pthread; -lz",
                    "native_binary_sha256": hashlib.sha256(args.binary.read_bytes()).hexdigest()},
        "cases_file": str(args.cases.relative_to(ROOT)) if args.cases.is_relative_to(ROOT) else str(args.cases),
        "cases_sha256": hashlib.sha256(data_bytes).hexdigest(),
        "threshold": "value >= level; one unit square per original finite sample at [column,column+1] x [row,row+1]",
        "connectivity": 4,
        "compression": "all native reducers disabled; only explicit ring closure added for JSON",
        "stripes": "full width; height tileSize+1; advance tileSize rows; exact shared one-row overlap",
        "tile_preparation": "native ProcessResult::sort_polygons() before add_tile, satisfying documented raster-order requirement; no vertex changes",
        "setup_history": [
            {"issue": "cmake command unavailable; TIFF/GeoTIFF headers absent", "resolution": "compile unmodified raw-buffer core directly with gcc/g++; omit TIFF reader and benchmark/test programs"},
            {"issue": "first direct build: polygon/finder/Node.h not found", "resolution": "add upstream src directory to include search path"},
            {"issue": "system Python lacks Shapely", "resolution": "isolated .venv-reproduction with pinned requirements"},
            {"issue": "initial sp-roi-q0.25 retained/streaming runs: Invalid polygon order: polygons are not in raster scan order (exit 2 on all six attempts per mode)",
             "resolution": "call native ProcessResult::sort_polygons before add_tile; keep safe boundary validation enabled"},
        ],
        "warmups": warmups, "repetitions": repetitions,
        "timing_scope": "native steady-clock includes RGBA construction, tracing, and merging; streaming also includes file output; input parse and verification excluded; subprocess wall clock includes launch/JSON output",
        "capabilities": {"retained_stripe_state": True, "finalized_polygon_stream": True,
                         "public_provisional_polygons": False, "arbitrary_2d_arrival": False,
                         "replacement": False, "withdrawal": False,
                         "interpolated_scalar_isolines": False},
        "cases": [],
    }
    for index, case in enumerate(data["cases"]):
        grid = case["grid"]
        if not grid or not grid[0] or any(len(row) != len(grid[0]) for row in grid):
            raise ValueError(f"nonrectangular case {case['id']}")
        if not math.isfinite(case["level"]) or any(not math.isfinite(v) for row in grid for v in row):
            raise ValueError(f"nonfinite case {case['id']}")
        width, height = len(grid[0]), len(grid)
        tile_size = int(case["tileSize"])
        if tile_size < 1:
            raise ValueError("tileSize must be positive")
        mask = [[int(v >= case["level"]) for v in row] for row in grid]
        mask_text = f"{width} {height} {tile_size + 1}\n" + "\n".join(" ".join(map(str, r)) for r in mask) + "\n"
        # Independent oracle: union of the selected input pixel squares, not a tracer.
        expected = unary_union([box(x, y, x + 1, y + 1)
                                for y, row in enumerate(mask) for x, v in enumerate(row) if v])
        record = {"id": case["id"], "kind": case.get("kind"), "level": case["level"],
                  "width": width, "height": height, "tileSize": tile_size,
                  "stripe_height": tile_size + 1, "selected_pixels": sum(map(sum, mask)),
                  "mask_sha256": hashlib.sha256(bytes(v for row in mask for v in row)).hexdigest(),
                  "modes": {}}
        reference = None
        for mode in ("full", "retained", "streaming"):
            stream_path = (HERE / "outputs" if mode == "streaming" else SCRATCH) / f"{index:02d}-{mode}.geojson"
            stream_path.parent.mkdir(exist_ok=True)
            runs = [run_native(args.binary, mask_text, mode, stream_path, args.timeout)
                    for _ in range(warmups + repetitions)]
            successful = [r for r in runs[warmups:] if r["status"] == "ok"]
            result = runs[warmups]
            result["run_statuses"] = [r["status"] for r in runs]
            result["timing_samples_ms"] = [r["elapsed_ms"] for r in successful]
            result["median_ms"] = statistics.median(result["timing_samples_ms"]) if successful else None
            result["subprocess_wall_samples_ms"] = [r["subprocess_wall_ms"] for r in successful]
            if result["status"] == "ok":
                try:
                    metrics, geometry = check_geometry(result["polygons"], expected)
                    result["validation"] = metrics
                    result["repeat_coordinate_sequences_equal"] = all(
                        polygon_keys(r["polygons"]) == polygon_keys(result["polygons"]) for r in successful)
                    if mode == "full":
                        reference = (result["polygons"], geometry)
                    elif reference:
                        result["versus_native_full"] = {
                            "all_vertices_equal_modulo_ring_start_direction_and_polygon_order": polygon_keys(result["polygons"]) == polygon_keys(reference[0]),
                            "geometrically_equal": geometry.equals(reference[1]),
                            "symmetric_difference_area": geometry.symmetric_difference(reference[1]).area,
                        }
                except Exception as error:
                    result["validation_error"] = str(error)
            # Retain all raw coordinates once; do not duplicate them inside metadata.
            if "result" in result:
                result["result"].pop("polygons", None)
            record["modes"][mode] = result
        output["cases"].append(record)
        print(case["id"], {m: r["status"] for m, r in record["modes"].items()}, flush=True)
        args.output.write_text(json.dumps(output, indent=2, allow_nan=False) + "\n")
    summary = {}
    for mode in ("full", "retained", "streaming"):
        results = [c["modes"][mode] for c in output["cases"]]
        summary[mode] = {
            "cases": len(results), "native_success": sum(r["status"] == "ok" for r in results),
            "valid_pixel_union_matches": sum(r.get("validation", {}).get("matches_threshold_pixel_union", False) and r.get("validation", {}).get("all_polygons_valid", False) for r in results),
            "native_full_geometric_matches": sum(r.get("versus_native_full", {}).get("geometrically_equal", False) for r in results),
            "native_full_all_vertex_matches": sum(r.get("versus_native_full", {}).get("all_vertices_equal_modulo_ring_start_direction_and_polygon_order", False) for r in results),
        }
    output["summary"] = summary
    args.output.write_text(json.dumps(output, indent=2, allow_nan=False) + "\n")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
