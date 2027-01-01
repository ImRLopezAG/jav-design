# Bun 1.5.0 bytecode: bounded dispatcher comparison

## Answer and exact flags

**Bytecode was off in the executable measured at `6cf0c6eb`.**
`scripts/bunBackend.ts:33` at that commit invokes:

```sh
bun build jav-backend.ts --compile --target=bun \
  --define JAV_BACKEND_ENTRY=true \
  --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  --no-compile-autoload-tsconfig --no-compile-autoload-package-json \
  --outfile jav-backend
```

Bun is pinned to **1.5.0**. No `--bytecode`, `--minify`, `--sourcemap`, or explicit
`--format` is present: the ordinary default is ESM, without a source map. The
native target is macOS arm64 (`--target=bun`; `file` identifies arm64 Mach-O).
No native `--aot`, trimming, JIT-policy or bytecode-depth flags were used.

The source was extracted from `6cf0c6eb5ffa97ca28c0acace871c9cbcdb1232f`. Variant A
rebuilt it byte-for-byte identically to the packaged executable: SHA-256
`5fec2beb06c6cf964916759e53e8b8046907b912525c1ed3c57fa3174641bf09`.

| Variant | Additional flags | Format | Source adaptation |
| --- | --- | --- | --- |
| A: measured | None | ESM default | None |
| B: minified | `--minify` | ESM default | None |
| C: bytecode | `--minify --bytecode --format=esm` | ESM explicit | None |

All builds and runtime modes succeeded. ESM bytecode in pinned Bun 1.5.0 supports
the existing top-level await, so no CommonJS/async-wrapper adaptation was needed.
The CLI help defaults to CJS with `--bytecode`; C explicitly requests supported
ESM instead. The build log reports **one bundled module**.

Crucial scope: `desktopBackend.ts` is only a dispatcher. It dynamically imports
sibling `server.mjs`, `mcp.mjs`, `handoff.mjs` and `workerHost.mjs`. Those files are
copied unchanged from the clean measured package and are not embedded or
precompiled by these flags. This comparison does not measure bytecode applied
to the full backend payload, and does not change the architecture.

## What bytecode means in this pinned version

Official, version-pinned sources:

- [Bun 1.5.0 bytecode documentation](https://github.com/oven-sh/bun/blob/bun-v1.5.0/docs/compiler/bytecode.mdx): compiled executables support both ESM and CJS; ESM module metadata lets the engine skip parsing the embedded module at runtime. The executable retains source plus bytecode. By default all nested functions in the bundle are compiled to bytecode.
- [Bun 1.5.0 executable documentation](https://github.com/oven-sh/bun/blob/bun-v1.5.0/docs/compiler/executables.mdx#bytecode-compilation): parsing and bytecode-generation work moves to build time, including bytecode optimization passes. It does not obscure source.
- The same document's **JIT policy** section explicitly retains JavaScriptCore tier-up behavior, with default scale `1`. Bytecode is not native machine code and does not disable the JIT. Native machine-code compilation is the separate experimental `--aot` mode, not tested here.

Current official pages: [bytecode](https://bun.com/docs/compiler/bytecode) and
[executables](https://bun.com/docs/compiler/executables). Retrieved copies and
Bun 1.5.0 CLI help are preserved under `.factory/nightly-bun-bytecode/`.

## Method and limitations

Script: `scripts/bench/nightly-bun/bytecode.ts --build`, then `--execute`.
Ten valid runs per variant/mode, plus one warmup each; four variants including
packaged Electron/Node baseline `4885001c`. Order rotates and reverses between
rounds. One process/connection at a time. 90 attempts: 88 valid (8 warmups + 80
measurements), two sampling-gap rejects passed on retry; zero leftover processes.
No builds, tests, app window, real data, real client config or whole-system
attribution during measurement. Exact spawned PID/start identities plus observed
descendants only. Profiles/documents are private and removed after clean shutdown.

MCP work is **initialize only**, unlike the earlier initialize-plus-ten-reads
benchmark. Server work loads the same normal fixture, waits for `/api/health`,
settles, samples, then applies one identical 21-character text update through
`/api/rpc` and polls the `.jav` file until the text is on disk (5 ms poll interval).
Save happens after the idle window, so it does not contaminate idle CPU.

Settle: 2 seconds. Fixed idle collection: 2 seconds, sampled at 100 ms; actual
first-to-last sample spans are approximately 1.91–1.99 seconds and are retained
in JSON. CPU-to-ready is the **first native CPU reading after readiness**, not an
instrumented exact boundary: median read delay is 18–24 ms, with outliers up to
220 ms. It therefore includes that small post-ready interval. Readiness latency
itself is timestamped on the MCP response/HTTP result. Slow valid runs remain in
the ranges. These are local warm-cache observations, not cold-boot claims.

## Measurements

Median [minimum–maximum], n=10 in every cell. CPU is total process CPU in ms;
footprint is macOS physical footprint, distinct from RSS. No renderer is included.

### MCP

| Metric | Node | A: measured | B: minified | C: bytecode |
| --- | ---: | ---: | ---: | ---: |
| Ready (ms) | 112.93 [100.51–228.96] | 95.32 [89.12–105.07] | 98.12 [87.49–137.12] | 96.82 [93.47–147.97] |
| Physical footprint (MiB) | 38.93 [38.89–39.09] | 40.95 [40.67–41.39] | 41.10 [40.78–41.63] | 40.84 [40.55–41.17] |
| RSS (MiB) | 107.02 [106.97–107.17] | 73.45 [72.88–73.89] | 73.39 [73.16–75.06] | 73.10 [72.88–74.16] |
| CPU at first post-ready read (ms) | 126.10 [111.60–190.07] | 121.21 [114.18–141.19] | 125.96 [112.81–183.47] | 123.77 [118.38–177.23] |
| CPU in idle window (ms) | 0.00 [0.00–0.00] | 2.35 [1.85–2.86] | 2.34 [1.40–3.30] | 2.24 [1.19–2.91] |
| Cumulative CPU through idle (ms) | 126.10 [111.60–190.07] | 132.06 [126.32–149.72] | 136.49 [122.37–189.37] | 136.40 [126.32–182.49] |

### SERVER

| Metric | Node | A: measured | B: minified | C: bytecode |
| --- | ---: | ---: | ---: | ---: |
| Ready (ms) | 214.04 [191.97–246.25] | 266.40 [242.73–490.85] | 256.85 [247.44–1226.71] | 261.72 [247.38–287.78] |
| Physical footprint (MiB) | 63.57 [63.52–63.94] | 67.39 [65.78–69.13] | 68.58 [54.58–71.47] | 67.16 [63.50–68.81] |
| RSS (MiB) | 135.66 [135.50–135.73] | 148.61 [145.33–150.75] | 150.35 [144.00–153.70] | 148.67 [147.03–150.88] |
| CPU at first post-ready read (ms) | 246.69 [220.14–302.34] | 319.74 [289.59–429.78] | 299.08 [287.44–702.56] | 311.95 [293.25–342.12] |
| CPU in idle window (ms) | 0.00 [0.00–0.00] | 2.44 [2.01–3.82] | 2.96 [1.66–3.78] | 2.93 [2.17–4.01] |
| Cumulative CPU through idle (ms) | 247.04 [220.45–302.67] | 329.54 [298.86–438.85] | 310.78 [301.11–709.17] | 323.69 [303.44–352.53] |
| RPC acknowledgment (ms) | 14.32 [12.84–20.78] | 14.15 [11.35–17.37] | 12.55 [11.22–16.79] | 12.31 [10.75–17.34] |
| Disk save (ms) | 315.47 [310.32–333.20] | 276.28 [267.50–286.06] | 273.97 [268.60–289.76] | 274.22 [268.56–288.92] |

## Binary size

Decimal MB; gzip uses the same `/usr/bin/gzip -9 -n -c` for every binary.

| Variant | Bytes | gzip bytes |
| --- | ---: | ---: |
| compile | 139,496,658 | 68,603,561 |
| minify | 139,496,658 | 68,603,507 |
| bytecode | 139,777,362 | 68,762,231 |

The Node executable is a 33,936-byte Electron loader, **not a standalone runtime**. Its Electron Framework binary is 202,455,488 bytes (85,971,359 gzip), with additional framework dependencies. The already-required Electron view remains in every app; comparing the tiny loader alone to Bun would be misleading. No binary was stripped or modified.

## Interpretation

Bytecode adds 280,704 uncompressed bytes and 158,670 gzip bytes versus A. Its
MCP startup median is 1.5 ms slower, server readiness 4.7 ms faster and save 2.1 ms
faster than A, with overlapping ranges. Minification alone also shows similarly
small, inconsistent changes. There is no convincing material bytecode benefit
for this tiny dispatcher.

Compared with Node, all three Bun variants make MCP initialization and disk saves
faster in this workload, but the Bun server becomes healthy more slowly and uses
more settled RSS/physical footprint and startup CPU. This windowless fixture is
not the earlier whole-app workload. It must not be used to infer a whole-app gain.

**Conclusion: bytecode does not change the earlier architectural conclusion or
remove the B blockers; here it precompiles only the dispatcher, not the backend.**
Phases B/C/D were not resumed. No push, installation or publication occurred.

Numeric evidence: `nightly-bun-results/bytecode-summary.json`; local raw ledger,
binaries, build output and official sources: `.factory/nightly-bun-bytecode/`.

## Validation

Typecheck and lint of the benchmark script pass. Builds and all 88 required
benchmark runs (including warmups) pass; two sampling-gap attempts were rejected
and retried, with no leftover processes.

The required existing full Node suite was attempted with `CHROME_PATH` after
measurement, not concurrently. It stalled in `teamRuntime`; only that run's owned
test process was stopped after several minutes to keep this task bounded. The
runner reported 7,335 tests, 7,330 pass, 4 fail, 1 skip, 282.14 seconds; this is
**not a complete passing suite**. Three failures match the previously reproduced
baseline fixtureServer/spawnSecurity/teamRuntime failures. The additional CLI
SIGTERM cleanup assertion passed when rerun alone on both this branch and exact
base `4885001c`; it is recorded as an unreproduced full-suite failure, not declared
pre-existing. No product source or test assertions were changed for this study.
