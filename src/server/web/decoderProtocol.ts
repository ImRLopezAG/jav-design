/**
 * Protocolo inerte del decodificador de snapshots: tipos, códigos y marca de `workerData`. Sin implementación, para
 * que el pool (también el de Bun, que nunca decodifica) no arrastre el decodificador al importarlo.
 *
 *   principal → hilo  { type: "decode", bytes: ArrayBuffer (transferido), opts }
 *   hilo → principal  { type: "plan", targets: { svg, topLayer, select } } | { type: "error", code }
 *   principal → hilo  { type: "helper", json }                             (respuesta del ayudante, ≤ 4 MB)
 *   hilo → principal  { type: "tree", json }  (WebTree v2, ≤ 4 MB; 16 MB con `opts.lane`) | { type: "error", code }
 */
import type { PageProjection } from "../../core/web/snapshot/pageProjection.ts";
import type { SnapshotErrorCode, SnapshotHelperPlan } from "../../core/web/snapshot/snapshotTypes.ts";

/** Opciones de `decode`. Las fija el servidor, no la página; el hilo las revalida. */
export interface SnapshotDecodeOptions {
  /** `backendNodeId` del elemento del selector; sin él, la página entera. */
  selectorBackendId?: number;
  viewport: { w: number; h: number };
  maxPageHeight: number;
  /** Región en px CSS de documento (captura en vivo), a partir de `Page.getLayoutMetrics`. */
  pageProjection?: PageProjection;
  crop?: { x: number; y: number; w: number; h: number; layoutX?: number; layoutY?: number };
  /** Píxeles físicos por px CSS de la geometría del snapshot; ausente = 1. */
  deviceScale?: number;
  /** Carril de importación: límites ampliados y salida de hasta 16 MiB. Solo `true` o ausente. */
  lane?: true;
}

export type DecoderRequest =
  | { type: "decode"; bytes: ArrayBuffer; opts: SnapshotDecodeOptions }
  | { type: "helper"; json: string };

export type DecoderReply =
  | { type: "plan"; targets: { svg: number[]; topLayer: number[]; select: number[] } }
  | { type: "tree"; json: string }
  | { type: "error"; code: SnapshotErrorCode };

export const DECODER_ERROR_CODES: readonly SnapshotErrorCode[] = Object.freeze(["contract", "tooBig", "empty", "invalid"]);

/** Marca de `workerData` con la que se arranca el hilo (sin ella, importarlo no hace nada). */
export const SNAPSHOT_WORKER_TAG = "jav-web-snapshot/1";

/**
 * Motivos de reserva que puede dar el decodificador: subconjunto literal de `V2FallbackReason` (`captureSource.ts`),
 * escrito aquí para que el protocolo no importe nada de `server/` (el hilo lo importa; ver `snapshotWorker.test.ts`).
 */
export type DecoderFailure = "workerUnavailable" | "workerTimeout" | "workerMemory" | "contract" | "tooBig" | "treeInvalid";

/** Único error del pool. `message` es texto fijo; `code` es el del hilo cuando lo hubo (para informes). */
export class DecoderError extends Error {
  readonly reason: DecoderFailure;
  readonly code: SnapshotErrorCode | null;
  /**
   * `true` cuando el fallo es de recursos o del canal del anfitrión de Electron (backend Bun): la importación termina
   * sin reserva a v1 ni reintento. El pool local de Node nunca lo marca.
   */
  readonly fatal: boolean;
  constructor(reason: DecoderFailure, code: SnapshotErrorCode | null = null, fatal = false) {
    super(`decodificador v2: ${reason}`);
    this.name = "DecoderError";
    this.reason = reason;
    this.code = code;
    this.fatal = fatal;
  }
}

/** Tope para que el hilo arranque (`online`); en la práctica tarda decenas de ms. */
export const DECODER_START_MS = 5000;
/** Vida máxima de un hilo aunque nadie lo cierre (por encima del reloj de 45 s del importador). */
export const DECODER_MAX_LIFE_MS = 60_000;
/** Un trabajo de decodificación con su propio hilo, ya arrancando. */
export interface SnapshotDecoderJob {
  /** Resuelve `true` cuando el hilo está en marcha y `false` si no llegó a arrancar (nunca rechaza). */
  readonly ready: Promise<boolean>;
  /** ms desde `start()` hasta `online` (`null` mientras no haya arrancado). */
  readonly startupMs: number | null;
  /** Transfiere los bytes del snapshot y devuelve los objetivos del ayudante. */
  plan(bytes: Uint8Array, opts: SnapshotDecodeOptions): Promise<SnapshotHelperPlan>;
  /**
   * Respuesta del ayudante → JSON del `WebTree v2` (≤ `SNAPSHOT_LIMITS.maxTreeChars`; ≤ 16 MiB solo si `plan` se pidió
   * con `lane: true`, F3-T6). Termina el hilo.
   */
  tree(helperJson: string): Promise<string>;
  /**
   * Termina el hilo (idempotente). Lo pendiente rechaza con `workerUnavailable`. Resuelve cuando el hilo ha
   * parado (`terminate()` resuelto), con un tope de `DECODER_EXIT_MS`.
   */
  close(): Promise<void>;
  readonly closed: boolean;
}

export interface DecoderPool {
  /** Arranca un hilo ya (precalentado, en paralelo con Chrome). `signal` lo termina al cancelar. */
  start(signal?: AbortSignal): SnapshotDecoderJob;
  /**
   * `false` si el pool no puede decodificar ahora (backend Bun sin anfitrión de Electron verificado): la importación
   * y la captura se rechazan antes de empezar. Ausente = siempre disponible (pool local de Node).
   */
  available?(): boolean;
}
