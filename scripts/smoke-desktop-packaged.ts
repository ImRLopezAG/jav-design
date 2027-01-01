/**
 * Prueba nativa de la app de escritorio **empaquetada** (no `electron .`): arranque, archivos `.jav` por argumentos
 * (primer arranque y segunda instancia), persistencia tras cerrar y reabrir, exportación (editor empaquetado y MCP
 * empaquetado por ELECTRON_RUN_AS_NODE), snapshot en ventana propia y su descarga, y, con `--agent claude|codex`,
 * un turno REAL de ese CLI (cuenta del usuario, documento temporal, solo lectura, modelo económico).
 *
 *   npx tsx scripts/package-desktop.ts && npx tsx scripts/smoke-desktop-packaged.ts [--agent claude] [--app <ruta>]
 *
 * Todo en una carpeta temporal: documentos, perfil (userData), privados, fuentes, skills, modelos, snapshots y
 * descargas; en macOS, además, llavero simulado (`desktop-smoke-args.ts`). La app se controla por CDP, que solo
 * acepta con `JAV_ALLOW_DEBUG=1`. Al final no queda ningún proceso de la app ni del MCP empaquetado y la carpeta se
 * borra. Solo corre en la plataforma del artefacto: no hay emulación ni Rosetta aquí.
 */
import assert from "node:assert/strict";
import { NATIVE_EDIT_SCOPE } from "../desktop/editScope.ts";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { arch, platform, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import WebSocket from "ws";
import { blankDocument } from "../src/core/library/starter.ts";
import { managedLaunch } from "../src/server/mcpInstance.ts";
import { decodePng, encodePng } from "../src/server/cli/png.ts";
import { DEFAULT_WORKER_FROM_BYTES } from "../src/server/storage/docSerializer.ts";
import { unpackedDir } from "./desktop-config.ts";
import { channelFromArgs, channelIdentity } from "../desktop/channel.ts";
import { nativeSmokeArgs } from "./desktop-smoke-args.ts";
import { expectationFromArgs, selectPackage } from "./desktopPackage.ts";
import { readChannelPort } from "../src/server/web/channelPorts.ts";
import { waitForDesktop } from "./desktopRebuild.ts";
import { STARTUP_MESSAGES, startupStatus, type DesktopStartup } from "../desktop/startup.ts";
import { assertSafePorts } from "./safePorts.ts";
import { FIXTURE_INTER_FILE } from "./web-capture/fixtureServer.ts";

const ROOT = resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const agent = opt("agent") as "claude" | "codex" | undefined;
const hostArch = arch() === "arm64" ? "arm64" : "x64";
const os = platform() === "darwin" ? "mac" : platform() === "win32" ? "win" : "linux";
// `--channel nightly`: prueba «Jav Design Nightly» de release-nightly/ (producción por defecto).
const channel = channelFromArgs(argv);
const channelId = channelIdentity(channel);
const PRODUCT_NAME = channelId.productName;

function appPaths(): { exe: string; resources: string } {
  const out = opt("app") ?? join(ROOT, channelId.releaseDir, unpackedDir(os, hostArch));
  if (os === "mac") {
    const app = out.endsWith(".app") ? out : join(out, `${PRODUCT_NAME}.app`);
    return { exe: join(app, "Contents", "MacOS", PRODUCT_NAME), resources: join(app, "Contents", "Resources") };
  }
  if (os === "win") return { exe: join(out, `${PRODUCT_NAME}.exe`), resources: join(out, "resources") };
  return { exe: join(out, channelId.executableName), resources: join(out, "resources") };
}

const freePort = () =>
  new Promise<number>((r, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => r(port));
    });
  });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      last = err;
    }
    await sleep(100);
  }
  throw new Error(`tiempo agotado: ${what}${last ? ` (${String(last)})` : ""}`);
}

interface Target { id: string; type: string; url: string; webSocketDebuggerUrl: string }
class Cdp {
  readonly errors: string[] = [];
  readonly events: string[] = [];
  private next = 1;
  private pending = new Map<number, (v: { result?: unknown; error?: { message: string } }) => void>();
  private constructor(private ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(String(raw)) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: { exceptionDetails?: { text?: string; exception?: { description?: string } } } };
      if (msg.id) { this.pending.get(msg.id)?.(msg); this.pending.delete(msg.id); }
      if (msg.method && /^(Page|Network)\./.test(msg.method)) this.events.push(`${msg.method} ${JSON.stringify(msg.params).slice(0, 300)}`);
      if (msg.method === "Runtime.exceptionThrown") this.errors.push(msg.params?.exceptionDetails?.exception?.description ?? msg.params?.exceptionDetails?.text ?? "error del renderer");
    });
  }
  static async open(url: string) {
    const ws = new WebSocket(url);
    await new Promise((r, j) => (ws.once("open", r), ws.once("error", j)));
    return new Cdp(ws);
  }
  send<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    const id = this.next++;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((r, j) =>
      this.pending.set(id, (m) => (m.error ? j(new Error(`${method}: ${m.error.message}`)) : r(m.result as T))),
    );
  }
  async eval<T>(expression: string): Promise<T> {
    const out = await this.send<{ result: { value?: T }; exceptionDetails?: { exception?: { description?: string }; text: string } }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
    return out.result.value as T;
  }
  close() {
    this.ws.close();
  }
}
const targets = async (cdpPort: number) => (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as Target[];

// ── Entorno aislado ──────────────────────────────────────────────────

const { exe, resources } = appPaths();
// `--backend node|bun|bun-embedded`: el manifiesto debe declararlo; con `bun-embedded`, sin bundles externos.
const selected = selectPackage({ exe, resources, appRoot: os === "mac" ? resolve(exe, "..", "..", "..") : resolve(exe, "..") }, { ...expectationFromArgs(argv), channel });
const buildIdentity = selected.manifest;
// Windows puede dar %TEMP% con nombre corto 8.3 (`RUNNER~1`): `compare` lo rechaza con razón, como cualquier ruta que no
// sea la real. En macOS y Linux se conserva la ruta tal cual.
const tmp = await mkdtemp(join(os === "win" ? await realpath(tmpdir()) : tmpdir(), "jav-desktop-native-"));
const dirs = Object.fromEntries(
  ["docs", "userData", "private", "fonts", "skills", "models", "downloads", "exports", "inbox", "agent", "channels"].map((d) => [d, join(tmp, d)]),
) as Record<"docs" | "userData" | "private" | "fonts" | "skills" | "models" | "downloads" | "exports" | "inbox" | "agent" | "channels", string>;
for (const d of Object.values(dirs)) await mkdir(d, { recursive: true });
// Carpeta privada como la real (`channelPorts.ts` exige 0700): si no, la app no publica su puerto.
await chmod(dirs.channels, 0o700);
// Snapshots incrustan sus fuentes: la caché temporal empieza vacía y el servidor pide a Google Fonts solo lo que use el
// documento (Inter). `--offline-fonts` usa la fuente local fijada del fixture, sin descargar nada.
const fontsOffline = argv.includes("--offline-fonts");
if (fontsOffline) {
  const file = "a".repeat(32) + ".woff2";
  await mkdir(join(dirs.fonts, "css"));
  await mkdir(join(dirs.fonts, "files"));
  await writeFile(join(dirs.fonts, "files", file), await readFile(FIXTURE_INTER_FILE));
  await writeFile(join(dirs.fonts, "css", "inter.css"), `@font-face { font-family: "Inter"; font-weight: 100 900; font-style: normal; src: url(/api/fonts/google/files/${file}) format("woff2"); }`);
}
const port = await freePort();
const cdpPort = await freePort();
assertSafePorts({ server: port, cdp: cdpPort });
const origin = `http://127.0.0.1:${port}`;
const env: NodeJS.ProcessEnv = {
  ...process.env,
  JAV_PORT: String(port),
  JAV_DOCS_DIR: dirs.docs,
  JAV_USER_DATA_DIR: dirs.userData,
  JAV_PRIVATE_DIR: dirs.private,
  JAV_FONTS_CACHE_DIR: dirs.fonts,
  ...(fontsOffline ? { JAV_FONTS_OFFLINE: "1" } : {}),
  JAV_SKILLS_DIR: dirs.skills,
  JAV_MODELS_DIR: dirs.models,
  JAV_SMOKE_DOWNLOAD_DIR: dirs.downloads,
  // Exportaciones de agentes, carpeta de trabajo y descriptores de canal también temporales.
  JAV_EXPORT_ROOT: dirs.exports,
  JAV_AGENT_WORKDIR: dirs.agent,
  JAV_CHANNELS_DIR: dirs.channels,
  JAV_ALLOW_DEBUG: "1",
};
delete env.ELECTRON_RUN_AS_NODE;

const first = join(dirs.inbox, "Primero.jav");
const second = join(dirs.inbox, "Segundo.JAV");
await writeFile(first, JSON.stringify(blankDocument("Primero")));
await writeFile(second, JSON.stringify(blankDocument("Segundo")));

const report: Record<string, unknown> = {
  platform: platform(), arch: arch(), exe, nativeArtifact: true,
  package: { channel: selected.channel, backend: selected.backend, buildId: buildIdentity.buildId, commit: buildIdentity.commit, runtime: buildIdentity.runtime ?? null },
};
const children: ChildProcess[] = [];
let output = "";
let cleanStart = false;

const startupFiles = new Map<ChildProcess, string>();
function launch(extra: string[]): ChildProcess {
  // macOS: llavero simulado (ver desktop-smoke-args.ts); sin él, tras cada firma ad hoc un diálogo del llavero real
  // bloquea el arranque y la prueba tocaría las credenciales de la persona.
  const startupFile = join(tmp, `desktop-startup-${children.length}.json`);
  const child = spawn(exe, nativeSmokeArgs(os, cdpPort, extra), { env: { ...env, JAV_STARTUP_REPORT: startupFile }, stdio: ["ignore", "pipe", "pipe"] });
  startupFiles.set(child, startupFile);
  child.stdout?.on("data", (d) => (output += String(d)));
  child.stderr?.on("data", (d) => (output += String(d)));
  children.push(child);
  return child;
}
const exited = (child: ChildProcess, ms: number) =>
  new Promise<number | null>((r, j) => {
    if (child.exitCode !== null) return r(child.exitCode);
    const t = setTimeout(() => j(new Error("la app no terminó")), ms);
    child.once("exit", (code) => (clearTimeout(t), r(code)));
  });

/**
 * Cierre normal de la app. En Windows `kill("SIGTERM")` termina el proceso sin guardar ni devolver 0; `taskkill` sin
 * `/F` pide cerrar la ventana, como la persona con la ×, pero solo la de encima: se repite mientras quede alguna (aquí,
 * la del snapshot y la del editor). Sin ventanas no se insiste: el guardado y la salida son cosa de la app.
 */
async function requestQuit(child: ChildProcess) {
  if (os !== "win") return void child.kill("SIGTERM");
  for (let i = 0; i < 10 && child.exitCode === null; i++) {
    const open = await targets(cdpPort).then((all) => all.some((t) => t.type === "page"), () => false);
    if (!open) return;
    try { execFileSync("taskkill", ["/PID", String(child.pid)], { stdio: "ignore", timeout: 10_000 }); } catch { /* ya no tiene ventanas */ }
    await sleep(500);
  }
}

/** Espera el cierre pedido; si no llega, deja dicho qué sigue vivo (ventanas, servidor, procesos) antes de fallar. */
async function expectCleanQuit(child: ChildProcess) {
  const code = await exited(child, 15_000).catch(async (error: unknown) => {
    const windows = await targets(cdpPort).then((all) => all.map((t) => `${t.type} ${t.url.slice(0, 80)}`), String);
    const health = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) }).then((r) => r.status, String);
    const log = await readFile(join(dirs.userData, "server.log"), "utf8").catch(String);
    const processes = await processesOfApp().catch(String);
    console.error("La app no cerró:", JSON.stringify({ windows, health, processes, serverLog: log.slice(-3000) }, null, 1));
    throw error;
  });
  assert.equal(code, 0, "la app debe cerrar con 0");
}

async function rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(`${origin}/api/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-jav-client": "smoke" },
    body: JSON.stringify({ method, params }),
  });
  const body = (await res.json()) as { ok: boolean; result?: T; error?: string };
  if (!body.ok) throw new Error(`${method}: ${body.error}`);
  return body.result as T;
}

async function editorPage(): Promise<Cdp> {
  const child = children.at(-1);
  assert.ok(child?.pid, "la app debe haberse lanzado antes de esperar al renderer");
  const readiness = await waitForDesktop(startupFiles.get(child)!, { buildId: buildIdentity.buildId, desktopPid: child.pid, executable: exe }, 30_000);
  assert.equal(readiness.status, "ready", `${STARTUP_MESSAGES[readiness.status]} ${JSON.stringify(readiness)}`);
  const page = await until("ventana del editor", async () => (await targets(cdpPort)).find((t) => t.type === "page" && t.url.startsWith(`${origin}/`) && !t.url.includes("/s/")));
  const cdp = await Cdp.open(page.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable").catch(() => {});
  await cdp.send("Network.enable").catch(() => {});
  try {
    await until("editor cargado", () => cdp.eval<boolean>("document.readyState === 'complete' && !!document.querySelector('#root *')"));
  } catch (error) {
    const state = await cdp.eval("({ url: location.href, ready: document.readyState, title: document.title, html: document.documentElement.outerHTML.slice(0, 1500) })");
    const frames = await cdp.send("Page.getFrameTree").catch((e: unknown) => String(e));
    const history = await cdp.send("Page.getNavigationHistory").catch((e: unknown) => String(e));
    const all = await targets(cdpPort).catch((e: unknown) => String(e));
    const response = await fetch(origin);
    const html = await response.text();
    const log = await readFile(join(dirs.userData, "server.log"), "utf8").catch(() => "");
    // Navegación sin confirmar con HTTP sano admite varias causas, incluido un diálogo nativo pendiente.
    // Este dato por sí solo no diagnostica un fallo del frontend ni prueba bloqueo del hilo principal.
    const uncommitted = typeof frames === "object" && (frames as { frameTree?: { frame?: { url?: string } } }).frameTree?.frame?.url === "" && response.ok;
    console.error("Diagnóstico del renderer:", JSON.stringify({ uncommitted, picked: page, state, frames, history, targets: all, events: cdp.events.slice(-60), errors: cdp.errors, http: { status: response.status, bytes: html.length, head: html.slice(0, 200) }, serverLog: log.slice(-3000) }, null, 1));
    throw error;
  }
  return cdp;
}

/** Abre un WS del editor desde la propia página (mismo origen) y espera la respuesta que cumpla `match`. */
const wsCall = (msg: object, match: string, ms = 20_000) => `new Promise((resolve, reject) => {
  const ws = new WebSocket(location.origin.replace("http", "ws") + "/ws");
  const t = setTimeout(() => { ws.close(); reject(new Error("sin respuesta")); }, ${ms});
  ws.onopen = () => ws.send(${JSON.stringify(JSON.stringify(msg))});
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (${match}) { clearTimeout(t); ws.close(); resolve(m); } };
  ws.onerror = () => reject(new Error("ws"));
})`;

async function processesOfApp(): Promise<string[]> {
  const appRoot = os === "mac" ? resolve(exe, "..", "..", "..") : resolve(exe, "..");
  if (os === "win") {
    // «pid ruta» de cada ejecutable del paquete (app y `jav-backend.exe`), como `pgrep`. Si la consulta falla, la prueba
    // falla: una lista vacía por error pasaría por «sin huérfanos». La ruta va por el entorno, no dentro de la orden.
    const query = "$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:JAV_SMOKE_ROOT, 'OrdinalIgnoreCase') } | ForEach-Object { [string]$_.ProcessId + ' ' + $_.ExecutablePath }";
    return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query], { encoding: "utf8", timeout: 30_000, env: { ...process.env, JAV_SMOKE_ROOT: `${appRoot}\\` } })
      .split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  }
  try {
    return execFileSync("pgrep", ["-fl", appRoot], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

try {
  assert.deepEqual(await processesOfApp(), [], "ya hay procesos de este artefacto abiertos: ciérralos antes");
  cleanStart = true;

  // 1 · Primer arranque con un .jav en los argumentos (Windows/Linux: así llega el doble clic).
  const t0 = performance.now();
  const app = launch([first]);
  let cdp = await editorPage();
  report.firstWindowMs = Math.round(performance.now() - t0);
  assert.ok((await processesOfApp()).length > 0, "la búsqueda de procesos debe ver la app abierta; si no, «sin huérfanos» no probaría nada");
  const channelHealth = (await (await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(2000) })).json()) as { channel?: string; instance?: string };
  assert.equal(channelHealth.channel, channel, "el servidor debe ser del canal del paquete");
  const title = await cdp.eval<string>("document.title");
  // La app publica su puerto vivo para el otro canal (descriptor privado verificado por instancia).
  const published = readChannelPort(dirs.channels, channel);
  assert.ok(published && published.port === port && published.instance === channelHealth.instance, `descriptor del canal: ${JSON.stringify(published)}`);
  report.channel = { channel, product: PRODUCT_NAME, serverChannel: channelHealth.channel, title, descriptor: { port: published.port } };
  const prefs = await cdp.eval<{ req: string; node: boolean }>("({ req: typeof require, node: typeof process })");
  assert.deepEqual(prefs, { req: "undefined", node: "undefined" }, "el editor no debe tener Node");
  const docs1 = await until("documento del primer arranque", async () => {
    const { documents } = await rpc<{ documents: { id: string; name: string }[] }>("listDocuments");
    return documents.some((d) => d.name === "Primero") ? documents : null;
  });
  report.argvFirstLaunch = docs1.map((d) => d.name);
  assert.equal(await cdp.eval("!!document.querySelector('[data-jav-home]')"), false, "un archivo explícito entra directamente al editor");
  // Orden de eventos alrededor del clic en Inicio: una apertura nativa tardía (`jav:open-editor`) no debe deshacerlo.
  await cdp.eval(`(() => { const log = window.__javOrder = []; addEventListener("jav:open-editor", (e) => log.push(["jav:open-editor", Math.round(performance.now()), e.detail]), true); })()`);
  const openedAt = await cdp.eval<number>("Date.now()");
  await cdp.eval("window.__javOrder.push(['clic Inicio', Math.round(performance.now())]); document.querySelector('[data-jav-home-trigger]').click()");
  try {
    await until("Inicio antes de abrir otro archivo", () => cdp.eval("!!document.querySelector('[data-jav-home]')"));
    // Repetición determinista de la carrera: la misma orden que manda `openFiles` (desktop/main.ts), pedida antes
    // del clic pero entregada después. La navegación más reciente de la persona gana.
    const primero = docs1.find((d) => d.name === "Primero")!.id;
    await cdp.eval(`window.dispatchEvent(new CustomEvent("jav:open-editor", { detail: { docId: ${JSON.stringify(primero)}, requestedAt: ${openedAt} } }))`);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await cdp.eval("!!document.querySelector('[data-jav-home]')"), true, "Inicio debe seguir abierto tras una apertura tardía");
  } catch (error) {
    console.error("Orden de eventos:", JSON.stringify(await cdp.eval("window.__javOrder")));
    throw error;
  }
  report.homeAfterOpen = await cdp.eval("window.__javOrder");

  // 2 · Segunda instancia con otro .jav: sale sola y la primera lo importa (additionalData).
  const again = launch([second]);
  assert.equal(await exited(again, 15_000), 0, "la segunda instancia debe salir con 0");
  await until("documento de la segunda instancia", async () => {
    const { documents } = await rpc<{ documents: { name: string }[] }>("listDocuments");
    return documents.some((d) => d.name === "Segundo");
  });
  report.secondInstance = "ok";
  await until("abrir archivo nativo sale de Inicio", () => cdp.eval("!document.querySelector('[data-jav-home]')"));
  report.nativeFileLeavesHome = true;

  // 3 · Contenido con iconos de las tres familias (trazados empaquetados en el servidor).
  const { active: activeId } = await rpc<{ active: string }>("listDocuments");
  report.activeAfterImports = activeId;
  await rpc("batch", {
    agent: "Tú",
    ops: [
      { op: "insert", node: { id: "smoke-frame", type: "frame", name: "Smoke", x: 0, y: 0, width: 320, height: 200, fill: "#ffffff", layout: "horizontal", gap: 12, padding: 24,
        children: [
          { id: "smoke-text", type: "text", text: "Hola escritorio", fontSize: 20, color: "#111111" },
          { id: "smoke-lucide", type: "icon", icon: "star", width: 24, height: 24 },
          { id: "smoke-material", type: "icon", icon: "home", iconSet: "material", width: 24, height: 24 },
          { id: "smoke-phosphor", type: "icon", icon: "house", iconSet: "phosphor", width: 24, height: 24 },
          // Imagen propia: la entrega la traslada como recurso del manifiesto (`handoff assets`).
          { id: "smoke-image", type: "image", width: 16, height: 16,
            src: `data:image/png;base64,${Buffer.from(encodePng({ width: 4, height: 4, data: new Uint8Array(64).fill(200) })).toString("base64")}` },
        ] } },
    ],
  });

  // 4 · Exportar: PNG renderizado por el editor empaquetado y HTML/React del servidor empaquetado.
  const png = await rpc<{ data: string; width: number; height: number; format: string }>("exportImage", { id: "smoke-frame", format: "png" });
  assert.equal(Buffer.from(png.data, "base64").subarray(1, 4).toString("latin1"), "PNG");
  const html = await rpc<{ html: string }>("exportHtml", { id: "smoke-frame" });
  assert.match(html.html, /Hola escritorio/);
  assert.match(html.html, /<svg/);
  report.exportEditor = { png: `${png.width}x${png.height}`, htmlBytes: html.html.length };

  // MCP empaquetado: el mismo lanzador fijado en el build que reciben Claude/Codex.
  const mcpLaunch = selected.mcp;
  const mcp = new Client({ name: "smoke", version: "1" });
  const transport = new StdioClientTransport({
    command: mcpLaunch.command,
    args: mcpLaunch.args,
    env: { ...(env as Record<string, string>), ...mcpLaunch.env },
    stderr: "pipe",
  });
  await mcp.connect(transport);
  const tools = await mcp.listTools();
  assert.ok(tools.tools.some((t) => t.name === "jav_export_react"));
  const react = await mcp.callTool({ name: "jav_export_react", arguments: { id: "smoke-frame", dir: dirs.exports } });
  assert.ok(!react.isError, JSON.stringify(react.content));
  const written = await readdir(dirs.exports);
  assert.ok(written.some((f) => f.endsWith(".tsx")) && written.some((f) => f.endsWith(".css")), written.join(","));
  const tsx = await readFile(join(dirs.exports, written.find((f) => f.endsWith(".tsx"))!), "utf8");
  assert.match(tsx, /lucide-react/);
  assert.match(tsx, /@phosphor-icons\/react/);
  const img = await mcp.callTool({ name: "jav_export_image", arguments: { id: "smoke-frame" } });
  assert.ok((img.content as { type: string }[]).some((c) => c.type === "image"));
  await mcp.close();
  report.exportMcp = { tools: tools.tools.length, files: written };

  // El perfil real del paquete debe apuntar a esta instancia, incluso fuera del puerto predeterminado.
  let managedContextId = "";
  let managedAssets: unknown = [];
  const managed = managedLaunch({privateDir:dirs.private,launch:mcpLaunch},"codex");
  const reader = new Client({name:"smoke-managed",version:"1"});
  await reader.connect(new StdioClientTransport({...managed,stderr:"pipe"}));
  try {
    const catalog=(await reader.listTools()).tools.map(tool=>tool.name).sort();
    assert.deepEqual(catalog,["jav_get_design_context","jav_get_state"]);
    const reply=await reader.callTool({name:"jav_get_design_context",arguments:{id:"smoke-frame"}});
    const content=reply.content as {type:string;text?:string}[];
    const payload=JSON.parse(content.find(c=>c.type==="text")?.text??"{}");
    assert.equal(payload.frameId,"smoke-frame");
    assert.equal(payload.capture.status,"ready");
    assert.ok(content.some(c=>c.type==="image"));
    assert.match(payload.code.code,/Hola escritorio/);
    managedContextId=payload.contextId;
    managedAssets=payload.assets;
    report.managedMcp={catalog,frame:payload.frameId,revision:payload.revision,capture:payload.capture.status};
  } finally { await reader.close(); }
  // Entrega con el lanzador del paquete (`jav-backend handoff` o Electron como Node con `handoff.mjs`), contra un
  // repositorio de prueba temporal: referencia e inventario reales por la ruta autenticada. Nunca registra recibos
  // de aceptación: aceptar sigue siendo de la persona en el editor; sí registra una comparación aislada.
  const repo = join(tmp, "handoff-repo");
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(join(repo, "src", "Card.tsx"), 'export function Card({ title }: { title: string }) { return <section>{title}</section>; }\n');
  const handoffEnv = { ...env, ...selected.handoff.env };
  delete handoffEnv.JAV_ALLOWED_TOOLS;
  const handoff = (...args: string[]) => JSON.parse(execFileSync(selected.handoff.command, [...selected.handoff.args, ...args],
    { cwd: repo, env: handoffEnv, encoding: "utf8", timeout: 60_000 }));
  assert.ok(handoff("--help").help.some((line: string) => line.includes("handoff adapt")));
  // `reference` y `assets` (destino nuevo) piden consentimiento a la persona en el editor (`handoff:consent`); no hay
  // opción de la utilidad que lo evite. La prueba responde como la persona en el diálogo real de la ventana aislada y
  // exige saber si debía aparecer: una petición inesperada se deniega y falla.
  const contextId = managedContextId;
  assert.match(contextId, /^[0-9a-f-]{36}$/, "el MCP administrado devolvió el contexto");
  const consentCalls: { action: string; dialog: boolean; answer: string; exit: number | null }[] = [];
  const handoffConsent = async (answer: "allow" | "deny" | "none", args: string[], input?: string) => {
    const child = spawn(selected.handoff.command, [...selected.handoff.args, ...args], { cwd: repo, env: handoffEnv, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "", dialog = false;
    child.stdout.on("data", (d) => (out += String(d)));
    child.stderr.on("data", (d) => (err += String(d)));
    child.stdin.end(input ?? "");
    // La utilidad es un proceso propio: también la cierra la limpieza final, y cualquier fallo aquí la termina.
    children.push(child);
    const exited = new Promise<number | null>((ok) => child.once("close", (code) => ok(code)));
    let code: number | null | undefined;
    void exited.then((c) => (code = c));
    try {
      const deadline = Date.now() + 60_000;
      while (code === undefined) {
        if (Date.now() > deadline) throw new Error(`handoff ${args[0]}: sin respuesta`);
        const seen = await cdp.eval<{ text: string } | null>(`(() => { const b = document.querySelector("[data-handoff-allow]"); return b ? { text: (b.closest("[role=dialog]") ?? b.parentElement?.parentElement)?.textContent ?? "" } : null; })()`).catch(() => null);
        if (seen && !dialog) {
          dialog = true;
          // El diálogo muestra «<strong>{nombre}</strong> ({frameId})»: aquí «Smoke (smoke-frame)».
          assert.ok(seen.text.includes("Smoke (smoke-frame)"), `el diálogo nombra el frame: ${seen.text.slice(0, 200)}`);
          const click = answer === "allow" ? "[data-handoff-allow]" : "[data-handoff-deny]";
          await cdp.eval(`(() => { document.querySelector(${JSON.stringify(click)}).click(); return true; })()`);
        }
        await sleep(100);
      }
    } finally {
      if (code === undefined) {
        child.kill("SIGTERM");
        const forced = setTimeout(() => child.kill("SIGKILL"), 5_000);
        await exited;
        clearTimeout(forced);
      }
    }
    consentCalls.push({ action: args[0]!, dialog, answer, exit: code ?? null });
    assert.equal(dialog, answer !== "none", `handoff ${args[0]}: diálogo de consentimiento ${dialog ? "inesperado" : "ausente"}`);
    return { code, out, err };
  };
  // Control negativo: si la persona cancela, no hay referencia.
  const denied = await handoffConsent("deny", ["reference", contextId, "320"]);
  assert.notEqual(denied.code, 0, "cancelar el diálogo impide la referencia");
  assert.match(denied.out + denied.err, /no autorizó/);
  const granted = await handoffConsent("allow", ["reference", contextId, "320"]);
  assert.equal(granted.code, 0, `reference: ${granted.err.slice(0, 300)}`);
  const reference = JSON.parse(granted.out);
  assert.equal(reference.reference?.contextId, contextId, "la referencia es del contexto pedido");
  const adapted = handoff("adapt", contextId, "src/Card.tsx");
  assert.ok(adapted.inventory && adapted.adapted, "adapt devuelve inventario y contexto adaptado");
  // Recursos: el manifiesto del contexto por stdin, materializado en una carpeta nueva del repositorio temporal.
  assert.ok(Array.isArray(managedAssets) && managedAssets.length > 0, "el contexto declara la imagen como recurso");
  const assetList = managedAssets as { name: string; sha256: string; bytes: number }[];
  const assetRun = await handoffConsent("allow", ["assets", contextId, "jav-assets", "--export"], JSON.stringify(assetList));
  assert.equal(assetRun.code, 0, `assets: ${assetRun.err.slice(0, 300)}`);
  const materialized = JSON.parse(assetRun.out);
  const onDisk = (await readdir(join(repo, "jav-assets"))).sort();
  assert.deepEqual(onDisk, assetList.map((a) => a.name).sort(), "cada recurso del manifiesto llega a disco");
  for (const a of assetList) assert.equal((await readFile(join(repo, "jav-assets", a.name))).length, a.bytes, `${a.name}: tamaño`);
  // Ruta de comparación y recibo empaquetada (no acredita equivalencia con el render de un repositorio): la «captura
  // del proyecto» es el PNG del editor del paquete a la escala de la referencia, con sus dimensiones reales medidas.
  // Solo la referencia de esta misma ejecución y la ruta autenticada registran el recibo; aceptarlo sigue siendo humano.
  const ref = reference.reference as { width: number; height: number; scale: number; viewportWidth: number; warnings: string[] } & Record<string, unknown>;
  assert.equal(ref.viewportWidth, 320);
  assert.deepEqual(ref.warnings, [], "referencia sin avisos");
  const shotAtScale = await rpc<{ data: string; width: number; height: number }>("exportImage", { id: "smoke-frame", format: "png", scale: ref.scale });
  const actualPng = Buffer.from(shotAtScale.data, "base64");
  const measuredImage = decodePng(actualPng);
  assert.deepEqual([measuredImage.width, measuredImage.height], [Math.round(ref.width * ref.scale), Math.round(ref.height * ref.scale)],
    "la captura tiene el tamaño de la referencia a su escala");
  await writeFile(join(repo, "actual.png"), actualPng);
  const { warnings: _w, ...refFields } = ref;
  // Medidas: identidad y regiones de la referencia (mismo frame); ancho y alto, los medidos en la imagen; build, el
  // del paquete que la produjo.
  await writeFile(join(repo, "medidas.json"), JSON.stringify({ ...refFields,
    width: measuredImage.width / ref.scale, height: measuredImage.height / ref.scale,
    crop: "element", resourcesReady: true, overflow: false, clipped: false,
    buildId: buildIdentity.buildId, buildIdAfter: buildIdentity.buildId }));
  // La referencia ya está autorizada para este contexto: compare no vuelve a preguntar.
  const compareRun = await handoffConsent("none", ["compare", contextId, "320", "actual.png", "medidas.json", "jav-compare"]);
  assert.equal(compareRun.code, 0, `compare: ${compareRun.err.slice(0, 300)} ${compareRun.out.slice(0, 500)}`);
  const compared = JSON.parse(compareRun.out);
  // Comparable: mismo contexto, revisión, escala y tamaño. El veredicto de píxeles (dos renderizadores) se registra.
  assert.ok(compared.status === "match" || compared.status === "different", `veredicto no comparable: ${compared.status} · ${compared.reason}`);
  assert.equal(compared.receipt?.status, "recorded", `el recibo debe registrarse: ${JSON.stringify(compared.receipt)}`);
  assert.ok((await readdir(join(repo, "jav-compare"))).length > 0, "compare escribe su informe en la carpeta nueva");
  report.handoff = { launcher: selected.backend, reference: { width: 320 }, adapt: { matches: adapted.inventory.matches?.length ?? 0 },
    assets: { files: onDisk.length, reported: Object.keys(materialized).length }, consent: consentCalls, compare: { scope: "packaged-compare-receipt-path", status: compared.status, score: compared.score ?? null, receipt: compared.receipt.status } };

  // Código (generador y sesión React) por el MCP del paquete. Acredita el resultado, no en qué proceso corrió.
  const runner = new Client({ name: "smoke-code", version: "1" });
  await runner.connect(new StdioClientTransport({ command: mcpLaunch.command, args: mcpLaunch.args, env: { ...(env as Record<string, string>), ...mcpLaunch.env }, stderr: "pipe" }));
  try {
    await rpc("batch", { agent: "Tú", ops: [{ op: "insert", node: { id: "smoke-code", type: "frame", name: "Código", x: 400, y: 0, width: 400, height: 240,
      code: { kind: "generator", source: "export default ({count=3})=>Array.from({length:count},(_,i)=>({type:'rect',name:'Barra '+i,x:i*80,y:20,width:60,height:50,fill:'#7c3aed'}))" } } }] });
    const generated = await runner.callTool({ name: "jav_run_code", arguments: { docId: activeId, id: "smoke-code" } });
    assert.ok(!generated.isError, JSON.stringify(generated.content).slice(0, 300));
    await rpc("batch", { agent: "Tú", ops: [{ op: "update", id: "smoke-code", props: { code: { kind: "react",
      source: "export default function C(){return <button style={{width:'100vw',height:'100vh',background:'#112233',color:'white'}}>Hola</button>}" } } }] });
    const preview = await runner.callTool({ name: "jav_run_code", arguments: { docId: activeId, id: "smoke-code", keepAlive: true } });
    const blocks = preview.content as { type: string; text?: string }[];
    assert.ok(!preview.isError && blocks.some((b) => b.type === "image"), "la sesión React compila y devuelve imagen");
    const { sessionId } = JSON.parse(blocks.find((b) => b.type === "text")!.text!) as { sessionId: string };
    const stopped = await runner.callTool({ name: "jav_code_session", arguments: { docId: activeId, id: "smoke-code", sessionId, action: "stop" } });
    assert.ok(!stopped.isError, "la sesión se detiene");
    report.code = { generator: true, reactSession: true };
  } finally { await runner.close(); }

  // Guardado grande: un documento por encima del umbral del serializador se guarda y se vuelve a leer entero. No se
  // observa qué hilo lo serializó.
  const filler = "x".repeat(1800);
  const big = Math.ceil((DEFAULT_WORKER_FROM_BYTES * 1.25) / filler.length);
  await rpc("batch", { agent: "Tú", ops: [{ op: "insert", node: { id: "smoke-big", type: "frame", name: "Grande", x: 0, y: 400, width: 400, height: 400,
    children: Array.from({ length: big }, (_, k) => ({ id: `smoke-big-${k}`, type: "text", text: `${k} ${filler}`, fontSize: 8, color: "#111111" })) } }] });
  const bigFile = await until("guardado del documento grande", async () => {
    for (const f of (await readdir(dirs.docs)).filter((n) => n.endsWith(".jav"))) {
      const text = await readFile(join(dirs.docs, f), "utf8");
      if (text.includes(`smoke-big-${big - 1}`)) return { f, bytes: Buffer.byteLength(text) };
    }
    return null;
  });
  assert.ok(bigFile.bytes >= DEFAULT_WORKER_FROM_BYTES, `el guardado supera el umbral del serializador (${bigFile.bytes} B)`);
  JSON.parse(await readFile(join(dirs.docs, bigFile.f), "utf8"));
  report.largeSave = { scope: "large-save-path (hilo no observado)", bytes: bigFile.bytes, threshold: DEFAULT_WORKER_FROM_BYTES, nodes: big };

  // 5 · Snapshot: crear (WS del editor), abrir en su ventana (target=_blank) y descargar.
  const created = await cdp.eval<{ ok?: boolean; info?: { url: string; downloadUrl: string; fileName: string }; error?: string }>(
    wsCall({ type: "share:request", ref: "smoke", action: "create", id: activeId }, 'm.type === "share:result" && m.ref === "smoke"'),
  );
  assert.ok(created.info, JSON.stringify(created));
  const info = created.info!;
  const pagesBefore = (await targets(cdpPort)).filter((t) => t.type === "page").length;
  // Ninguna otra ruta local abre ventana.
  await cdp.eval(`(() => { for (const u of ["${origin}/api/health", "${origin}/s/corto", "http://127.0.0.1:1/", "file:///etc/hosts"]) window.open(u, "_blank"); })()`);
  await sleep(600);
  assert.equal((await targets(cdpPort)).filter((t) => t.type === "page").length, pagesBefore, "solo un snapshot propio abre ventana");
  await cdp.eval(`(() => { const a = document.createElement("a"); a.href = ${JSON.stringify(info.url)}; a.target = "_blank"; a.rel = "noopener noreferrer"; document.body.append(a); a.click(); a.remove(); })()`);
  const snapTarget = await until("ventana del snapshot", async () => (await targets(cdpPort)).find((t) => t.type === "page" && t.url === info.url));
  const snap = await Cdp.open(snapTarget.webSocketDebuggerUrl);
  const doc = await until("snapshot cargado", async () => {
    const r = await snap.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: -1 });
    const { outerHTML } = await snap.send<{ outerHTML: string }>("DOM.getOuterHTML", { nodeId: r.root.nodeId });
    return outerHTML.includes("Hola escritorio") ? outerHTML : null;
  });
  // La página no trae scripts (y la ventana los tiene desactivados; `Runtime.evaluate` de DevTools no sirve para
  // comprobarlo porque se salta `javascript: false`). El botón de descarga sí está en la vista.
  assert.doesNotMatch(doc, /<script/i);
  assert.ok(doc.includes(`/s/${info.url.split("/s/")[1]}/download`), "la vista lleva su botón de descarga");
  snap.close();
  report.snapshotWindow = { url: info.url.replace(/[A-Za-z0-9_-]{43}/, "<token>"), htmlBytes: doc.length, scripts: 0 };
  await cdp.eval(`(() => { const a = document.createElement("a"); a.href = ${JSON.stringify(info.downloadUrl)}; a.download = ${JSON.stringify(info.fileName)}; document.body.append(a); a.click(); a.remove(); })()`);
  const saved = await until("descarga del snapshot", async () => {
    const f = (await readdir(dirs.downloads)).filter((n) => !n.endsWith(".crdownload"));
    return f.length ? f : null;
  });
  const downloaded = await readFile(join(dirs.downloads, saved[0]!), "utf8");
  assert.match(downloaded, /Hola escritorio/);
  assert.ok(!downloaded.includes(`/s/${info.url.split("/s/")[1]}`), "el archivo descargado no lleva el enlace del snapshot");
  report.snapshotDownload = { file: saved[0], bytes: downloaded.length };

  // 6 · Agente real (opcional): un turno de solo lectura en el documento temporal.
  if (agent) {
    const model = opt("model") ?? (agent === "claude" ? "claude-haiku-5-5" : "gpt-6.1-sol");
    const started = await cdp.eval<{ type: string; threadId?: string; message?: string }>(
      wsCall(
        {
          type: "agent:send",
          ref: "smoke-agent",
          provider: agent,
          ...(model ? { model } : {}),
          settings: { ...(model ? { model } : {}), effort: "medium", permissions: { level: "read" }, ...(agent === "claude" ? { budgetUsd: 0.25 } : {}) },
          prompt: "Prueba de humo: llama una vez a la herramienta jav_get_state y responde solo con la palabra OK.",
        },
        '(m.type === "agent:started" || m.type === "agent:error") && m.ref === "smoke-agent"',
      ),
    );
    assert.equal(started.type, "agent:started", started.message ?? "El agente no inició el turno.");
    await cdp.eval(`[...document.querySelectorAll('[role="tab"]')].find(e=>e.textContent==='Agente').click()`);
    await until("selector del chat", () => cdp.eval<boolean>(`!!document.querySelector('button[aria-label="Cambiar de conversación"]')`));
    await cdp.eval(`document.querySelector('button[aria-label="Cambiar de conversación"]').click()`);
    await until("hilo real en la lista", () => cdp.eval<boolean>(`document.querySelectorAll('[role="menuitemradio"]').length===1`));
    await cdp.eval(`document.querySelector('[role="menuitemradio"]').click()`);
    const thread = await until(
      "turno del agente",
      () =>
        cdp.eval<{ status: string; items: { kind: string; tool?: string; text: string }[] } | null>(
          wsCall({ type: "agent:skills" }, `m.type === "agents" && m.threads.some((t) => t.id === ${JSON.stringify(started.threadId)} && t.status !== "running")`).replace(
            "resolve(m)",
            `resolve(m.threads.find((t) => t.id === ${JSON.stringify(started.threadId)}))`,
          ),
        ),
      240_000,
    );
    const tools = thread.items.filter((i) => i.kind === "tool").map((i) => i.tool);
    const said = thread.items.filter((i) => i.kind === "assistant").map((i) => i.text).join(" ");
    const replied = /\bOK\b/.test(said);
    await until("respuesta del agente visible", () => cdp.eval<boolean>(`[...document.querySelectorAll('[data-text-region] .border-l-2')].some(e=>/\\bOK\\b/.test(e.textContent??''))`));
    const deltaFrames = cdp.events.filter(event => event.startsWith('Network.webSocketFrameReceived ') && event.includes('agent:thread-delta')).length;
    report.realAgent = { provider: agent, model, status: thread.status, tools, replied, visibleResponse: true, deltaFrames, errors: thread.items.filter((i) => i.kind === "error").map((i) => i.text.slice(0, 200)) };
    assert.equal(thread.status, "idle", JSON.stringify(report.realAgent));
    assert.ok(tools.includes("jav_get_state"), JSON.stringify(report.realAgent));
    assert.ok(replied && deltaFrames > 0, "La respuesta debe conservarse y llegar al editor por el transporte incremental");
  }

  // 7 · Cerrar con cambios pendientes (dentro del debounce de 250 ms) y comprobar que se guardan.
  await rpc("batch", { agent: "Tú", docId: activeId, ops: [{ op: "insert", node: { id: "shutdown-save", type: "rect", width: 10, height: 10 } }] });
  cdp.close();
  await requestQuit(app);
  await expectCleanQuit(app);
  await assert.rejects(fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) }), "el servidor debe parar con la app");
  report.quit = "ok";

  // 8 · Reabrir: el documento y la ventana persisten.
  const reopened = launch([]);
  cdp = await editorPage();
  await until("Inicio en arranque normal", () => cdp.eval("!!document.querySelector('[data-jav-home]')"));
  await cdp.eval("document.querySelector('[data-jav-home] button').focus()");
  assert.equal(await cdp.eval(NATIVE_EDIT_SCOPE), "blocked", "el menú nativo no edita el documento oculto detrás de Inicio");
  report.homeOnNormalLaunch = true;
  report.nativeEditScopeInHome = "blocked";
  await until("miniatura real en Inicio nativo", () => cdp.eval(`!!document.querySelector('[data-home-preview="${activeId}"] iframe[data-preview-loaded="true"]')`));
  assert.equal(await cdp.eval(`document.querySelector('[data-home-preview="${activeId}"] iframe').contentDocument===null`), true, "la miniatura nativa conserva origen opaco");
  if (opt("screenshots")) {
    const screenshotDir = resolve(opt("screenshots")!);
    await mkdir(screenshotDir, { recursive: true });
    const capture = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    await writeFile(join(screenshotDir, "native-home.png"), Buffer.from(capture.data, "base64"));
  }
  // Opaque srcdoc frames can be OOPIFs: do not assume they are in the parent's Page frame tree.
  const frameTargets = await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets");
  report.previewTargets = frameTargets.targetInfos.filter(target => target.type === "iframe").map(target => target.url);
  let previewReadable = false;
  for (const target of frameTargets.targetInfos.filter(target => target.type === "iframe" && target.url === "about:srcdoc")) {
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    try {
      const text = await cdp.send<{ result: { value?: string } }>("Runtime.evaluate", { expression: "document.body?.innerText", returnByValue: true }, sessionId);
      if (text.result.value?.includes("Hola escritorio")) previewReadable = true;
    } finally { await cdp.send("Target.detachFromTarget", { sessionId }); }
  }
  if (!previewReadable) {
    const frames = await cdp.send<{ frameTree: { childFrames?: { frame: { id: string; url: string } }[] } }>("Page.getFrameTree");
    for (const frame of frames.frameTree.childFrames ?? []) {
      if (frame.frame.url !== "about:srcdoc") continue;
      const world = await cdp.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: frame.frame.id, worldName: "jav-preview-qa" });
      const text = await cdp.send<{ result: { value?: string } }>("Runtime.evaluate", { expression: "document.body?.innerText", returnByValue: true, contextId: world.executionContextId });
      if (text.result.value?.includes("Hola escritorio")) previewReadable = true;
    }
  }
  assert.ok(previewReadable, "la miniatura nativa renderiza el contenido real del documento");
  report.nativeHomePreview = "real content, opaque srcdoc";
  // El primer «ready» llega antes de las miniaturas. Una navegación de iframe no debe revocarlo.
  const afterPreview = JSON.parse(await readFile(startupFiles.get(reopened)!, "utf8")) as DesktopStartup;
  const health = await (await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(2000) })).json();
  report.afterHomePreview = startupStatus(afterPreview, health, {
    buildId: buildIdentity.buildId, desktopPid: reopened.pid!, executable: exe,
  });
  assert.equal(report.afterHomePreview, "ready", "la carga de miniaturas no debe desmarcar el editor nativo");
  const after = await rpc<{ nodes: { id: string; error?: string }[] }>("getNodes", { docId: activeId, ids: ["shutdown-save", "smoke-frame"] });
  assert.deepEqual(after.nodes.map((n) => [n.id, n.error ?? null]), [["shutdown-save", null], ["smoke-frame", null]], "cambios guardados al cerrar");
  assert.ok(existsSync(join(dirs.userData, "window.json")), "posición de la ventana guardada en el perfil aislado");
  assert.ok(existsSync(join(dirs.userData, "server.log")));
  report.persistence = "ok";
  cdp.close();
  await requestQuit(reopened);
  await expectCleanQuit(reopened);
  await sleep(500);
  const leftovers = await processesOfApp();
  assert.deepEqual(leftovers, [], `procesos huérfanos: ${leftovers.join(" | ")}`);
  report.orphans = 0;
  console.log(JSON.stringify(report, null, 2));
} catch (err) {
  console.error(output.slice(-4000));
  console.error(JSON.stringify(report, null, 2));
  throw err;
} finally {
  // Primero el cierre normal (la app para su servidor); si no, a la fuerza. El servidor va en su propio grupo, así
  // que matar solo la app lo dejaría huérfano: al empezar se comprobó que no había procesos de este artefacto, así
  // que todo lo que quede con su ruta es de esta prueba.
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGTERM");
  await Promise.all(children.map((c) => exited(c, 8000).catch(() => c.kill("SIGKILL"))));
  for (const line of cleanStart ? await processesOfApp() : []) {
    const pid = Number(line.split(" ")[0]);
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Ya terminó.
    }
  }
  await sleep(300);
  await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
