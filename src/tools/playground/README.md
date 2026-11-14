# LoopLook interactive research companion

This is a static website. CONREC and persistent LoopLook execute on the reader's
device in a Web Worker. There is no backend, API or computation service.

## Build and publish to GitHub Pages

With Node.js 20 or newer, run from the repository root:

```sh
npm ci
npm run build:playground
```

The deployable site is **`build/playground/`**. Publish the **contents** of this
directory, including `engine.js`, legal notices and `.nojekyll`. It contains no
Node.js server and needs no runtime installation. It can be copied to the root
of a separate Pages repository, or to a branch/folder chosen as your Pages source.
For branch-based Pages, choose that branch and folder in repository Settings →
Pages. For an existing Pages Actions workflow, build with the commands above and
upload `build/playground` as the Pages artifact. No workflow or remote Pages
settings are changed by this project.

All assets and navigation use relative URLs, so both `username.github.io/` and
`username.github.io/repository/` work without a base-path configuration. Direct
links and refreshes work through ordinary `.html` files; no rewrite rules or
custom 404 handler are needed. Real directory-index pages also support
`/playground/` and `/notes/`. Each built document declares its own page identity,
so Netlify pretty URLs that remove `.html` cannot switch it back to the primer.
Directory pages resolve assets and navigation from the site root, including
repository prefixes, without redirect loops. The build output is ignored by Git in this research
repository; copy it to your chosen publishing location rather than committing
the entire research checkout as the website.

For a local **static-file-only** preview, run `npm run playground` and open
<http://localhost:4173>. `PORT=4174 npm run playground` selects another port.
That preview only serves files; all computation still occurs in the browser.
Open through HTTP(S), not `file://`, because browser workers require an allowed
origin. No external fonts, map services or CDN assets are requested. Node.js and
esbuild are build-time tools, not hosting requirements.

## Pages

- `index.html`: progressively explained primer, including a live centre-triangulated
  CONREC cell with scalar sliders.
- `playground.html`: tile arrival, orders, play/pause, source replacement,
  eviction/restoration, candidate and junction inspection, GeoJSON export.
- `notes.html`: computational contract, provenance, limitations and source trail.

Only ERA5 mean sea-level pressure (MSL) and surface pressure (SP) are available.
Links support `playground.html?example=msl` (the default) and
`playground.html?example=sp`. Each tab owns its state; Reset or reload discards it.

Every visual boundary comes from engine output. Fork inspection highlights the
reported prefix and eligible next edges; it does **not** force an engine decision
or fabricate a complete trajectory from version endpoints. Accepted boundaries
are not whole-interior scalar certificates. Both fields use bounded-side acceptance. No browser performance,
general cycle enumeration, or branching superiority claim is made.

## Data provenance

`era5-sample.json` (MSL) and `era5-sp-sample.json` (SP) record their source CSV
SHA-256 and dataset DOI. Sources are `src/tools/visualize/msl.csv` and
`dataset/two/sp.csv`, respectively. Both were derived by selecting every 16th row and every 16th
column (zero-based indices 0,16,32,…) from its 721 × 1440 numeric matrix. Result:
46 × 90 points in Pa. There is no interpolation, averaging or gap filling. The
source exports' acquisition timestamps are unverified, and downsampling does not
preserve its critical-level topology. This is illustrative data, not the paper's
full-resolution benchmark. Bundling the derived sample makes the demo independent
of the original CSV files. MSL is displayed at 101194.7475 Pa and SP at 95000 Pa.
The replacement control adds 1500 Pa to the selected tile as a reversible demo
edit, not a new ERA5 observation. See `/notes` for the ERA5 dataset link.

## Verification

`npm run test:playground` checks the shared construction-session contract:
both fields under three arrival orders, replacement/eviction/restoration, source accounting,
cell interpolation and ERA5 processing. The browser build uses these same engines,
not a reimplementation. `build.js` resolves the engines' existing full JSTS
dependency at build time; algorithm source files are unchanged.

Existing engine tests:

```sh
npx jest src/test/unit/loopLook.test.js src/test/unit/incrementalLoopLook.test.js src/test/unit/topologyAwareStripLoopLook.test.js --runInBand
```

## Existing HTML inventory

Existing pages include `src/tools/visualize/web-visual.html`,
`src/visualize/web-visual.html`, `src/tools/visualize/csv-to-geojson.html`,
`src/tools/visualize/geojson_viewer.html` and the generated
`src/tools/visualize/comparison-visual/strip-vs-standard/tiled-vs-standard-comparison.html`.
They are older CSV/conversion/saved-geometry comparison tools, not demonstrations
of persistent LoopLook, and are left unchanged.
