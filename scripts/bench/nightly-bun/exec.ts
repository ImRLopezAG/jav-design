/** Ejecución de una corrida (solo con `--execute`). Adaptación del brazo Electron de v7 `gateRun.ts` para los dos
 * brazos (base y candidato son Electron; el conductor es el mismo script v7 evaluado por CDP). Lanza con `open -n -a`
 * con perfil temporal 0700 y variables JAV_*; nunca toca apps instaladas, `~/.jav-design` ni la configuración real.
 * Cierre: SIGTERM a la raíz verificada por identidad y espera a todas las identidades propias; nunca SIGKILL. */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { get } from "node:http";
import { tmpdir, availableParallelism } from "node:os";
import { sampleCoveredWindow, type CoveredSampler, type CoveredWindowOptions } from "./coveredCollector.ts";
import { join } from "node:path";
import { assertSafePorts } from "../../safePorts.ts";
import { COVERED_AMENDMENT, CURRENT_SCENARIOS, FIXTURES, FOCUS_AMENDMENT, RUNS } from "./contract.ts";
import { freshCopy } from "./freshCopy.ts";
import { expectedFor, mcpCommand, type ArmSpec } from "./manifest.ts";
import { median, mcpRequests, rafProbeJs, rafVerdict, reduceMcpClient, reduceMcpWindow, reduceSave, reduceStartup, splitFrames, type LedgerEntry, type McpClientMarks, type McpTick, type StartupMarks } from "./measure.ts";
import { ownedTree } from "./mcpAccount.ts";
import type { Slot, WindowBounds } from "./plan.ts";
import { geometryProblems, geometryState, obstructionProblems, readWindowGeometry, unobscuredVerdict, type GeometrySample } from "./windowGeometry.ts";
import type { Expect, GateCommand, GateReport, GuardSample, Ident, NativeSampler, ProcEntry, V7 } from "./v7.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise<number>((res, rej) => { const s = createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });
const MiB = 1024 * 1024;
export const RUN_WALL_MS = (windowMs: number) => 30_000 + 90_000 + windowMs + 45_000 + 30_000;

/** Perfil aislado (mismas variables que el brazo Electron v7). */
export function makeProfile(port: number, fixtureCards: number, win: WindowBounds = { x: 80, y: 80, width: 1440, height: 900 }) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "jav-nb-")));
  chmodSync(tmp, 0o700);
  const d = (n: string) => { const p = join(tmp, n); mkdirSync(p, { recursive: true, mode: 0o700 }); return p; };
  const userData = d("userData"), docsDir = d("docs");
  writeFileSync(join(userData, "window.json"), JSON.stringify(win), { mode: 0o600 });
  const env: Record<string, string> = {
    JAV_PORT: String(port), JAV_USER_DATA_DIR: userData, JAV_DOCS_DIR: docsDir, JAV_PRIVATE_DIR: d("private"), JAV_CHANNELS_DIR: d("channels"),
    JAV_FONTS_CACHE_DIR: d("fonts"), JAV_FONTS_OFFLINE: "1", JAV_MODELS_DIR: d("models"), JAV_SKILLS_DIR: d("skills"), JAV_EXPORT_ROOT: d("exports"),
    JAV_AGENT_WORKDIR: d("agent"), JAV_SPAWN: "0", JAV_WEB_IMPORT: "0", JAV_STARTUP_REPORT: join(tmp, "desktop-startup.json"), JAV_ALLOW_DEBUG: "1",
  };
  return { tmp, docsDir, env, home: d("home"), doc: fixtureCards ? join(docsDir, "bench.jav") : undefined };
}

type Send = (m: string, p?: Record<string, unknown>) => Promise<Record<string, unknown>>;
/** Sondas loopback sin pool: evita la excepción asíncrona de undici/Node 26
 * setTypeOfService al reutilizar conexiones que la app acaba de cerrar. */
function localJson(url: string, timeout: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = get(url, { agent: false }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("error", reject);
      res.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > MiB) req.destroy(new Error("sonda demasiado grande"));
      });
      res.on("end", () => {
        if (res.statusCode !== 200) return reject(new Error("sonda HTTP sin 200"));
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.setTimeout(timeout, () => req.destroy(new Error("plazo de sonda HTTP")));
    req.on("error", reject);
  });
}
async function cdpPage(cdpPort: number, editorPort: number, signal: AbortSignal): Promise<{ send: Send; close: () => void }> {
  let url: string | undefined;
  for (const end = Date.now() + 30_000; !url && Date.now() < end && !signal.aborted;) {
    const list = await localJson(`http://127.0.0.1:${cdpPort}/json/list`, 1000).then(v => v as Array<{ type?: string; url?: string; webSocketDebuggerUrl?: string }>).catch(() => []);
    url = list.find((t) => t.type === "page" && t.url?.startsWith(`http://127.0.0.1:${editorPort}/`) && t.webSocketDebuggerUrl?.startsWith(`ws://127.0.0.1:${cdpPort}/`))?.webSocketDebuggerUrl;
    if (!url) await sleep(100);
  }
  if (!url) throw new Error("CDP: página del editor no encontrada");
  const ws = new WebSocket(url), waiting = new Map<number, (v: Record<string, unknown>) => void>();
  await new Promise<void>((res, rej) => { const t = setTimeout(() => rej(new Error("CDP sin respuesta")), 5000); ws.onopen = () => { clearTimeout(t); res(); }; ws.onerror = () => { clearTimeout(t); rej(new Error("CDP fallido")); }; });
  ws.onclose = () => { for (const r of waiting.values()) r({ error: "CDP cerrado" }); waiting.clear(); };
  ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)) as { id?: number; result?: Record<string, unknown>; error?: unknown }; const w = m.id ? waiting.get(m.id) : undefined; if (w) { waiting.delete(m.id!); w(m.error ? { error: m.error } : m.result ?? {}); } };
  let id = 0;
  return {
    send: (method, params) => new Promise((res) => {
      if (signal.aborted || ws.readyState !== WebSocket.OPEN) return res({ error: "CDP no disponible" });
      const i = ++id, t = setTimeout(() => { waiting.delete(i); res({ error: "plazo" }); }, params?.awaitPromise ? 30_000 : 5_000);
      waiting.set(i, (v) => { clearTimeout(t); res(v); }); ws.send(JSON.stringify({ id: i, method, params }));
    }),
    close: () => ws.close(),
  };
}
const evalValue = async <T>(send: Send, expression: string) => ((await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result as { value?: T } | undefined)?.value;

/** `focus` solo con la enmienda 2027-01-01: emulación CDP en los dos brazos y geometría nativa exigida. */
/** `covered`: enmienda «ventana posiblemente cubierta»; `pair` = intento de par que registra esta corrida. */
export interface Ctx { v7: V7; sampler: NativeSampler; raw: string; expect: Expect; stop: AbortSignal; focus?: { window: WindowBounds; covered?: boolean }; pair?: string }
/** Interruptores de Chromium del modo cubierto: solo en la línea de órdenes del banco, idénticos en los dos brazos. */
export const launchExtras = (cdpPort: number, covered: boolean): string[] => [`--remote-debugging-port=${cdpPort}`, ...(covered ? COVERED_AMENDMENT.launchSwitches : [])];

/** Adaptador de la enmienda: activa la emulación de foco en la página por CDP. Falla cerrada. */
export async function enableFocusEmulation(send: Send): Promise<void> {
  const r = await send(FOCUS_AMENDMENT.cdp.method, { ...FOCUS_AMENDMENT.cdp.params });
  if ("error" in r) throw new Error(`emulación de foco rechazada por CDP`);
}
/** Adaptador de la enmienda: sondeo rAF fuera de la ventana medida. */
async function rafCheck(send: Send, when: string, detail: Record<string, unknown>, errors: string[]) {
  const v = rafVerdict(await evalValue<number[]>(send, rafProbeJs(FOCUS_AMENDMENT.raf.probeMs)), FOCUS_AMENDMENT.raf);
  const raf = (detail.raf ??= {}) as Record<string, unknown>;
  raf[when] = v;
  if (!v.ok) errors.push(`${v.reason} (${when})`);
}

/** Una corrida. Todos los escenarios lanzan la app desde Inicio con el mismo conductor; cambia lo que se mide. */
/** `leftovers`: queda algún proceso propio vivo o su cierre es desconocido; el llamador no lanza más corridas. */
export async function runSlot(ctx: Ctx, frozen: ArmSpec, slot: Slot, index: number): Promise<LedgerEntry & { raw: string; leftovers?: boolean }> {
  const { v7, sampler } = ctx;
  // Los escenarios actuales contienen a los históricos con los mismos ids; el plan ya validó el modo.
  const sc = CURRENT_SCENARIOS.find((s) => s.id === slot.scenario)!;
  let arm = frozen;
  const runId = randomUUID(), nonce = randomUUID().replace(/-/g, "");
  const covered = !!ctx.focus?.covered;
  const label = covered ? COVERED_AMENDMENT.label : FOCUS_AMENDMENT.label;
  const entry: LedgerEntry & { raw: string; leftovers?: boolean } = { ...(ctx.focus ? { focus: label } : {}), ...(ctx.pair ? { pair: ctx.pair } : {}), slot: index, round: slot.round, arm: slot.arm, scenario: sc.id, warmup: slot.warmup, valid: false, reasons: [], metrics: {}, raw: `${runId}.json` };
  // Conductor v7: arranque y MCP usan Inicio / editor en reposo; guardado y ventanas, su propio escenario.
  const driverScenario = sc.kind === "startup" ? "home-idle" : sc.kind === "mcp" ? "editor-idle" : sc.id;
  const cmd = v7.scenario.gateCommand(driverScenario, "cdp", nonce, ctx.expect);
  if ("missing" in cmd) return { ...entry, reasons: [typeof cmd.missing === "string" ? cmd.missing : "escenario no disponible"] };
  const port = await freePort(), cdpPort = await freePort();
  assertSafePorts({ server: port, cdp: cdpPort });
  const fixture = FIXTURES[sc.fixture];
  const prof = makeProfile(port, fixture.cards, ctx.focus?.window);
  if (prof.doc) {
    const doc = v7.fixtures.makeDoc(fixture.cards);
    if (v7.run.countNodes(doc) !== fixture.nodes) throw new Error(`fixture ${sc.fixture} con nodos distintos del contrato`);
    writeFileSync(prof.doc, JSON.stringify(doc), { mode: 0o600 });
  }
  const errors: string[] = [], guard: GuardSample[] = [], geometry: Array<GeometrySample & { obstruction?: string[] }> = [], detail: Record<string, unknown> = { ...(ctx.focus ? { focus: label, ...(covered ? { launchSwitches: COVERED_AMENDMENT.launchSwitches } : {}), window: ctx.focus.window, nativeFocus: FOCUS_AMENDMENT.nativeFocus } : {}), runId, arm: arm.role, app: arm.app, buildId: arm.identity.buildId, runtime: arm.runtime, scenario: sc.id, driverScenario };
  if (sc.freshCopy) {
    try { const f = freshCopy(frozen, prof.tmp); arm = f.arm; detail.freshCopy = f.provenance; }
    catch (e) { rmSync(prof.tmp, { recursive: true, force: true }); return { ...entry, reasons: [`copia nueva: ${(e as Error).message}`] }; }
  }
  const ac = new AbortController();
  const wall = setTimeout(() => ac.abort(new Error("tope de reloj de la corrida")), RUN_WALL_MS(sc.windowMs));
  const onStop = () => ac.abort(new Error("interrumpida por señal"));
  ctx.stop.addEventListener("abort", onStop, { once: true });
  const owned = new Map<string, Ident>();
  const marks: StartupMarks = {};
  let stopDisk: (() => Promise<void> | undefined) | undefined;
  let root: (Ident & { path: string }) | undefined, cdp: Awaited<ReturnType<typeof cdpPage>> | undefined, reports: GateReport[] = [], readySeenAt: number | undefined, watching = true;
  const mcps: McpProc[] = [];
  /** Identidades MCP vistas (raíces + descendientes), para esperar a todas al cerrar. */
  const mcpOwned = new Map<string, Ident>();
  const noteOwned = (procs: readonly ProcEntry[]) => { if (!root) return; const at = v7.sampler.attributeTable(root.pid, root.startUs, procs, process.getuid!(), v7.run.ancestorChain(procs, process.pid)[0], { tolerateUnknown: true }); if (at.ok) for (const m of at.members) owned.set(`${m.pid}@${m.startUs}`, m); };
  let injected = false, launchAttempted = false;
  const poll = async () => {
    if (!cdp) return;
    const l = await evalValue<GateReport[] | null>(cdp.send, "window.__javGate ? window.__javGate.log() : null").catch(() => undefined);
    if (l) reports = l.filter((r) => r.nonce === nonce);
    else if (l === null && injected && readySeenAt === undefined) { if (ctx.focus) await enableFocusEmulation(cdp.send).catch((e) => ac.abort(e)); await evalValue(cdp.send, v7.scenario.gateDriverJs(cmd)); }
  };
  const watcher = (async () => {
    while (watching) {
      await poll();
      if (marks.barrier === undefined && reports.some((r) => r.stage === "barrier" || r.stage === "armed")) marks.barrier = Date.now();
      if (readySeenAt === undefined && reports.some((r) => r.stage === "armed")) readySeenAt = Date.now();
      const started = readySeenAt !== undefined;
      const env = [...reports].reverse().find((r) => r.env)?.env;
      const s: GuardSample = { atMs: Date.now(), lock: await v7.platform.readLockStateAsync(), phase: started ? "run" : "pre", ...v7.platform.visibilityOf(env, started ? Date.now() - readySeenAt! : undefined) };
      guard.push(s);
      const v = v7.platform.guardVerdict(s);
      if (v && (s.lock !== "unlocked" || started)) ac.abort(new Error(v));
      await sleep(v7.platform.GUARD_INTERVAL.minMs + 50);
    }
  })();
  // Geometría nativa (solo con la enmienda): ventana propia, en pantalla, en la geometría pedida y sin nada encima.
  let geoWatching = !!ctx.focus;
  let geometryStartMs: number | undefined;
  const geoLoop = (async () => {
    while (geoWatching) {
      const at0 = Date.now();
      if (root && ctx.focus) {
        const pids = new Set([root.pid, ...[...owned.values()].map((o) => o.pid)]);
        // Modo cubierto: una ventana encima no invalida; su estado se registra en cada muestra para compararlo.
        const s: GeometrySample & { obstruction?: string[] } = await readWindowGeometry().then((g) => {
          const present = g.windows.some((w) => pids.has(w.pid) && w.layer === 0);
          if (covered) { const v = geometryState(g, { pids, expected: ctx.focus!.window }); return { atMs: g.atMs, ok: v.ok, windowPresent: present, ...(v.ok ? { obstruction: v.obstruction } : { reason: v.reason }) }; }
          const v = unobscuredVerdict(g, { pids, expected: ctx.focus!.window }); return { atMs: g.atMs, ok: v.ok, windowPresent: present, ...(v.ok ? {} : { reason: v.reason }) };
        }, (e: Error) => ({ atMs: Date.now(), ok: false, reason: e.message }));
        // Arranque: no existe ventana antes de crearla. Desde la primera observación propia, toda lectura cuenta,
        // incluso si todavía no hay CDP ni «armed» (una ventana cubierta nunca se descarta como preparación).
        if (s.windowPresent && (!covered || readySeenAt !== undefined)) geometryStartMs ??= s.atMs;
        geometry.push(s);
        if (!s.ok && (geometryStartMs !== undefined || readySeenAt !== undefined)) ac.abort(new Error(`geometría: ${s.reason}`));
      }
      await sleep(Math.max(0, 500 - (Date.now() - at0)));
    }
  })();
  try {
    if (v7.platform.readLockState() !== "unlocked") throw new Error("pantalla bloqueada o ilegible antes de lanzar");
    const before = await sampler.tick([]);
    if (before.procs.some((p) => p.path === arm.exe)) throw new Error("el artefacto exacto ya está en ejecución: no se toca");
    const ancestors = v7.run.ancestorChain(before.procs, process.pid);
    marks.launch = Date.now();
    // El colector histórico valida solo CDP. Los tres argumentos fijos de la enmienda se añaden aquí,
    // después de su --args, sin alterar la herramienta fijada ni aceptar opciones del entorno.
    const launch = [...v7.run.launchArgs(arm.app, prof.env, join(prof.tmp, "app.stdout"), join(prof.tmp, "app.stderr"), launchExtras(cdpPort, false)), ...(covered ? COVERED_AMENDMENT.launchSwitches : [])];
    launchAttempted = true;
    const o = spawnSync("/usr/bin/open", launch, { encoding: "utf8", timeout: 15_000, env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" } });
    if (o.status !== 0) throw new Error(`open falló (${o.status})`);
    const health = (async () => { for (const end = Date.now() + 60_000; Date.now() < end && !ac.signal.aborted;) { if (await localJson(`http://127.0.0.1:${port}/api/health`, 500).then(() => true, () => false)) { marks.health = Date.now(); return; } await sleep(25); } })();
    for (const end = Date.now() + 30_000; !root && Date.now() < end && !ac.signal.aborted;) {
      const r = v7.run.pickRoot((await sampler.tick([])).procs, arm.exe, marks.launch * 1000);
      if (r === "ambiguous") throw new Error("varias raíces con la ruta exacta");
      if (r) { root = r; marks.root = Date.now(); } else await sleep(25);
    }
    if (!root) throw new Error("raíz sin identificar en 30 s");
    cdp = await cdpPage(cdpPort, port, ac.signal);
    marks.page = Date.now();
    if (ctx.focus) await enableFocusEmulation(cdp.send);
    if ((await evalValue<string>(cdp.send, v7.scenario.gateDriverJs(cmd))) !== "started") throw new Error("conductor v7 no arrancó");
    injected = true;
    for (const end = Date.now() + 90_000; !reports.some((r) => r.stage === "armed" || r.stage === "done") && Date.now() < end && !ac.signal.aborted;) { await poll(); await sleep(25); }
    await health;
    const armed = reports.find((r) => r.stage === "armed");
    if (!armed) throw new Error("barrera de preparación sin «armed»");
    readySeenAt ??= Date.now();
    errors.push(...v7.run.identityOf(armed, driverScenario === "home-idle" ? "none" : sc.fixture).problems);
    noteOwned((await sampler.tick([])).procs);
    if (ctx.focus) {
      if (sc.kind === "startup") {
        detail.startupFocusScope = "geometría desde la primera ventana observada; rAF comprobado después del arranque";
        if (!covered && (geometryStartMs === undefined || geometryStartMs > marks.page!)) errors.push("arranque: ventana no observada antes de conectar CDP");
        if (covered) detail.startupFocusScope = "comparación relativa: geometría desde la primera observación tras armed; preparación conservada sin acreditar visibilidad anterior a CDP";
      }
      await rafCheck(cdp.send, sc.kind === "startup" ? "tras-arranque" : "antes", detail, errors);
    }

    if (sc.kind === "startup") {
      const r = reduceStartup(marks);
      if (!r.ok) errors.push(r.reason); else Object.assign(entry.metrics, { rootMs: r.rootMs, healthMs: r.healthMs, pageMs: r.pageMs, homeReadyMs: r.homeReadyMs });
      const rep = readJson(prof.env.JAV_STARTUP_REPORT!);
      if (rep) detail.desktopStartup = rep;
    } else if (sc.kind === "mcp") {
      if (!(await v7.scenario.startOverCdp(cdp, nonce))) throw new Error("start(nonce) rechazado");
      Object.assign(entry.metrics, await runMcp(ctx, arm, prof, sc.mcpClients!, sc.windowMs, root, mcps, mcpOwned, errors, detail, ac.signal));
    } else {
      let done: GateReport | null = null, t0Epoch: number | undefined;
      const savedText = () => { try { return readFileSync(prof.doc ?? join(prof.docsDir, "jav-starter.jav"), "utf8"); } catch { return undefined; } };
      let diskSeen: number | undefined, diskPolling = false;
      const diskPoll = async () => { while (diskPolling && diskSeen === undefined) { if (savedText()?.includes(cmd.text)) diskSeen = Date.now(); await sleep(10); } };
      let diskTask: Promise<void> | undefined;
      stopDisk = () => { diskPolling = false; return diskTask; };
      const collect = covered
        ? (options: CoveredWindowOptions) => sampleCoveredWindow(v7.covered, sampler as unknown as CoveredSampler, options)
        : (options: CoveredWindowOptions) => v7.collector.sampleGateWindow(sampler, options as unknown as Record<string, unknown>);
      const win = await collect({
        logicalCpus: availableParallelism(),
        root, ancestors, durationMs: sc.windowMs, intervalMs: RUNS.samplerIntervalMs, uid: process.getuid!(), expected: expectedFor(arm),
        callbacks: {
          onStart: async () => {
            // El sondeo del .jav empieza antes del tecleo y dura hasta el cierre: no depende de `onStop`.
            if (sc.kind === "save") { diskPolling = true; diskTask = diskPoll(); }
            if (!(await v7.scenario.startOverCdp(cdp!, nonce))) throw new Error("start(nonce) rechazado");
            for (const end = Date.now() + 2000; !reports.some((r) => r.stage === "ready") && Date.now() < end;) { await poll(); await sleep(10); }
            t0Epoch = reports.find((r) => r.stage === "ready")?.t0Epoch;
            if (!t0Epoch) throw new Error("sin «ready» tras start");
          },
          onStop: async () => {
            for (const end = (t0Epoch ?? Date.now()) + sc.windowMs + 15_000; !(done = v7.scenario.finalReport(reports)) && Date.now() < end && !ac.signal.aborted;) {
              await poll();
              await sleep(100);
            }
          },
          checkValid: () => {
            const g = guard.at(-1);
            if (!g) return { ok: false, reason: "sin vigilante" };
            // Como v7: la última lectura puede preceder a armed. Recalcular con
            // el entorno recibido y la misma gracia acotada, sin suponer visibilidad.
            const env = [...reports].reverse().find((r) => r.env)?.env;
            const v = v7.platform.guardVerdict({ ...g, phase: "run", ...v7.platform.visibilityOf(env, Date.now() - readySeenAt!) });
            if (v) return { ok: false, reason: v };
            if (ctx.focus) {
              const last = geometry.at(-1);
              if (!last || Date.now() - last.atMs > FOCUS_AMENDMENT.geometry.maxGapMs) return { ok: false, reason: "geometría sin lectura reciente" };
              if (!last.ok) return { ok: false, reason: `geometría: ${last.reason}` };
            }
            return { ok: true };
          },
          signal: ac.signal,
        },
      });
      detail.window = win;
      if (covered) entry.accounting = { footprintMedianUpperMiB: win.gate.physFootprintMedianUpperMiB ?? null, cpuSecondsUpper: win.gate.cpuSecondsUpper ?? null, unknownCount: win.unknown.length };
      if (!win.valid) errors.push(...win.reasons.map((r) => `ventana: ${r}`));
      else Object.assign(entry.metrics, {
        footprintMedianMiB: win.gate.physFootprintMedianMiB!, ...(win.gate.physFootprintMedianUpperMiB != null ? { footprintMedianUpperMiB: win.gate.physFootprintMedianUpperMiB } : {}),
        footprintPeakMiB: win.physFootprintBytes!.peak / MiB, rssMedianMiB: win.residentBytes!.median / MiB, rssPeakMiB: win.residentBytes!.peak / MiB,
        cpuSeconds: win.gate.cpuSeconds!, cpuSecondsUpper: win.gate.cpuSecondsUpper!, unknownCount: win.gate.unknownCount ?? 0,
      });
      const final = done as GateReport | null;
      const receipt = v7.run.receiptFrom(cmd as GateCommand, final, savedText());
      detail.receipt = { checks: receipt.checks, invalid: receipt.invalid, refused: receipt.refused };
      const failed = Object.entries(receipt.checks).filter(([, ok]) => !ok).map(([k]) => k);
      if (failed.length) errors.push(`conductor: ${failed.join(", ")}`);
      if (receipt.refused) errors.push(`conductor: ${receipt.refused}`);
      errors.push(...receipt.invalid.map((r) => `conductor: ${r}`));
      errors.push(...v7.run.fixtureDocProof(readdirSync(prof.docsDir), savedText(), fixture).problems);
      if (sc.kind === "save") {
        const m = final?.marks ?? [], typeEnd = m.find((x) => x.action === "type")?.endMs, ackEnd = m.find((x) => x.action === "save")?.endMs;
        const toEpoch = (ms: number | undefined) => (ms === undefined || !t0Epoch ? undefined : t0Epoch + ms);
        // Plazo corto tras el informe final para ver el .jav, con el sondeo aún vivo.
        for (const end = Date.now() + 5000; diskSeen === undefined && Date.now() < end;) await sleep(10);
        await stopDisk?.();
        const r = reduceSave(toEpoch(typeEnd), toEpoch(ackEnd), diskSeen);
        if (!r.ok) errors.push(r.reason); else Object.assign(entry.metrics, { saveMs: r.saveMs, saveAckMs: r.ackMs });
      }
    }
    if (ctx.focus) await rafCheck(cdp.send, "después", detail, errors);
  } catch (e) { errors.push((e as Error).message); }
  finally {
    const geometryEndMs = Date.now();
    geoWatching = false; await geoLoop;
    if (ctx.focus) {
      detail.geometryWindow = { startMs: geometryStartMs, endMs: geometryEndMs };
      errors.push(...(geometryStartMs !== undefined ? geometryProblems(geometry, geometryStartMs, geometryEndMs, FOCUS_AMENDMENT.geometry.maxGapMs) : ["geometría: ninguna ventana propia observada"]));
      if (covered && geometryStartMs !== undefined) {
        const o = obstructionProblems(geometry, geometryStartMs, geometryEndMs);
        errors.push(...o.problems);
        const raf = (detail.raf ?? {}) as Record<string, { ok?: boolean; fps?: number }>;
        const w = ctx.focus.window;
        entry.pairEvidence = { obstruction: o.obstruction ?? ["?"], window: `${w.x},${w.y},${w.width}x${w.height}`, renderer: { visibility: [...new Set(reports.flatMap(r => r.env ? [r.env.vis] : []))].sort().join(","), rafOk: Object.values(raf).length === 2 && Object.values(raf).every((v) => v.ok === true), fps: Object.values(raf).flatMap(v => typeof v.fps === "number" ? [v.fps] : []) } };
      }
    }
    watching = false; await watcher; clearTimeout(wall); ctx.stop.removeEventListener("abort", onStop);
    const why = (ac.signal.reason as Error | undefined)?.message;
    if (ac.signal.aborted && why && !errors.includes(why)) errors.push(why);
    await stopDisk?.();
    const mcpLeft = await stopMcps(sampler, mcps, mcpOwned);
    if (mcpLeft) errors.push(`cierre: ${mcpLeft} proceso(s) MCP propios siguen vivos tras SIGTERM; perfil conservado, sin forzar`);
    if (cdp) { await evalValue(cdp.send, `window.__javGate && window.__javGate.abort("fin")`).catch(() => {}); cdp.close(); }
    errors.push(...await shutdownOwnedApp(v7, sampler, root, owned, noteOwned, launchAttempted));
  }
  for (const n of ["app.stdout", "app.stderr"]) { const f = join(prof.tmp, n); if (existsSync(f) && statSync(f).size <= 8 * MiB) writeFileSync(join(ctx.raw, `${runId}.${n}`), readFileSync(f), { mode: 0o600 }); }
  entry.reasons = [...new Set(errors)];
  entry.leftovers = entry.reasons.some((r) => r.startsWith("cierre"));
  detail.launchAttempted = launchAttempted;
  if (entry.leftovers) detail.retainedProfile = prof.tmp;
  entry.valid = entry.reasons.length === 0 && Object.keys(entry.metrics).length > 0;
  // Modo cubierto: una corrida inválida (p. ej. rAF lento en los dos brazos) conserva sus muestras de proceso como
  // evidencia, fuera de `metrics`: nunca se resumen ni cuentan.
  if (covered && !entry.valid && Object.keys(entry.metrics).length) { entry.retainedMetrics = entry.metrics; entry.metrics = {}; }
  writeFileSync(join(ctx.raw, entry.raw), JSON.stringify({ ...entry, detail, marks, guard, geometry, reports, mcp: mcps.map((m) => ({ marks: m.marks, stderr: m.stderr.slice(0, 4096) })) }, null, 2), { mode: 0o600 });
  // Perfil borrado solo si no queda ningún proceso propio (si no, se conserva como evidencia).
  if (!entry.leftovers) rmSync(prof.tmp, { recursive: true, force: true });
  return entry;
}

function readJson(f: string): unknown { try { return statSync(f).size < 1 * MiB ? JSON.parse(readFileSync(f, "utf8")) : undefined; } catch { return undefined; } }

export async function shutdownOwnedApp(v7: V7, sampler: NativeSampler, root: (Ident & { path: string }) | undefined, owned: Map<string, Ident>, noteOwned: (p: readonly ProcEntry[]) => void, launchAttempted: boolean): Promise<string[]> {
  if (!root) return launchAttempted ? ["cierre: lanzamiento sin raíz identificada; cierre desconocido, perfil y candado conservados"] : [];
  try {
    const t = (await sampler.tick([])).procs;
    noteOwned(t); owned.set(`${root.pid}@${root.startUs}`, root);
    if (v7.platform.mayTerminate(root, t)) process.kill(root.pid, "SIGTERM");
    for (const end = Date.now() + 30_000; Date.now() < end;) {
      const live = (await sampler.tick([])).procs;
      if (![...owned.values()].some((o) => live.some((p) => p.pid === o.pid && p.startUs === o.startUs))) return [];
      await sleep(250);
    }
    return ["cierre: un proceso propio sigue vivo tras SIGTERM; perfil conservado, sin forzar"];
  } catch (e) { return [`cierre: ${(e as Error).message}`]; }
}

export interface McpProc { child: ChildProcessWithoutNullStreams; marks: McpClientMarks; stderr: string; ident?: Ident }

/** SIGTERM a cada MCP vivo y espera a TODAS las identidades MCP vistas (raíces y descendientes). Nunca SIGKILL.
 * Devuelve cuántas siguen vivas tras el plazo. */
async function stopMcps(sampler: NativeSampler, mcps: readonly McpProc[], owned: Map<string, Ident>): Promise<number> {
  if (!mcps.length) return 0;
  for (const m of mcps) if (m.ident) owned.set(`${m.ident.pid}@${m.ident.startUs}`, m.ident);
  for (const m of mcps) if (m.child.exitCode === null && m.child.signalCode === null) { m.child.stdin.end(); m.child.kill("SIGTERM"); }
  let live = owned.size;
  for (const end = Date.now() + 10_000; Date.now() < end;) {
    const t = (await sampler.tick([])).procs;
    live = [...owned.values()].filter((o) => t.some((p) => p.pid === o.pid && p.startUs === o.startUs)).length;
    if (!live && mcps.every((m) => m.child.exitCode !== null || m.child.signalCode !== null)) return 0;
    await sleep(100);
  }
  return Math.max(live, mcps.filter((m) => m.child.exitCode === null && m.child.signalCode === null).length);
}

/** N MCP empaquetados con el runtime del brazo y el MISMO perfil aislado, simultáneos. Arranque por cliente; RSS de
 * los procesos MCP en una ventana tras completar initialize + 10 jav_get_state; la app, en instantáneas antes y después. */
async function runMcp(ctx: Ctx, arm: ArmSpec, prof: ReturnType<typeof makeProfile>, n: number, windowMs: number, root: Ident, mcps: McpProc[], owned: Map<string, Ident>, errors: string[], detail: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, number>> {
  const { v7, sampler } = ctx, uid = process.getuid!();
  const appRss = async () => { const t = await sampler.tick([]); const at = v7.sampler.attributeTable(root.pid, root.startUs, t.procs, uid); if (!at.ok) throw new Error(`app: ${at.reason}`); const u = await sampler.tick(at.members); if (u.errors.length) throw new Error("app: uso ilegible"); return u.usage.reduce((s, x) => s + x.resident, 0) / MiB; };
  const appBefore = await appRss();
  for (let i = 0; i < n; i++) {
    const c = mcpCommand(arm, prof.env, prof.home, `Bench MCP ${i + 1}`);
    const marks: McpClientMarks = { spawnAt: Date.now(), callsOk: 0, callErrors: 0 };
    const child = spawn(c.file, c.args, { env: c.env, cwd: prof.home, stdio: ["pipe", "pipe", "pipe"] });
    const rec: McpProc = { child, marks, stderr: "" };
    mcps.push(rec);
    // Sin estos oyentes un ENOENT/EPIPE lanzaría fuera del try y saltaría el cierre.
    child.on("error", (e) => { marks.exitedEarly ??= `error: ${e.message}`; });
    child.stdin.on("error", (e) => { marks.exitedEarly ??= `stdin: ${e.message}`; });
    child.stdout.on("error", () => {}); child.stderr.on("error", () => {});
    let buf = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      try { const { frames, rest } = splitFrames(buf + d); buf = rest; for (const f of frames) { if (f.id === 1 && !f.error) marks.initAt ??= Date.now(); else if (typeof f.id === "number" && f.id > 1) { if (f.error || (f.result as { isError?: boolean })?.isError) marks.callErrors++; else marks.callsOk++; } } }
      catch (e) { marks.exitedEarly ??= (e as Error).message; }
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => { if (rec.stderr.length < 16_384) rec.stderr += d; });
    child.on("exit", (code, sig) => { marks.exitedEarly ??= `código ${code ?? sig}`; });
    if (child.pid !== undefined) for (const line of mcpRequests()) child.stdin.write(line);
  }
  const t0 = await sampler.tick([]);
  for (const m of mcps) { const p = t0.procs.find((x) => x.pid === m.child.pid && x.ppid === process.pid); if (p) { m.ident = { pid: p.pid, startUs: p.startUs }; owned.set(`${p.pid}@${p.startUs}`, m.ident); } }
  for (const end = Date.now() + 30_000; Date.now() < end && !signal.aborted && mcps.some((m) => !m.marks.exitedEarly && m.marks.callsOk + m.marks.callErrors < 10);) await sleep(25);
  const results = mcps.map((m) => reduceMcpClient(m.marks));
  for (const r of results) if (!r.ok) errors.push(r.reason);
  const roots = mcps.flatMap((m) => (m.ident ? [m.ident] : []));
  if (roots.length !== n) errors.push("raíz MCP sin identificar en la tabla");
  const ticks: McpTick[] = [];
  // Solo los MCP propios (PID + arranque exactos) y sus descendientes por `ppid` (`mcpAccount.ownedTree`): un proceso
  // ajeno transitorio con responsabilidad ilegible no entra ni invalida; un proceso conocido ilegible sí.
  const known = new Map<string, Ident>(owned);
  for (const end = Date.now() + windowMs; Date.now() <= end && !signal.aborted;) {
    const at0 = Date.now(), t = await sampler.tick([]);
    const tree = ownedTree(roots, known, t.procs);
    const members = new Map(tree.members.map((m) => [`${m.pid}@${m.startUs}`, m]));
    for (const [k, m] of members) owned.set(k, m);
    const ambiguous = tree.missingRoots.length;
    const u = await sampler.tick([...members.values()]);
    ticks.push({ atMs: at0, members: [...members.values()], usage: u.usage, ambiguous, errors: u.errors.length });
    await sleep(Math.max(0, RUNS.samplerIntervalMs - (Date.now() - at0)));
  }
  const w = reduceMcpWindow(ticks, n, RUNS.samplerIntervalMs);
  detail.mcpWindow = w;
  const appAfter = await appRss();
  if (!w.ok) { errors.push(`MCP: ${w.reason}`); return {}; }
  const init = results.flatMap((r) => (r.ok ? [r.initMs] : []));
  if (init.length !== n) return {};
  return { mcpRssMedianMiB: w.rssMiB.median, mcpRssPeakMiB: w.rssMiB.peak, mcpFootprintMedianMiB: w.footprintMiB.median, mcpRssPerClientMiB: w.rssMiB.median / n, mcpInitMaxMs: Math.max(...init), mcpInitMedianMs: median(init), appRssBeforeMiB: appBefore, appRssAfterMiB: appAfter };
}
