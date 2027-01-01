/**
 * Acreditación **manual** (nunca en CI) del canal completo Bun ↔ Electron ↔ anfitrión del decodificador: un hijo Bun
 * real (el Bun fijado, `JAV_BUN` o `bun`) con el pool del backend sobre los fd 4/5 heredados y la capacidad pedida por
 * IPC, y el puente de `desktop/decoderBridge.ts` en un proceso principal de Electron real.
 *
 * Dos trabajos por el mismo canal, y se distinguen en el informe:
 *  1. **Instrumentado** (solo prueba): anfitrión con montón de 16 MiB y un hilo que reserva hasta 256 MiB →
 *     `workerMemory` fatal, proceso del anfitrión desaparecido, Bun y Electron vivos, canal disponible.
 *  2. **Producción**: `decoderHost.cjs` + `webSnapshotWorker.mjs` con los límites del producto, en un proceso nuevo,
 *     con un snapshot grabado (`tests/fixtures/web-capture/snapshots/formulario.json`) → plan real.
 *     Por defecto se compilan desde el código fuente; `--host-dir <Resources/server>` usa los del paquete.
 *
 * No es la app empaquetada (el servidor es un cliente mínimo con el mismo pool, no `jav-backend server`) ni un
 * sandbox del sistema operativo. Sin red, documentos ni perfil de la persona. Informe en
 * `.factory/desktop-decoder/transport-report.json`; sale con 1 si falla una comprobación.
 */
import { build } from "esbuild";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PINNED_BUN } from "./desktopBuild.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT_DIR = join(ROOT, ".factory", "desktop-decoder");
const SNAPSHOT = join(ROOT, "tests/fixtures/web-capture/snapshots/formulario.json");
const require = createRequire(import.meta.url);
const ELECTRON = require("electron") as unknown as string;
if (typeof ELECTRON !== "string" || !existsSync(ELECTRON)) {
  console.error("No encuentro el binario de Electron (node_modules/electron).");
  process.exit(2);
}
const argv = process.argv.slice(2);
const hostDirArg = argv.indexOf("--host-dir") >= 0 ? argv[argv.indexOf("--host-dir") + 1] : undefined;
if (hostDirArg !== undefined && (!isAbsolute(hostDirArg) || !existsSync(join(hostDirArg, "decoderHost.cjs")) || !existsSync(join(hostDirArg, "webSnapshotWorker.mjs")))) {
  console.error("--host-dir necesita una ruta absoluta con decoderHost.cjs y webSnapshotWorker.mjs.");
  process.exit(2);
}
const BUN = process.env.JAV_BUN?.trim() || "bun";
let bunVersion: string;
try {
  bunVersion = execFileSync(BUN, ["--version"], { encoding: "utf8", timeout: 10_000 }).trim();
  if (bunVersion !== PINNED_BUN) throw new Error(`Se necesita Bun ${PINNED_BUN}`);
} catch {
  console.error("No encuentro Bun (JAV_BUN o bun en PATH).");
  process.exit(2);
}

let child: ReturnType<typeof spawn> | null = null;
let interruptCode: 130 | 143 | undefined;
const stop = (name: "SIGINT" | "SIGTERM") => {
  interruptCode = name === "SIGINT" ? 130 : 143;
  if (child?.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* ya terminado */ }
};
process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));

type Outcome = { reason?: string; code?: string | null; fatal?: boolean; chars?: number; svg?: number };
interface Fork { entry: string; pid: number | null; exited: boolean; aliveAtEnd: boolean }
interface Report {
  electron?: string; node?: string; error?: string; bunAliveAfter?: boolean; mainLagMs?: number; bridgeClosedBeforeCleanup?: boolean | null; forks?: Fork[]; bunStderrTail?: number;
  bunCleanup?: { graceful?: boolean; closed?: boolean; aliveAtEnd?: boolean };
  bunResult?: { bun?: string; available?: boolean; job1?: Outcome; job1Ready?: boolean; availableAfterOom?: boolean; job2Ready?: boolean; job2Plan?: Outcome; job2Tree?: Outcome; availableAfterFresh?: boolean; job1Ms?: number; job2Ms?: number };
}

const tmp = await mkdtemp(join(tmpdir(), "jav-decoder-transport-"));
let code = 1;
try {
  const cjs = { bundle: true, platform: "node" as const, format: "cjs" as const, target: "node22", external: ["electron"], logLevel: "warning" as const };
  const esm = { ...cjs, format: "esm" as const };
  await build({ ...cjs, entryPoints: [join(ROOT, "scripts/desktop-decoder/transportProbe.ts")], outfile: join(tmp, "transportProbe.cjs") });
  await build({ ...cjs, entryPoints: [join(ROOT, "scripts/desktop-decoder/fixtureHost.ts")], outfile: join(tmp, "fixtureHost.cjs") });
  await build({ ...esm, entryPoints: [join(ROOT, "scripts/desktop-decoder/allocFixture.ts")], outfile: join(tmp, "allocFixture.mjs") });
  await build({ ...esm, external: [], entryPoints: [join(ROOT, "scripts/desktop-decoder/bunClient.ts")], outfile: join(tmp, "bunClient.mjs") });
  if (!hostDirArg) {
    await build({ ...cjs, stdin: { contents: 'import { runDecoderHost } from "./desktop/decoderHost.ts"; runDecoderHost();', resolveDir: ROOT, sourcefile: "decoderHost.ts", loader: "ts" }, outfile: join(tmp, "decoderHost.cjs") });
    await build({ ...esm, entryPoints: [join(ROOT, "src/server/web/snapshotWorker.ts")], outfile: join(tmp, "webSnapshotWorker.mjs") });
  }
  const out = join(tmp, "probe-report.json");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "", HOME: tmp, TMPDIR: tmp,
    JAV_DECODER_PROBE_OUT: out, JAV_DECODER_PROBE_BUN: BUN, JAV_DECODER_PROBE_CLIENT: join(tmp, "bunClient.mjs"),
    JAV_DECODER_PROBE_SNAPSHOT: SNAPSHOT, JAV_DECODER_HOST_DIR: hostDirArg ?? tmp,
  };
  child = spawn(ELECTRON, [join(tmp, "transportProbe.cjs"), "--use-mock-keychain", `--user-data-dir=${join(tmp, "userData")}`], { env, stdio: ["ignore", "ignore", "ignore"], detached: true });
  const closed = new Promise<void>((r) => child!.once("close", () => r()));
  const outer = setTimeout(() => { if (child?.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* */ } }, 120_000);
  await closed;
  clearTimeout(outer);

  const report = JSON.parse(await readFile(out, "utf8").catch(() => "{}")) as Report;
  const r = report.bunResult ?? {};
  const forks = report.forks ?? [];
  const checks: Record<string, boolean> = {
    channelAuthenticated: r.available === true,
    instrumentedOom: r.job1?.reason === "workerMemory" && r.job1.fatal === true,
    instrumentedHostGone: forks[0]?.entry === "instrumented" && forks[0].exited && !forks[0].aliveAtEnd,
    channelAvailableAfterOom: r.availableAfterOom === true,
    productHostFresh: forks.length === 2 && forks[1]?.entry === "product" && forks[1].pid !== forks[0]?.pid,
    productPlan: r.job2Ready === true && typeof r.job2Plan?.svg === "number",
    // Respuesta del árbol presente: o un árbol, o un código del catálogo que no sea de recursos ni de canal.
    productTreeDecoded: typeof r.job2Tree?.chars === "number" && r.job2Tree.chars > 0,
    productHostGone: forks[1]?.exited === true && !forks[1].aliveAtEnd,
    bunAlive: report.bunAliveAfter === true && r.availableAfterFresh === true,
    electronMainAlive: typeof report.mainLagMs === "number" && report.mainLagMs < 1000,
    noBunStderr: report.bunStderrTail === 0,
    bunChildCleanedUp: report.bunCleanup?.graceful === true && report.bunCleanup.closed === true && report.bunCleanup.aliveAtEnd === false,
  };
  const ok = Object.values(checks).every(Boolean) && !report.error;
  await mkdir(OUT_DIR, { recursive: true });
  const scope = {
    instrumented: "job 1: fixtureHost.cjs (solo prueba), montón 16/4/4 MiB, asignación acotada de 256 MiB",
    product: hostDirArg ? `job 2: decoderHost.cjs + webSnapshotWorker.mjs del paquete (${hostDirArg}), límites del producto` : "job 2: decoderHost.cjs + webSnapshotWorker.mjs compilados desde el código fuente, límites del producto",
    server: "cliente Bun mínimo con createTransportDecoderPool sobre fd 4/5 (no jav-backend server)",
  };
  await writeFile(join(OUT_DIR, "transport-report.json"), `${JSON.stringify({ at: new Date().toISOString(), ok, checks, scope, bunVersion, platform: `${process.platform}-${process.arch}`, report }, null, 2)}\n`, { mode: 0o600 });
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "ok " : "FALLA"} ${k}`);
  console.log(`Informe: ${join(OUT_DIR, "transport-report.json")}`);
  code = ok ? 0 : 1;
} finally {
  await rm(tmp, { recursive: true, force: true });
}
process.exit(interruptCode ?? code);
