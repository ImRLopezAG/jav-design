# Embedded backend bytecode: bounded D/E experiment

macOS arm64, Bun 1.5.0. This is a backend-only experiment, not whole-app qualification. Phases B–D remain paused. No product source, installed app, user data, or published artifact was changed.

## Builds and coverage

Node is the packaged baseline at `4885001c9e343cbb3a9a2af99270fe3f4c84e01a`. A is the original compiled dispatcher, loading the backend bundles from the measured `6cf0c6eb5ffa97ca28c0acace871c9cbcdb1232f` package. D and E adapt copies of those same bundles. D embeds them with `--compile --minify --bytecode --format=esm`; E uses identical inputs without `--bytecode`. Both are single executables with server, MCP, handoff and worker-host modes. Bun reports ten bundled modules.

The adapters replace resource-facing `import.meta` URLs with physical paths beside the executable, extract the serializer, registry and watchdog string workers into explicit build entrypoints, include the snapshot decoder entrypoint, and route all application workers through embedded virtual paths. The original packaged bundles and the product build remain unchanged. Native libSQL and optional native modules remain external, as do third-party esbuild-wasm/Tailwind runtime files and frontend assets. Those vendor files are **not covered by bytecode**; our backend and worker bundles are embedded. This is ahead-of-time JavaScript bytecode, not Bun's separate experimental native `--aot` mode.

D/E MCP initialize and server health/save succeed with the external server, MCP, handoff, worker-host and snapshot-worker bundles absent. D logs a documented `[Disk Cache] Cache hit for sourceCode` for both server and MCP mode, while E logs misses. A separate D probe records four hits while exercising real serializer output, registry React compilation (2,195 JS bytes), and the snapshot decoder's invalid-contract response. The compiled worker host also passes echo, ArrayBuffer transfer/detachment and termination. This proves loading/execution of those embedded paths, not full web-capture parity or a hard worker memory limit. Handoff is embedded but not functionally exercised here.

Pinned Bun documentation: [bytecode](https://github.com/oven-sh/bun/blob/bun-v1.5.0/docs/compiler/bytecode.mdx), [executables/workers](https://github.com/oven-sh/bun/blob/bun-v1.5.0/docs/compiler/executables.mdx).

## Method

The existing v7-backed benchmark runs ten interleaved samples per arm and mode, one MCP connection, initialize-only, or server HTTP health followed by a real RPC edit and observed disk save of the same fixture. Each process uses isolated temporary documents, home and private directories. Attribution uses positive PID/start identity and owned descendants. No concurrent builds, tests, browser work or agents ran during measurement. The console session was unlocked; a time-limited `caffeinate` covered the run. These are windowless backend processes, so editor/Home/large-document and five-client results are outside this experiment.

Memory is settled median physical footprint/RSS after a two-second settling period. Idle CPU is process CPU accumulated across the actual first-to-last samples in the nominal two-second window. CPU-to-ready is the first native read after readiness, not an exact boundary sample; its lag is reported below. Save includes the existing debounce and polls disk every 5 ms. Fresh-copy starts are separate one-sample observations, with copy time excluded and no OS cache flush: **cold-ish**, not true cold boots.

## Short startup profile

Three instrumented starts each of Node/A used copied bundles, outside measurement. Median process uptime at entry to the server bundle body was 71.2 ms for Node and 176.3 ms for A. The measured interval from body entry to `store.init` was 61.8/67.9 ms, and `store.init` itself 13.7/16.5 ms. Remaining individual initialization steps were mostly under 1 ms (one first-run attachment initialization was 1.7 ms). Thus the largest observed difference is before server body execution, consistent with module/runtime loading rather than storage initialization. This coarse probe cannot separate parsing, dependency evaluation and runtime startup or directly compare runtimes' uptime clock origins. One first copied A start took 1,309 ms to health while the next two took 279–280 ms; it is not folded into the ten-run benchmark. MCP loads a different, smaller graph, so its faster readiness does not predict server readiness.

## Ten-run results

Every cell is median (minimum–maximum), n=10. CPU values are milliseconds, memory MiB.

| Arm/mode | Ready ms | Physical footprint MiB | RSS MiB | CPU to ready ms | Idle CPU ms |
|---|---:|---:|---:|---:|---:|
| Node / mcp | 109.39 (104.31–113.61) | 38.88 (38.86–38.94) | 107.02 (106.97–107.05) | 120.35 (116.06–124.08) | 0.00 (0.00–0.00) |
| Node / server | 200.84 (196.90–206.65) | 63.55 (63.52–63.58) | 135.66 (135.62–135.69) | 229.77 (226.99–234.03) | 0.00 (0.00–0.00) |
| A: dispatcher / mcp | 96.79 (87.82–102.00) | 40.94 (40.69–41.53) | 73.28 (72.94–73.81) | 121.00 (111.61–133.90) | 2.40 (1.85–2.90) |
| A: dispatcher / server | 249.48 (246.09–279.37) | 67.81 (64.24–70.66) | 149.20 (147.17–153.25) | 294.36 (289.64–336.48) | 2.93 (2.55–3.74) |
| D: embedded bytecode / mcp | 35.83 (31.88–38.70) | 32.59 (32.34–32.88) | 62.18 (61.77–62.51) | 52.38 (46.83–56.04) | 2.18 (1.56–2.57) |
| D: embedded bytecode / server | 71.25 (67.46–80.52) | 53.35 (52.92–53.88) | 92.86 (92.25–93.59) | 119.77 (118.24–137.52) | 2.93 (2.16–4.77) |
| E: embedded source / mcp | 148.70 (139.19–159.80) | 39.49 (39.14–39.86) | 80.30 (79.50–80.70) | 169.67 (161.37–186.35) | 2.34 (1.96–3.15) |
| E: embedded source / server | 203.72 (198.66–206.97) | 61.85 (61.52–62.72) | 110.20 (109.97–111.45) | 248.94 (243.93–256.78) | 3.05 (2.58–3.57) |

| Arm | Save to disk ms | CPU read lag ms, MCP/server | Idle sample span ms, MCP/server |
|---|---:|---|---|
| Node | 328.97 (310.07–343.40) | 20.27 (17.00–21.76) / 16.93 (16.65–20.12) | 1916.50 (1911.00–1934.00) / 1922.50 (1913.00–1936.00) |
| A: dispatcher | 284.60 (271.69–289.39) | 19.97 (16.61–25.84) / 17.06 (16.68–19.65) | 1916.50 (1910.00–1933.00) / 1908.50 (1900.00–1939.00) |
| D: embedded bytecode | 277.59 (263.41–282.53) | 21.81 (16.30–25.17) / 17.09 (15.98–20.96) | 1925.50 (1910.00–1936.00) / 1914.00 (1902.00–1937.00) |
| E: embedded source | 283.72 (271.15–293.00) | 19.48 (16.08–20.62) / 16.58 (16.39–19.75) | 1920.50 (1912.00–1928.00) / 1922.00 (1909.00–1934.00) |

## Fresh-copy first starts (cold-ish, one observation each)

| Arm/mode | Ready ms | Physical footprint MiB | RSS MiB | CPU to ready ms | Idle CPU ms | Save ms |
|---|---:|---:|---:|---:|---:|---:|
| Node / mcp | 380.46 | 38.99 | 107.03 | 126.58 | 0.00 | 0.00 |
| A: dispatcher / mcp | 1122.09 | 47.13 | 80.02 | 201.67 | 1.56 | 0.00 |
| D: embedded bytecode / mcp | 1371.97 | 31.06 | 61.41 | 101.57 | 2.78 | 0.00 |
| E: embedded source / mcp | 1337.20 | 39.83 | 80.58 | 268.68 | 1.69 | 0.00 |
| Node / server | 819.11 | 63.78 | 135.44 | 388.13 | 0.30 | 345.19 |
| A: dispatcher / server | 1471.78 | 75.63 | 155.11 | 497.78 | 2.51 | 275.43 |
| D: embedded bytecode / server | 1371.66 | 59.28 | 99.73 | 161.99 | 2.71 | 266.26 |
| E: embedded source / server | 1331.99 | 67.58 | 117.52 | 298.59 | 2.20 | 274.58 |

MCP has no save (0 in the table). D/E fresh-copy readiness is approximately 1.33–1.37 s, versus Node 0.38 s MCP / 0.82 s server. This is a real adverse observation in this experiment; code-signing/file-cache effects were not isolated, and one observation is not a distribution. Warm results must not be represented as cold-start gains.

## Size

Same `/usr/bin/gzip -9 -n -c`; decimal bytes. These are binaries, not complete app packages.

| Arm | Binary bytes | gzip bytes |
|---|---:|---:|
| A: dispatcher | 139,496,658 | 68,603,561 |
| D: embedded bytecode | 186,671,442 | 87,858,604 |
| E: embedded source | 157,395,666 | 74,188,233 |

Node uses a 33,936-byte Electron loader (1,508 gzip), **not a standalone runtime**. Its required Electron Framework binary is 202,455,488 bytes (85,971,359 gzip), plus other framework dependencies. Electron remains necessary for the view in every architecture. D adds 29,275,776 bytes (13,670,371 gzip) over E. A also needs the external backend bundles, so binary size alone is not a full payload comparison. No new complete application package was built here.

## Interpretation and limits

D versus E isolates bytecode for the same embedded backend: MCP readiness falls 75.9%, server readiness 65.0%, physical footprint 17.5%/13.7%, RSS 22.6%/15.7%, and sampled startup CPU 69.1%/51.9%. Relative to Node, D has 67.2%/64.5% faster warm readiness, 16.2%/16.0% less footprint, 41.9%/31.6% less RSS, and 56.4%/47.9% less sampled startup CPU (MCP/server). Median save is 277.59 ms versus Node 328.97 ms, A 284.60 ms and E 283.72 ms. D/E save ranges overlap. Idle CPU remains higher than the observed zero Node baseline, at about 2–3 ms per roughly 1.92 seconds. No whole-app percentage follows from these backend-only numbers.

E is slower than A for MCP (148.70 versus 96.79 ms): embedding/minification alone is not an unconditional improvement. D's bytecode removes that regression in warm runs, but its larger executable and adverse fresh-copy starts are explicit tradeoffs.

**Conclusion: bytecode on the real code materially changes the warm-backend conclusion, but does not establish a cold-start or whole-app win, nor remove phase-B blockers.**

The hard worker memory-cap guarantee, actor-context and checkpoint parity issues remain open. Full capture/export/handoff/agent-launch parity, five MCP connections, whole-app loads and other operating systems were not verified by this experiment. No installation, push or publication occurred.

Evidence: `nightly-bun-results/embedded-summary.json`, `embedded-coverage.json`, `embedded-profile.json`, `embedded-proof.json`, and local `.factory/nightly-bun-embedded/` (raw ledger, binaries, build logs, worker probes). Reproduce with `node --import tsx scripts/bench/nightly-bun/embed.ts`, then `embed-check.ts`, then `bytecode.ts --out .factory/nightly-bun-embedded --cold-copy --execute`; requires the preserved A study and measured package. The builder refuses existing D/E output directories.

Run the worker probe separately with `BUN_JSC_verboseDiskCache=1 .factory/nightly-bun-embedded/embedded-bytecode/server/jav-backend probe`. Coverage logging and profiling must not overlap timing runs.

## Validation

- Typecheck and ESLint for all three experiment scripts pass; `git diff --check` passes.
- All 88 benchmark slots (80 measured plus eight fresh-copy starts) pass on the first attempt, with zero recorded leftover benchmark processes. D/E coverage checks and the D worker probes pass separately.
- `npm test` was attempted after measurement with the configured Chrome for Testing path. It did not complete within the explicit 180-second bound and its owned process group was terminated (wrapper exit 124). No final suite totals were emitted; this is **incomplete validation**, not a passing suite or a newly diagnosed baseline failure. The earlier full-suite failures and isolated base comparisons remain recorded in `nightly-bun-bytecode.md`; they were not reclassified here. Local log: `.factory/nightly-bun-embedded-tests.log`.
- No product source changed. Full app/package smoke, browser parity, Bun's full suite, other operating systems and phase-B acceptance were not rerun or asserted by this bounded experiment.
