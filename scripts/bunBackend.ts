/**
 * Backend de Nightly como ejecutable único de Bun con el backend embebido: el servidor, el MCP, la utilidad de entrega,
 * el anfitrión de hilos y los hilos corrientes (guardado, registry, vigía) se empaquetan con esbuild en una carpeta
 * temporal y se compilan con el Bun fijado (`--compile --minify --bytecode`). El paquete no lleva esos `.mjs`.
 * Solo quedan fuera la decodificación hostil de la captura web (`webSnapshotWorker.mjs` y `decoderHost.cjs`, que corren
 * en el Node de Electron con límites de V8), los recursos de terceros (`node_modules`) y los del editor.
 * Comprueba con arranques reales el MCP (`initialize` y salida limpia al cerrarse stdin), el canal IPC del servidor,
 * la entrega y que Bun usa el bytecode. Importar este módulo no ejecuta nada.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { createServer } from "node:net";
import { PINNED_BUN } from "./desktopBuild.ts";
import { compileMcp } from "../src/server/mcpWeb.ts";
import { EMBEDDED_WORKERS } from "../src/server/runtime/embedded.ts";
import { SERIALIZER_WORKER_SOURCE } from "../src/server/storage/docSerializer.ts";
import { REGISTRY_COMPILER_WORKER } from "../src/server/registries/compilerWorker.ts";
import { WATCHDOG_SOURCE } from "../src/server/runtime/workerHost.ts";
import { CODE_COMPILER_WORKER } from "../src/server/code/compilerWorker.ts";

/** Bun del build: `JAV_BUN` (ruta absoluta, solo al compilar) o `bun` del PATH; siempre con la versión fijada. */
export function pinnedBun(env: NodeJS.ProcessEnv = process.env): { path: string; version: string } {
  const path = env.JAV_BUN?.trim() || "bun";
  let version: string;
  try { version = execFileSync(path, ["--version"], { encoding: "utf8", timeout: 10_000 }).trim(); }
  catch { throw new Error(`No se encontró Bun ${PINNED_BUN} (instálalo o indica JAV_BUN). Reserva explícita: --backend-runtime node`); }
  if (version !== PINNED_BUN) throw new Error(`Bun ${PINNED_BUN} fijado; encontrado ${version}. Reserva explícita: --backend-runtime node`);
  return { path, version };
}

/** Módulos de aplicación embebidos por modo (archivo en la carpeta temporal y en la raíz virtual del ejecutable). */
export const EMBEDDED_MODULES = { server: "server.mjs", mcp: "mcp.mjs", handoff: "handoff.mjs", "worker-host": "workerHost.mjs" } as const;

/** Entrada del ejecutable: importaciones estáticas por modo, sin rutas de disco ni del entorno. */
export const EMBEDDED_ENTRY = `import { runBackend } from "./desktopBackend.mjs";
await runBackend({
  server: () => import("./server.mjs"),
  mcp: () => import("./mcp.mjs"),
  handoff: () => import("./handoff.mjs"),
  "worker-host": () => import("./workerHost.mjs"),
});
`;

/** Paquetes que siguen fuera (nativos u opcionales); `esbuild` nativo nunca se usa en el paquete. */
export const BUN_EXTERNALS = ["@libsql/*", "esbuild", "esbuild-wasm", "bufferutil", "utf-8-validate"] as const;

/**
 * Sin autocarga de `.env`, `bunfig.toml`, `tsconfig.json` ni `package.json`: el cliente MCP lo lanza desde una carpeta
 * cualquiera y nada de ella debe cambiar su conducta.
 */
export const BUN_COMPILE_FLAGS = ["--compile", "--minify", "--bytecode", "--format=esm", "--target=bun",
  "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig", "--no-compile-autoload-tsconfig", "--no-compile-autoload-package-json"] as const;

/**
 * Opciones de esbuild de un módulo embebido. Dentro del ejecutable `import.meta.url` sería la ruta virtual (`$bunfs`),
 * así que se sustituye al compilar por la ruta física que el módulo tenía junto al ejecutable (`file`): recursos del
 * paquete (`code-react.js`, `registry-*.css`, `reference-images/`) y `require` de `node_modules` se resuelven como con
 * Node. `import.meta.main` es `false`: con todo en un solo ejecutable, ningún módulo es la entrada. Los hilos
 * embebidos no usan esta ruta (`src/server/runtime/embedded.ts`).
 */
export function embeddedEsbuildOptions(file: string) {
  return {
    define: {
      JAV_EMBEDDED_BACKEND: "true",
      "import.meta.url": "__jav_physical_url",
      "import.meta.dirname": "__jav_physical_dir",
      "import.meta.filename": "__jav_physical_file",
      "import.meta.main": "false",
      // Dependencias CommonJS usan `__dirname`/`__filename` libres; sin sustituirlos, Bun los fija al compilar con la
      // carpeta temporal del build (y quedaría grabada en el ejecutable).
      __dirname: "__jav_physical_dir",
      __filename: "__jav_physical_file",
    },
    banner: { js: [
      'import { createRequire as __jav_cr } from "node:module";',
      'import { dirname as __jav_dn, join as __jav_jn } from "node:path";',
      'import { pathToFileURL as __jav_pu } from "node:url";',
      "const __jav_physical_dir = __jav_dn(process.execPath);",
      `const __jav_physical_file = __jav_jn(__jav_physical_dir, ${JSON.stringify(file)});`,
      "const __jav_physical_url = __jav_pu(__jav_physical_file).href;",
      "const require = __jav_cr(__jav_physical_url);",
    ].join("\n") },
  };
}

/** Prepara en `stage` (vacía, fuera del repositorio) los módulos que compila `compileBunBackend`. */
export async function stageEmbeddedBackend(root: string, stage: string): Promise<void> {
  const { build } = await import("esbuild");
  const base = { absWorkingDir: root, bundle: true, platform: "node" as const, format: "esm" as const, target: "node22",
    external: [...BUN_EXTERNALS], logLevel: "warning" as const };
  const embedded = (file: string, defines: Record<string, string> = {}) => {
    const options = embeddedEsbuildOptions(file);
    return { ...base, ...options, define: { ...options.define, ...defines }, outfile: join(stage, file) };
  };
  await build({ ...embedded(EMBEDDED_MODULES.server, { JAV_MCP_RUNTIME: JSON.stringify("bun") }), entryPoints: [join(root, "src", "server", "main.ts")] });
  const mcp = embeddedEsbuildOptions(EMBEDDED_MODULES.mcp);
  writeFileSync(join(stage, EMBEDDED_MODULES.mcp), await compileMcp(root, false, mcp));
  await build({
    ...embedded(EMBEDDED_MODULES.handoff),
    stdin: { contents: 'import { runHandoff } from "./src/server/cli/handoff.ts"; process.exitCode = await runHandoff(process.argv.slice(2));', resolveDir: root, sourcefile: "handoff.ts", loader: "ts" },
  });
  await build({ ...embedded(EMBEDDED_MODULES["worker-host"]), entryPoints: [join(root, "src", "server", "runtime", "workerHost.ts")] });
  await build({ ...embedded("desktopBackend.mjs"), entryPoints: [join(root, "src", "server", "desktopBackend.ts")] });
  // Los hilos corrientes son el mismo código que Node evalúa como cadena; aquí cada uno es una entrada compilada.
  writeFileSync(join(stage, EMBEDDED_WORKERS.serializer), SERIALIZER_WORKER_SOURCE);
  writeFileSync(join(stage, EMBEDDED_WORKERS.registry), REGISTRY_COMPILER_WORKER);
  writeFileSync(join(stage, EMBEDDED_WORKERS.watchdog), WATCHDOG_SOURCE);
  writeFileSync(join(stage, EMBEDDED_WORKERS.code), CODE_COMPILER_WORKER);
  writeFileSync(join(stage, "entry.mjs"), EMBEDDED_ENTRY);
}

/**
 * Compila la carpeta preparada en `outFile`. Sin tocar el ejecutable después (la firma ad hoc la pone el
 * empaquetador). `forbidden`: rutas del build que no pueden quedar dentro del binario (la carpeta temporal siempre).
 */
export function compileBunBackend(stage: string, outFile: string, bun: string, forbidden: readonly string[] = []) {
  // Entradas relativas a `cwd` (la carpeta preparada): con rutas absolutas Bun graba la carpeta temporal en el binario.
  const entries = ["./entry.mjs", ...Object.values(EMBEDDED_WORKERS).map(name => `./${name}`)];
  execFileSync(bun, ["build", ...entries, ...BUN_COMPILE_FLAGS, ...BUN_EXTERNALS.flatMap(name => ["--external", name]), "--outfile", outFile],
    { cwd: stage, stdio: ["ignore", "ignore", "inherit"], timeout: 180_000, env: { PATH: process.env.PATH ?? "", HOME: stage } });
  const bytes = readFileSync(outFile);
  for (const path of [stage, ...forbidden]) if (path && bytes.includes(Buffer.from(path))) throw new Error(`El backend compilado incluye una ruta del build: ${path}`);
}

/** Prepara y compila en una carpeta temporal que siempre se borra. */
export async function buildEmbeddedBackend(root: string, outFile: string, bun: string): Promise<void> {
  const stage = mkdtempSync(join(tmpdir(), "jav-bun-backend-"));
  try {
    await stageEmbeddedBackend(root, stage);
    compileBunBackend(stage, outFile, bun, [root]);
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

/** Línea que registra Bun (`BUN_JSC_verboseDiskCache=1`) cuando ejecuta el bytecode embebido en vez de compilar. */
export const BYTECODE_HIT = "Cache hit for sourceCode";
export const BYTECODE_PROBE_ENV = { BUN_JSC_verboseDiskCache: "1" } as const;
export const bytecodeHits = (log: string) => log.split(BYTECODE_HIT).length - 1;
/** Aciertos de un registro que llega a trozos: en Windows Bun escribe la línea en varias partes y el texto queda partido. */
export function bytecodeHitCounter() {
  let hits = 0, tail = "";
  return {
    push(chunk: string) {
      const text = tail + chunk;
      hits += bytecodeHits(text);
      // Solo lo que puede ser el principio de otro acierto; más corto que la marca, nunca se cuenta dos veces.
      tail = text.slice(text.lastIndexOf(BYTECODE_HIT) < 0 ? 0 : text.lastIndexOf(BYTECODE_HIT) + BYTECODE_HIT.length).slice(-(BYTECODE_HIT.length - 1));
    },
    get hits() { return hits; },
  };
}

/** Entrega real desde el ejecutable: `handoff --help` sale con 0 y usa el bytecode. */
export function smokeHandoffBinary(command: string): { code: number; bytecodeHits: number; log: string } {
  const home = mkdtempSync(join(tmpdir(), "jav-bun-handoff-smoke-"));
  try {
    const r = spawnSync(command, ["handoff", "--help"], { cwd: home, encoding: "utf8", timeout: 20_000,
      env: { PATH: "/usr/bin:/bin", HOME: home, JAV_PRIVATE_DIR: join(home, "private"), ...BYTECODE_PROBE_ENV } });
    if (r.status !== 0) throw new Error(`La entrega de Bun no arrancó (${r.status ?? r.signal}): ${(r.stderr ?? "").slice(0, 2000)}`);
    return { code: r.status, bytecodeHits: bytecodeHits(r.stderr ?? ""), log: (r.stderr ?? "").slice(0, 2000) };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

/**
 * Compilación real de una capa de código con el mismo camino embebido que el servidor (`compileCode` con
 * `JAV_EMBEDDED_BACKEND` y el hilo `code-worker.mjs` en bytecode), ejecutada con un PATH que no contiene `node`: prueba
 * que no se lanza ningún Node externo. `vendorNodeModules`: `node_modules` del paquete (esbuild-wasm se copia junto al
 * ejecutable de prueba). Devuelve los aciertos de bytecode y el tamaño del JS compilado.
 */
export async function smokeEmbeddedCodeCompiler(root: string, bun: string, vendorNodeModules: string): Promise<{ jsBytes: number; bytecodeHits: number }> {
  const work = mkdtempSync(join(tmpdir(), "jav-bun-code-smoke-"));
  try {
    const stage = join(work, "stage"), run = join(work, "run dir"), emptyPath = join(work, "empty-path");
    for (const dir of [stage, run, emptyPath]) mkdirSync(dir);
    const { build } = await import("esbuild");
    const options = embeddedEsbuildOptions("probe.mjs");
    await build({ absWorkingDir: root, bundle: true, platform: "node", format: "esm", target: "node22", external: [...BUN_EXTERNALS], logLevel: "warning",
      ...options, outfile: join(stage, "probe.mjs"),
      stdin: { contents: 'import { compileCode } from "./src/server/code/compiler.ts"; process.stdout.write(JSON.stringify({ js: await compileCode(' + JSON.stringify(CODE_SMOKE_SOURCE) + ') }));', resolveDir: root, sourcefile: "probe.ts", loader: "ts" } });
    writeFileSync(join(stage, EMBEDDED_WORKERS.code), CODE_COMPILER_WORKER);
    // Bun añade `.exe` a la salida en Windows.
    const bin = join(run, process.platform === "win32" ? "probe.exe" : "probe");
    execFileSync(bun, ["build", "./probe.mjs", `./${EMBEDDED_WORKERS.code}`, ...BUN_COMPILE_FLAGS, ...BUN_EXTERNALS.flatMap(n => ["--external", n]), "--outfile", bin],
      { cwd: stage, stdio: ["ignore", "ignore", "inherit"], timeout: 180_000, env: { PATH: process.env.PATH ?? "", HOME: stage } });
    cpSync(join(vendorNodeModules, "esbuild-wasm"), join(run, "node_modules", "esbuild-wasm"), { recursive: true });
    const r = spawnSync(bin, [], { cwd: work, encoding: "utf8", timeout: 60_000, env: { PATH: emptyPath, HOME: work, ...BYTECODE_PROBE_ENV } });
    if (r.status !== 0) throw new Error(`La capa de código embebida no compiló sin Node (${r.status ?? r.signal}): ${(r.stderr ?? "").slice(-2000)}`);
    const js = (JSON.parse(r.stdout) as { js: string }).js;
    // JSX automático: la fuente solo importa `react/jsx-runtime`, que el compilador resuelve al global de JSX.
    if (!js.includes("__JAV_MODULE__") || !js.includes("__JAV_JSX__")) throw new Error("La capa de código embebida no produjo el módulo esperado");
    return { jsBytes: js.length, bytecodeHits: bytecodeHits(r.stderr ?? "") };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

/** Fuente mínima de la prueba de la capa de código. */
export const CODE_SMOKE_SOURCE = "export default function Hola(){return <div>hola</div>}";

/** Únicos archivos JavaScript fuera del ejecutable: la decodificación hostil (Node de Electron) y recursos del editor. */
export const DECODER_EXCEPTION_FILES = ["webSnapshotWorker.mjs", "decoderHost.cjs"] as const;
const FRONTEND_RESOURCE_FILES = ["code-react.js", "registry-runtime.js"];
const VENDOR_PACKAGES = ["esbuild-wasm", "tailwindcss", "@libsql"];
const RESOURCE_DIRS = ["node_modules", "reference-images"];

/**
 * Inventario de `server/` del backend embebido: el ejecutable, las dos excepciones de decodificación, recursos y
 * `node_modules` de terceros enumerados. Ningún otro JavaScript de aplicación (en particular ningún duplicado de los
 * módulos embebidos). Devuelve los problemas; vacío = correcto.
 */
export function embeddedInventoryProblems(serverDir: string, binary: string): string[] {
  const problems: string[] = [];
  const names = readdirSync(serverDir).sort();
  if (!names.includes(binary) || !lstatSync(join(serverDir, binary)).isFile()) problems.push(`falta el ejecutable ${binary}`);
  for (const need of DECODER_EXCEPTION_FILES) if (!names.includes(need)) problems.push(`falta ${need}`);
  for (const name of names) {
    if (name === binary) continue;
    const stat = lstatSync(join(serverDir, name));
    if (stat.isSymbolicLink()) { problems.push(`enlace no admitido: ${name}`); continue; }
    if (stat.isDirectory()) { if (!RESOURCE_DIRS.includes(name)) problems.push(`carpeta no enumerada: ${name}`); continue; }
    if (/\.(?:[cm]?js|ts)$/.test(name) && !(DECODER_EXCEPTION_FILES as readonly string[]).includes(name) && !FRONTEND_RESOURCE_FILES.includes(name)) {
      problems.push(`JavaScript de aplicación fuera del ejecutable: ${name}`);
    }
  }
  if (names.includes("node_modules")) {
    for (const name of readdirSync(join(serverDir, "node_modules")).sort()) if (!VENDOR_PACKAGES.includes(name)) problems.push(`paquete no enumerado: node_modules/${name}`);
  }
  return problems;
}

/** Únicos módulos fuera de `src/core/` que puede importar el hilo de decodificación. */
export const DECODER_ALLOWED_INPUTS = ["src/server/web/snapshotWorker.ts", "src/server/web/decoderProtocol.ts"] as const;
export const DECODER_ALLOWED_BUILTINS = ["node:worker_threads"] as const;

/** Módulos permitidos a la decodificación hostil: núcleo puro más los módulos de Node enumerados, sin E/S. */
export function decoderImportProblems(metafile: { inputs: Record<string, { imports: { path: string; external?: boolean }[] }> },
  allowedInputs: readonly string[], allowedBuiltins: readonly string[]): string[] {
  const problems: string[] = [];
  for (const [input, info] of Object.entries(metafile.inputs)) {
    const path = input.split(sep).join("/");
    if (!path.startsWith("src/core/") && !allowedInputs.includes(path)) problems.push(`módulo no permitido en el decodificador: ${path}`);
    for (const dep of info.imports) if (dep.external && !allowedBuiltins.includes(dep.path)) problems.push(`importación externa no permitida en ${path}: ${dep.path}`);
  }
  return problems;
}


/**
 * Servidor real del backend como hijo IPC (igual que lo lanza Electron): espera a `/api/health`, comprueba que el
 * canal IPC está conectado y pide `jav:shutdown`; falla si no sale limpio. Documentos y perfil temporales.
 */
export async function smokeBackendServer(command: string, args: readonly string[], dist: string, port: number, ms = 20_000, extraEnv: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "jav-bun-server-smoke-"));
  const child = spawn(command, [...args], {
    cwd: home, stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: { PATH: "/usr/bin:/bin", HOME: home, JAV_PORT: String(port), JAV_DOCS_DIR: join(home, "docs"), JAV_PRIVATE_DIR: join(home, "private"),
      JAV_DIST_DIR: dist, JAV_MCP_BUNDLE: join(dirname(command), "mcp.mjs"), JAV_EXPORT_ROOT: join(home, "exports"), JAV_AGENT_WORKDIR: join(home, "work"), JAV_FONTS_OFFLINE: "1", JAV_SPAWN: "0", JAV_INSTANCE_ID: "smoke", ...extraEnv },
  });
  let err = "";
  const bytecode = bytecodeHitCounter();
  child.stderr!.setEncoding("utf8").on("data", (c: string) => { bytecode.push(c); if (err.length < 8192) err += c; });
  const exited = new Promise<number | null>(resolve => child.once("close", code => resolve(code)));
  try {
    const deadline = Date.now() + ms;
    let healthy = false;
    while (Date.now() < deadline && !healthy) {
      healthy = await fetch(`http://127.0.0.1:${port}/api/health`).then(r => r.ok, () => false);
      if (!healthy) await new Promise(r => setTimeout(r, 100));
    }
    if (!healthy) throw new Error(`El servidor de Bun no respondió: ${err.slice(0, 2000)}`);
    if (!child.connected) throw new Error("El servidor de Bun perdió el canal IPC");
    child.send({ type: "jav:shutdown" });
    const code = await Promise.race([exited, new Promise<"timeout">(r => setTimeout(() => r("timeout"), 10_000))]);
    if (code !== 0) throw new Error(`El servidor de Bun no salió limpio tras jav:shutdown (${code}): ${err.slice(0, 2000)}`);
    return { code, bytecodeHits: bytecode.hits };
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; }
    rmSync(home, { recursive: true, force: true });
  }
}

/**
 * Arranque real y aislado: `initialize` por stdio y cierre de stdin (el cliente muere). Devuelve el nombre del
 * servidor y el código de salida; falla si no responde o si sigue vivo `exitMs` después de perder el stdin.
 */
export async function smokeMcpBinary(command: string, args: readonly string[] = [], exitMs = 5_000, initializeMs = 20_000, extraEnv: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "jav-bun-mcp-smoke-"));
  const child = spawn(command, [...args], {
    cwd: home, stdio: ["pipe", "pipe", "pipe"],
    env: { PATH: "/usr/bin:/bin", HOME: home, JAV_PORT: "1", JAV_MCP_AUTOSTART: "0", JAV_PRIVATE_DIR: join(home, "private"), ...extraEnv },
  });
  let closed = false;
  const exited = new Promise<number | null>((resolve) => child.once("close", code => { closed = true; resolve(code); }));
  const waitExit = async (ms: number) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([exited.then(code => ({ code })), new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); })]); }
    finally { clearTimeout(timer); }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resultInfo: { name: string | undefined; code: number } | undefined;
  const bytecode = bytecodeHitCounter();
  try {
    let out = "";
    const reply = new Promise<{ result?: { serverInfo?: { name?: string } } }>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("El MCP no respondió a initialize")), initializeMs);
      child.once("error", reject);
      child.stdin.on("error", reject);
      child.stdout.on("error", reject);
      child.stderr.on("error", reject);
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        out += chunk;
        if (out.length > 1024 * 1024) return reject(new Error("Respuesta MCP demasiado grande"));
        let end: number;
        while ((end = out.indexOf("\n")) >= 0) {
          const line = out.slice(0, end); out = out.slice(end + 1);
          try {
            if (!line.trim()) continue;
            const value = JSON.parse(line);
            if (value.id === 1) { clearTimeout(timer); resolve(value); }
          } catch { reject(new Error("Respuesta MCP no válida")); }
        }
      });
      child.once("close", () => reject(new Error("El MCP terminó antes de responder")));
    });
    child.stderr.setEncoding("utf8").on("data", (c: string) => { bytecode.push(c); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "jav-smoke", version: "0" } } }) + "\n");
    const init = await reply;
    child.stdin.end();
    const result = await waitExit(exitMs);
    if (!result || result.code === null) throw new Error(`El MCP no salió limpiamente tras cerrarse su stdin`);
    resultInfo = { name: init.result?.serverInfo?.name, code: result.code };
  } finally {
    clearTimeout(timer);
    if (!closed) {
      child.stdin.end();
      child.kill("SIGTERM");
      if (!await waitExit(exitMs)) { child.kill("SIGKILL"); await waitExit(exitMs); }
    }
    if (closed) rmSync(home, { recursive: true, force: true });
  }
  if (!closed) throw new Error("El MCP de prueba no cerró; se conserva su perfil temporal");
  return Object.keys(extraEnv).length ? { ...resultInfo!, bytecodeHits: bytecode.hits } : resultInfo!;
}

/** Puerto libre en 127.0.0.1 para el smoke del servidor (nunca los de Jav). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); });
  });
}
