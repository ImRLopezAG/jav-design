/**
 * Acreditación **manual** (macOS/Linux, nunca en CI) de la protección de salida con el servidor **empaquetado** real:
 *
 *   npx tsx scripts/check-packaged-quit.ts --app "<…/Jav Design Nightly.app>" --channel nightly --backend bun-embedded
 *   npx tsx scripts/check-packaged-quit.ts --app "<…/Jav Design.app>" --channel production --backend node
 *
 * `--backend` es obligatorio y se contrasta con `build-identity.json` (`selectPackage`): nunca se deduce del entorno ni
 * se cae a otro runtime. El hijo se lanza con la misma orden que usa Electron (`packagedServerLaunch`): el binario de
 * Electron con `ELECTRON_RUN_AS_NODE` y `server.mjs` (Node), o `jav-backend server` (Bun embebido). El padre llama al
 * `createQuitGuard` real de `desktop/quitGuard.ts` sobre el canal IPC real (`jav:flush-documents`).
 *
 * Escenarios, cada uno con documentos, perfil privado, exportaciones y HOME temporales (rutas con espacios):
 * - `failed-save`: documento sintético guardado → carpeta de documentos en 0500 → edición por `POST /api/rpc` →
 *   la salida debe decidir `stay` sin apagar el servidor y el disco conserva la versión anterior; luego se reintenta
 *   tras restaurar el modo (dentro de la decisión `retry`) → guardado, la edición está en disco, `jav:shutdown` y código 0.
 * - `normal`: edición y salida inmediata → sin diálogo, guardado, `jav:shutdown` y código 0.
 *
 * Repite ambos escenarios con `jav:shutdown` y con `killProcessTree(SIGTERM)`, como el escritorio POSIX.
 * **Límites**: el padre ejecuta Node/tsx (puede ser el Node embebido de Electron con ELECTRON_RUN_AS_NODE), no el shell
 * gráfico; no acredita `before-quit`, los diálogos nativos ni la ventana. Con Bun no se abren las tuberías del
 * decodificador (fd 4/5): la importación web no se prueba.
 * Sale con 1 si falla una comprobación. Informe en `.factory/packaged-quit/report.json`.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createQuitGuard } from "../desktop/quitGuard.ts";
import { killProcessTree } from "../src/server/agents/process.ts";
import { expectationFromArgs, packagePaths, selectPackage, type SelectedPackage } from "./desktopPackage.ts";
import { freePort } from "./bunBackend.ts";
import { assertSafePorts } from "./safePorts.ts";

const ROOT = resolve(import.meta.dirname, "..");
const HEALTH_MS = 30_000;
const EXIT_MS = 20_000;
const SAVE_MS = 10_000;

export interface QuitArgs { app: string; channel: "production" | "nightly"; backend: "node" | "bun-embedded"; out: string }

/** `--app` y `--backend` son obligatorios; `bun` (dispatcher con JS externo) no cuenta como Nightly final. */
export function parseQuitArgs(argv: readonly string[], root = ROOT): QuitArgs {
  const value = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    if (i >= 0 && argv.indexOf(`--${name}`, i + 1) >= 0) throw new Error(`Opción repetida: --${name}`);
    const v = i < 0 ? undefined : argv[i + 1];
    if (i >= 0 && (v === undefined || v.startsWith("--"))) throw new Error(`Falta el valor de --${name}`);
    return v;
  };
  const expect = expectationFromArgs(argv);
  const app = value("app");
  if (!app) throw new Error("--app es obligatorio: ruta del paquete compilado");
  if (expect.backend !== "node" && expect.backend !== "bun-embedded") throw new Error("--backend debe ser node o bun-embedded (no se deduce)");
  return { app: resolve(app), channel: expect.channel!, backend: expect.backend, out: resolve(value("out") ?? join(root, ".factory", "packaged-quit")) };
}

/** Entorno mínimo del hijo: nada del entorno de quien lanza la prueba salvo lo que pide el lanzador del paquete. */
export function childEnv(pkg: Pick<SelectedPackage, "server" | "mcp" | "resources">, home: string, port: number): Record<string, string> {
  return {
    PATH: "/usr/bin:/bin", HOME: home, TMPDIR: join(home, "tmp"),
    JAV_PORT: String(port), JAV_INSTANCE_ID: "quit-probe",
    JAV_DOCS_DIR: join(home, "docs"), JAV_PRIVATE_DIR: join(home, "private"),
    JAV_CAPTURE_HISTORY_DIR: join(home, "private", "browser-history"),
    JAV_DIST_DIR: join(pkg.resources, "editor"), JAV_MCP_BUNDLE: join(pkg.resources, "server", "mcp.mjs"),
    JAV_EXPORT_ROOT: join(home, "exports"), JAV_AGENT_WORKDIR: join(home, "work"),
    JAV_FONTS_OFFLINE: "1", JAV_SPAWN: "0", JAV_WEB_IMPORT: "0", JAV_MCP_AUTOSTART: "0",
    ...pkg.server.env,
  };
}

interface Check { name: string; ok: boolean; detail?: string }
interface Scenario { name: string; checks: Check[]; stderrTail?: string }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(what: string, test: () => boolean | Promise<boolean>, ms: number, step = 100) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (await test()) return; await sleep(step); }
  throw new Error(`Plazo agotado: ${what}`);
}

class Server {
  readonly home: string;
  readonly docs: string;
  child!: ChildProcess;
  port = 0;
  stderr = "";
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }> = Promise.resolve({ code: null, signal: null });
  closed = false;
  constructor(readonly pkg: SelectedPackage, label: string) {
    this.home = mkdtempSync(join(tmpdir(), `jav quit ${label} `));
    this.docs = join(this.home, "docs");
    for (const dir of ["docs", "private", "exports", "work", "tmp"]) mkdirSync(join(this.home, dir), { mode: 0o700 });
  }
  async start() {
    this.port = await freePort();
    assertSafePorts({ server: this.port });
    // Grupo propio: la limpieza mata solo lo que lanzó esta prueba.
    this.child = spawn(this.pkg.server.command, [...this.pkg.server.args], {
      cwd: this.home, env: childEnv(this.pkg, this.home, this.port), stdio: ["ignore", "ignore", "pipe", "ipc"], detached: true,
    });
    this.exit = new Promise(r => this.child.once("close", (code, signal) => { this.closed = true; r({ code, signal }); }));
    this.child.stderr!.setEncoding("utf8").on("data", (c: string) => { this.stderr = (this.stderr + c).slice(-16_384); });
    await until("/api/health del servidor empaquetado", async () => {
      if (this.closed) throw new Error(`El servidor terminó al arrancar: ${this.stderr.slice(-2000)}`);
      const h = await this.rpc<{ pid?: number }>("health").catch(() => null);
      return h?.pid === this.child.pid;
    }, HEALTH_MS, 150);
    if (!this.child.connected) throw new Error("El servidor empaquetado no abrió el canal IPC");
  }
  async rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const res = await fetch(`http://127.0.0.1:${this.port}/api/rpc`, {
      method: "POST", headers: { "content-type": "application/json", "x-jav-client": "smoke" },
      body: JSON.stringify({ method, params: { agent: "Tú", ...params } }), signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json()) as { ok: boolean; result?: T; error?: string };
    if (!body.ok) throw new Error(`${method}: ${body.error}`);
    return body.result as T;
  }
  file(id: string) { return readFileSync(join(this.docs, `${id}.jav`), "utf8"); }
  async waitExit(ms: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([this.exit, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), ms); })]); }
    finally { clearTimeout(timer); }
  }
  /** Limpieza acotada: restaura permisos, mata solo el grupo propio y borra la carpeta solo si el hijo cerró. */
  async dispose() {
    try { chmodSync(this.docs, 0o700); } catch { /* ya no existe */ }
    if (this.child?.pid && !this.closed) {
      try { process.kill(-this.child.pid, "SIGKILL"); } catch { try { this.child.kill("SIGKILL"); } catch { /* ya salió */ } }
      await this.waitExit(5000);
    }
    if (this.closed || !this.child) rmSync(this.home, { recursive: true, force: true });
    else console.error(`[quit] el servidor ${this.child.pid} no cerró; se conserva ${this.home}`);
  }
}

async function createSynthetic(s: Server, marker: string) {
  const { id } = await s.rpc<{ id: string }>("createDocument", { name: "Prueba de salida" });
  await s.rpc("batch", { docId: id, ops: [{ op: "insert", node: { id: "quit-probe", type: "rect", name: marker, width: 10, height: 10 } }] });
  await until("guardado inicial en disco", () => existsSync(join(s.docs, `${id}.jav`)) && s.file(id).includes(marker), SAVE_MS);
  return id;
}

type ShutdownMode = "ipc" | "sigterm";
function guardFor(s: Server, decide: (problem: string) => Promise<"stay" | "retry" | "discard">, mode: ShutdownMode) {
  const log = { prevented: 0, decisions: [] as string[], keptOpen: 0, shutdowns: 0 };
  const guard = createQuitGuard({
    decide: async problem => { log.decisions.push(problem); return decide(problem); },
    keepOpen: () => { log.keptOpen++; },
    shutdown: child => {
      log.shutdowns++;
      if (mode === "sigterm" && child?.pid) killProcessTree(child.pid, "SIGTERM");
      else if (child?.connected) child.send({ type: "jav:shutdown" }, () => {});
    },
  });
  const quit = () => guard({ preventDefault: () => { log.prevented++; } }, s.child, true);
  return { log, quit };
}

async function failedSave(pkg: SelectedPackage, mode: ShutdownMode): Promise<Scenario> {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail?: string) => { checks.push({ name, ok, ...(detail && { detail }) }); };
  const s = new Server(pkg, "failed-save");
  try {
    await s.start();
    const id = await createSynthetic(s, "quit-antes");
    if (process.getuid?.() === 0) throw new Error("Como root chmod no provoca el fallo de guardado");
    chmodSync(s.docs, 0o500);
    await s.rpc("batch", { docId: id, ops: [{ op: "update", id: "quit-probe", props: { name: "quit-pendiente" } }] });
    await sleep(800); // el autoguardado (250 ms) lo intenta y falla de verdad
    check("con 0500 el disco conserva la versión anterior", s.file(id).includes("quit-antes") && !s.file(id).includes("quit-pendiente"));

    const first = guardFor(s, async () => "stay", mode);
    await first.quit();
    check("el guardado fallido llega como `failed`", first.log.decisions.join() === "failed", first.log.decisions.join());
    check("`stay` mantiene abierto y no apaga", first.log.keptOpen === 1 && first.log.shutdowns === 0 && first.log.prevented === 1);
    await sleep(500);
    check("el servidor sigue vivo con el canal IPC", !s.closed && s.child.connected === true);
    check("la edición sigue pendiente (no en disco)", !s.file(id).includes("quit-pendiente"));
    const state = await s.rpc<{ nodes?: unknown }>("getState", { docId: id }).then(() => true, () => false);
    check("el servidor sigue atendiendo RPC", state);

    let retried = false;
    const second = guardFor(s, async () => {
      if (retried) return "stay";
      retried = true;
      chmodSync(s.docs, 0o700);
      return "retry";
    }, mode);
    await second.quit();
    check("el reintento decide una sola vez (`failed`) y después guarda", second.log.decisions.join() === "failed", second.log.decisions.join());
    check("el reintento apaga una vez sin mantener abierto", second.log.shutdowns === 1 && second.log.keptOpen === 0);
    const exit = await s.waitExit(EXIT_MS);
    check(`sale con código 0 tras ${mode}`, exit?.code === 0, JSON.stringify(exit));
    const text = s.file(id);
    check("la edición pendiente está en disco tras el reintento", text.includes("quit-pendiente") && !text.includes("quit-antes"));
    check("sin errores de guardado al salir", !/no se pudo guardar antes de salir/.test(s.stderr));
    return { name: `failed-save-${mode}`, checks, ...(checks.some(c => !c.ok) && { stderrTail: s.stderr.slice(-2000) }) };
  } catch (error) {
    check("escenario completo", false, error instanceof Error ? error.message : String(error));
    return { name: `failed-save-${mode}`, checks, stderrTail: s.stderr.slice(-2000) };
  } finally { await s.dispose(); }
}

async function normalQuit(pkg: SelectedPackage, mode: ShutdownMode): Promise<Scenario> {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail?: string) => { checks.push({ name, ok, ...(detail && { detail }) }); };
  const s = new Server(pkg, "normal");
  try {
    await s.start();
    const id = await createSynthetic(s, "quit-antes");
    await s.rpc("batch", { docId: id, ops: [{ op: "update", id: "quit-probe", props: { name: "quit-final" } }] });
    const g = guardFor(s, async () => "stay", mode);
    await g.quit(); // sin esperar al autoguardado: la salida debe recogerlo
    check("sin diálogo", g.log.decisions.length === 0, g.log.decisions.join());
    check("apaga una vez", g.log.shutdowns === 1 && g.log.keptOpen === 0 && g.log.prevented === 1);
    const exit = await s.waitExit(EXIT_MS);
    check(`sale con código 0 tras ${mode}`, exit?.code === 0, JSON.stringify(exit));
    check("la última edición está en disco", s.file(id).includes("quit-final"));
    return { name: `normal-${mode}`, checks, ...(checks.some(c => !c.ok) && { stderrTail: s.stderr.slice(-2000) }) };
  } catch (error) {
    check("escenario completo", false, error instanceof Error ? error.message : String(error));
    return { name: `normal-${mode}`, checks, stderrTail: s.stderr.slice(-2000) };
  } finally { await s.dispose(); }
}

async function main() {
  const args = parseQuitArgs(process.argv.slice(2));
  const pkg = selectPackage(packagePaths(ROOT, args.channel, args.app), { channel: args.channel, backend: args.backend });
  if (process.platform === "win32") throw new Error("La prueba de fallo con chmod requiere macOS/Linux");
  const scenarios = [await normalQuit(pkg, "ipc"), await failedSave(pkg, "ipc"), await normalQuit(pkg, "sigterm"), await failedSave(pkg, "sigterm")];
  const report = {
    buildId: pkg.manifest.buildId, channel: pkg.channel, backend: pkg.backend, server: { command: pkg.server.command, args: pkg.server.args },
    parent: { node: process.version, electron: process.versions.electron ?? null, shell: false }, scenarios,
    limits: ["padre Node/tsx, no shell gráfico de Electron", "sin before-quit ni diálogo nativo", "sin tuberías del decodificador"],
  };
  mkdirSync(args.out, { recursive: true });
  writeFileSync(join(args.out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  let failed = false;
  for (const sc of scenarios) for (const c of sc.checks) {
    if (!c.ok) failed = true;
    console.log(`${c.ok ? "✓" : "✗"} [${pkg.backend}] ${sc.name}: ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
  }
  console.log(`Informe: ${join(args.out, "report.json")}`);
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
