---
title: Nightly Bun architecture completion - Plan
type: feat
date: 2026-12-31
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Nightly Bun architecture completion - Plan

## Goal Capsule

**Objective:** Nightly users can complete their existing design, capture, agent and delivery workflows reliably, with measured startup and resource costs they can compare against the current Node-backed Nightly.

**Means:** Productize the embedded bytecode backend D and retain a narrowly isolated V8 decoder (KTD1–KTD4).

**Authority:** The requirements below preserve the invoking user's settled choices. Area contracts in `AGENTS.md`, `docs/sprints/sprint-07-distribution.md`, `docs/sprints/performance.md`, `docs/sprints/agents-chat.md` and `.claude/skills/jav-security/SKILL.md` govern unchanged behavior. Historical research is evidence, not acceptance of the final package.

**Execution profile:** Local commits only, one coherent delivery with independently committed U1–U8 units; no push, PR, install or publication. The parent orchestrates Opus low implementation workers and fresh Astra low independent code/security reviewers. This plan does not authorize children to delegate. The parent owns integration, simplification, final verification and durable residuals.

**Stop conditions:** Stop affected work on a settled-decision conflict, loss of decoder isolation, unowned benchmark lock, changed measurement inputs, user-data exposure or an unsupported native target. Report the precise gap without substituting another architecture or claiming completion. No launch-blocking product question remains.

---

## Product Contract

### Summary

Finish the Nightly Bun backend as a packaged, reversible channel implementation. Preserve the existing desktop and agent contracts, prove the isolated snapshot decoder's hard heap limit, and qualify the finished package before interpreting its performance.

### Problem Frame

The phase-B dispatcher still loads external application bundles, while experiment D demonstrates a materially faster warm backend with those bundles embedded. Neither result establishes full packaged parity. Bun's sampled RSS supervisor does not preserve the decoder's V8 heap guarantee, actor attribution and checkpoint handling differ between runtimes, and the last full Node suite was incomplete. Users need reliable save/reopen, capture and delivery behavior before a runtime improvement is credible.

### Key Decisions

- **Electron view and embedded Bun backend D** (session-settled: user-directed — chosen over Node, Electrobun and dispatcher-only packaging: measured warm D gains justify productizing it). Governs R1.
- **V8 exception only for hostile snapshot decoding** (session-settled: user-directed — chosen over Bun watchdog-as-cap: sampled memory is insufficient isolation). Governs R2–R4.
- **Production remains Electron + Node** (session-settled: user-directed — chosen over changing both channels: preserve Production stability). Governs R5.

### Requirements

**Packaging and channel behavior**

- R1. Nightly ships one Bun 1.5.0 executable containing our server, MCP, handoff and ordinary worker code, compiled with `--compile --minify --bytecode`; it does not retain duplicate external application JS for those modes.
- R2. Only hostile web snapshot decoding may execute on Electron's embedded Node, in a fresh V8 Worker with the existing independent old-generation, young-generation and stack limits.
- R3. Decoder work has no network or file operations and never executes page JavaScript; its private transport accepts only bounded opaque snapshot bytes, validated options and finite protocol replies.
- R4. Decoder crash, OOM, timeout or lost transport fails the import cleanly without partial document changes, secret output or retry in an uncapped decoder.
- R5. Backend selection is build-time only; Production retains Node and Nightly can be rebuilt explicitly with the existing Node fallback without changing document or private-data formats.

**Functional parity**

- R6. Fix Bun actor-context and checkpoint differences at their cause, preserving actor authority, private recovery, paused queues and no automatic replay of uncertain operations.
- R7. Finish the full Node suite with `CHROME_PATH` set and enumerate the full core/server/MCP Bun results; differences must be fixed or supported by exact baseline evidence and a scoped compatibility explanation.
- R8. Qualify the actual D package for the complete phase-C matrix, including handoff, exports/downloads, URL/live capture, live web frames, agents, quit-during-save and reopen/data compatibility.
- R9. Preserve upstream `143e4f357a64220dd43b3d62a90ff0fc235189ed` as integrated by `914d65e3ee6264024d520d613e4ef4cd60622879`, including the 30 s startup handling, quit-save guard and live-frame changes.

**Qualification and evidence**

- R10. Add a native phase-D matrix for macOS arm64/x64, Windows x64 and Linux arm64/x64, plus Windows arm64 when the pinned dependencies support it; each supported target compiles and proves its own bytecode package.
- R11. The new workflow supports manual dispatch and relevant path filters, uses SHA-pinned actions and read-only permissions, requires no secrets or publication, and retains artifacts briefly; the four direct Required CI dependencies and rejection of skipped/cancelled results remain intact.
- R12. Compare the final current-source Node Nightly and D with ten interleaved valid runs per scenario: startup, save, Home, normal document, 10,065 layers, MCP with one and five clients, memory, CPU and complete package size.
- R13. Investigate fresh-copy startup separately from warm runs, including the prior single observation of D about 1.37 s versus Node server about 0.82 s, without asserting true cold-start or whole-app gains from backend-only evidence.
- R14. Every local build/test/browser/app or benchmark activity respects the shared `/tmp/jav-bench.lock` directory protocol; measured batches own it exclusively for less than 45 minutes and never touch installed applications or real user data.

### Acceptance Examples

- AE1. Covers R1/R5: D initializes MCP and serves/edit/saves with external application bundles absent; a separately built Node Nightly reads the same saved document.
- AE2. Covers R2–R4: a bounded test fixture exceeds a deliberately small real V8 heap limit, emits the native OOM classification, terminates the owned worker/process, leaves Electron and Bun alive, and permits a fresh normal capture afterward.
- AE3. Covers R6/R9: an agent launched from a human action commits as agent; quitting during a failing save offers the preserved stay/retry/discard behavior, and reopening the own-folder document preserves its identity.
- AE4. Covers R10/R11: a native matrix cell either produces a verified runnable D artifact and reports its scope, or fails/records unsupported capability explicitly; building on another architecture is not qualification.
- AE5. Covers R12–R14: a second participant seeing an occupied lock starts no workload, and incomplete accounting or fewer than ten valid samples is reported as incomplete evidence.

### Scope Boundaries

No editor or `src/core/render` changes are planned; those paths belong to another lead. A tiny unavoidable integration edit requires its exact path, reason and coordination recorded before changing it. `src/core/web` protocol-only extraction is permitted. No new user-facing tools, agent permissions, remote services, persistence migration or OS sandbox product is introduced. Native providers without credentials are not falsely accredited by simulated CLI tests.

The no-I/O decoder contract covers fixed trusted code processing hostile data. It is not an OS sandbox against arbitrary malicious native code, and neither `utilityProcess` nor Node permission flags are described as one. Bun watchdogs remain, if still useful, only for ordinary backend jobs and never as R2's guarantee.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Explicit source entrypoints and resource roots.** Replace the runtime filesystem dispatcher with static mode imports and explicit worker build entrypoints. Reuse the successful adaptations in `scripts/bench/nightly-bun/embed.ts`, but move them into source/build seams instead of regex-patching generated bundles. Physical vendor/assets paths resolve relative to the packaged executable; embedded module URLs resolve workers. Keep native libSQL, vendor WASM/Tailwind files and frontend resources external and enumerated. This realizes R1; the exception is owned by KTD2.
- KTD2. **One Electron utility process per capture, one V8 Worker within it.** Electron owns a fixed host entrypoint and a fixed decoder entrypoint. Bun cannot submit paths, code, eval, argv, environment or resource-limit overrides. The host uses the existing 512 MiB old-generation, 64 MiB young-generation and 4 MiB stack limits, while `decoderPool` retains 5 s combined decode/helper work, 5 s startup, 60 s lifetime and bounded close semantics. The utility process is killed and reaped after every job; it is never reused. This keeps worker OOM outside Electron main and keeps page data out of shared worker state. Governs R2/R4.
- KTD3. **Dedicated inherited pipes plus parent-owned MessagePort.** Electron creates dedicated Bun read/write pipes alongside the existing control IPC; no listening socket or HTTP/WS endpoint is added. A per-launch random capability, delivered over the parent-only control channel, binds the pipe handshake to the current child/instance. The main process validates small headers and forwards opaque bounded payloads to the utility process through a private MessagePort, never to a renderer. Use a versioned fixed message vocabulary, monotonically scoped job IDs and one in-flight capture. Validate byte length before allocating, enforce backpressure and aggregate queued-byte limits, and reject stale/duplicate/out-of-order messages. Reuse the linear fragmented-reader pattern from `runtime/frames.ts`, not its V8 serialization: Bun and Electron must use an explicitly interoperable wire encoding. Snapshot JSON is parsed only in the capped Worker. Governs R3/R4.
- KTD4. **Fail closed without the desktop decoder.** Standalone Bun server startup and non-web functions remain usable, but snapshot-based web import/capture requires the authenticated desktop host; return a fixed unavailable result before accepting that work. Never auto-discover Node, spawn an arbitrary helper or fall back to the Bun watchdog. Production Node keeps its local V8 decoder path. For the new Bun desktop lane, worker OOM/crash/timeout/lost transport is fatal to that import, even where legacy `fallbackReasonOf` would otherwise choose v1. Ordinary supported extractor fallbacks retain their existing policy. Governs R2/R4/R5.
- KTD5. **Trusted decoder without I/O, with truthful permission claims.** Separate inert `DECODER_ERROR_CODES`, `SNAPSHOT_WORKER_TAG` and protocol types from `snapshotWorker.ts`, so Bun's pool does not pull in decoder implementation. Build-check the decoder's transitive imports: pure core plus `node:worker_threads` only, no dynamic loading, network, filesystem or process APIs. Host startup reads only fixed packaged code, uses empty environment and no profile/vendor modules. Probe Electron's actual `execArgv`/Node permission support before applying any extra restrictions, including restrictions inside the Worker; Node 24 documents non-inheritance and does not promise network denial. Unsupported flags cannot be silently treated as active protection. Governs R1–R3.
- KTD6. **Bind actor callbacks explicitly; validate checkpoints deterministically.** Capture the authoritative actor at the boundary and re-enter it in child stream/readline/completion callbacks, rather than relying on runtime-specific event-context inheritance. Validate checkpoint depth/work before recursive comparison or stringify, with a deterministic bounded traversal including map entries and pending intentions. Reuse existing depth checks where suitable and choose a documented ceiling compatible with valid document data; the 9,000-level fixture must isolate identically in both runtimes without relying on a stack overflow. Governs R6.
- KTD7. **Fresh baseline contract, immutable historical contract.** Add an explicit current-source comparison mode with exact Node and D manifests, same commit/source hash, renderer hash and Electron version. Keep the old `4885001c`/buildId checks and stored results reproducible. Freeze both artifacts and the collector before timing; source mutation or missing process accounting invalidates the affected sample. Governs R12/R13.
- KTD8. **Native proof before support claims.** Build with pinned Bun 1.5.0 on each native runner and verify bytecode execution separately from timing. Do not infer cross-target bytecode support from a successful host build or documentation. The workflow is separate from `ci.yml`, with its own all-cell result gate, so the existing Required CI contract is unchanged. Governs R10/R11.

### High-Level Technical Design

Topology and ownership (KTD1–KTD5):

```mermaid
flowchart TB
  E[Electron main: view and lifecycle] --> B[One Bun executable: server / MCP / handoff / ordinary workers]
  B -->|private bounded pipes| E
  E -->|private MessagePort| H[Fresh utility process: fixed host]
  H --> W[Fresh V8 Worker: fixed snapshot decoder]
  W --> C[Pure core snapshot functions]
  B --> A[Physical vendor binaries and assets]
```

Protocol and opaque-data flow (KTD3):

```mermaid
sequenceDiagram
  participant B as Bun decoder adapter
  participant E as Electron bridge
  participant H as Utility host
  participant W as V8 Worker
  E->>B: Parent-only session capability
  B->>E: Bound handshake and start job
  E->>H: Spawn fixed host and bind private port
  H->>W: Start fixed worker with fixed resource limits
  B->>E: Validated header and raw snapshot bytes
  E->>H: Opaque bounded payload
  H->>W: Transfer bytes
  W-->>B: Validated helper plan via host/bridge
  B->>W: Bounded helper result via bridge/host
  W-->>B: Bounded tree or fixed error via host/bridge
  E->>H: Close and reap
```

Job lifecycle (KTD2–KTD4):

```mermaid
stateDiagram-v2
  [*] --> Starting
  Starting --> Planning: authenticated and online
  Planning --> WaitingHelper: valid plan
  WaitingHelper --> Finishing: valid helper result
  Finishing --> Closing: bounded tree
  Starting --> Closing: unavailable or cancelled
  Planning --> Closing: timeout / OOM / crash / invalid
  WaitingHelper --> Closing: cancellation / lifetime / disconnect
  Finishing --> Closing: timeout / OOM / crash / invalid
  Closing --> [*]: worker terminated and utility reaped
```

Build/runtime mode decisions (R1/R2/R5):

| Channel and build | Backend/MCP/handoff | Snapshot decoder | No desktop host |
| --- | --- | --- | --- |
| Production | Existing Node bundles | Existing local V8 Worker | Existing behavior |
| Nightly explicit Node | Existing Node bundles | Existing local V8 Worker | Existing behavior |
| Nightly D | Embedded Bun executable | Fixed Electron utility + V8 Worker | Snapshot work unavailable, other backend modes usable |

### Assumptions and Execution-Time Probes

The parent has integrated `914d65e3`; implementation starts there or its descendant, not the research checkout's older tree. `desktop/server.ts` does not exist: launch/lifecycle integration is in `desktop/main.ts`, `desktop/nativeOpen.ts` and `src/server/mcpInstance.ts`. Reopen now uses `nativeFileReader` with `docsDir`/`openDocument` and `importCopy`.

Native utility-process permission behavior, per-target Bun bytecode support and available native runner labels are execution-time probes. They do not reopen R1/R2/R5 or permit unsupported claims. Missing native hardware/service access leaves a named qualification residual while other units proceed. Windows arm64 is conditional on real Bun/Electron/native-dependency support.

### Sources and Risks

`docs/research/nightly-bun-phase-b.md` owns the historical parity failures. `docs/research/nightly-bun-embedded-bytecode.md` and `nightly-bun-results/embedded-*.json` own the D/E measurements. The latter prove warm backend execution and explicit workers, not complete capture/handoff or a hard memory cap.

Version-specific external references: [Bun 1.5.0 bytecode](https://github.com/oven-sh/bun/blob/bun-v1.5.0/docs/compiler/bytecode.mdx), [Bun executables/workers](https://github.com/oven-sh/bun/blob/bun-v1.5.0/docs/compiler/executables.mdx), [Electron 44.10 utilityProcess](https://github.com/electron/electron/blob/v44.10.0/docs/api/utility-process.md), [Node 24 permissions](https://github.com/nodejs/node/blob/v24.15.0/doc/api/permissions.md). Electron utility-process documentation describes a network-capable Node process, not a sandbox; Node permissions are defense in depth. This distinction motivates KTD5.

The hard cap is V8 heap/pila, not a promise that process RSS cannot exceed that number. Bound ArrayBuffers, transport copies and outputs separately. Avoid parsing the raw snapshot in Bun, Electron main or the utility host. Transport overhead and the extra process must appear in final app accounting.

---

## Implementation Units

### U1. Embed the application backend and ordinary workers

**Goal:** Ship D through the product builder. **Requirements:** R1/R5, AE1. **Dependencies:** None; agree KTD2/KTD5 entrypoint names with U2 before parallel edits.

**Files:** `scripts/bunBackend.ts`, `scripts/build-desktop.ts`, `scripts/desktopBuild.ts`, `scripts/package-desktop.ts`, `src/server/desktopBackend.ts`, `src/server/channelHome.ts`, `src/server/mcpInstance.ts`, `src/server/storage/docSerializer.ts`, `src/server/registries/compilerWorker.ts`, `src/server/registries/compiler.ts`, `src/server/runtime/workerHost.ts`; new source worker entrypoints/resource-root helper as needed in their existing areas. Tests: `tests/scripts/bunBackend.test.ts`, `tests/scripts/desktopBuild.test.ts` (add if absent), `tests/server/desktopBackend.test.ts` (new), `tests/server/channelHome.test.ts`, `tests/server/storage/docSerializer.test.ts`, registry compiler tests.

**Approach:** Implement KTD1 using static imports and build entrypoints. Extract serializer/registry/watchdog string workers into reusable source modules where required. Preserve Node source/package paths. Extend build identity with explicit embedding/bytecode and decoder exception metadata, keeping existing manifest readers version-aware. Delete duplicate application bundles only from D output after embedded smokes pass. Own all build-file edits; U2 supplies fixed host/decoder entrypoint contracts.

**Patterns:** Existing `runtimeManifest`, `packagedServerLaunch`, `packagedMcpLaunchFor`, `packageCodeRuntime`, `packageRegistryRuntime`, and experiment `embed.ts`.

**Test scenarios:**

1. D server/MCP/handoff modes load with external server/MCP/handoff/ordinary-worker JS absent; unknown modes fail without importing arbitrary paths.
2. Serializer bytes/hash/snapshot and registry React output match Node, including large strings, transfer detachment, cancellation and worker failure.
3. Resources resolve after moving a package to an arbitrary path, with spaces, without the source checkout.
4. Wrong Bun version or crossed build target fails explicitly; Production rejects Bun and explicit Node Nightly retains its launch manifest.
5. Package inventory shows one Bun executable, no duplicate application implementation and only the documented Electron decoder exception/vendor files.

**Verification:** Real package smoke plus bytecode-hit coverage for each embedded application mode/worker; unit tests alone do not prove embedding. Update distribution/performance/architecture documentation with the final boundaries.

### U2. Add the private Electron decoder host

**Goal:** Restore strict decoder heap limits without moving other backend work to Node. **Requirements:** R2–R5, AE2. **Dependencies:** U1 entrypoint/resource contract; integration can proceed before U1 final package.

**Files:** New `desktop/decoderBridge.ts`, `desktop/decoderHost.ts`, `src/server/runtime/decoderTransport.ts`, `src/server/web/decoderProtocol.ts`; modify `desktop/main.ts`, `src/server/main.ts`, `src/server/web/decoderPool.ts`, `src/server/web/snapshotWorker.ts`, `src/server/web/extractV2.ts`, `src/server/web/importer.ts`, live-extraction call sites. Tests: new `tests/desktop/decoderBridge.test.ts`, `tests/server/runtime/decoderTransport.test.ts`; existing `tests/server/web/decoderPool.test.ts`, `decoderPool.lane.test.ts`, `extractV2.test.ts`, `importer.v2.test.ts`; new `scripts/check-desktop-decoder.ts`. U1 owns build-file integration.

**Approach:** Implement KTD2–KTD5 using the existing `DecoderPool` job lifecycle and error catalogue. Separate protocol constants from implementation imports, inject the Bun bridge at server composition, and preserve the Node default. Bound both directions before allocating or parsing. Authenticate only the exact owned child/instance. Clean up on every terminal path and on parent/Bun exit.

**Execution note:** First prove a real small-limit V8 OOM in the packaged Electron utility/Worker arrangement. Use a fixed test-only bounded allocation fixture, an outer deadline and owned-process cleanup; never expose this fixture as a product mode or allocate until host exhaustion.

**Test scenarios:**

1. Covers AE2: finite allocation exceeds a small configured test heap, reports real `ERR_WORKER_OUT_OF_MEMORY`, preserves app/backend responsiveness and allows the next fresh job.
2. Valid 32 MB input boundary and lane/non-lane outputs preserve existing limits; over-limit declarations fail before body allocation.
3. Fragmented headers/bodies, unknown version/opcode, wrong capability, stale job, duplicate response and queue overflow terminate the affected job with fixed errors.
4. Busy worker timeout, helper wait, cancellation, worker crash, utility crash and pipe disconnect settle once and leave no owned descendants; no partial import or uncapped/v1 retry follows resource failure.
5. A webpage or MCP/agent request has no route to the bridge; payload fields cannot select module, eval, argv, environment or limits.
6. Build dependency checks establish no decoder I/O APIs; native instrumentation shows no new requests, user-file reads, raw snapshot logs or canaries in error output.
7. Standalone Bun retains non-web functionality and explicitly rejects snapshot work without a verified host; Production Node retains its existing path.

**Verification:** Native harness records Electron/Node version, actual limits, OOM origin, timeout, cleanup and survival. Mock bridge tests cover framing/lifecycle but cannot accredit V8 enforcement. Update security skill, area docs, AGENTS and architecture tests if the boundary changes.

### U3. Fix runtime parity at actor and persistence boundaries

**Goal:** Make actor attribution and recovery deterministic across Node/Bun. **Requirements:** R6/R7, AE3. **Dependencies:** None; do not edit U1/U2 build seams.

**Files:** `src/server/agents/activityActor.ts`, `src/server/agents/runner.ts`, `src/server/agents/teamStorage.ts`, `src/server/agents/checkpointRecovery.ts` and a bounded validation helper if needed. Tests: `tests/server/agents/activityActor.test.ts`, `teamRuntime.test.ts`, `chatRecovery.test.ts`, `checkpoints.test.ts`, `runner.test.ts`; `tests/core/compress/zstd.test.ts` only for deterministic fixture coverage.

**Approach:** Apply KTD6 at actual callback registration/execution boundaries. Validate before read-time comparison and before save-time serialization, preserving the last valid private record and isolated-slot accounting. Replace runtime-produced zstd coverage assumptions with fixed valid fixtures if necessary; retain all decode/roundtrip assertions. Do not weaken MCP trust checks to emulate Node-only `registerHooks` under Bun.

**Test scenarios:**

1. Child stdout/readline/exit events launched by a human action commit as agent in both runtimes; concurrent human work stays human and system signature stays system.
2. The 9,000-level checkpoint isolates before publication under both runtimes; boundary-valid data survives read/save/reopen.
3. Invalid checkpoint or pending-intention depth, cycles or unsupported shape cannot overwrite the last valid record; another valid team still loads and isolated slots remain occupied.
4. Paused recovery and uncertain-operation no-replay remain unchanged.
5. Fixed compressed/raw/RLE fixtures test actual decoder branches independently of the host encoder's block choices.

**Verification:** Focused parity tests followed by R7's full suites. Any intentionally unsupported Node web-MCP loader test needs exact runtime/loader evidence and separate packaged Bun MCP proof, not a blanket skip.

### U4. Preserve merged startup, quit and reopen behavior

**Goal:** Protect the upstream lifecycle fixes under Bun. **Requirements:** R8/R9, AE3. **Dependencies:** Integrated `914d65e3`, U1/U2 for packaged proof.

**Files:** `desktop/main.ts`, `desktop/startup.ts`, `desktop/quitGuard.ts`, `desktop/nativeOpen.ts`, `src/server/quitIpc.ts`, `src/server/nativeFileReader.ts`, `src/server/storage/documents.ts`; tests `tests/desktop/startup.test.ts`, `quitGuard.test.ts`, `tests/server/nativeFileReader.test.ts`, `tests/server/storage/documents.test.ts`, plus the existing native-open test seam or a new `tests/server/nativeOpen.test.ts`.

**Approach:** Reuse upstream implementations, fixing only runtime/integration regressions. Add missing own-folder reopen coverage through the actual backend native-open handler. Coordinate shared `desktop/main.ts` edits after U2 rather than overlapping them.

**Test scenarios:**

1. Server startup uses the merged 30 s contract and identity diagnostics; unrelated/stale renderer or preview iframe navigation does not satisfy/invalidate readiness incorrectly.
2. Own-folder file opens the existing id; `importCopy` creates a copy, and foreign paths retain protected import behavior.
3. Quit during pending save waits for documents and chat; failure offers stay/retry/discard, retry persists without replaying ops, and forced close remains explicit.
4. Stale flush replies/disconnects cannot grant successful save; another document's independent write still completes.
5. Reopen after graceful quit preserves document revision/content, active identity and private-history compatibility in both runtime builds.

**Verification:** Existing unit tests plus real packaged lifecycle scenarios. No editor changes are required by this unit.

### U5. Make phase-C harnesses prove the actual package

**Goal:** Accredit D's full user-visible feature matrix. **Requirements:** R7–R9. **Dependencies:** U1–U4.

**Files:** `scripts/smoke-desktop-packaged.ts`, `scripts/check-desktop-editor-flows.ts`, `scripts/check-desktop-downloads.ts`, `scripts/check-desktop-capture.ts`, `scripts/check-desktop-channels.ts`, `scripts/benchmark/desktopSession.ts`, `scripts/check-browser-import.ts`; related `tests/scripts/` harness tests and new manifest-launch coverage where absent. Evidence in `docs/research/nightly-bun-completion.md` (new) and ignored `.factory/nightly-bun-final/`.

**Approach:** Audit every harness for `electron .`, Production paths, `process.execPath` and external `mcp.mjs` assumptions. Select the exact packaged launcher via manifest and verify artifact/process/renderer identity. In particular, editor-flows currently hardcodes MCP JS and downloads currently runs hidden development Electron; both need packaged/channel selection. Exercise the phase-C rows in the Verification Contract using synthetic documents, private directories, profiles and simulated credentials only.

**Test scenarios:**

1. Harness rejects a mismatched package/runtime/channel and refuses an external JS fallback for D MCP.
2. Export/download evidence comes from the D package and reaches the requested temporary disk destination; direct unauthorized links remain rejected.
3. Handoff performs actual context/assets/comparison with an isolated fixture repository and human-only acceptance boundaries intact.
4. URL/live capture and web-frame interact/capture/Esc/reopen preserve source state, network restrictions and one-undo semantics.
5. Claude/Codex tool discovery plus simulated full turns prove launch/stop/queue/recovery and actor behavior; report real-provider turns separately if absent.

**Verification:** Complete Node/Bun suite ledger and package feature matrix with exact command, artifact, OS/arch, result and evidence path for every row. Visual inspection of captured app/browser states is required; a source harness pass is insufficient.

### U6. Add native platform qualification workflow

**Goal:** Make phase-D builds reproducible on native targets. **Requirements:** R10/R11, AE4. **Dependencies:** U1/U2/U5 harness interfaces.

**Files:** New `.github/workflows/nightly-bun.yml`; `scripts/desktop-config.ts`, `scripts/package-desktop.ts`, `scripts/desktop-matrix.ts` if its existing matrix needs metadata; `tests/scripts/ci/workflow.test.ts`, new `tests/scripts/ci/nightlyBunWorkflow.test.ts`; distribution docs.

**Approach:** Implement KTD8 with explicit OS/architecture cells and native platform checks. Use manual dispatch and relevant pull-request path filters covering backend/core/desktop/build/dependencies/workflow inputs. Preserve `ci.yml`'s four direct required jobs. Pin all third-party actions to audited full SHAs, pin Bun to 1.5.0, use no write permissions/credentials/publish step, bound job time and keep artifacts seven days. Each cell records native bytecode smoke, package integrity and feature-proof level; unsupported Windows arm64 is explicit rather than a false green cell.

**Test scenarios:**

1. Workflow policy catches mutable action references, write permissions, secrets/publishing, missing native architecture checks and bypassed result aggregation.
2. Each supported runner builds D and validates server/MCP/worker execution from that same target artifact, including the Electron decoder proof where the native harness supports it.
3. Missing native dependency, unsupported bytecode or cancelled/skipped expected cell prevents the matrix's success claim.
4. Existing Required CI names, direct dependency set and failure semantics remain unchanged.

**Verification:** Actionlint and workflow policy tests locally; native run results are separate evidence and may remain unexecuted in this local-only task. No remote dispatch/push is implied by writing the workflow.

### U7. Measure final packages with exclusive accounting

**Goal:** Produce a fair current-source comparison and explain fresh-copy startup. **Requirements:** R12–R14, AE5. **Dependencies:** U1–U5 and simplification/review fixes; U6 native results do not block the local macOS measurement.

**Files:** `scripts/bench/nightly-bun/{contract,manifest,plan,run,measure,mcpBench,v7,bytecode}.ts`; new shared directory-lock helper under `scripts/benchmark/` and matching `tests/scripts/` tests; existing benchmark contract tests; new `nightly-bun-results/final-*.json`, research/performance documentation.

**Approach:** Implement KTD7 without weakening historical checks. Acquire the shared lock using atomic mkdir and an ownership record containing thread, PID/start identity and timestamp. Existing v7 uses an exclusive file at the same path: give its inner lock an owned alternate filename or use an explicit already-owned adapter, leaving the pinned v7 source untouched. Never remove someone else's lock. If a lock exists, start no build/test/browser/app. Batch work below 45 minutes, stop owned workloads and release only after cleanup; resume from immutable plans/ledgers.

Build Node fallback and D from the same frozen merged sources with identical renderer, preserve both before timing, and record all manifests/hashes/runtime versions. Use existing v7 ownership and upper-bound accounting. Measure ten valid interleaved samples per requested scenario with identical fixtures, warmups, settling and windows. Record rejected attempts and cleanup. Keep startup/save/MCP and app totals distinct. Report physical footprint separately from RSS and startup CPU separately from settled CPU. Count the decoder host and ordinary worker processes when active.

Fresh-copy investigation uses repeated isolated copies and separately instrumented starts to distinguish pre-entry runtime/loading, signature/quarantine/cache state, server readiness and renderer readiness. Do not flush machine caches or change security settings. Record state and unexplained residuals rather than declaring a causal fix from timing alone. Count complete regular-file package payload and compressed distribution separately from the Bun executable; do not compare a tiny Node launcher to Bun while omitting Electron.

**Test scenarios:**

1. Existing file/directory/symlink at the lock path prevents acquisition; failed cleanup cannot delete a foreign replacement, and owned cleanup is idempotent.
2. Current comparison rejects source/renderer/Electron drift, while historical manifest cases remain unchanged.
3. Alternate v7 inner lock cannot bypass outer ownership; interrupted batches leave a recoverable ledger and zero owned workload processes.
4. Unknown/unreadable processes retain v7 bounds and rejection policy; missing bounds or insufficient samples block quantified gain claims.
5. MCP one/five connection measurements include exact spawned identities/descendants and report per-client as well as totals.

**Verification:** Ten valid samples per cell, raw ledger, ranges/medians, complete ownership/cleanup receipts and explicit residuals. No percentage improvement target is invented; acceptance is complete and honest measurement of the selected design, including regressions.

### U8. Simplify, independently review and close evidence

**Goal:** Leave a coherent local change with explicit qualification limits. **Requirements:** R1–R14. **Dependencies:** U1–U7.

**Files:** Touched implementation seams only where review finds a concrete defect; `AGENTS.md`, `TASKS.md`, `.claude/skills/jav-security/SKILL.md`, `docs/sprints/{sprint-07-distribution,performance,agents-chat,architecture-tree}.md`, `docs/research/nightly-bun-completion.md`.

**Approach:** Remove abandoned dispatcher/probe paths and duplicated adapters, preserving historical benchmark reproducibility. Parent requests fresh independent code and security reviews against reachable exact commits with the original contract and evidence. Fix findings in focused commits, rerun affected checks, then run required final verification. Record completed task items with commits and keep residuals separate from passed evidence.

**Test scenarios:** Existing focused tests cover any review fix; repeat package proof or measurement only when changed behavior/artifact identity invalidates it.

**Verification:** No unresolved high-severity correctness/security findings, no unowned processes, no real data changes, no generated/private artifacts committed. Native platforms or provider paths not run remain explicitly unqualified. Final report gives full local SHAs, evidence paths and remaining risks without a release/approval claim.

---

## Verification Contract

All execution below observes R14, including prerequisites and cleanup. This planning task runs none of it. Read-only review and plan commits do not need the workload lock.

| Gate | Concrete evidence | Passing boundary |
| --- | --- | --- |
| Static and full Node | `npm run typecheck`, `npm test`, configured absolute `CHROME_PATH`, existing shared-root preload, complete terminal TAP totals | Suite finishes; every failure/skip is accounted for; timeout without totals is incomplete |
| Bun core/server/MCP | Full enumerated core/server/MCP test set on pinned Bun with Chrome and `tests/helpers/freezeSharedRoots.ts` equivalent | No unresolved actor/checkpoint defect; exact baseline evidence and supported-path proof for any runtime-only incompatibility |
| Build/package | `npm run build`, both Nightly backends, Production regression package, packaged smoke | Exact identity, resources, signed/verified artifacts and no application JS duplication in D |
| Decoder | `scripts/check-desktop-decoder.ts` native package harness | Real V8 heap OOM, timeouts, app survival, cleanup and no secret output; bounded allocation independent of failure mechanism |
| MCP and agents | `scripts/smoke-mcp.ts`, package MCP/handoff smoke, simulated CLI full turns, Claude/Codex isolated discovery | Catalog/permissions/actor/cancel/recovery parity; no claim of real model turns from discovery |
| Exports/downloads/handoff | Package-selected editor flows/downloads/channels, React export build and isolated handoff fixture | HTML/React/theme/JAV/image/PDF/presentation/download/context/assets/comparison reach intended temporary outputs |
| Capture/browser/live frames | Package-aware `check-desktop-capture.ts` including `--web-frame`, browser session/navigation/inspector/full-page/fidelity paths; `check-web-capture.ts`, `check-live-capture.ts`, `check-browser-import.ts` | Integrity, existing budgets and real native behavior; no fallback treated as v2 completion |
| Save/reopen | Package lifecycle harness and `tests/desktop/quitGuard.test.ts`, storage/native-open regressions | Slow/failing saves, stay/retry/discard, independent writes, history, own-folder identity, cross-runtime reopen |
| Visual/browser proof | `scripts/ui-shots.ts` applicable Home/editor/agent/capture states plus inspected native captures | Actual output reviewed; simulated UI shots are distinguished from native capture proof |
| CI policy | Actionlint, dependency audit, `tests/scripts/ci/*.test.ts`, existing required jobs | Four direct Required CI dependencies unchanged; matrix has explicit native result accounting |
| Measurement | U7 frozen manifests, v7 raw samples, ledger and numeric summaries | Ten interleaved valid runs per scenario with accounting limits and regressions disclosed |

Phase-C rows also include Home/Recents/projects/kits, create/open/edit/undo/redo/save, multi-document navigation, library/resources, code/registry workers, document history, native file actions, window reconnect and graceful/crash recovery. Reuse existing harness coverage and add only missing package-bound assertions. Preserve read-only/agent/human-only handoff and capture boundaries throughout.

The earlier Node failures (`fixtureServer` close, `spawnSecurity` reset, `teamRuntime` deadline), three Bun web-MCP loader failures and zstd fixture difference are investigation inputs, not preapproved waivers. Finish the suite on the final tree. Baseline comparisons must name exact commits, runtime, fixtures and complete logs. Report unsupported Node loader optimizations separately from Bun's packaged MCP functionality.

---

## Definition of Done

The implementation is complete locally when R1–R9 and R14 have passing evidence, the R10/R11 workflow is implemented and locally validated, and R12/R13 have complete final measurements with limitations intact. Remote native runs unavailable under the local-only scope are named outstanding qualification, never silently credited. No package is described as fully cross-platform qualified until those native cells have run.

Each unit has a focused local commit, its stated tests/proofs and documentation updates. The final tree has completed required typecheck/full-suite runs, package/browser/app proof, independent code and security review, and removal of abandoned production experiments. The parent retains exact commit and artifact identities and records unresolved native/provider/accounting issues durably. Installed apps, real documents, credentials and other participants' processes remain untouched.
