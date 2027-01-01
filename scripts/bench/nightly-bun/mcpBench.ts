/** Banco MCP independiente: solo el MCP empaquetado de cada brazo, sin app, ventana ni datos reales.
 *   npx tsx scripts/bench/nightly-bun/mcpBench.ts --arm baseline=app:<base.app> --arm candidate=app:<A.app> --phase A   # plan
 *   … --execute                                                                                                          # mide
 *   … --arm candidate=exec:<backend> --arm-arg candidate=--mcp                                                           # backend compartido
 * El banco lanza cada MCP como hijo directo (PID + arranque conocidos) contra un servidor de prueba en proceso
 * (`/api/health` + `/api/rpc` con un estado fijo), y mide solo esos procesos y sus descendientes con el ayudante
 * nativo v7. Detalle: docs/research/nightly-bun-measurement-contract.md (Banco MCP independiente). */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { holdBenchLocks } from "../../benchmark/benchLock.ts";
import { assertSafePorts } from "../../safePorts.ts";
import { BATCH } from "./contract.ts";
import { makeProfile } from "./exec.ts";
import { driftOf, freezeInputs, pinFreeze, type Freeze } from "./freeze.ts";
import { checkBaseline, checkCandidate, checkCurrentPair, mcpCommand, mcpEnv, phaseOf, readIdentity, type ArmSpec } from "./manifest.ts";
import { key, MCP_RUNS, mcpSchedule, ownedTree, parseMcpArgs, reduceWindow, shouldRetry, summarizeMcp, type ArmArg, type McpEntry, type McpSlot, type Tick } from "./mcpAccount.ts";
import { median, mcpRequests, reduceMcpClient, splitFrames, type McpClientMarks } from "./measure.ts";
import { sha256, verifyV7 } from "./plan.ts";
import { V7_ROOT } from "./run.ts";
import type { Ident, NativeSampler, ProcEntry } from "./v7.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const MCP_BENCH_VERSION = 1;

/** Estado fijo que devuelve el servidor de prueba: el mismo trabajo para los dos brazos. */
export const FIXTURE_STATE = {
  document: { id: "bench", name: "Bench", revision: 1 }, page: { id: "p1", name: "Página 1" },
  nodes: Array.from({ length: 165 }, (_, i) => ({ id: `n${i}`, name: `Capa ${i}`, type: i % 3 ? "text" : "frame", x: i * 4, y: i * 2, width: 120, height: 40 })),
  selection: [],
};

export interface Fixture { port: number; calls: Record<string, number>; close(): Promise<void> }
export async function startFixture(): Promise<Fixture> {
  const calls: Record<string, number> = {};
  const body = JSON.stringify({ ok: true, result: FIXTURE_STATE });
  const srv: Server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/api/health") { res.writeHead(200, { "content-type": "application/json" }); return res.end('{"ok":true}'); }
    if (req.method !== "POST" || req.url !== "/api/rpc") { res.writeHead(404); return res.end(); }
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (d: string) => { raw += d; if (raw.length > 1 << 20) req.destroy(); });
    req.on("end", () => {
      let method = "?";
      try { method = String((JSON.parse(raw) as { method?: unknown }).method).slice(0, 40); } catch { /* cuerpo no JSON */ }
      if (Object.keys(calls).length < 32 || method in calls) calls[method] = (calls[method] ?? 0) + 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(method === "getState" ? body : '{"ok":true,"result":{}}');
    });
  });
  await new Promise<void>((r, j) => { srv.once("error", j); srv.listen(0, "127.0.0.1", r); });
  const port = (srv.address() as { port: number }).port;
  assertSafePorts({ fixture: port });
  return { port, calls, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(() => r()); }) };
}

export interface Launch { file: string; args: string[]; extraEnv: Record<string, string>; evidence: Record<string, unknown> }
/** Resuelve cada brazo. `app:` usa el manifiesto (`checkBaseline`/`checkCandidate` + `mcpCommand`); `exec:` lanza un
 * archivo regular exacto con sus argumentos (backend compartido con `--mcp`), con su hash como evidencia. */
export function resolveArms(arms: readonly ArmArg[], phase: string | undefined, mode?: "current", fs?: Parameters<typeof checkCurrentPair>[2]): { launch?: Record<string, (env: Record<string, string>, home: string, name: string) => Launch>; problems: string[]; evidence: Record<string, unknown> } {
  const problems: string[] = [], evidence: Record<string, unknown> = {}, launch: Record<string, (env: Record<string, string>, home: string, name: string) => Launch> = {};
  const appLaunch = (a: ArmArg, arm: ArmSpec) => {
    evidence[a.name] = { kind: "app", app: a.path, buildId: arm.identity.buildId, sourceHash: arm.identity.sourceHash, runtime: arm.runtime, mcpPath: arm.mcpPath, env: a.env };
    launch[a.name] = (env, home, name) => { const m = mcpCommand(arm, env, home, name); return { file: m.file, args: m.args, extraEnv: { ...m.env, ...a.env }, evidence: { file: m.file, args: m.args } }; };
  };
  if (mode === "current") {
    const [b, c] = arms as [ArmArg, ArmArg];
    const pair = checkCurrentPair({ app: b.path, id: readIdentity(b.path) }, { app: c.path, id: readIdentity(c.path) }, fs);
    problems.push(...pair.problems);
    if (pair.baseline && pair.candidate) { appLaunch(b, pair.baseline); appLaunch(c, pair.candidate); }
    return { launch: problems.length ? undefined : launch, problems, evidence };
  }
  const ids = new Map(arms.filter((a) => a.kind === "app").map((a) => [a.name, readIdentity(a.path)]));
  const baseId = [...ids.values()].find((i) => i && !i.runtime) ?? null;
  for (const a of arms) {
    if (a.kind === "app") {
      const id = ids.get(a.name) ?? null;
      const c = id && !id.runtime ? checkBaseline(a.path, id) : checkCandidate(a.path, id, baseId, phase ? phaseOf(phase) : undefined);
      problems.push(...c.problems.map((p) => `${a.name}: ${p}`));
      if (!c.arm) continue;
      const arm: ArmSpec = c.arm;
      evidence[a.name] = { kind: "app", app: a.path, buildId: arm.identity.buildId, runtime: arm.runtime, mcpPath: arm.mcpPath, env: a.env };
      launch[a.name] = (env, home, name) => { const m = mcpCommand(arm, env, home, name); return { file: m.file, args: m.args, extraEnv: { ...m.env, ...a.env }, evidence: { file: m.file, args: m.args } }; };
    } else {
      let ok = false, hash: string | null = null;
      try { const s = lstatSync(a.path); ok = s.isFile() && !s.isSymbolicLink() && (s.mode & 0o111) !== 0; if (ok) hash = sha256(readFileSync(a.path)); } catch { /* ausente */ }
      if (!ok) { problems.push(`${a.name}: ${a.path} no es un ejecutable regular`); continue; }
      evidence[a.name] = { kind: "exec", file: a.path, sha256: hash, args: a.args, env: a.env };
      launch[a.name] = (env, home, name) => ({ file: a.path, args: [...a.args], extraEnv: { ...mcpEnv(env, home, name), ...a.env }, evidence: { file: a.path, args: a.args } });
    }
  }
  return { launch: problems.length ? undefined : launch, problems, evidence };
}

interface Client { child: ChildProcessWithoutNullStreams; marks: McpClientMarks; stderr: string; ident?: Ident }
/** Registro de identidades propias en disco para recoger restos si el banco muere sin cerrar (SIGKILL). */
export type OwnedRecord = Ident;

/** Una corrida: N MCP simultáneos → initialize + 10 jav_get_state → asentamiento fijo → ventana fija → cierre. */
export async function runMcpSlot(sampler: NativeSampler, launchOf: (env: Record<string, string>, home: string, name: string) => Launch, slot: McpSlot, ownedFile: string, stop: AbortSignal): Promise<{ entry: Omit<McpEntry, "attempt">; raw: Record<string, unknown>; leftovers: number }> {
  const reasons: string[] = [], metrics: Record<string, number> = {}, raw: Record<string, unknown> = { slot };
  const fixture = await startFixture();
  const prof = makeProfile(fixture.port, 0);
  const clients: Client[] = [], known = new Map<string, Ident>(), roots: Ident[] = [];
  const self = process.pid;
  let persisted = "";
  const persist = () => {
    const json = JSON.stringify([...new Map([...roots, ...known.values()].map((x) => [key(x), x])).values()]);
    if (json !== persisted) { writeFileSync(ownedFile, json, { mode: 0o600 }); persisted = json; }
  };
  // El ayudante v7 admite una sola orden. El seguimiento y el muestreo son
  // secuenciales; cada descubrimiento queda registrado antes de continuar.
  const track = async () => { const t = await sampler.tick([]); const o = ownedTree(roots, known, t.procs); persist(); return { t, o }; };
  const tickAll = async () => { const { t, o } = await track(); const u = await sampler.tick(o.members); return { procs: t.procs, tick: { atMs: Date.now(), members: o.members, missingRoots: o.missingRoots, usage: u.usage, errors: u.errors } as Tick }; };
  try {
    for (let i = 0; i < slot.clients; i++) {
      const l = launchOf(prof.env, prof.home, `Bench MCP ${i + 1}`);
      raw.launch ??= l.evidence;
      const marks: McpClientMarks = { spawnAt: Date.now(), callsOk: 0, callErrors: 0 };
      const child = spawn(l.file, l.args, { env: l.extraEnv, cwd: prof.home, stdio: ["pipe", "pipe", "pipe"] });
      const c: Client = { child, marks, stderr: "" };
      clients.push(c);
      child.on("error", (e) => { marks.exitedEarly ??= `error: ${e.message}`; });
      child.stdin.on("error", (e) => { marks.exitedEarly ??= `stdin: ${e.message}`; });
      child.stdout.on("error", () => {}); child.stderr.on("error", () => {});
      let buf = "";
      child.stdout.setEncoding("utf8").on("data", (d: string) => {
        try { const { frames, rest } = splitFrames(buf + d); buf = rest; for (const f of frames) { if (f.id === 1 && !f.error) marks.initAt ??= Date.now(); else if (typeof f.id === "number" && f.id > 1) { if (f.error || (f.result as { isError?: boolean })?.isError) marks.callErrors++; else marks.callsOk++; } } }
        catch (e) { marks.exitedEarly ??= (e as Error).message; }
      });
      child.stderr.setEncoding("utf8").on("data", (d: string) => { if (c.stderr.length < 16_384) c.stderr += d; });
      child.on("exit", (code, sig) => { marks.exitedEarly ??= `código ${code ?? sig}`; });
      if (child.pid !== undefined) for (const line of mcpRequests()) child.stdin.write(line);
    }
    // Identidad exacta: hijo directo de este proceso con el PID devuelto por spawn.
    for (const end = Date.now() + 2000; roots.length < clients.length && Date.now() < end;) {
      const procs: ProcEntry[] = (await sampler.tick([])).procs;
      for (const c of clients) if (!c.ident) { const p = procs.find((x) => x.pid === c.child.pid && x.ppid === self); if (p) { c.ident = { pid: p.pid, startUs: p.startUs }; roots.push(c.ident); } }
      persist();
      if (roots.length < clients.length) await sleep(10);
    }
    if (roots.length !== clients.length) throw new Error("raíz MCP sin identificar por PID exacto");
    for (const end = Date.now() + MCP_RUNS.workTimeoutMs; Date.now() < end && !stop.aborted && clients.some((c) => !c.marks.exitedEarly && c.marks.callsOk + c.marks.callErrors < 10);) { await track(); await sleep(MCP_RUNS.intervalMs); }
    const results = clients.map((c) => reduceMcpClient(c.marks));
    for (const r of results) if (!r.ok) reasons.push(r.reason);
    if (reasons.length) throw new Error("trabajo MCP incompleto");
    for (const end = Date.now() + MCP_RUNS.settleMs; Date.now() < end && !stop.aborted;) { await track(); await sleep(Math.min(MCP_RUNS.intervalMs, Math.max(0, end - Date.now()))); }
    persist();
    const ticks: Tick[] = [];
    for (const end = Date.now() + MCP_RUNS.windowMs; Date.now() <= end && !stop.aborted;) {
      const at = Date.now(); ticks.push((await tickAll()).tick); await sleep(Math.max(0, MCP_RUNS.intervalMs - (Date.now() - at)));
    }
    if (stop.aborted) throw new Error("interrumpida por señal");
    const w = reduceWindow(ticks, roots, MCP_RUNS.intervalMs);
    raw.window = w; raw.members = ticks.at(-1)?.members;
    if (!w.ok) reasons.push(w.reason);
    else {
      const init = results.flatMap((r) => (r.ok ? [r.initMs] : []));
      Object.assign(metrics, { rssMedianMiB: w.rssMiB.median, rssMaxMiB: w.rssMiB.max, footprintMedianMiB: w.footprintMiB.median, footprintMaxMiB: w.footprintMiB.max, rssPerClientMiB: w.rssMiB.median / slot.clients, cpuSecondsCumulative: w.cpuSecondsCumulative, cpuSecondsWindow: w.cpuSecondsWindow, processes: w.processes, initMedianMs: median(init), initMaxMs: Math.max(...init) });
    }
  } catch (e) { const m = (e as Error).message; if (!reasons.includes(m)) reasons.push(m); }
  persist();
  const leftovers = await stopClients(sampler, clients, roots, known);
  if (leftovers) reasons.push(`cierre: ${leftovers} proceso(s) propios vivos tras SIGTERM; sin forzar`);
  await fixture.close();
  raw.fixtureCalls = fixture.calls; raw.roots = roots; raw.known = [...known.values()];
  raw.clients = clients.map((c) => ({ ident: c.ident, marks: c.marks, stderr: c.stderr.slice(0, 4096) }));
  if (!leftovers) { rmSync(prof.tmp, { recursive: true, force: true }); rmSync(ownedFile, { force: true }); }
  return { entry: { ...slot, valid: reasons.length === 0 && Object.keys(metrics).length > 0, reasons, metrics }, raw, leftovers };
}

/** SIGTERM solo a los hijos propios (ChildProcess) y espera a todas las identidades conocidas. Nunca SIGKILL. */
async function stopClients(sampler: NativeSampler, clients: readonly Client[], roots: readonly Ident[], known: Map<string, Ident>): Promise<number> {
  for (const c of clients) if (c.child.exitCode === null && c.child.signalCode === null) { c.child.stdin.end(); c.child.kill("SIGTERM"); }
  const all = new Map(known); for (const r of roots) all.set(key(r), r);
  let live = 0;
  for (const end = Date.now() + 10_000; Date.now() < end;) {
    const t = new Set((await sampler.tick([])).procs.map(key));
    live = [...all.values()].filter((o) => t.has(key(o))).length;
    if (!live && clients.every((c) => c.child.exitCode !== null || c.child.signalCode !== null)) return 0;
    await sleep(100);
  }
  return Math.max(live, clients.filter((c) => c.child.exitCode === null && c.child.signalCode === null).length);
}

/** Restos de un banco muerto: solo identidades del registro que siguen vivas con PID + arranque exactos; SIGTERM. */
export function staleTargets(records: readonly OwnedRecord[], procs: readonly ProcEntry[]): Ident[] {
  const live = new Map(procs.map((p) => [key(p), p]));
  return records.filter((r) => live.has(key(r))).map((r) => ({ pid: r.pid, startUs: r.startUs }));
}

async function main() {
  const a = parseMcpArgs(process.argv.slice(2), { out: join(process.cwd(), ".factory/nightly-bun-mcp"), v7: V7_ROOT });
  a.out = resolve(a.out);
  const arms = resolveArms(a.arms, a.phase, a.mode), pin = verifyV7(a.v7);
  const slots = mcpSchedule(a.arms.map((x) => x.name), a.seed, a.reps, a.clients);
  const problems = [...arms.problems, ...pin.problems];
  // El histórico conserva su huella exacta; el modo actual añade el suyo para no mezclar registros.
  const hash = sha256(JSON.stringify({ v: MCP_BENCH_VERSION, runs: MCP_RUNS, arms: arms.evidence, seed: a.seed, reps: a.reps, clients: a.clients, ...(a.mode ? { mode: a.mode } : {}) })).slice(0, 16);
  const dir = join(a.out, hash);
  mkdirSync(join(dir, "raw"), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "plan.json"), JSON.stringify({ version: MCP_BENCH_VERSION, runs: MCP_RUNS, arms: arms.evidence, slots, v7: pin, problems }, null, 2), { mode: 0o600 });
  console.log(`plan MCP: ${slots.length} corridas · ${problems.length ? "✗" : "✓"} → ${dir}`);
  for (const p of problems) console.log(`  - ${p}`);
  const ownedFile = join(a.out, "owned.json");
  if (!a.execute && !a.reapStale) return;
  if (problems.length) { console.error("rechazado: resuelve los problemas del plan"); process.exit(2); }
  const { loadV7 } = await import("./v7.ts");
  const tool = await loadV7(a.v7);
  let locks: ReturnType<typeof holdBenchLocks>;
  try { locks = holdBenchLocks(`nightly-bun-mcp:${hash}`, (f) => tool.platform.acquireBenchLock(f), { maxHoldMs: BATCH.maxHoldMs }); }
  catch (e) { console.error((e as Error).message); process.exit(3); }
  let survivors = 0;
  const releaseLocks = () => { const kept = locks.settle(survivors); if (kept) console.error(kept); };
  const freezeOf = () => freezeInputs(Object.fromEntries(a.arms.map((x) => [x.name, x.path])), process.cwd(), a.v7);
  let frozen: Freeze | undefined;
  if (a.mode === "current") {
    try { frozen = freezeOf(); const p = pinFreeze(join(dir, "freeze.json"), frozen); if (p.length) throw new Error(p.join("; ")); }
    catch (e) { releaseLocks(); console.error((e as Error).message); process.exit(2); }
  }
  let sampler: NativeSampler;
  try { sampler = tool.sampler.startNativeSampler(tool.sampler.buildHelper(join(process.cwd(), ".factory", "bench"))); }
  catch (e) { releaseLocks(); throw e; }
  let batchClosed = false;
  const stop = new AbortController();
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => { console.error(`${s}: cerrando la corrida en curso…`); stop.abort(); });
  try {
    if (existsSync(ownedFile)) {
      const recs = JSON.parse(readFileSync(ownedFile, "utf8")) as OwnedRecord[];
      let left = staleTargets(recs, (await sampler.tick([])).procs);
      if (left.length && !a.reapStale) survivors = left.length;
      if (left.length && !a.reapStale) throw new Error(`restos de un banco anterior vivos (${left.map(key).join(",")}): usa --reap-stale`);
      for (const t of left) {
        try { process.kill(t.pid, "SIGTERM"); }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
      }
      for (const end = Date.now() + 10_000; left.length && Date.now() < end;) {
        await sleep(100);
        left = staleTargets(recs, (await sampler.tick([])).procs);
      }
      if (left.length) survivors = left.length;
      if (left.length) throw new Error(`restos propios siguen vivos (${left.map(key).join(",")}); registro conservado, serie rechazada`);
      rmSync(ownedFile, { force: true });
      if (a.reapStale && !a.execute) return;
    }
    const ledgerFile = join(dir, "ledger.jsonl");
    const read = () => readLedger(ledgerFile);
    const same = (e: McpSlot, s: McpSlot) => e.arm === s.arm && e.clients === s.clients && e.round === s.round && e.warmup === s.warmup;
    for (const slot of slots) {
      if (stop.signal.aborted) break;
      if (locks.outer.remainingMs() < BATCH.slotBudgetMs) { console.error("lote cerrado: la siguiente corrida no cabe en < 45 min de candado; reanuda con el mismo registro"); batchClosed = true; break; }
      const prev = read().filter((e) => same(e, slot));
      if (prev.some((e) => e.valid)) continue;
      for (let attempt = prev.length; attempt <= MCP_RUNS.maxRetries && !stop.signal.aborted; attempt++) {
        // Una excepción del muestreo o cierre no confirma que hayan muerto los hijos.
        survivors = 1;
        const r = await runMcpSlot(sampler, arms.launch![slot.arm]!, slot, ownedFile, stop.signal);
        survivors = r.leftovers;
        const drift = frozen ? driftOf(frozen, freezeOf()) : [];
        const e: McpEntry = drift.length ? { ...r.entry, attempt, valid: false, reasons: [...r.entry.reasons, ...drift.map((d) => `deriva: ${d}`)] } : { ...r.entry, attempt };
        if (drift.length) stop.abort();
        appendFileSync(ledgerFile, JSON.stringify(e) + "\n", { mode: 0o600 });
        writeFileSync(join(dir, "raw", `${slot.arm}-${slot.clients}-r${slot.round}-a${attempt}.json`), JSON.stringify({ ...r.raw, entry: e }, null, 2), { mode: 0o600 });
        console.log(`${slot.arm} ×${slot.clients} r${slot.round}${slot.warmup ? " (calentamiento)" : ""} #${attempt}: ${e.valid ? "válida" : `inválida — ${e.reasons.join("; ")}`}`);
        if (r.leftovers) { console.error("quedan procesos propios vivos: se detiene la serie (perfil conservado)"); stop.abort(); }
        if (!shouldRetry(attempt, e.valid)) break;
      }
    }
  } finally { await sampler.close(); releaseLocks(); }
  const sum = summarizeMcp(readLedger(join(dir, "ledger.jsonl")), slots);
  const summary = { version: MCP_BENCH_VERSION, interrupted: stop.signal.aborted, batchClosed, complete: sum.complete && !stop.signal.aborted && !batchClosed, cells: sum.cells, arms: arms.evidence };
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2), { mode: 0o600 });
  console.table(sum.cells.flatMap((c) => Object.entries(c.metrics).map(([m, s]) => ({ arm: c.arm, clients: c.clients, metric: m, median: s.median, min: s.min, max: s.max, n: c.n, missing: c.missing }))));
  if (!summary.complete) { console.error("muestra INCOMPLETA: no hay cifras de gate"); process.exitCode = 3; }
}
const readLedger = (f: string): McpEntry[] => existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as McpEntry) : [];

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => { console.error((e as Error).message); process.exit(1); });
