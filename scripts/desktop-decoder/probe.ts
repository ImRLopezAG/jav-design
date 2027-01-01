/**
 * Sonda nativa (proceso principal de Electron) del anfitrión del decodificador. La compila y lanza
 * `scripts/check-desktop-decoder.ts`; escribe el informe en `JAV_DECODER_PROBE_OUT` y sale.
 *
 * 1. `oom`: anfitrión de prueba con montón de 16 MiB y un hilo que reserva hasta 256 MiB → espera
 *    `ERR_WORKER_OUT_OF_MEMORY` y la salida del proceso, con reloj exterior.
 * 2. `fresh`: anfitrión de producción (decodificador real) en un proceso nuevo → un `decode` inválido devuelve
 *    `{ type: "error", code: "contract" }` y el proceso sale tras cerrar.
 * 3. `survival`: el principal sigue respondiendo (bucle de eventos) tras los dos trabajos.
 */
import { app, utilityProcess } from "electron";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT = process.env.JAV_DECODER_PROBE_OUT ?? "";
const DIR = __dirname;
const DEADLINE_MS = 20_000;

interface JobResult {
  messages: unknown[];
  exitCode: number | null;
  timedOut: boolean;
  wallMs: number;
  pid: number | null;
  pidGoneAfterExit: boolean | null;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function runJob(entry: string, request: unknown): Promise<JobResult> {
  const t0 = performance.now();
  const child = utilityProcess.fork(join(DIR, entry), [], { serviceName: "jav-decoder-probe", stdio: "ignore", env: {} });
  const messages: unknown[] = [];
  return new Promise((resolve) => {
    let timedOut = false;
    // El pid se toma al arrancar: tras `exit` Electron puede haberlo borrado.
    let pid: number | null = null;
    child.once("spawn", () => (pid = child.pid ?? null));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, DEADLINE_MS);
    child.on("message", (m: unknown) => {
      messages.push(m);
      if ((m as { t?: string }).t === "online") child.postMessage({ t: "msg", v: request }); // clon estructurado: la lista de transferencia solo admite puertos
    });
    child.once("exit", (code: number) => {
      clearTimeout(timer);
      setTimeout(() => resolve({ messages, exitCode: code, timedOut, wallMs: Math.round(performance.now() - t0), pid, pidGoneAfterExit: pid === null ? null : !alive(pid) }), 100);
    });
  });
}

async function eventLoopLagMs(): Promise<number> {
  const t = performance.now();
  await new Promise((r) => setTimeout(r, 10));
  return Math.round(performance.now() - t - 10);
}

void app.whenReady().then(async () => {
  const report: Record<string, unknown> = { electron: process.versions.electron, node: process.versions.node, v8: process.versions.v8 };
  try {
    const oomBytes = new ArrayBuffer(8);
    report.oom = await runJob("fixtureHost.cjs", { type: "decode", bytes: oomBytes, opts: { viewport: { w: 100, h: 100 }, maxPageHeight: 100 } });
    report.oomLimits = { maxOldGenerationSizeMb: 16, maxYoungGenerationSizeMb: 4, stackSizeMb: 4, allocTotalMb: 256 };
    const bad = new TextEncoder().encode("{}").buffer as ArrayBuffer;
    report.fresh = await runJob("decoderHost.cjs", { type: "decode", bytes: bad, opts: { viewport: { w: 100, h: 100 }, maxPageHeight: 100 } });
    report.mainLagMs = await eventLoopLagMs();
    report.mainRssMb = Math.round(process.memoryUsage().rss / 1048576);
  } catch (err) {
    report.error = err instanceof Error ? err.name : "error";
  }
  if (OUT) writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  app.exit(0);
});
