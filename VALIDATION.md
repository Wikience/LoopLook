# Recorded validation — 7 November 2026

The following checks were run in a standalone directory after `npm ci`, without
dependencies or source files from a parent checkout. Environment: Linux x64,
Node.js 24.15.0, npm 11.12.1. These are recorded checks, not a fresh evaluation of
every supported Node version or the entire manuscript evaluation matrix.

- Nine focused Jest suites: **106 tests passed**.
- Existing playground session tests: **2 passed**, covering both pressure
  samples, three orders and reversible lifecycle edits.
- Existing mechanism controls: **340 snapshots passed** (17 × 5 × 4).
- Independent extraction controls: 27 triangle cases, zero mismatches;
  four validity calibrations, two natural-closure controls and five near-level
  cases completed.
- Nine synthetic publication snapshots completed, including missing-context
  and source-withdrawal retraction. This is not evidence of natural climate repair.
- Existing browser companion built successfully. Browser appearance was not
  re-evaluated by this build check.
- A fresh full-resolution MSL run at 101194.7475 Pa, 128-sample tiles and
  row-major order completed **all 76 observations**. Every observation agreed
  with replay, supported-cell extraction and exact source/output edge accounting;
  no budget truncation. Completion and restoration returned 198 closed isolines
  on 52,926 unique source edges. The original full-grid reference comparison
  also completed under both continuation rules and tight/paper tolerances.
- The completed-field SP shared-edge audit at 101344.55 Pa completed; B+C was
  the exact edge-covering subset. This does not implement incremental B+C selection.
- Runtime resolution selected the packaged nested **JSTS 2.7.1**; its bundle
  hash matched the recorded temporal protocol. Its runtime build string is
  `2.7.1 (16652a2)`.

Full six-case resource reruns, all temporal sequences and all 2736 original
source states were **not rerun as part of these checks**. Their recorded summaries,
necessary code/inputs and principal reproduction commands are supplied separately.
Historical timing and GC observations remain historical, not newly validated
performance claims.
