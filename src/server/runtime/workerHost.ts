/**
 * Proceso anfitrión de un hilo con supervisión muestreada (Bun). Bun ignora `resourceLimits` de `worker_threads`, así que
 * el hilo vive solo en este proceso y un vigía en otro hilo mide la RSS y la CPU **del proceso** cada 2 ms: al
 * detectar el exceso escribe el motivo por el fd 4 y se mata con SIGKILL (el padre también mata el grupo si no sale).
 *
 * Canales: fd 0 = marcos del padre (el primero, `init`), fd 3 = marcos hacia el padre, fd 4 = motivo de muerte.
 * stdout/stderr van a /dev/null: nada del hilo (datos hostiles) llega a ningún registro. Si el padre muere, fd 0
 * cierra y el proceso sale.
 */
import { writeSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { EMBEDDED_BACKEND, embeddedWorkerUrl } from "./embedded.ts";
import { encodeFrame, frameReader } from "./frames.ts";

export interface HostInit {
  t: "init";
  url: string;
  eval?: boolean;
  name?: string;
  workerData?: unknown;
  env?: Record<string, string>;
  rssBytes: number;
  cpuMs: number;
}

/** Código del vigía; en el backend embebido se compila dentro del ejecutable como hilo propio. */
export const WATCHDOG_SOURCE = `
const { workerData: { rss, cpu } } = require("node:worker_threads");
const fs = require("node:fs");
const die = (r) => { try { fs.writeSync(4, r); } catch {} process.kill(process.pid, "SIGKILL"); };
setInterval(() => {
  if (process.memoryUsage.rss() > rss) die("M");
  const u = process.cpuUsage();
  if ((u.user + u.system) / 1000 > cpu) die("C");
}, 2);
`;

const send = (value: unknown) => {
  const frame = encodeFrame(value);
  let off = 0;
  while (off < frame.length) {
    try {
      off += writeSync(3, frame, off);
    } catch (err) {
      if ((err as { code?: string }).code !== "EAGAIN") process.exit(70);
    }
  }
};

export function runWorkerHost(): void {
  let worker: Worker | null = null;
  const read = frameReader(
    (msg) => {
      const m = msg as { t?: string };
      if (m.t === "init" && !worker) return start(msg as HostInit);
      if (m.t === "msg" && worker) return worker.postMessage((msg as { v: unknown }).v);
      process.exit(65);
    },
    () => process.exit(65),
  );
  process.stdin.on("data", (c: Buffer) => read(c));
  process.stdin.on("end", () => process.exit(0));

  function start(init: HostInit) {
    if (!(init.rssBytes > 0) || !(init.cpuMs > 0)) process.exit(65);
    // El vigía va primero: el hilo no empieza hasta que hay quien lo pare.
    const dog = new Worker(EMBEDDED_BACKEND ? embeddedWorkerUrl("watchdog") : WATCHDOG_SOURCE,
      { eval: !EMBEDDED_BACKEND, workerData: { rss: init.rssBytes, cpu: init.cpuMs }, env: {} });
    dog.unref();
    dog.on("error", () => process.kill(process.pid, "SIGKILL"));
    dog.on("online", () => {
      try {
        worker = new Worker(init.eval ? init.url : new URL(init.url), {
          eval: init.eval,
          name: init.name,
          workerData: init.workerData,
          env: init.env ?? {},
          stdout: true,
          stderr: true,
        });
      } catch {
        send({ t: "error", code: "ERR_WORKER_INIT_FAILED" });
        process.exit(1);
      }
      worker.stdout?.resume();
      worker.stderr?.resume();
      worker.on("online", () => send({ t: "online" }));
      worker.on("message", (v: unknown) => send({ t: "msg", v }));
      worker.on("error", (err: unknown) => {
        const code = err !== null && typeof err === "object" ? (err as { code?: unknown }).code : undefined;
        send({ t: "error", code: typeof code === "string" ? code : "ERR_WORKER_ERROR" });
      });
      worker.on("exit", (code: number) => {
        send({ t: "exit", code });
        process.exit(0);
      });
    });
  }
}

if (process.env.JAV_WORKER_HOST === "1" && import.meta.main) runWorkerHost();
