import { test } from "node:test";
import assert from "node:assert/strict";
import { ARMS, BASELINE_BUILD_ID, BASELINE_COMMIT, BATCH, CURRENT_SCENARIOS, RUNS, SCENARIOS, contractDigest } from "../../../../scripts/bench/nightly-bun/contract.ts";
import { rebindArm } from "../../../../scripts/bench/nightly-bun/freshCopy.ts";
import { packageSize, parseArgs, parseLock, schedule, verifyV7 } from "../../../../scripts/bench/nightly-bun/plan.ts";
import { checkBaseline, checkCandidate, checkCurrentPair, expectedFor, mcpCommand, parseRuntime, type BuildIdentity } from "../../../../scripts/bench/nightly-bun/manifest.ts";
import { reduceMcpClient, reduceMcpWindow, reduceSave, reduceStartup, splitFrames, summarize, type LedgerEntry } from "../../../../scripts/bench/nightly-bun/measure.ts";
import { caffeinateArgs, completeness, fitsBatch, nextSlots, parseExpect, planHash } from "../../../../scripts/bench/nightly-bun/run.ts";

const D = { baseline: "/b", out: "/o", v7: "/v" };
const base: BuildIdentity = { schema: 1, buildId: BASELINE_BUILD_ID, channel: "nightly", sourceHash: "s", commit: BASELINE_COMMIT, dirty: false, electron: "44.10.0", hashes: { editor: "E" } };
const candOf = (mcp: "node" | "bun"): BuildIdentity => ({ ...base, buildId: "c", commit: "y", runtime: mcp === "bun" ? { server: "node", mcp, bun: "1.5.0", mcpBinary: "server/jav-mcp" } : { server: "node", mcp, bun: null, mcpBinary: "server/mcp.mjs" } });
const candB = (rt: "bun" | "node"): BuildIdentity => ({ ...base, buildId: "cb", commit: "3b8e8825", runtime: rt === "bun"
  ? { server: "bun", mcp: "bun", handoff: "bun", bun: "1.5.0", backendBinary: "server/jav-backend", mcpBinary: "server/jav-backend", mcpArgs: ["mcp"] }
  : { server: "node", mcp: "node", handoff: "node", bun: null, backendBinary: null, mcpBinary: "server/mcp.mjs", mcpArgs: [] } });
const rt = (id: BuildIdentity) => { const r = parseRuntime(id.runtime).runtime; assert.ok(r); return r; };
const fsOk = { lstat: () => ({ isFile: () => true, isSymbolicLink: () => false, mode: 0o755 }) };
const APP = "/x/Jav Design Nightly.app";

test("orden interleavado: brazos seguidos en cada celda, alternando quién va primero", () => {
  for (const [stage, reps] of [["quick", RUNS.quickPerCell], ["final", RUNS.finalPerCell]] as const) {
    const s = schedule(stage, 7);
    assert.equal(s.length, (RUNS.warmupPerCell + reps) * SCENARIOS.length * ARMS.length);
    for (let i = 0; i < s.length; i += 2) { assert.equal(s[i]!.scenario, s[i + 1]!.scenario); assert.notEqual(s[i]!.arm, s[i + 1]!.arm); }
    assert.notEqual(s.find((x) => x.round === 0)!.arm, s.find((x) => x.round === 1)!.arm);
  }
  assert.deepEqual(schedule("quick", 1), schedule("quick", 1));
  assert.ok(schedule("quick", 1, ["mcp-5"]).every((x) => x.scenario === "mcp-5"));
});

test("contrato: escenarios pedidos y huella estable", () => {
  for (const id of ["home-idle", "editor-idle", "normal-doc", "large-doc", "startup", "save", "mcp-1", "mcp-5"]) assert.ok(SCENARIOS.some((s) => s.id === id), id);
  assert.equal(contractDigest(), contractDigest());
});

test("fase explícita y manifiesto real de la fase A (build-desktop.ts · runtime)", () => {
  const b = checkBaseline("/b", base);
  assert.ok(b.arm); assert.equal(b.arm!.runtime.mcpBinary, "server/mcp.mjs");
  assert.ok(checkBaseline("/b", { ...base, commit: "x" }).problems.length);
  assert.match(checkCandidate(APP, candOf("bun"), base, undefined, fsOk).problems[0]!, /--phase/);
  const a = checkCandidate(APP, candOf("bun"), base, "A", fsOk);
  assert.ok(a.arm); assert.equal(a.arm!.mcpPath, `${APP}/Contents/Resources/server/jav-mcp`);
  assert.ok(checkCandidate(APP, candOf("node"), base, "A", fsOk).problems.some((p) => p.includes("fase A")));
  assert.ok(checkCandidate(APP, candOf("bun"), base, "B", fsOk).problems.some((p) => p.includes("fase B")));
  assert.ok(checkCandidate(APP, { ...candOf("bun"), runtime: undefined }, base, "A", fsOk).problems.some((p) => p.includes("manifiesto")));
  assert.ok(checkCandidate(APP, { ...candOf("bun"), electron: "45.0.0" }, base, "A", fsOk).problems.some((p) => p.includes("Electron")));
  assert.ok(checkCandidate(APP, { ...candOf("bun"), hashes: { editor: "F" } }, base, "A", fsOk).problems.some((p) => p.includes("renderer")));
  assert.ok(checkCandidate(APP, candOf("bun"), base, "A", { lstat: () => ({ isFile: () => true, isSymbolicLink: () => true, mode: 0o755 }) }).problems.length);
  assert.ok(checkCandidate(APP, candOf("bun"), base, "A", { lstat: () => ({ isFile: () => true, isSymbolicLink: () => false, mode: 0o644 }) }).problems.some((p) => p.includes("ejecutable")));
  assert.ok(parseRuntime({ server: "node", mcp: "bun", bun: null, mcpBinary: "server/jav-mcp" }).problems.length);
  assert.ok(parseRuntime({ server: "node", mcp: "bun", bun: "1.5.0", mcpBinary: "server/mcp.mjs" }).problems.length);
  assert.ok(parseRuntime({ server: "node", mcp: "bun", bun: "1.5.0", mcpBinary: "../../x" }).problems.length);
  assert.ok(parseRuntime({ server: "bun", mcp: "bun", bun: "1.5.0", mcpBinary: "server/jav-mcp" }).problems.length);
  assert.ok(parseRuntime({ server: "node", mcp: "node", bun: null, mcpBinary: "server/mcp.mjs", extra: 1 }).problems.length);
  assert.deepEqual(parseRuntime({ server: "node", mcp: "node", bun: null, mcpBinary: "server/mcp.mjs" }).problems, []);
});

test("procesos esperados y lanzamiento del MCP como packagedMcpLaunchFor", () => {
  const exe = `${APP}/Contents/MacOS/Jav Design Nightly`, res = `${APP}/Contents/Resources`;
  const e = expectedFor({ exe, runtime: rt(candOf("bun")) });
  assert.equal(e[0]!.minCount, 2); assert.ok(e[0]!.name.test("Jav Design Nightly")); assert.ok(e[1]!.name.test("Jav Design Nightly Helper (Renderer)"));
  assert.throws(() => expectedFor({ exe, runtime: { ...rt(candOf("bun")), server: "bun" } }));
  const prof = { JAV_PORT: "5000", JAV_PRIVATE_DIR: "/t/private", JAV_EXPORT_ROOT: "/t/exports", JAV_DOCS_DIR: "/t/docs", JAV_ALLOW_DEBUG: "1" };
  const n = mcpCommand({ exe, runtime: rt(candOf("node")), mcpPath: `${res}/server/mcp.mjs` }, prof, "/t/home", "x");
  assert.equal(n.file, exe); assert.deepEqual(n.args, [`${res}/server/mcp.mjs`]); assert.equal(n.env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(n.env.HOME, "/t/home"); assert.equal(n.env.JAV_PRIVATE_DIR, "/t/private"); assert.equal(n.env.JAV_EXPORT_ROOT, "/t/exports"); assert.equal(n.env.JAV_ALLOW_DEBUG, undefined);
  assert.throws(() => mcpCommand({ exe, runtime: rt(candOf("node")), mcpPath: `${res}/server/mcp.mjs` }, { JAV_PORT: "1" }, "/t/home", "x"), /JAV_PRIVATE_DIR/);
  const m = mcpCommand({ exe, runtime: rt(candOf("bun")), mcpPath: `${res}/server/jav-mcp` }, prof, "/t/home", "x");
  assert.equal(m.file, `${res}/server/jav-mcp`); assert.deepEqual(m.args, []); assert.equal(m.env.ELECTRON_RUN_AS_NODE, undefined); assert.equal(m.env.JAV_PORT, "5000");
  assert.throws(() => mcpCommand({ exe, runtime: rt(candOf("bun")), mcpPath: `${res}/server/mcp.mjs` }, prof, "/t/home", "x"));
});

test("fase B (3b8e8825): jav-backend compartido con modo en argv; A y base exacta siguen válidas", () => {
  const exe = `${APP}/Contents/MacOS/Jav Design Nightly`, res = `${APP}/Contents/Resources`;
  const b = checkCandidate(APP, candB("bun"), base, "B", fsOk);
  assert.deepEqual(b.problems, []); assert.equal(b.arm!.mcpPath, `${res}/server/jav-backend`);
  assert.deepEqual(rt(candB("node")), { schema: "B", server: "node", mcp: "node", bun: null, mcpBinary: "server/mcp.mjs", mcpArgs: [], backendBinary: null });
  assert.ok(checkCandidate(APP, candB("bun"), base, "A", fsOk).problems.some((p) => p.includes("esquema")), "B no pasa por A");
  assert.ok(checkCandidate(APP, candOf("bun"), base, "B", fsOk).problems.some((p) => p.includes("esquema")), "A no pasa por B");
  assert.ok(checkCandidate(APP, candB("node"), base, "B", fsOk).problems.some((p) => p.includes("server=bun")));
  assert.ok(checkBaseline("/b", base).arm);
  const r = candB("bun").runtime!;
  for (const bad of [{ ...r, mcp: "node" }, { ...r, handoff: "node" }, { ...r, mcpArgs: [] }, { ...r, mcpArgs: ["--mode", "mcp"] }, { ...r, backendBinary: "server/jav-mcp" }, { ...r, mcpBinary: "server/mcp.mjs" }, { ...r, bun: null }, { ...r, extra: 1 }])
    assert.ok(parseRuntime(bad).problems.length, JSON.stringify(bad));
  assert.ok(parseRuntime({ ...candB("node").runtime!, mcpArgs: ["mcp"] }).problems.length);
  const m = mcpCommand({ exe, runtime: rt(candB("bun")), mcpPath: `${res}/server/jav-backend` }, { JAV_PORT: "5000", JAV_PRIVATE_DIR: "/t/p", JAV_EXPORT_ROOT: "/t/e", JAV_DOCS_DIR: "/t/d" }, "/t/home", "x");
  assert.equal(m.file, `${res}/server/jav-backend`); assert.deepEqual(m.args, ["mcp"]); assert.equal(m.env.ELECTRON_RUN_AS_NODE, undefined);
  const e = expectedFor({ exe, runtime: rt(candB("bun")) });
  assert.ok(e.some((x) => x.name.test("jav-backend") && !x.minCount));
  assert.ok(e.some((x) => x.name.test("Jav Design Nightly") && !x.minCount), "la shell ya no comparte ejecutable con el servidor");
  assert.equal(expectedFor({ exe, runtime: rt(candB("node")) })[0]!.minCount, 2);
});

test("reductores de arranque, guardado y MCP fallan cerrados", () => {
  assert.deepEqual(reduceStartup({ launch: 0, root: 10, health: 300, page: 200, barrier: 900 }), { ok: true, rootMs: 10, healthMs: 300, pageMs: 200, homeReadyMs: 900 });
  assert.equal(reduceStartup({ launch: 0, root: 10, page: 200, barrier: 900 }).ok, false);
  assert.equal(reduceStartup({ launch: 0, root: 10, health: 5, page: 200, barrier: 900 }).ok, false);
  assert.deepEqual(reduceSave(100, 150, 400), { ok: true, saveMs: 300, ackMs: 50 });
  assert.equal(reduceSave(100, 150, undefined).ok, false);
  assert.deepEqual(reduceMcpClient({ spawnAt: 0, initAt: 80, callsOk: 10, callErrors: 0 }), { ok: true, initMs: 80 });
  assert.equal(reduceMcpClient({ spawnAt: 0, initAt: 80, callsOk: 9, callErrors: 1 }).ok, false);
  assert.deepEqual(splitFrames('{"id":1,"result":{}}\n{"id"'), { frames: [{ id: 1, result: {} }], rest: '{"id"' });
  assert.throws(() => splitFrames("hola\n"));
  const u = (pid: number, mb: number) => ({ pid, startUs: 1, footprint: mb * 1048576, resident: mb * 1048576, userNs: 0, systemNs: 0 });
  const tick = (atMs: number, extra = {}) => ({ atMs, members: [{ pid: 1, startUs: 1 }, { pid: 2, startUs: 1 }], usage: [u(1, 10), u(2, 20)], ambiguous: 0, errors: 0, ...extra });
  const w = reduceMcpWindow([tick(0), tick(100), tick(200)], 2, 100);
  assert.ok(w.ok && w.rssMiB.median === 30 && w.processes === 2);
  assert.equal(reduceMcpWindow([tick(0), tick(100, { ambiguous: 1 })], 2, 100).ok, false);
  assert.equal(reduceMcpWindow([tick(0), tick(500)], 2, 100).ok, false);
  assert.equal(reduceMcpWindow([tick(0), tick(100, { usage: [u(1, 10)] })], 2, 100).ok, false);
});

test("resumen y reintentos", () => {
  const e = (slot: number, arm: "baseline" | "candidate", v: number, valid = true): LedgerEntry => ({ slot, round: 1, arm, scenario: "home-idle", warmup: false, valid, reasons: [], metrics: { rssMedianMiB: v } });
  const rows = summarize([e(0, "baseline", 100), e(1, "candidate", 60), e(2, "baseline", 100), e(3, "candidate", 60), e(4, "candidate", 1, false)], 2);
  assert.equal(rows[0]!.change, -0.4);
  assert.equal(summarize([e(0, "baseline", 100), e(1, "candidate", 60)], 2)[0]!.change, null);
  const order = schedule("quick", 1, ["home-idle"]);
  const ledger = order.map((slot, i) => ({ ...e(i, slot.arm, 1, i !== 0), round: slot.round, warmup: slot.warmup }));
  const next = nextSlots(order, ledger);
  assert.equal(next.length, 1); assert.equal(next[0]!.index, order.length); assert.equal(next[0]!.slot.arm, order[0]!.arm);
  const independent = order.map((slot, i) => ({ ...e(i, slot.arm, 1), ...slot, valid: !(slot.arm === "baseline" && (slot.round === 1 || slot.round === 2)) }));
  const first = independent.find(x => x.arm === "baseline" && x.round === 1)!;
  for (let i = 0; i < 3; i++) independent.push({ ...first, slot: order.length + i });
  const remaining = nextSlots(order, independent);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]!.slot.round, 2, "agotar una ronda no consume los reintentos de otra");
});

test("argumentos, bloqueo y fijación v7", () => {
  assert.equal(parseArgs(["--stage", "final", "--phase", "B"], D).phase, "B");
  assert.throws(() => parseArgs(["--phase", "C"], D));
  assert.throws(() => parseArgs(["--execute", "--candidate", "/c"], D), /--phase/);
  assert.throws(() => parseArgs(["--only", "nope"], D));
  assert.deepEqual(parseExpect("1440x872@2"), { innerWidth: 1440, innerHeight: 872, dpr: 2 });
  assert.equal(parseLock('"CGSSessionScreenIsLocked" = Yes'), "locked");
  assert.equal(parseLock('{"kCGSSessionOnConsoleKey"=Yes}'), "unlocked");
  assert.equal(parseLock(""), "unknown");
  const r = verifyV7("/no/existe", (args) => Buffer.from(args[0] === "show" ? "otro" : "h\n"));
  assert.ok(r.problems.length && r.files.every((f) => !f.matchesCommit));
  const tree: Record<string, string[] | number | "link"> = { "/a/Contents": ["MacOS", "L"], "/a/Contents/MacOS": ["x"], "/a/Contents/MacOS/x": 10, "/a/Contents/L": "link" };
  const fs = { readdirSync: (p: string) => tree[p] as string[], lstatSync: (p: string) => { const v = tree[p]; return { isSymbolicLink: () => v === "link", isDirectory: () => Array.isArray(v), isFile: () => typeof v === "number", size: typeof v === "number" ? v : 0 }; } } as unknown as Parameters<typeof packageSize>[1];
  assert.deepEqual(packageSize("/a", fs), { bytes: 10, files: 1, symlinks: 1, byTop: { MacOS: 10 } });
});

test("final solo con quick completo; la geometría entra en la huella; caffeinate acotado", () => {
  const order = schedule("quick", 3, ["home-idle"]);
  const ok = order.map((slot, i): LedgerEntry => ({ slot: i, round: slot.round, arm: slot.arm, scenario: slot.scenario, warmup: slot.warmup, valid: true, reasons: [], metrics: { x: 1 } }));
  assert.equal(completeness(order, ok, RUNS.quickPerCell).complete, true);
  const oneBad = ok.map((e, i) => (i === ok.length - 1 ? { ...e, valid: false } : e));
  assert.equal(completeness(order, oneBad, RUNS.quickPerCell).complete, false);
  assert.equal(completeness(order, ok.filter((e) => !e.warmup), RUNS.quickPerCell).complete, false);
  const a = { stage: "quick" as const, phase: "A" as const, seed: 1 };
  assert.notEqual(planHash(a, "b", "c", parseExpect("1440x872@2")), planHash(a, "b", "c", parseExpect("1440x872@1")));
  assert.deepEqual(caffeinateArgs(123, 60).slice(-4), ["-t", "60", "-w", "123"]);
  assert.throws(() => caffeinateArgs(1, 60)); assert.throws(() => caffeinateArgs(123, 0));
});

// ── Código actual: Node de reserva frente a D, mismas fuentes ────────────────────────────────────
const H = (c: string) => c.repeat(64);
const nodeNow: BuildIdentity = { schema: 1, buildId: H("1"), channel: "nightly", sourceHash: H("a"), commit: "c0ffee", dirty: false, electron: "44.10.0", hashes: { editor: H("e") },
  runtime: { server: "node", mcp: "node", handoff: "node", bun: null, backendBinary: null, mcpBinary: "server/mcp.mjs", mcpArgs: [] } };
const dNow: BuildIdentity = { ...nodeNow, buildId: H("2"), runtime: { server: "bun", mcp: "bun", handoff: "bun", bun: "1.5.0", backendBinary: "server/jav-backend", mcpBinary: "server/jav-backend", mcpArgs: ["mcp"],
  embedded: { bytecode: true, modes: ["server", "mcp", "handoff", "worker-host"] }, decoder: { runtime: "electron-node", host: "server/decoderHost.cjs", worker: "server/webSnapshotWorker.mjs" } } };
const NAPP = "/n/Jav Design Nightly.app", DAPP = "/d/Jav Design Nightly.app";
/** Sistema de archivos simulado: D sin los `.mjs` de aplicación; la base Node con su `mcp.mjs`. */
const fsPair = (extra: string[] = []) => ({ lstat: (p: string) => {
  const ok = [`${NAPP}/Contents/Resources/server/mcp.mjs`, ...["jav-backend", "decoderHost.cjs", "webSnapshotWorker.mjs"].map((f) => `${DAPP}/Contents/Resources/server/${f}`), ...extra];
  if (!ok.includes(p)) throw new Error("ENOENT");
  return { isFile: () => true, isSymbolicLink: () => false, mode: 0o755 };
} });
const pair = (b: BuildIdentity, c: BuildIdentity, fs = fsPair()) => checkCurrentPair({ app: NAPP, id: b }, { app: DAPP, id: c }, fs);

test("modo actual: mismas fuentes, renderer y Electron con manifiestos exactos", () => {
  const ok = pair(nodeNow, dNow);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.candidate!.runtime.schema, "D"); assert.equal(ok.candidate!.mcpPath, `${DAPP}/Contents/Resources/server/jav-backend`);
  assert.equal(ok.baseline!.runtime.server, "node");
  const bad = (c: Partial<BuildIdentity>, re: RegExp, b: Partial<BuildIdentity> = {}) => assert.ok(pair({ ...nodeNow, ...b }, { ...dNow, ...c }).problems.some((p) => re.test(p)), String(re));
  bad({ sourceHash: H("b") }, /sourceHash/);
  bad({ commit: "otro" }, /commit/);
  bad({ hashes: { editor: H("f") } }, /editor/);
  bad({ electron: "45.0.0" }, /Electron/);
  bad({ dirty: true }, /sucio/);
  bad({ buildId: nodeNow.buildId }, /mismo build/);
  bad({}, /sucio/, { dirty: true });
  bad({ runtime: { ...(dNow.runtime as object), embedded: { bytecode: false, modes: ["server", "mcp", "handoff", "worker-host"] } } }, /embedded/);
  bad({ runtime: { ...(dNow.runtime as object), decoder: { runtime: "bun", host: "server/decoderHost.cjs", worker: "server/webSnapshotWorker.mjs" } } }, /decoder/);
  bad({ runtime: nodeNow.runtime }, /esquema D/);
  assert.ok(pair(dNow, dNow).problems.some((p) => /Node de reserva/.test(p)));
  assert.ok(pair(nodeNow, dNow, fsPair([`${DAPP}/Contents/Resources/server/mcp.mjs`])).problems.some((p) => /duplicar/.test(p)));
  assert.ok(pair(nodeNow, dNow, fsPair([`${DAPP}/Contents/Resources/server/workerHost.mjs`])).problems.some((p) => /workerHost\.mjs.*duplicar/.test(p)));
  assert.ok(pair(nodeNow, dNow, { lstat: (p: string) => { if (p.endsWith("decoderHost.cjs")) throw new Error("ENOENT"); return fsPair().lstat(p); } }).problems.some((p) => /decoderHost/.test(p)));
});

test("modo actual no altera el contrato histórico", () => {
  // D nunca pasa como candidato histórico, y la base 4885001c sigue siendo la única sin manifiesto.
  assert.ok(checkCandidate(DAPP, dNow, base, "B", fsOk).problems.some((p) => p.includes("esquema")));
  assert.ok(checkBaseline("/b", base).arm);
  assert.ok(checkBaseline("/b", nodeNow).problems.length);
  const h = { stage: "quick", phase: "B", seed: 1, only: undefined } as const;
  assert.equal(planHash(h, "x", "y", undefined), planHash({ ...h, mode: "historical" }, "x", "y", undefined));
  assert.notEqual(planHash({ ...h, mode: "current" }, "x", "y", undefined), planHash(h, "x", "y", undefined));
  assert.ok(!SCENARIOS.some((s) => s.id === "startup-fresh"), "el histórico no gana escenarios");
  assert.ok(schedule("final", 3).every((s) => s.scenario !== "startup-fresh"));
  const cur = schedule("final", 3, undefined, "current");
  assert.equal(cur.length, (RUNS.warmupPerCell + RUNS.finalPerCell) * CURRENT_SCENARIOS.length * ARMS.length);
  assert.equal(cur.filter((s) => s.scenario === "startup-fresh" && !s.warmup).length, RUNS.finalPerCell * ARMS.length);
  assert.throws(() => parseArgs(["--mode", "current", "--candidate", "/c"], D), /--baseline/);
  assert.throws(() => parseArgs(["--mode", "current", "--baseline", "/n", "--candidate", "/c", "--phase", "B"], D), /phase/);
  assert.throws(() => parseArgs(["--only", "startup-fresh"], D), /desconocido/);
  assert.deepEqual(parseArgs(["--mode", "current", "--baseline", "/n", "--candidate", "/c", "--only", "startup-fresh"], D).only, ["startup-fresh"]);
  assert.ok(!fitsBatch(BATCH.slotBudgetMs - 1)); assert.ok(fitsBatch(BATCH.slotBudgetMs));
  assert.ok(BATCH.maxHoldMs < 45 * 60_000);
});

test("copia nueva: rutas reescritas dentro del paquete", () => {
  const arm = pair(nodeNow, dNow).candidate!;
  const r = rebindArm(arm, "/tmp/x/fresh/Jav Design Nightly.app");
  assert.equal(r.exe, "/tmp/x/fresh/Jav Design Nightly.app/Contents/MacOS/Jav Design Nightly");
  assert.equal(r.mcpPath, "/tmp/x/fresh/Jav Design Nightly.app/Contents/Resources/server/jav-backend");
  assert.equal(r.identity.buildId, arm.identity.buildId);
  assert.throws(() => rebindArm({ ...arm, mcpPath: "/otro/jav-backend" }, "/tmp/y.app"));
});
