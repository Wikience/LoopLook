#!/usr/bin/env bash
set -euo pipefail
ROOT=$(realpath "$(dirname "$0")/../../..")
HERE="$ROOT/algorithm_improvement_notes/competitor_evaluation_20261116/contrek"
SOURCE="$ROOT/vendor/contrek"
BUILD="$ROOT/build/competitor-evaluation/contrek/build"
mkdir -p "$BUILD"
CORE="$SOURCE/PolygonFinder/src/polygon"
mapfile -t DIRS < <(find "$CORE" -type d | sort)
INCLUDES=("-I$CORE/..")
for dir in "${DIRS[@]}"; do INCLUDES+=("-I$dir"); done
# Compile the real raw-buffer core. TIFF decoding and upstream test/benchmark
# programs are not needed for these masks; no upstream source is patched.
mapfile -t SOURCES < <(find "$CORE" -name '*.cpp' ! -name TiffSource.cpp | sort)
gcc -std=c11 -O2 -DNDEBUG -c "$CORE/bitmaps/spng.c" -o "$BUILD/spng.o"
g++ -std=c++17 -O2 -DNDEBUG -pthread "${INCLUDES[@]}" \
  "$HERE/native.cpp" "${SOURCES[@]}" "$BUILD/spng.o" -lz -o "$BUILD/native"
printf '%s\n' "$BUILD/native"

# (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
