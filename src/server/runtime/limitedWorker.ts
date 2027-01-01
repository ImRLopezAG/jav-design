/**
 * Hilo con límites de V8 en Node y supervisión de proceso en Bun (adaptador de runtime, Fase B).
 *
 * - Node: un `Worker` normal con `resourceLimits` (V8 los hace cumplir; `ERR_WORKER_OUT_OF_MEMORY`). Producción
 *   no cambia.
 * - Bun: `resourceLimits` se ignora, así que el hilo corre en un proceso anfitrión propio (`workerHost.ts`) con un
 *   umbral muestreado de RSS y CPU del proceso entero; al detectarlo, el anfitrión muere con SIGKILL y aquí se emite `error` con
 *   `ERR_WORKER_OUT_OF_MEMORY` o `ERR_JAV_WORKER_CPU_LIMIT`. Si el anfitrión no arranca, `error` y `exit`: nunca
 *   se cae a un hilo sin límites.
 *
 * Pendiente de aceptación: el muestreo puede exceder su umbral y no sustituye los límites independientes de
 * heap/pila de V8. No declarar la fase B acreditada con este supervisor como única defensa de recursos.
 *
 * La interfaz es el subconjunto de `Worker` que usan los llamadores (`online`/`message`/`error`/`exit`,
 * `postMessage`, `terminate`, `ref`/`unref`). Los mensajes se copian con `node:v8` y los `ArrayBuffer` de `transfer` quedan
 * desprendidos en el llamador, como con un `Worker`.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { type ResourceLimits, Worker, type WorkerOptions } from "node:worker_threads";
import { encodeFrame, frameReader } from "./frames.ts";

export const IS_BUN = typeof (process.versions as Record<string, string | undefined>).bun === "string";

/** Base del proceso anfitrión (runtime + vigía + módulos) que se suma al presupuesto del montón. */
export const HOST_BASE_MB = 160;
/** CPU por defecto del proceso anfitrión (ms) si el llamador no fija otra. */
export const HOST_DEFAULT_CPU_MS = 60_000;
/** Plazo para que el anfitrión salga tras `terminate()` antes de matar su grupo. */
const KILL_GRACE_MS = 500;

export interface LimitedWorkerOptions extends Omit<WorkerOptions, "resourceLimits"> {
  resourceLimits: ResourceLimits;
  /** Tope de CPU (ms). En Node lo vigila el llamador; en Bun lo aplica el anfitrión. */
  cpuMs?: number;
}

export interface LimitedWorker extends EventEmitter {
  /** `true` si hay supervisor de proceso. No acredita un límite de asignación de memoria. */
  readonly hasProcessSupervisor: boolean;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  postMessage(value: unknown, transfer?: readonly unknown[]): void;
  terminate(): Promise<number>;
  ref(): void;
  unref(): void;
}

export interface HostCommand {
  command: string;
  args: string[];
}

/** Cómo lanzar el anfitrión: desde el código fuente, este runtime con `workerHost.ts`; empaquetado, `worker-host`. */
export function defaultHostCommand(moduleUrl: string = import.meta.url): HostCommand {
  const fromSource = /\.[cm]?ts$/.test(new URL(moduleUrl).pathname);
  return fromSource
    ? { command: process.execPath, args: [fileURLToPath(new URL("./workerHost.ts", moduleUrl))] }
    : { command: process.execPath, args: ["worker-host"] };
}

/** Techo de RSS del anfitrión para unos `resourceLimits`. */
export function hostRssBytes(limits: ResourceLimits): number {
  const mb = (limits.maxOldGenerationSizeMb ?? 512) + (limits.maxYoungGenerationSizeMb ?? 64) + (limits.stackSizeMb ?? 4) + HOST_BASE_MB;
  return mb * 1024 * 1024;
}

export function createLimitedWorker(url: URL | string, options: LimitedWorkerOptions, host: HostCommand = defaultHostCommand()): LimitedWorker {
  if (!IS_BUN) {
    const { cpuMs: _cpu, ...rest } = options;
    const w = new Worker(url, rest) as unknown as LimitedWorker;
    Object.defineProperty(w, "hasProcessSupervisor", { value: false });
    return w;
  }
  return new HostedWorker(url, options, host);
}

class HostedWorker extends EventEmitter implements LimitedWorker {
  readonly hasProcessSupervisor = true;
  readonly stdout = null;
  readonly stderr = null;
  private child: ChildProcess;
  private reason = "";
  private exited = false;
  private exitCode = 1;
  private exitWaiters: ((code: number) => void)[] = [];
  private refd = true;

  constructor(url: URL | string, options: LimitedWorkerOptions, host: HostCommand) {
    super();
    const env: Record<string, string> = { JAV_WORKER_HOST: "1" };
    if (process.env.TSX_DISABLE_CACHE) env.TSX_DISABLE_CACHE = process.env.TSX_DISABLE_CACHE;
    this.child = spawn(host.command, host.args, {
      env,
      stdio: ["pipe", "ignore", "ignore", "pipe", "pipe"],
      detached: true, // grupo propio: se puede matar entero
      windowsHide: true,
    });
    const out = this.child.stdio[3] as NodeJS.ReadableStream | null;
    const why = this.child.stdio[4] as NodeJS.ReadableStream | null;
    const read = frameReader(
      (f) => this.onFrame(f),
      () => this.kill(),
    );
    out?.on("data", (c: Buffer) => read(c));
    why?.on("data", (c: Buffer) => (this.reason += c.toString("latin1").slice(0, 4)));
    this.child.stdin?.on("error", () => {});
    this.child.on("error", () => this.fail("ERR_WORKER_INIT_FAILED"));
    this.child.on("close", (code, signal) => this.onClose(code, signal));
    const init = {
      t: "init",
      url: options.eval ? String(url) : String(url instanceof URL ? url.href : url),
      eval: options.eval === true,
      name: options.name,
      workerData: options.workerData,
      env: (options.env && typeof options.env === "object" ? options.env : {}) as Record<string, string>,
      rssBytes: hostRssBytes(options.resourceLimits),
      cpuMs: options.cpuMs ?? HOST_DEFAULT_CPU_MS,
    };
    try {
      this.child.stdin?.write(encodeFrame(init));
    } catch {
      queueMicrotask(() => this.fail("ERR_WORKER_INIT_FAILED"));
    }
  }

  private onFrame(f: unknown) {
    const m = f as { t?: string; v?: unknown; code?: unknown };
    if (m.t === "online") this.emit("online");
    else if (m.t === "msg") this.emit("message", m.v);
    else if (m.t === "error") this.emitError(typeof m.code === "string" ? m.code : "ERR_WORKER_ERROR");
    // `exit` llega por `close`.
  }

  private emitError(code: string) {
    const err = Object.assign(new Error(code === "ERR_WORKER_OUT_OF_MEMORY" ? "Worker terminated due to reaching memory limit" : "worker error"), { code });
    if (this.listenerCount("error")) this.emit("error", err);
  }

  private fail(code: string) {
    this.emitError(code);
    this.kill();
  }

  private onClose(code: number | null, signal: NodeJS.Signals | null) {
    if (this.exited) return;
    this.exited = true;
    if (this.reason.startsWith("M")) this.emitError("ERR_WORKER_OUT_OF_MEMORY");
    else if (this.reason.startsWith("C")) this.emitError("ERR_JAV_WORKER_CPU_LIMIT");
    this.exitCode = signal ? 1 : (code ?? 1);
    this.killGroup();
    this.emit("exit", this.exitCode);
    for (const w of this.exitWaiters.splice(0)) w(this.exitCode);
  }

  private killGroup() {
    const pid = this.child.pid;
    if (pid === undefined) return;
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* ya no existe */
    }
  }

  private kill() {
    if (this.exited) return;
    this.killGroup();
    try {
      this.child.kill("SIGKILL");
    } catch {
      /* ya no existe */
    }
  }

  postMessage(value: unknown, transfer?: readonly unknown[]): void {
    if (this.exited) return;
    this.child.stdin?.write(encodeFrame({ t: "msg", v: value }));
    // Misma semántica que un `Worker`: lo transferido queda desprendido en el llamador.
    for (const b of transfer ?? []) if (b instanceof ArrayBuffer) structuredClone(b, { transfer: [b] });
  }

  terminate(): Promise<number> {
    if (this.exited) return Promise.resolve(this.exitCode);
    const done = new Promise<number>((r) => this.exitWaiters.push(r));
    this.child.stdin?.end();
    const t = setTimeout(() => this.kill(), KILL_GRACE_MS);
    t.unref();
    this.kill(); // el hilo no tiene nada que entregar tras terminate()
    return done;
  }

  ref(): void {
    this.refd = true;
    this.child.ref();
  }

  unref(): void {
    this.refd = false;
    this.child.unref();
    for (const s of [this.child.stdin, this.child.stdio[3], this.child.stdio[4]]) (s as { unref?: () => void } | null)?.unref?.();
  }
}
