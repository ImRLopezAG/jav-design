# Nightly Electron view + Bun backend: phase B — blocked

A is functionally accepted. B is a locally committed, packaged and tested draft,
but the independent review does not approve it: the worker supervisor cannot
guarantee a hard memory cap, and actor/checkpoint behavior differs under Bun.
MCP measurements are complete; whole-app quick figures below are diagnostic.
C and D have not started. Nothing was pushed, installed or published.

## Architecture implemented

Nightly launches one pinned Bun 1.5.0 executable, `server/jav-backend`, with
`server`, `mcp`, `handoff`, or `worker-host` as an explicit argument. It loads the
corresponding sibling bundle. Electron retains the native UI and private IPC.
Native document imports are read and validated by the backend; Nightly's first-run
document seeding now also runs there, before DocStore opens. Production retains
Node. `--backend-runtime node` selects the Nightly fallback at build time.

The `worker-host` dispatch and supervisor are integrated and functionally tested,
but they are not evidence of enforced allocation-time memory limits.

## Package size investigation

Independent file-by-file comparison of the packaging worker's draft macOS arm64
app with the exact baseline:

| Component | Change in bytes |
| --- | ---: |
| New `Resources/server/jav-backend` | +139,496,658 |
| `server.mjs` | +21,695 |
| `mcp.mjs` | +10,184 |
| `app.asar` | +9,454 |
| `handoff.mjs` | +7,523 |
| Signature resources and manifest | +459 |
| **Total** | **+139,545,973** |

Baseline: 358,404,330 bytes. Draft B: 497,950,303 bytes. Phase A added a
144,070,482-byte compiled MCP; it is replaced by the shared backend, reducing the
app by 4,528,807 bytes. Bun 1.5 itself is approximately 138.7 MB uncompressed;
the wrapper adds approximately 0.8 MB. There is one arm64 Mach-O executable,
not a universal binary, and no source maps. The existing `mcp.mjs` remains because
the shared Bun launcher executes it; it is not a second shipped Node runtime.
The Electron runtime remains necessary for the view.

Worker-reported compressed sizes: backend gzip -9 68,603,573 bytes; app ZIP
213,764,572 bytes. No stripping or binary modification was used. Parent verified
`codesign --verify --deep --strict` on this draft. The final clean package must
be rebuilt after worker integration and measured again.

## Validation so far

Parent integration: full typecheck passes; 32 focused tests pass, including MCP
registration upgrades, actual Bun server IPC startup/shutdown, native file open,
and benchmark contracts. Worker seeding follow-up: focused tests and typecheck
pass; not yet rebuilt into a clean final app.

Real Claude Code 2.1.354 and Codex 0.177.3 each connected to `jav-backend mcp`,
discovered 72 tools, and exited 0. Configs, project, HOME and private directories
were isolated. Discovery had network denied and no model turns. Logs and scripts
are under `.factory/nightly-bun/client-check/`.

These client tests used the worker's draft app at
`<workspace>/release-nightly/mac-arm64/Jav Design Nightly.app`.
Its actual manifest is buildId
`99c595d1c55328a7ea956c2d638403a53eb9de4c3e106e97dc6eda84643cae0d`,
source commit `fba4035e6ef4593f0502bd7d74c367469cc9cd3f`, `dirty: true`.
It was built before the packaging changes were committed. It is valid evidence
of a draft smoke/client check, **not** a clean benchmark candidate.

## Still required

Worker memory enforcement; full Node/Bun suites and differences; final independent
code/security review; clean Production and Nightly builds/smokes; remaining required
checks; quiet standalone MCP measurements (10 per arm with 1 and 5 connections);
whole-app quick measurements (3 per arm, with missing cells reported after bounded
retries). C and D have not started; Windows and Linux are not verified.

## Worker review: acceptance blocker

The independent review of `61361a27` does **not approve B**. Bun's proposed host
uses a 2 ms RSS/CPU watchdog. Scheduling can delay it; memory has already been
allocated when it reacts. Adding 160 MiB of runtime allowance to a combined RSS
threshold also does not preserve V8's separate heap and stack limits. Passing an
allocation test therefore does not prove the required guarantee. The adapter now
calls this a process supervisor, rather than declaring the limit enforced.

Two bounded investigations did not supply a replacement guarantee:

- Bun 1.5 accepts `BUN_JSC_gcMaxHeapSize=33554432`, but a bounded 64 MiB array
  workload reached approximately 67 MiB of reported heap, including after explicit
  GC. `forceRAMSize`, `maxHeapSizeAsRAMSizeMultiple` and `--smol` did not cap it.
- Setting `RLIMIT_AS` to 256 MiB on this Mac failed with `ValueError: current limit
  exceeds maximum limit`. This attempted configuration is not a working cap.

The review's second finding was quadratic copying of fragmented worker messages.
The parent replaced it with one body allocation after a validated length header,
copying each byte once. Two framing tests plus four supervisor tests pass on Bun;
Node passes five with the explicitly Bun-only CPU test skipped. The allocation
probe itself is bounded to about 320 MB even if supervision fails. These tests
verify the draft mechanism; they do not resolve the high-priority limit blocker.

## Clean integrated package validation (6cf0c6eb)

The parent built and packaged macOS arm64 from clean commit
`6cf0c6eb5ffa97ca28c0acace871c9cbcdb1232f`; buildId
`d8c53fe54b077fb2d998dabc1651ece3fbfeebb4c0f37ddaa147c9bc8f6dd8c4`.
Artifact: `release-nightly/mac-arm64/Jav Design Nightly.app` in the parent worktree.
Regular-file bytes excluding symlinks: 497,925,823. The packaged smoke passed,
including persistence, quit/reopen, snapshots and zero orphan processes. A Bun
harness exercised the packaged `worker-host` with echo, transferred ArrayBuffer
(detached at sender), and clean termination. This is functional validation only.

Claude Code and Codex discovery were repeated against this exact clean artifact:
both exited 0, with no model turn and network denied. Logs:
`.factory/nightly-bun/client-check/phase-b-final-{claude,codex}.log`.

The lifecycle follow-up traced the earlier four orphan servers to the test's
`NODE_OPTIONS=--import` preload, which Bun ignores. The test now also supplies
`BUN_OPTIONS=--preload`; PID recording reaches grandchildren and cleanup works.
No server lifecycle code or assertions were changed. The worker checked the
other server-launching tests individually and reported no orphans. Its remaining
CLI/interruption failures came from its missing renderer build, so those results
are not a final parity verdict. Parent full-suite validation uses the built editor.

Parent typecheck passes. Lint passes with zero errors and 163 warnings, matching
the exact baseline warning count. The smoke helper no longer throws from finally,
so a cleanup failure cannot replace the original initialization failure.

## Parent validation update

- Full Node suite with `CHROME_PATH`: 7,361 tests, 7,357 pass, 3 fail,
  1 explicit Bun-only CPU skip; 144.71 seconds. The three failures are the same
  fixtureServer close, spawnSecurity connection reset, and teamRuntime deadline
  failures recorded against exact base `4885001c`.
- Factory evaluation: 14/14. Bundle D5: all budgets pass. Typecheck and lint pass.
- Production rebuilt at `1eeac381`, packaged and passed smoke with zero orphans.
- Consistent regular-file accounting (symlinks excluded): base 358,404,330 bytes;
  A 502,479,110; clean B 497,925,823. B adds 139,521,493 bytes versus base and
  removes 4,553,287 versus A. The one Bun executable is 139,496,658 bytes, or
  68,603,561 bytes under gzip-9 (compressed executable only, not installer size).
- Bun's three `mcpBuild.test.ts` failures also reproduce at exact base `4885001c`:
  `webMcpLaunch` deliberately requires Node's TypeScript/registerHooks loader.
  This source/web optimization is unavailable under Bun; packaged Nightly uses
  its separately verified launcher. No integrity checks were weakened to make
  these tests pass.

Bun server/core/MCP suite with Chrome and the shared-root preload: 4,785 tests,
4,778 pass, 6 fail, 1 skip, 171.24 seconds. Every failing test was rerun under Bun
at exact base `4885001c` and reproduced:

1. Three web-MCP loader tests described above.
2. `activityActor`: child stdout callbacks inherit the registration context in
   Bun, rather than the spawn context expected by this Node test. Observed actor
   sequence: human, human, agent, human, system instead of three agent entries.
3. `teamRuntime`: a 9,000-level nested checkpoint that cannot be serialized under
   Node is accepted by Bun; the expected isolation/warning does not occur.
4. `zstd`: runtime-generated compressed fixtures contain compressed/raw blocks,
   but no RLE block, failing the coverage assertion. Roundtrip assertions reached
   before that assertion passed; the other nine zstd tests passed at base.

Items 2 and 3 are unresolved runtime parity differences, not permission to
ignore them because the source already existed. The one skipped test is the
compiler's initial resource-sample test. Separate Bun interruption/cleanup tests
use the renderer build and the corrected preload. All logs remain under
`.factory/nightly-bun/`; the baseline comparison logs are `base-bun-*.log`.

## Standalone MCP measurements (complete)

Ten valid interleaved runs per runtime and connection count; one warmup per cell,
2 s fixed settle, 5 s sample window, initialize plus ten identical state reads per
client. Only exact spawned PID/start identities and their descendants were counted.
No concurrent builds, tests or browser checks. Median [minimum–maximum]:

| Metric | Connections | Electron/Node baseline | Bun B |
| --- | ---: | ---: | ---: |
| RSS total (MiB) | 1 | 122.30 [122.22–122.47] | 75.08 [74.97–76.05] |
| RSS per connection (MiB) | 1 | 122.30 [122.22–122.47] | 75.08 [74.97–76.05] |
| Physical footprint total (MiB) | 1 | 44.27 [44.16–44.33] | 42.99 [42.75–43.38] |
| Initialize per connection (ms) | 1 | 113.50 [105.00–127.00] | 101.00 [94.00–110.00] |
| Cumulative CPU total (s) | 1 | 0.1748 [0.1672–0.2018] | 0.1464 [0.1387–0.1615] |
| Settled-window CPU total (s) | 1 | 0.0031 [0.0021–0.0043] | 0.0063 [0.0052–0.0080] |
| RSS total (MiB) | 5 | 612.12 [611.77–612.39] | 377.45 [376.25–381.00] |
| RSS per connection (MiB) | 5 | 122.42 [122.35–122.48] | 75.49 [75.25–76.20] |
| Physical footprint total (MiB) | 5 | 221.54 [221.37–221.74] | 215.48 [212.47–216.19] |
| Initialize per connection (ms) | 5 | 121.50 [116.00–131.00] | 108.00 [102.00–134.00] |
| Cumulative CPU total (s) | 5 | 0.9879 [0.9484–1.0695] | 0.8141 [0.7656–0.8683] |
| Settled-window CPU total (s) | 5 | 0.0168 [0.0120–0.0199] | 0.0366 [0.0287–0.0689] |

RSS falls about 38.5%, but physical footprint only about 2.8–2.9%. Initialization
is about 11% faster. Cumulative CPU falls about 16–18%; settled-window CPU roughly
doubles, from 3.1 to 6.3 ms (one connection) and 16.8 to 36.6 ms (five connections)
over five seconds. This small absolute idle regression is reported explicitly;
there is no unqualified CPU or whole-app memory claim. Complete raw evidence:
`.factory/nightly-bun-mcp/a0c46ef388cc20c7/{plan,summary}.json`, ledger and raw samples.

## Whole-app quick measurements (diagnostic)

Three valid measured runs per arm/scenario and all warmups completed: 70 attempts,
48 valid, 22 rejected. All cleanup records report zero leftovers. Screen unlocked,
window visible at 1440×900 @1; isolated profiles/documents and bounded caffeinate.
No concurrent builds/tests/browser checks. Median [minimum–maximum]:

| Scenario | Metric | Electron/Node baseline | Bun B |
| --- | --- | ---: | ---: |
| home-idle | Nominal CPU / 30 s (s) | 1.377 [1.353–1.394] | 1.121 [1.014–1.267] |
| home-idle | Nominal footprint (MiB) | 279.9 [279.4–280.0] | 284.6 [283.3–285.5] |
| home-idle | RSS (MiB) | 705.9 [705.7–706.8] | 679.2 [675.3–679.7] |
| editor-idle | Nominal CPU / 30 s (s) | 1.073 [1.068–1.145] | 1.051 [0.940–1.139] |
| editor-idle | Nominal footprint (MiB) | 348.1 [347.4–349.0] | 346.2 [346.1–347.3] |
| editor-idle | RSS (MiB) | 766.9 [766.3–769.7] | 739.8 [738.2–741.6] |
| normal-doc | Nominal CPU / 30 s (s) | 4.527 [4.398–4.632] | 4.577 [4.302–4.646] |
| normal-doc | Nominal footprint (MiB) | 403.6 [401.9–411.5] | 411.8 [410.7–412.2] |
| normal-doc | RSS (MiB) | 790.9 [786.6–808.5] | 790.9 [785.1–792.9] |
| large-doc | Nominal CPU / 30 s (s) | 11.067 [10.997–11.228] | 11.105 [10.984–11.338] |
| large-doc | Nominal footprint (MiB) | 901.2 [897.4–902.4] | 853.2 [848.6–859.7] |
| large-doc | RSS (MiB) | 1259.8 [1258.0–1341.3] | 1272.2 [1259.4–1278.8] |
| startup | Server healthy (ms) | 573.0 [557.0–729.0] | 526.0 [496.0–536.0] |
| startup | Home ready (ms) | 873.0 [866.0–1114.0] | 892.0 [876.0–902.0] |
| save | Save acknowledgment (ms) | 357.0 [353.0–360.0] | 291.0 [290.0–301.0] |
| save | Disk save (ms) | 325.0 [321.0–325.0] | 285.0 [282.0–285.0] |

These are nominal app metrics, not a certified resource gate. Transient unknowns
were logged and bounded, but upper footprint medians are missing for some samples
(including all baseline normal-document samples), and CPU upper bounds are too
broad to establish a gain. The pinned v7 collector also still rejects an unknown
process that remains live/unreadable after two rechecks; that is stricter than the
coordinator’s requested policy. No collector or source branch was modified mid-run.
The complete nominal sample count does not resolve that accounting limitation.

Home-ready startup is 19 ms slower at the median (2.2%, overlapping ranges);
Home/normal-document nominal footprint rises 1.7%/2.0%, large-document RSS rises
1.0%, and nominal large-document CPU rises 0.3%. These small changes and the loose
bounds do not establish a meaningful whole-app improvement or regression.
Disk save improves 12.3%; acknowledgment improves 18.5%. There is no 40% claim.

Committed numeric summaries: `nightly-bun-results/phase-b-{app-quick,mcp}.json`.
Raw app plan, ledger and samples: `.factory/nightly-bun/84ccb8f570e62e9d/`.
The summary’s static scenario catalog includes MCP, but the app run explicitly
filtered it out; MCP was measured independently as documented above.

## Handoff status

A is functionally accepted. B is implemented as a local draft, tested and reviewed,
but **not approved**: hard worker memory enforcement remains unresolved after
bounded JSC and OS-limit attempts; actor/checkpoint runtime parity also remains
unresolved. The independent review’s quadratic-frame issue was fixed.
C/D, final ten-run whole-app measurements, final acceptance review, and non-macOS
packaged validation are pending. No new matrix workflow has been created yet.
No push, PR, install, release or changes to real user configurations were made.
