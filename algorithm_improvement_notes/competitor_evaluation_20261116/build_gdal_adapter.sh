#!/usr/bin/env bash
set -euo pipefail
HERE=$(realpath "$(dirname "$0")")
ROOT=$(realpath "$HERE/../..")
SCRATCH="$ROOT/build/competitor-evaluation"
SOURCE="$ROOT/vendor/gdal-3.8.4"
HEADERS=${GDAL_INCLUDE_DIR:-"$ROOT/vendor/gdal-dev/include/gdal"}
mkdir -p "$SCRATCH"
if [[ ! -f "$HEADERS/cpl_error.h" ]]; then
  mkdir -p "$ROOT/vendor/gdal-dev"
  tar -xzf "$ROOT/reproduction/vendor/gdal-development-headers.tar.gz" -C "$ROOT/vendor/gdal-dev"
fi
(
  cd "$SOURCE"
  sha256sum --check <<'HASHES'
d4cf55c9f8bb6586409dbda598d280827484f6002f4dc379385c4f5d24f0b1db  segment_merger.h
0766e21bbf5d872d324a27def883cbf12f4a105712b4fa50f99875e246bbe457  point.h
5c4e7c800119f19526fff5c8a9dcea6be3379b7f5875cd8daac1d1cccf671a52  utility.h
HASHES
)
[[ -f "$HEADERS/cpl_error.h" ]] || { echo "Set GDAL_INCLUDE_DIR to GDAL 3.8.4 development headers" >&2; exit 1; }
g++ -std=c++17 -O2 -I "$SOURCE" -I "$HEADERS" \
  "$HERE/gdal_segment_adapter.cpp" -Wl,-l:libgdal.so.34 -o "$SCRATCH/gdal-segment-adapter"
printf 'NEW 0\nSTEP 0 4\n0 0 3 0\n3 0 3 2\n3 2 0 2\n0 2 0 0\nEND\n' | "$SCRATCH/gdal-segment-adapter"

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
