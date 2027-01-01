/**
 * Puente del proceso principal de Electron entre el backend Bun y el anfitrión del decodificador
 * (`decoderHost.ts` en un `utilityProcess`). Solo escritorio con backend Bun; producción (Node) no lo usa.
 *
 * - Canal: dos tuberías heredadas solo por el hijo (fd 4: Electron → Bun, fd 5: Bun → Electron), con el formato de
 *   `src/server/runtime/decoderWire.ts`. El primer marco tiene que ser `hello` con la capacidad aleatoria que
 *   este proceso entregó por el IPC de control; si no, el canal se cierra. Ningún renderer, página, MCP ni ruta
 *   HTTP/WS llega aquí.
 * - Un trabajo a la vez, identificadores crecientes; un `utilityProcess` nuevo por trabajo, matado siempre al
 *   terminar (respuesta final, error, cierre, reloj de vida o caída del canal). Los bytes del snapshot pasan como
 *   dato opaco: aquí no se parsean; las opciones las revalida el hilo.
 * - Un anfitrión que termina sigue siendo nuestro hasta su `exit`: entonces, y solo entonces, se confirma a Bun con
 *   `closed`; hasta ese momento no se acepta otro `start`. Si no sale en `EXIT_MS`, el canal se cierra (nunca se
 *   solapan dos anfitriones ni se pierde la referencia al que no murió).
 * - La ruta del anfitrión la fija este proceso; del canal solo llegan bytes, opciones y la respuesta del ayudante.
 */
import { timingSafeEqual } from "node:crypto";
import { SNAPSHOT_LIMITS, snapshotTreeChars, type SnapshotErrorCode } from "../src/core/web/snapshot/snapshotTypes.ts";
import { encodeFrame, type Frame, frameReader, MAX_QUEUED_BYTES, type OpName } from "../src/server/runtime/decoderWire.ts";
import { DECODER_ERROR_CODES } from "../src/server/web/decoderProtocol.ts";

/** Lo que usa el puente de un `UtilityProcess` de Electron (inyectable en pruebas). */
export interface HostProcess {
  on(event: "message", listener: (message: unknown) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
  postMessage(message: unknown): void;
  kill(): boolean;
}

export interface DecoderBridgeOptions {
  /** Tubería Bun → Electron (fd 5 del hijo). */
  input: NodeJS.ReadableStream & { destroy?: () => void };
  /** Tubería Electron → Bun (fd 4 del hijo). */
  output: NodeJS.WritableStream & { writableLength?: number; destroy?: () => void };
  capability: string;
  /** Lanza un anfitrión nuevo con la entrada fija del paquete. */
  fork: () => HostProcess;
  maxLifeMs?: number;
  helloMs?: number;
  /** Lo más que se espera el `exit` de un anfitrión matado antes de cerrar el canal. */
  exitMs?: number;
}

export interface DecoderBridge {
  /** Arranca el plazo del `hello`: se llama al entregar la capacidad (antes manda el plazo de arranque del servidor). */
  capabilitySent(): void;
  /** Mata el anfitrión en curso (y el que esté terminando) y cierra el canal (idempotente). */
  dispose(): void;
  readonly closed: boolean;
}

const REASON_OF_CODE: Readonly<Record<SnapshotErrorCode, string>> = Object.freeze({ contract: "contract", tooBig: "tooBig", empty: "treeInvalid", invalid: "treeInvalid" });
const utf8 = new TextDecoder("utf-8", { fatal: true });

const sameSecret = (a: unknown, b: string): boolean => {
  if (typeof a !== "string") return false;
  const x = Buffer.from(a, "utf8"), y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
};

export function createDecoderBridge(options: DecoderBridgeOptions): DecoderBridge {
  const maxLifeMs = options.maxLifeMs ?? 60_000;
  let authed = false;
  let closed = false;
  let lastJob = 0;
  const exitMs = options.exitMs ?? 2000;
  /** Anfitrión matado que aún no ha salido: bloquea el siguiente `start` y se mata otra vez al cerrar. */
  let terminating: { id: number; host: HostProcess; timer: ReturnType<typeof setTimeout> } | null = null;
  let job: { id: number; host: HostProcess; lane: boolean; /** Fases con espera explícita: una sola petición en vuelo por trabajo. */
    stage: "online" | "plan" | "planning" | "tree" | "building" | "done";
    exited: boolean; timer: ReturnType<typeof setTimeout> } | null = null;

  let helloTimer: ReturnType<typeof setTimeout> | null = null;

  const write = (op: OpName, id: number, head?: Record<string, unknown>, body?: Uint8Array) => {
    if (closed) return;
    if ((options.output.writableLength ?? 0) > MAX_QUEUED_BYTES) return dispose();
    try {
      options.output.write(encodeFrame(op, id, head, body));
    } catch {
      dispose();
    }
  };

  /** Termina el trabajo en curso: mata su anfitrión y, si hace falta, avisa a Bun con un motivo fijo. */
  const endJob = (reason: string | null, code: SnapshotErrorCode | null = null) => {
    const j = job;
    if (!j) return;
    job = null;
    clearTimeout(j.timer);
    j.stage = "done";
    if (reason) write("error", j.id, code ? { reason, code } : { reason });
    if (j.exited) return write("closed", j.id);
    // Sigue siendo nuestro hasta que salga; `closed` solo tras su `exit`.
    terminating = { id: j.id, host: j.host, timer: setTimeout(() => dispose(), exitMs) };
    terminating.timer.unref?.();
    try {
      j.host.kill();
    } catch {
      /* el `exit` (o el plazo) decide */
    }
  };

  /** `exit` de un anfitrión: libera el que estaba terminando (y confirma) o termina el trabajo en curso. */
  const onExit = (id: number) => {
    if (job?.id === id) {
      job.exited = true;
      return endJob("workerUnavailable");
    }
    if (terminating?.id !== id) return;
    clearTimeout(terminating.timer);
    terminating = null;
    write("closed", id);
  };

  function dispose() {
    if (closed) return;
    endJob(null);
    closed = true;
    if (helloTimer) clearTimeout(helloTimer);
    if (terminating) {
      clearTimeout(terminating.timer);
      try {
        terminating.host.kill(); // otra vez: el canal se va, el proceso no se queda sin dueño que lo mate
      } catch {
        /* ya terminado */
      }
    }
    for (const end of [options.input, options.output]) {
      try {
        end.destroy?.();
      } catch {
        /* ya cerrado */
      }
    }
  }

  function onHost(id: number, message: unknown) {
    const j = job;
    if (!j || j.id !== id || message === null || typeof message !== "object") return;
    const m = message as { t?: unknown; code?: unknown; v?: unknown };
    if (m.t === "online" && j.stage === "online") {
      j.stage = "plan";
      return write("online", id);
    }
    // `{ t: "exit" }` solo anuncia la salida; manda el `exit` del proceso (`onExit`).
    if (m.t === "exit") return;
    if (m.t === "error") return endJob(m.code === "ERR_WORKER_OUT_OF_MEMORY" ? "workerMemory" : "workerUnavailable");
    if (m.t !== "msg" || m.v === null || typeof m.v !== "object") return endJob("contract");
    const v = m.v as { type?: unknown; targets?: unknown; json?: unknown; code?: unknown };
    if (v.type === "error") {
      const code = DECODER_ERROR_CODES.includes(v.code as SnapshotErrorCode) ? (v.code as SnapshotErrorCode) : null;
      return endJob(code ? REASON_OF_CODE[code] : "contract", code);
    }
    if (v.type === "plan" && j.stage === "planning" && v.targets !== null && typeof v.targets === "object") {
      j.stage = "tree";
      const t = v.targets as Record<string, unknown>;
      const list = (x: unknown, max: number) => (Array.isArray(x) ? x.slice(0, max).filter((n) => typeof n === "number" && Number.isInteger(n) && n > 0) : []);
      return write("plan", id, { targets: { svg: list(t.svg, SNAPSHOT_LIMITS.maxSvgTargets), topLayer: list(t.topLayer, SNAPSHOT_LIMITS.maxTopLayerTargets), select: list(t.select, SNAPSHOT_LIMITS.maxSelectTargets) } });
    }
    if (v.type === "tree" && j.stage === "building" && typeof v.json === "string") {
      if (v.json.length > snapshotTreeChars(j.lane ? true : undefined)) return endJob("tooBig");
      write("tree", id, {}, Buffer.from(v.json, "utf8"));
      return endJob(null);
    }
    endJob("contract");
  }

  function onFrame(f: Frame) {
    if (!authed) {
      if (f.op !== "hello" || f.job !== 0 || !sameSecret(f.head.capability, options.capability)) return dispose();
      authed = true;
      if (helloTimer) clearTimeout(helloTimer);
      return write("hello", 0);
    }
    if (f.op === "start") {
      // Un trabajo a la vez e identificadores estrictamente crecientes; lo demás es un canal roto.
      if (job || terminating || f.job <= lastJob) return dispose();
      lastJob = f.job;
      let host: HostProcess;
      try {
        host = options.fork();
      } catch {
        write("error", f.job, { reason: "workerUnavailable" });
        return write("closed", f.job); // no hay proceso que esperar
      }
      const id = f.job;
      job = { id, host, lane: false, stage: "online", exited: false, timer: setTimeout(() => job?.id === id && endJob("workerUnavailable"), maxLifeMs) };
      job.timer.unref?.();
      host.on("message", (m) => onHost(id, m));
      host.on("exit", () => onExit(id));
      return;
    }
    // Un `close` de un trabajo ya terminado es el eco normal del fin; cualquier otro marco ajeno rompe el canal.
    if (!job || f.job !== job.id) return f.op === "close" && f.job <= lastJob ? undefined : dispose();
    if (f.op === "close") return endJob(null);
    if (f.op === "decode" && job.stage === "plan") {
      const opts = f.head.opts;
      if (opts === null || typeof opts !== "object" || Array.isArray(opts)) return endJob("contract");
      job.lane = (opts as { lane?: unknown }).lane === true;
      job.stage = "planning";
      // Copia a un `ArrayBuffer` propio: el anfitrión lo transfiere al hilo.
      const bytes = new Uint8Array(f.body).buffer;
      try {
        return job.host.postMessage({ t: "msg", v: { type: "decode", bytes, opts } });
      } catch {
        return endJob("workerUnavailable");
      }
    }
    if (f.op === "helper" && job.stage === "tree") {
      let json: string;
      try {
        json = utf8.decode(f.body);
      } catch {
        return endJob("contract");
      }
      if (json.length > SNAPSHOT_LIMITS.maxHelperChars) return endJob("tooBig");
      job.stage = "building";
      try {
        return job.host.postMessage({ t: "msg", v: { type: "helper", json } });
      } catch {
        return endJob("workerUnavailable");
      }
    }
    dispose();
  }

  const read = frameReader(onFrame, () => dispose());
  options.input.on("data", (c: Buffer) => !closed && read(c));
  // Lo que no es `decode`/`helper` en su fase (p. ej. un segundo `decode` mientras el hilo trabaja) cierra el canal.
  for (const ev of ["end", "close", "error"]) options.input.on(ev, dispose);
  for (const ev of ["close", "error"]) options.output.on(ev, dispose);

  return {
    capabilitySent() {
      if (closed || authed || helloTimer) return;
      helloTimer = setTimeout(() => !authed && dispose(), options.helloMs ?? 10_000);
      helloTimer.unref?.();
    },
    dispose,
    get closed() {
      return closed;
    },
  };
}
