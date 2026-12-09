# Third-party sources and data

- **d3-contour 4.0.2** and its locked `d3-array`/`internmap` dependencies are
  preserved under `vendor/d3/node_modules/`. Their original ISC licences and package metadata are
  retained. The comparison reuses d3's actual stitch body, not a replacement.
- **GDAL 3.8.4** internal `segment_merger.h`, `point.h` and `utility.h` retain
  their upstream notices under `vendor/gdal-3.8.4/`. Their hashes are checked by
  the original adapter build. The separate development-header archive comes
  from Ubuntu's `libgdal-dev` 3.8.4+dfsg-3ubuntu3 package and includes its
  `share/doc/libgdal-dev/copyright` file. GDAL's runtime is installed separately.
- **Contrek 1.4.8**, revision
  `cb6424a6b5bb00255a0ce06c90f4f36a5843eb0d`, is bundled at
  `vendor/contrek/` with its upstream licence/README and original file notices.
  The broader runner builds its native replay adapter; Contrek is not part of
  the primary crop-timing, synthetic-recovery or DEM comparison commands.
- **JSTS** is installed through the committed npm lockfile. The evaluated runtime
  is the nested 2.7.1 build; its upstream licence is also already included in
  `src/tools/playground/JSTS-LICENSE.txt`.
- **ERA5** is produced by ECMWF/Copernicus Climate Change Service. Dataset DOI:
  https://doi.org/10.24381/cds.adbb2d47 . The ARCO acquisition records identify
  the separately provider-regridded pressure arrays. Retain the provider's
  attribution and applicable Copernicus terms when redistributing these data.
- **USGS 3DEP**: the bundled window comes from the U.S. Geological Survey's
  `USGS_2_n59w135_20250513.tif`, Alaska Juneau Landslide collection. The original
  XML metadata and window manifest identify the source and processing. USGS
  data are public-domain U.S. Government data unless the source metadata states
  an exception; the original metadata is retained for inspection.
