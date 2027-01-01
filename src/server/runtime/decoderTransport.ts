/**
 * Pool del backend Bun sobre el canal privado con el anfitrión del decodificador de Electron (`desktop/decoderBridge.ts`).
 *
 * Bun no aplica `resourceLimits` de V8: la decodificación de snapshots hostiles corre en un `utilityProcess` de
 * Electron con un hilo de montón acotado. Este módulo es el pool del lado Bun, que implementa `DecoderPool` sobre dos tuberías heredadas (Electron → Bun por el fd 4,
 * Bun → Electron por el fd 5). No hay socket ni ruta HTTP/WS: solo el hijo hereda esas tuberías. Formato en
 * `decoderWire.ts` (explícito, igual en Bun y en Electron; nada de `node:v8`). Un trabajo a la vez; ids crecientes.
 *
 * Autenticación: el primer marco de Bun es `hello` con la capacidad aleatoria que el padre le dio por el canal IPC de
 * control; Electron responde `hello` solo si coincide. Sin eso, el pool está «no disponible» y falla cerrado.
 */
import { SNAPSHOT_LIMITS, snapshotTreeChars, type SnapshotErrorCode, type SnapshotHelperPlan } from "../../core/web/snapshot/snapshotTypes.ts";
import {
  DECODER_ERROR_CODES,
  DECODER_MAX_LIFE_MS,
  DECODER_START_MS,
  DecoderError,
  type DecoderFailure,
  type DecoderPool,
  type SnapshotDecodeOptions,
  type SnapshotDecoderJob,
} from "../web/decoderProtocol.ts";
import { encodeFrame, type Frame, frameReader, MAX_QUEUED_BYTES, type OpName } from "./decoderWire.ts";

const FAILURES: readonly DecoderFailure[] = ["workerUnavailable", "workerTimeout", "workerMemory", "contract", "tooBig", "treeInvalid"];
/** Fallos de recursos o de transporte: terminan la importación, sin reserva a v1 ni reintento. */
const FATAL: ReadonlySet<DecoderFailure> = new Set(["workerUnavailable", "workerTimeout", "workerMemory"]);
const fail = (reason: DecoderFailure, code: SnapshotErrorCode | null = null) => new DecoderError(reason, code, FATAL.has(reason));

// ─── Lado Bun ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface TransportEnds {
  /** Tubería Electron → Bun. */
  input: NodeJS.ReadableStream & { destroy?: () => void };
  /** Tubería Bun → Electron. */
  output: NodeJS.WritableStream & { writableLength?: number; destroy?: () => void };
}

export interface TransportPoolOptions {
  timeoutMs?: number;
  startMs?: number;
  maxLifeMs?: number;
  /** Plazo para que Electron confirme la capacidad. */
  helloMs?: number;
  /** Lo más que se espera `closed` (el anfitrión ya salió) antes de dar el canal por perdido. */
  closedMs?: number;
}

export interface TransportDecoderPool extends DecoderPool {
  /** Entrega la capacidad recibida del padre (una vez). */
  authenticate(capability: string): void;
  /** Cierra el canal: lo pendiente falla y ya nada se acepta. */
  dispose(): void;
}

const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 0x7fffffff;
function targets(list: unknown, max: number): number[] {
  const seen = new Set<number>();
  if (Array.isArray(list)) for (const v of list) if (seen.size < max && isPosInt(v)) seen.add(v);
  return [...seen];
}

/**
 * Pool del backend Bun: mismo contrato que `createDecoderPool`, con el hilo al otro lado del canal. `openEnds` abre
 * las tuberías heredadas cuando llega la capacidad. Sin canal
 * autenticado, `available()` es `false` y todo trabajo falla con `workerUnavailable` (fatal): nunca hay un
 * decodificador sin límites de V8 en Bun.
 */
export function createTransportDecoderPool(openEnds: () => TransportEnds | null, options: TransportPoolOptions = {}): TransportDecoderPool {
  const timeoutMs = options.timeoutMs ?? SNAPSHOT_LIMITS.workerMs;
  const startMs = options.startMs ?? DECODER_START_MS;
  const maxLifeMs = options.maxLifeMs ?? DECODER_MAX_LIFE_MS;
  const helloMs = options.helloMs ?? 10_000;
  const closedMs = options.closedMs ?? 3000;
  let state: "waiting" | "hello" | "ready" | "dead" = "waiting";
  let ends: TransportEnds | null = null;
  let nextJob = 1;
  let active: ActiveJob | null = null;
  let helloTimer: ReturnType<typeof setTimeout> | null = null;

  const kill = () => {
    if (state === "dead") return;
    state = "dead";
    if (helloTimer) clearTimeout(helloTimer);
    const a = active;
    active = null;
    a?.end(fail("workerUnavailable"));
    a?.drained();
    // Los extremos son nuestros: cerrarlos suelta los descriptores heredados para que el apagado no quede colgado.
    for (const end of [ends?.input, ends?.output]) {
      try {
        end?.destroy?.();
      } catch {
        /* ya cerrado */
      }
    }
  };

  const write = (op: OpName, job: number, head?: Record<string, unknown>, body?: Uint8Array): boolean => {
    if (state === "dead" || !ends) return false;
    if ((ends.output.writableLength ?? 0) > MAX_QUEUED_BYTES) {
      kill();
      return false;
    }
    try {
      ends.output.write(encodeFrame(op, job, head, body));
      return true;
    } catch {
      kill();
      return false;
    }
  };


  function onFrame(f: Frame) {
    if (state === "hello" && f.op === "hello" && f.job === 0) {
      state = "ready";
      if (helloTimer) clearTimeout(helloTimer);
      return;
    }
    if (state !== "ready") return kill();
    // Cualquier marco que no sea del trabajo activo (viejo, repetido o fuera de orden) rompe el canal entero.
    // El eco tardío de un trabajo ya cerrado aquí (p. ej. tras el reloj) se ignora; un id nunca usado rompe el canal.
    if (!active || f.job !== active.id) return f.job > 0 && f.job < nextJob ? undefined : kill();
    if (f.op === "closed") return active.drained();
    if (!active.accept(f)) kill();
  }

  /**
   * El trabajo activo sigue ocupando el canal tras terminar aquí hasta que Electron confirma `closed` (su anfitrión
   * salió): así ningún `start` se solapa con un proceso que aún vive. Sin confirmación en `closedMs`, canal perdido.
   */
  interface ActiveJob { id: number; accept(f: Frame): boolean; end(err: unknown): void; drained(): void }

  return {
    available: () => state === "ready",
    authenticate(capability: string) {
      if (state !== "waiting" || typeof capability !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(capability)) return;
      // Las tuberías se abren solo al recibir la capacidad del padre: un Bun suelto nunca toca esos descriptores.
      try {
        ends = openEnds();
      } catch {
        ends = null;
      }
      if (!ends) return kill();
      const read = frameReader((f) => onFrame(f), () => kill());
      ends.input.on("data", (c: Buffer) => read(c));
      for (const ev of ["end", "close", "error"]) ends.input.on(ev, kill);
      for (const ev of ["close", "error"]) ends.output.on(ev, kill);
      state = "hello";
      helloTimer = setTimeout(kill, helloMs);
      helloTimer.unref?.();
      write("hello", 0, { capability });
    },
    dispose: kill,
    start(signal?: AbortSignal): SnapshotDecoderJob {
      const t0 = performance.now();
      const id = nextJob++;
      let stage: "online" | "plan" | "tree" | "done" = "online";
      let failure: unknown = null;
      let startupMs: number | null = null;
      let pending: { expect: "plan" | "tree"; resolve: (f: Frame) => void; reject: (e: unknown) => void } | null = null;
      let maxTree: number = SNAPSHOT_LIMITS.maxTreeChars;
      let budget = timeoutMs;
      let busySince = 0;
      let clock: ReturnType<typeof setTimeout> | null = null;
      let markReady: (ok: boolean) => void = () => {};
      const ready = new Promise<boolean>((r) => (markReady = r));
      const onlineWaiters: (() => void)[] = [];
      let onWire = false;
      let drainTimer: ReturnType<typeof setTimeout> | null = null;
      let markDrained: () => void = () => {};
      const drainedP = new Promise<void>((r) => (markDrained = r));

      const stopClock = () => {
        if (clock) clearTimeout(clock);
        clock = null;
        if (busySince) budget -= performance.now() - busySince;
        busySince = 0;
      };
      const end = (err: unknown) => {
        if (stage === "done") return;
        const wasOnline = stage !== "online";
        failure = err;
        stage = "done";
        stopClock();
        clearTimeout(startTimer);
        clearTimeout(lifeTimer);
        signal?.removeEventListener("abort", onAbort);
        markReady(wasOnline);
        for (const w of onlineWaiters.splice(0)) w();
        const p = pending;
        pending = null;
        p?.reject(err);
        if (!onWire) return markDrained();
        // Sigue siendo el trabajo activo hasta `closed`.
        write("close", id);
        drainTimer = setTimeout(kill, closedMs);
        drainTimer.unref?.();
      };
      const drained = () => {
        if (stage !== "done") end(fail("workerUnavailable")); // salió antes de terminar aquí
        if (drainTimer) clearTimeout(drainTimer);
        if (active?.id === id) active = null;
        markDrained();
      };
      const onAbort = () => end(signal?.reason ?? new DOMException("Cancelado", "AbortError"));
      const startTimer = setTimeout(() => stage === "online" && end(fail("workerUnavailable")), startMs);
      const lifeTimer = setTimeout(() => end(fail("workerUnavailable")), maxLifeMs);
      startTimer.unref?.();
      lifeTimer.unref?.();

      const job: ActiveJob = {
        id,
        end,
        drained,
        accept(f: Frame): boolean {
          if (stage === "done") return true; // eco tardío del trabajo recién cerrado: se ignora
          if (f.op === "online" && stage === "online") {
            stage = "plan";
            startupMs = performance.now() - t0;
            clearTimeout(startTimer);
            markReady(true);
            for (const w of onlineWaiters.splice(0)) w();
            return true;
          }
          // Un error del trabajo activo vale en cualquier fase (también antes de `online`, p. ej. si Electron no pudo
          // lanzar el anfitrión): termina solo este trabajo y el canal sigue sirviendo al siguiente.
          if (f.op === "error") {
            const reason = f.head.reason, code = f.head.code;
            const c = DECODER_ERROR_CODES.includes(code as SnapshotErrorCode) ? (code as SnapshotErrorCode) : null;
            end(FAILURES.includes(reason as DecoderFailure) ? fail(reason as DecoderFailure, c) : fail("contract"));
            return true;
          }
          const p = pending;
          if (!p || f.op !== p.expect) return false;
          stopClock();
          pending = null;
          p.resolve(f);
          return true;
        },
      };

      if (signal?.aborted) {
        end(signal.reason ?? new DOMException("Cancelado", "AbortError"));
      } else if (state !== "ready" || active) {
        end(fail("workerUnavailable"));
      } else {
        active = job;
        signal?.addEventListener("abort", onAbort, { once: true });
        onWire = write("start", id);
        if (!onWire) {
          active = null;
          end(fail("workerUnavailable"));
        }
      }

      const request = (expect: "plan" | "tree", send: () => boolean): Promise<Frame> =>
        new Promise<Frame>((resolve, reject) => {
          if (failure !== null || stage !== expect || pending) return reject(failure ?? fail("contract"));
          pending = { expect, resolve, reject };
          busySince = performance.now();
          clock = setTimeout(() => end(fail("workerTimeout")), Math.max(0, budget));
          if (!send()) end(fail("workerUnavailable"));
        });

      const whenOnline = () => new Promise<void>((r) => (stage === "online" ? onlineWaiters.push(r) : r()));

      return {
        ready,
        get startupMs() {
          return startupMs;
        },
        get closed() {
          return stage === "done";
        },
        async plan(bytes: Uint8Array, opts: SnapshotDecodeOptions): Promise<SnapshotHelperPlan> {
          if (bytes.byteLength > SNAPSHOT_LIMITS.maxBytes) {
            end(fail("tooBig"));
            throw failure;
          }
          await whenOnline();
          maxTree = snapshotTreeChars(opts?.lane);
          const f = await request("plan", () => write("decode", id, { opts }, bytes));
          const t = f.head.targets !== null && typeof f.head.targets === "object" ? (f.head.targets as Record<string, unknown>) : {};
          stage = "tree";
          return {
            svg: targets(t.svg, SNAPSHOT_LIMITS.maxSvgTargets),
            topLayer: targets(t.topLayer, SNAPSHOT_LIMITS.maxTopLayerTargets),
            select: targets(t.select, SNAPSHOT_LIMITS.maxSelectTargets),
          };
        },
        async tree(helperJson: string): Promise<string> {
          if (helperJson.length > SNAPSHOT_LIMITS.maxHelperChars) {
            end(fail("tooBig"));
            throw failure;
          }
          const f = await request("tree", () => write("helper", id, {}, Buffer.from(helperJson, "utf8")));
          let json: string;
          try {
            json = new TextDecoder("utf-8", { fatal: true }).decode(f.body);
          } catch {
            end(fail("contract"));
            throw failure;
          }
          if (json.length > maxTree) {
            end(fail("tooBig"));
            throw failure;
          }
          end(fail("workerUnavailable")); // trabajo hecho: el proceso del otro lado se cierra siempre
          return json;
        },
        /** Resuelve cuando Electron confirma que el anfitrión salió, o cuando el canal se da por perdido (acotado). */
        async close(): Promise<void> {
          end(fail("workerUnavailable"));
          await drainedP;
        },
      };
    },
  };
}
