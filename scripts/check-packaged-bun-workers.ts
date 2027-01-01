/**
 * Prueba de los hilos corrientes del backend embebido **dentro del paquete real** de Nightly (manual o CI nativa):
 *
 *   JAV_BUN=… bun scripts/check-packaged-bun-workers.ts --resources "<…/Jav Design Nightly.app/Contents/Resources>"
 *
 * Se ejecuta con el Bun fijado (1.5.0). Lee la identidad del paquete, exige el backend embebido y que `server/` coincida
 * con su huella, y lanza cada hilo con el adaptador real (`createLimitedWorker`) y el anfitrión empaquetado
 * (`jav-backend worker-host`, con su vigía embebido): el hilo se carga por su URL virtual dentro del ejecutable, nunca
 * desde el repositorio. Recursos de terceros solo del paquete (`server/node_modules`, WASM de esbuild en su API de
 * navegador). Sin red, sin documentos ni perfiles reales.
 *
 * Acredita: serializador (texto, huella e instantánea), compilador de registry (React + Tailwind) y compilador de capas
 * de código (JSX mínimo), y que cada anfitrión termina sin dejar procesos. **No** acredita la interfaz de registry, el
 * flujo completo de capas de código ni un límite de memoria de V8 (el anfitrión de Bun solo muestrea RSS/CPU).
 * Sale con 1 si falla una comprobación.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { hashTree, manifestChannel, readBuildManifest, PINNED_BUN, type DesktopBuildManifest } from "./desktopBuild.ts";
import { createLimitedWorker, type LimitedWorker } from "../src/server/runtime/limitedWorker.ts";
import { embeddedWorkerUrl } from "../src/server/runtime/embedded.ts";
import { COMPACT_SNAPSHOT_MARK, docText } from "../src/server/storage/docSerializer.ts";
import type { JavDocument } from "../src/core/model/types.ts";

const LIMITS = { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 };
const JOB_MS = 30_000;

export interface EmbeddedPackage { resources: string; serverDir: string; binary: string; manifest: DesktopBuildManifest }

/** Paquete de Nightly con backend embebido y `server/` intacto; cualquier otra cosa es un error explícito. */
export function selectEmbeddedPackage(resources: string): EmbeddedPackage {
  if (!isAbsolute(resources)) throw new Error("--resources debe ser una ruta absoluta");
  const manifest = readBuildManifest(join(resources, "build-identity.json"));
  if (manifestChannel(manifest) !== "nightly") throw new Error("El paquete no es de Nightly");
  const runtime = manifest.runtime;
  if (runtime?.server !== "bun" || !runtime.embedded?.bytecode || !runtime.backendBinary) throw new Error("El paquete no tiene el backend embebido de Bun");
  if (runtime.bun !== PINNED_BUN) throw new Error(`El paquete se compiló con Bun ${runtime.bun}, no ${PINNED_BUN}`);
  const serverDir = join(resources, "server");
  if (hashTree(serverDir) !== manifest.hashes.server) throw new Error("server/ no coincide con la identidad del paquete");
  return { resources, serverDir, binary: join(resources, runtime.backendBinary), manifest };
}

/**
 * PID del proceso anfitrión de un hilo con supervisor de Bun. Se lee del campo interno `child` del adaptador (solo esta
 * prueba; el producto no expone nada): así la limpieza se comprueba igual en macOS, Linux y Windows.
 */
function hostPid(worker: LimitedWorker): number {
  const pid = (worker as unknown as { child?: { pid?: number } }).child?.pid;
  if (!worker.hasProcessSupervisor || typeof pid !== "number" || pid <= 0) throw new Error("el hilo no corre en un anfitrión propio");
  return pid;
}

/** ¿Sigue vivo el proceso? (`kill(pid, 0)` es portable: no envía señal). */
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

const reaped: number[] = [];

/** Un trabajo: arranca el hilo, espera un único mensaje y termina el anfitrión siempre, comprobando que muere. */
async function runJob(worker: LimitedWorker, message?: unknown): Promise<unknown> {
  const pid = hostPid(worker);
  let value: unknown;
  let failure: { error: unknown } | undefined;
  try {
    value = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("plazo agotado")), JOB_MS);
      worker.once("message", (value: unknown) => { clearTimeout(timer); resolve(value); });
      worker.once("error", (error: unknown) => { clearTimeout(timer); reject(error); });
      worker.once("exit", (code: number) => { clearTimeout(timer); reject(new Error(`el anfitrión terminó (${code})`)); });
      if (message !== undefined) worker.once("online", () => worker.postMessage(message));
    });
  } catch (error) {
    failure = { error };
  } finally {
    // `terminate()` resuelve en `close` del hijo: el proceso ya terminó y sus canales se cerraron.
    await worker.terminate();
  }
  for (let i = 0; i < 20 && alive(pid); i++) await new Promise(r => setTimeout(r, 50));
  if (alive(pid)) throw new Error(`el anfitrión ${pid} sigue vivo tras terminate()`, { cause: failure?.error });
  reaped.push(pid);
  if (failure) throw failure.error;
  return value;
}

async function main() {
  const bunVersion = (process.versions as Record<string, string | undefined>).bun;
  if (bunVersion !== PINNED_BUN) throw new Error(`Ejecuta con Bun ${PINNED_BUN} (hay ${bunVersion ?? "Node"})`);
  const args = process.argv.slice(2);
  const at = args.indexOf("--resources");
  const resources = at >= 0 ? args[at + 1] : undefined;
  if (!resources) throw new Error("Uso: bun scripts/check-packaged-bun-workers.ts --resources <Resources> [--out informe.json]");
  const outAt = args.indexOf("--out");
  const pkg = selectEmbeddedPackage(resources);
  const host = { command: pkg.binary, args: ["worker-host"] };
  const vendor = (path: string) => join(pkg.serverDir, "node_modules", ...path.split("/"));
  const wasm = readFileSync(vendor("esbuild-wasm/esbuild.wasm"));
  const esbuild = pathToFileURL(vendor("esbuild-wasm/lib/browser.js")).href;
  const checks: { worker: string; ok: true; detail: Record<string, unknown> }[] = [];

  // Serializador: protocolo real ({ id, json } → texto indentado, huella y instantánea gzip).
  const doc = { version: 2, name: "prueba embebida", pages: [{ id: "p1", name: "Página", children: [] }], variables: {} } as unknown as JavDocument;
  const serialized = await runJob(createLimitedWorker(embeddedWorkerUrl("serializer"), { name: "jav-serializer", env: {}, resourceLimits: LIMITS }, host),
    { id: 1, json: JSON.stringify(doc) }) as { id: number; bytes: Uint8Array; hash: string; snapshot: Uint8Array; error?: string };
  assert.equal(serialized.error, undefined, "el serializador devolvió un error");
  assert.equal(serialized.id, 1);
  const text = docText(doc);
  assert.equal(Buffer.from(serialized.bytes).toString("utf8"), text);
  assert.equal(serialized.hash, createHash("sha256").update(text).digest("hex"));
  assert.equal(gunzipSync(serialized.snapshot).toString("utf8"), COMPACT_SNAPSHOT_MARK + JSON.stringify(doc));
  checks.push({ worker: "serializer", ok: true, detail: { bytes: serialized.bytes.byteLength } });

  // Registry: React + Tailwind con los recursos del paquete.
  const baseCss = readFileSync(join(pkg.serverDir, "registry-tailwind.css"), "utf8");
  const registry = await runJob(createLimitedWorker(embeddedWorkerUrl("registry"), {
    env: {}, resourceLimits: LIMITS, cpuMs: 10_000,
    workerData: { input: { files: { "entry.tsx": 'export default function Prueba(){return <div className="p-4 text-sm">Hola</div>}' }, entry: "entry.tsx", baseCss, customCss: "", allow: [] },
      wasm, esbuild, tailwind: pathToFileURL(vendor("tailwindcss/dist/lib.js")).href },
  }, host)) as { ok: boolean; js?: string; css?: string };
  assert.equal(registry.ok, true, "el compilador de registry falló");
  assert.match(registry.js ?? "", /__JAV_MODULE__/);
  assert.match(registry.css ?? "", /\.p-4/);
  checks.push({ worker: "registry", ok: true, detail: { jsBytes: registry.js!.length, cssBytes: registry.css!.length } });

  // Capa de código: JSX automático mínimo (solo `react/jsx-runtime`).
  const code = await runJob(createLimitedWorker(embeddedWorkerUrl("code"), {
    env: {}, resourceLimits: LIMITS, workerData: { source: "export default function Hola(){return <div>hola</div>}", wasm, esbuild },
  }, host)) as { ok: boolean; js?: string };
  assert.equal(code.ok, true, "el compilador de capas de código falló");
  assert.match(code.js ?? "", /__JAV_MODULE__/);
  assert.match(code.js ?? "", /__JAV_JSX__/);
  checks.push({ worker: "code", ok: true, detail: { jsBytes: code.js!.length } });

  const report = { scope: "hilos corrientes empaquetados (no interfaz de registry ni límite de memoria de V8)", buildId: pkg.manifest.buildId,
    commit: pkg.manifest.commit, bun: bunVersion, platform: process.platform, arch: process.arch, checks, reapedHosts: reaped.length };
  const json = JSON.stringify(report, null, 2);
  if (outAt >= 0 && args[outAt + 1]) writeFileSync(args[outAt + 1]!, `${json}\n`);
  console.log(json);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(`[check-packaged-bun-workers] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
