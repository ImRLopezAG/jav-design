/**
 * Sonda nativa del canal completo (proceso principal de Electron, solo pruebas): el mismo `createDecoderBridge` que
 * `desktop/main.ts`, con un hijo Bun real conectado por los fd 4/5 heredados y la capacidad entregada por el IPC de
 * control (fd 3) solo a petición del hijo, como en el producto.
 *
 * La única instrumentación es `fork`: el **primer** trabajo va al anfitrión de prueba (`fixtureHost.cjs`, montón de
 * 16 MiB y hilo de asignación acotada); los siguientes, al anfitrión de producción (`decoderHost.cjs` +
 * `webSnapshotWorker.mjs` de `JAV_DECODER_HOST_DIR`, con los límites del producto). Nada de esto cambia el producto.
 */
import { app, utilityProcess } from "electron";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { createDecoderBridge } from "../../desktop/decoderBridge.ts";
import { decoderCapabilityIpc, isDecoderCapabilityRequest } from "../../src/server/runtime/decoderWire.ts";

const env = process.env;
const OUT = env.JAV_DECODER_PROBE_OUT ?? "";
const BUN = env.JAV_DECODER_PROBE_BUN ?? "";
const CLIENT = env.JAV_DECODER_PROBE_CLIENT ?? "";
const SNAPSHOT = env.JAV_DECODER_PROBE_SNAPSHOT ?? "";
const PRODUCT_DIR = env.JAV_DECODER_HOST_DIR ?? __dirname;
const DEADLINE_MS = 60_000;

const alive = (pid: number | undefined) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

void app.whenReady().then(async () => {
  const report: Record<string, unknown> = { electron: process.versions.electron, node: process.versions.node, productHostDir: PRODUCT_DIR };
  const forks: { entry: "instrumented" | "product"; pid: number | null; exited: boolean }[] = [];
  const child = spawn(BUN, [CLIENT], { stdio: ["ignore", "ignore", "pipe", "ipc", "pipe", "pipe"], env: { PATH: env.PATH ?? "", HOME: env.HOME ?? "" }, detached: false });
  // Sin `detached`: el hijo Bun queda en el grupo de procesos del ejecutor, y su plazo exterior también lo mata.
  let bunClosed = false;
  const bunClose = new Promise<void>((r) => child.once("close", () => ((bunClosed = true), r())));
  let stderr = "";
  child.stderr?.on("data", (c: Buffer) => (stderr = (stderr + c.toString("utf8")).slice(-4096)));
  const pipes: readonly unknown[] = child.stdio;
  const input = pipes[5], output = pipes[4];
  let finishing: Promise<void> | null = null;
  let bridge: ReturnType<typeof createDecoderBridge> | null = null;
  /** Una sola vez: cierra el puente (mata anfitriones), pide salir a Bun, espera su cierre (acotado) y escribe. */
  const finish = (extra: Record<string, unknown>) => {
    finishing ??= (async () => {
      Object.assign(report, extra);
      bridge?.dispose();
      if (child.connected) child.send({ type: "probe:exit" });
      const wait = (ms: number) => Promise.race([bunClose, new Promise<void>((r) => setTimeout(r, ms))]);
      await wait(3000);
      const graceful = bunClosed;
      if (!bunClosed) {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ya terminado */
        }
        await wait(2000);
      }
      await new Promise((r) => setTimeout(r, 100)); // que los `exit` de los anfitriones lleguen antes de mirar
      Object.assign(report, {
        forks: forks.map((f) => ({ ...f, aliveAtEnd: f.pid ? alive(f.pid) : false })),
        bunStderrTail: stderr.length,
        bunCleanup: { graceful, closed: bunClosed, aliveAtEnd: alive(child.pid) },
      });
      if (OUT) writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
      app.exit(0);
    })();
  };
  const deadline = setTimeout(() => finish({ error: "deadline" }), DEADLINE_MS);
  if (!(input instanceof Readable) || !(output instanceof Writable)) return finish({ error: "pipes" });
  const capability = randomBytes(32).toString("base64url");
  bridge = createDecoderBridge({
    input,
    output,
    capability,
    fork: () => {
      const entry = forks.length === 0 ? "instrumented" : "product";
      const path = entry === "instrumented" ? join(__dirname, "fixtureHost.cjs") : join(PRODUCT_DIR, "decoderHost.cjs");
      const host = utilityProcess.fork(path, [], { serviceName: `jav-decoder-${entry}`, stdio: "ignore", env: {} });
      const rec: (typeof forks)[number] = { entry, pid: null, exited: false };
      forks.push(rec);
      host.once("spawn", () => (rec.pid = host.pid ?? null));
      host.once("exit", () => (rec.exited = true));
      return host;
    },
  });
  let sent = false;
  child.on("message", async (m: unknown) => {
    if (!sent && isDecoderCapabilityRequest(m)) {
      sent = true;
      child.send(decoderCapabilityIpc(capability));
      bridge?.capabilitySent();
      child.send({ type: "probe:run", snapshot: SNAPSHOT });
      return;
    }
    const msg = m as { type?: string; result?: unknown };
    if (msg.type === "probe:result") {
      report.bunResult = msg.result;
      child.send({ type: "probe:ping" });
    }
    if (msg.type === "probe:pong") {
      clearTimeout(deadline);
      const lag = await new Promise<number>((r) => {
        const s = performance.now();
        setTimeout(() => r(Math.round(performance.now() - s - 10)), 10);
      });
      finish({ bunAliveAfter: true, mainLagMs: lag, bridgeClosedBeforeCleanup: bridge?.closed ?? null });
    }
  });
  child.once("exit", (code) => finishing === null && finish({ error: "bun-exit", bunExitCode: code }));
});
