import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync, readlinkSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { isDesktopChannel, type DesktopChannel } from "../desktop/channel.ts";

/** Hash de nombres, tipos y contenido; no sigue symlinks de frameworks ni del workspace. */
export function hashTree(path: string): string {
  const hash = createHash("sha256");
  function visit(file: string) {
    const stat = lstatSync(file);
    hash.update(JSON.stringify([relative(path, file), stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "dir" : "file"]));
    if (stat.isSymbolicLink()) hash.update(readlinkSync(file));
    else if (stat.isDirectory()) for (const name of readdirSync(file).sort()) visit(join(file, name));
    else if (stat.isFile()) hash.update(createHash("sha256").update(readFileSync(file)).digest());
    else throw new Error(`Tipo de archivo no admitido: ${file}`);
  }
  visit(path);
  return hash.digest("hex");
}

export function sourceIdentity(root: string) {
  const inputs = ["src", "desktop", "scripts", "package.json", "package-lock.json", "vite.config.ts", "tsconfig.json"];
  const sourceHash = createHash("sha256");
  for (const path of inputs) if (existsSync(join(root, path))) sourceHash.update(path).update(hashTree(join(root, path)));
  const git = (args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  return { sourceHash: sourceHash.digest("hex"), commit: git(["rev-parse", "HEAD"]), dirty: git(["status", "--porcelain", "--untracked-files=normal"]) !== "" };
}

export interface DesktopBuildManifest {
  schema: 1;
  buildId: string;
  /** Canal fijado al compilar; los builds anteriores a Nightly no lo traen y son de producción. */
  channel?: DesktopChannel;
  sourceHash: string;
  commit: string;
  dirty: boolean;
  builtAt: string;
  node: string;
  electron: string;
  hashes: { main: string; server: string; editor: string };
  /**
   * Runtimes fijados al compilar; los builds anteriores no lo traen y son Node en todo. Fase A: solo el MCP de Nightly
   * en Bun (`jav-mcp`). Fase B: servidor, MCP y entrega comparten runtime; con Bun, un único `backendBinary`
   * (`server/jav-backend`) con modos y `mcpArgs` = `["mcp"]`. `mcpBinary` es el ejecutable o bundle que registra el MCP.
   */
  runtime?: DesktopRuntime;
}

export interface DesktopRuntime {
  server: "node" | "bun";
  mcp: "node" | "bun";
  handoff?: "node" | "bun";
  bun: string | null;
  /** Fase B: ruta relativa a Resources del ejecutable de Bun con modos; `null` con Node. */
  backendBinary?: string | null;
  mcpBinary: string;
  /** Argumentos del lanzador registrado (sin la ruta del bundle de Node). */
  mcpArgs?: string[];
  /**
   * Builds con el backend embebido (Bun): servidor, MCP, entrega y hilos corrientes van dentro de `backendBinary`
   * compilados con bytecode, sin sus `.mjs`. Ausente en builds anteriores y con Node.
   */
  embedded?: { bytecode: true; modes: string[] };
  /** Excepción de decodificación hostil en el Node de Electron (rutas relativas a Resources). Solo con `embedded`. */
  decoder?: { runtime: "electron-node"; host: string; worker: string };
}

/** Bloque `runtime` de la identidad para el runtime del backend fijado. */
export function runtimeManifest(runtime: "node" | "bun", bun: string | null, backendBinary: string): DesktopRuntime {
  return runtime === "bun"
    ? { server: "bun", mcp: "bun", handoff: "bun", bun, backendBinary: `server/${backendBinary}`, mcpBinary: `server/${backendBinary}`, mcpArgs: ["mcp"],
        embedded: { bytecode: true, modes: ["server", "mcp", "handoff", "worker-host"] },
        decoder: { runtime: "electron-node", host: "server/decoderHost.cjs", worker: "server/webSnapshotWorker.mjs" } }
    : { server: "node", mcp: "node", handoff: "node", bun: null, backendBinary: null, mcpBinary: "server/mcp.mjs", mcpArgs: [] };
}

export function readBuildManifest(file: string): DesktopBuildManifest {
  const value = JSON.parse(readFileSync(file, "utf8")) as DesktopBuildManifest;
  if (value.schema !== 1 || !/^[a-f0-9]{64}$/.test(value.buildId) || !/^[a-f0-9]{64}$/.test(value.sourceHash) ||
    (value.channel !== undefined && !isDesktopChannel(value.channel)) ||
    !value.hashes || ![value.hashes.main, value.hashes.server, value.hashes.editor].every(hash => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash))) {
    throw new Error(`Identidad de build inválida: ${file}`);
  }
  return value;
}

/** Canal de una identidad de build (`production` si es anterior a los canales). */
export const manifestChannel = (manifest: DesktopBuildManifest): DesktopChannel => manifest.channel ?? "production";

/** Bun fijado para compilar el MCP de Nightly. Otra versión detiene el build: nunca se usa «la que haya». */
export const PINNED_BUN = "1.5.0";

/**
 * Runtime del backend empaquetado (servidor, MCP y entrega), decidido al compilar. Producción es siempre Node
 * (Electron como Node). Nightly usa el ejecutable de Bun salvo la reserva explícita `--backend-runtime node`. El
 * entorno nunca lo elige. `--mcp-runtime` (fase A) se rechaza: no hay runtimes mezclados.
 */
export function backendRuntimeFromArgs(args: readonly string[], channel: DesktopChannel): "node" | "bun" {
  if (args.includes("--mcp-runtime")) throw new Error("--mcp-runtime ya no existe: usa --backend-runtime node|bun");
  const i = args.indexOf("--backend-runtime");
  if (i >= 0 && args.indexOf("--backend-runtime", i + 1) >= 0) throw new Error("Opción repetida: --backend-runtime");
  const raw = i < 0 ? undefined : args[i + 1];
  if (i >= 0 && raw !== "node" && raw !== "bun") throw new Error("--backend-runtime debe ser node o bun");
  const value = raw as "node" | "bun" | undefined;
  if (channel === "production") {
    if (value === "bun") throw new Error("Producción mantiene el backend con Node: --backend-runtime bun solo vale para Nightly");
    return "node";
  }
  return value ?? "bun";
}

/** Quita `--backend-runtime <valor>` de una lista de argumentos. */
export function withoutBackendRuntime(args: readonly string[]): string[] {
  const i = args.indexOf("--backend-runtime");
  return i < 0 ? [...args] : [...args.slice(0, i), ...args.slice(i + 2)];
}
