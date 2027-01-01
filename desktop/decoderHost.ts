/**
 * Anfitrión del decodificador de snapshots en un `utilityProcess` de Electron (Nightly con backend Bun).
 *
 * Bun no aplica `resourceLimits` de V8; el Node embebido de Electron sí. Este proceso arranca **un** hilo con el
 * decodificador fijo (`webSnapshotWorker.mjs`, junto a este archivo), con montón viejo de 512 MiB, joven de 64 MiB,
 * pila de 4 MiB y `env: {}`, atiende **un** trabajo y sale. Ni la ruta, ni el código, ni los límites, ni el entorno
 * llegan por mensajes: solo bytes opacos del snapshot, opciones (que el hilo revalida) y la respuesta del ayudante.
 *
 * No es un sandbox del sistema operativo: el aislamiento es de montón de V8 y de proceso para código nuestro que
 * procesa datos hostiles. Nada del hilo llega a consola o registro (stdout/stderr del hilo se descartan).
 *
 * Canal con el principal (`process.parentPort`):
 *   principal → anfitrión  { t: "msg", v: DecoderRequest }  (clon estructurado; el anfitrión transfiere al hilo)
 *   anfitrión → principal  { t: "online" } | { t: "msg", v } | { t: "error", code } | { t: "exit" }
 * Cualquier otra cosa termina el proceso.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type ResourceLimits, Worker } from "node:worker_threads";
import { SNAPSHOT_LIMITS } from "../src/core/web/snapshot/snapshotTypes.ts";
import { SNAPSHOT_WORKER_TAG } from "../src/server/web/decoderProtocol.ts";

/** Límites fijos del hilo: los mismos que el pool de Node. */
export const HOST_RESOURCE_LIMITS: Readonly<ResourceLimits> = Object.freeze({
  maxOldGenerationSizeMb: SNAPSHOT_LIMITS.workerMaxOldGenerationMb,
  maxYoungGenerationSizeMb: SNAPSHOT_LIMITS.workerMaxYoungGenerationMb,
  stackSizeMb: SNAPSHOT_LIMITS.workerStackMb,
});

/** Códigos de error del hilo que se reenvían tal cual; cualquier otro sale como `ERR_WORKER_ERROR`. */
const KNOWN_CODES = new Set(["ERR_WORKER_OUT_OF_MEMORY", "ERR_WORKER_INIT_FAILED"]);

interface ParentPort {
  on(event: "message", listener: (event: { data: unknown }) => void): unknown;
  postMessage(message: unknown, transfer?: unknown[]): void;
}

/**
 * Configuración fija al compilar. La entrada de producción llama sin argumentos; solo la sonda nativa de pruebas
 * compila otra entrada con un hilo de asignación acotada y límites pequeños. Nunca se lee de mensajes ni del entorno.
 */
export interface DecoderHostConfig {
  workerUrl: URL;
  resourceLimits: ResourceLimits;
  workerData: unknown;
}

export function defaultHostConfig(dir: string): DecoderHostConfig {
  return { workerUrl: pathToFileURL(join(dir, "webSnapshotWorker.mjs")), resourceLimits: { ...HOST_RESOURCE_LIMITS }, workerData: SNAPSHOT_WORKER_TAG };
}

const isRequest = (v: unknown): boolean => {
  if (v === null || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return (m.type === "decode" && m.bytes instanceof ArrayBuffer) || (m.type === "helper" && typeof m.json === "string");
};

export function runDecoderHost(config: DecoderHostConfig = defaultHostConfig(__dirname)): void {
  const port = (process as unknown as { parentPort?: ParentPort }).parentPort;
  if (!port) process.exit(64);
  const send = (msg: unknown, transfer?: unknown[]) => {
    try {
      port.postMessage(msg, transfer);
    } catch {
      process.exit(70);
    }
  };
  let worker: Worker;
  try {
    worker = new Worker(config.workerUrl, {
      name: "jav-web-snapshot",
      workerData: config.workerData,
      env: {},
      execArgv: [],
      resourceLimits: { ...config.resourceLimits },
      stdout: true,
      stderr: true,
    });
  } catch {
    send({ t: "error", code: "ERR_WORKER_INIT_FAILED" });
    process.exit(1);
  }
  worker.stdout.resume();
  worker.stderr.resume();
  worker.on("online", () => send({ t: "online" }));
  worker.on("message", (v: unknown) => {
    send({ t: "msg", v });
    // Respuesta terminal (`tree` o `error`): el trabajo acabó; el anfitrión no espera a que el hilo salga solo.
    if ((v as { type?: unknown } | null)?.type !== "plan") void worker.terminate();
  });
  worker.on("error", (err: unknown) => {
    const code = err !== null && typeof err === "object" ? (err as { code?: unknown }).code : undefined;
    send({ t: "error", code: typeof code === "string" && KNOWN_CODES.has(code) ? code : "ERR_WORKER_ERROR" });
  });
  worker.on("exit", () => {
    send({ t: "exit" });
    process.exit(0);
  });
  port.on("message", (event) => {
    const m = event?.data as { t?: unknown; v?: unknown } | null;
    if (!m || m.t !== "msg" || !isRequest(m.v)) process.exit(65);
    const v = m.v as { type: string; bytes?: ArrayBuffer };
    try {
      if (v.type === "decode") worker.postMessage(v, [v.bytes!]);
      else worker.postMessage(v);
    } catch {
      process.exit(70);
    }
  });
}
