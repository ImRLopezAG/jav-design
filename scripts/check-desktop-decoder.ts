/**
 * Acreditación **manual** (nunca en CI) del anfitrión del decodificador en Electron real: `utilityProcess` + un hilo
 * de V8 con `resourceLimits`. Compila con esbuild, en una carpeta temporal borrada al salir:
 *
 * - `decoderHost.cjs`: la entrada de producción (`runDecoderHost()` sin argumentos) y `webSnapshotWorker.mjs`;
 * - `fixtureHost.cjs` + `allocFixture.mjs`: **solo de prueba**, el mismo anfitrión con montón de 16 MiB y un hilo que
 *   reserva hasta 256 MiB (acotado, nunca hasta agotar la máquina);
 * - `probe.cjs`: proceso principal de Electron (`scripts/desktop-decoder/probe.ts`).
 *
 * Comprueba: `ERR_WORKER_OUT_OF_MEMORY` real del hilo, salida y desaparición del proceso del anfitrión, principal
 * vivo, y un trabajo nuevo con el decodificador real después. Sin red, sin documentos, sin perfil de la persona.
 * No acredita un sandbox del sistema operativo. Informe en `.factory/desktop-decoder/report.json`; sale con 1 si
 * falla una comprobación y con 130/143 tras limpiar si se interrumpe.
 */
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT_DIR = join(ROOT, ".factory", "desktop-decoder");
const require = createRequire(import.meta.url);
const ELECTRON = require("electron") as unknown as string;
if (typeof ELECTRON !== "string" || !existsSync(ELECTRON)) {
  console.error("No encuentro el binario de Electron (node_modules/electron). Ejecuta npm install.");
  process.exit(2);
}

let interruptCode: 130 | 143 | undefined;
let child: ReturnType<typeof spawn> | null = null;
const stop = (name: "SIGINT" | "SIGTERM") => {
  interruptCode = name === "SIGINT" ? 130 : 143;
  if (child?.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* ya terminado */ }
};
process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));

interface JobResult { messages: { t?: string; code?: string; v?: { type?: string; code?: string } }[]; exitCode: number | null; timedOut: boolean; wallMs: number; pid: number | null; pidGoneAfterExit: boolean | null }
interface ProbeReport { electron?: string; node?: string; v8?: string; oom?: JobResult; fresh?: JobResult; mainLagMs?: number; mainRssMb?: number; oomLimits?: unknown; error?: string }

const tmp = await mkdtemp(join(tmpdir(), "jav-decoder-"));
let code = 1;
try {
  const cjs = { bundle: true, platform: "node" as const, format: "cjs" as const, target: "node22", external: ["electron"], logLevel: "warning" as const };
  const esm = { ...cjs, format: "esm" as const };
  await build({ ...cjs, entryPoints: [join(ROOT, "scripts/desktop-decoder/probe.ts")], outfile: join(tmp, "probe.cjs") });
  await build({ ...cjs, entryPoints: [join(ROOT, "scripts/desktop-decoder/fixtureHost.ts")], outfile: join(tmp, "fixtureHost.cjs") });
  await build({ ...esm, entryPoints: [join(ROOT, "scripts/desktop-decoder/allocFixture.ts")], outfile: join(tmp, "allocFixture.mjs") });
  await build({ ...cjs, stdin: { contents: 'import { runDecoderHost } from "./desktop/decoderHost.ts"; runDecoderHost();', resolveDir: ROOT, sourcefile: "decoderHost.ts", loader: "ts" }, outfile: join(tmp, "decoderHost.cjs") });
  await build({ ...esm, entryPoints: [join(ROOT, "src/server/web/snapshotWorker.ts")], outfile: join(tmp, "webSnapshotWorker.mjs") });

  const out = join(tmp, "probe-report.json");
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "", HOME: tmp, TMPDIR: tmp, JAV_DECODER_PROBE_OUT: out };
  child = spawn(ELECTRON, [join(tmp, "probe.cjs"), "--use-mock-keychain", `--user-data-dir=${join(tmp, "userData")}`], { env, stdio: ["ignore", "ignore", "pipe"], detached: true });
  let stderr = "";
  child.stderr?.on("data", (c: Buffer) => { stderr = (stderr + c.toString("utf8")).slice(-8192); });
  const closed = new Promise<void>((r) => child!.once("close", () => r()));
  const outer = setTimeout(() => { if (child?.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* */ } }, 90_000);
  await closed;
  clearTimeout(outer);

  const report = JSON.parse(await readFile(out, "utf8").catch(() => "{}")) as ProbeReport;
  const oomErr = report.oom?.messages.find((m) => m.t === "error");
  const oomPlan = report.oom?.messages.some((m) => m.t === "msg" && m.v?.type === "plan");
  const fresh = report.fresh?.messages.find((m) => m.t === "msg");
  const checks: Record<string, boolean> = {
    oomCode: oomErr?.code === "ERR_WORKER_OUT_OF_MEMORY",
    oomNoCompletion: oomPlan === false,
    oomNotTimedOut: report.oom?.timedOut === false,
    oomHostGone: report.oom?.pidGoneAfterExit === true,
    freshContract: fresh?.v?.type === "error" && fresh.v.code === "contract",
    freshHostGone: report.fresh?.pidGoneAfterExit === true,
    mainAlive: typeof report.mainLagMs === "number" && report.mainLagMs < 1000,
    noSecretOutput: !/SECRETO|CANARIO/.test(stderr),
  };
  const ok = Object.values(checks).every(Boolean) && !report.error;
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(join(OUT_DIR, "report.json"), `${JSON.stringify({ at: new Date().toISOString(), ok, checks, report, platform: `${process.platform}-${process.arch}` }, null, 2)}\n`, { mode: 0o600 });
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "ok " : "FALLA"} ${k}`);
  console.log(`Informe: ${join(OUT_DIR, "report.json")}`);
  code = ok ? 0 : 1;
} finally {
  await rm(tmp, { recursive: true, force: true });
}
process.exit(interruptCode ?? code);
