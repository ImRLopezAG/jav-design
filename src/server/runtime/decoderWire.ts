/**
 * Formato del canal privado del decodificador entre el backend Bun y Electron: codificador, lector y mensajes IPC
 * de control. Sin dependencias de runtime más allá de `Buffer`; lo importan el pool de Bun
 * (`decoderTransport.ts`) y el puente de Electron (`desktop/decoderBridge.ts`) sin arrastrar pools ni hilos.
 *
 *   u32 resto · u8 versión · u8 operación · u32 trabajo · u32 bytes de cabecera · cabecera JSON UTF-8 · cuerpo
 * Se valida la versión, la operación, la cabecera (≤ 64 KiB) y el cuerpo con el tope de **su** operación antes de
 * reservar nada.
 */
import { SNAPSHOT_LIMITS, snapshotTreeChars } from "../../core/web/snapshot/snapshotTypes.ts";

export const TRANSPORT_VERSION = 1;
export const OP = Object.freeze({ hello: 1, start: 2, decode: 3, helper: 4, close: 5, online: 16, closed: 20, plan: 17, tree: 18, error: 19 });
export type OpName = keyof typeof OP;
const OP_NAME = new Map<number, OpName>(Object.entries(OP).map(([k, v]) => [v, k as OpName]));

const FIXED = 10; // versión + operación + trabajo + bytes de cabecera
export const MAX_HEAD_BYTES = 64 * 1024;
/** Tope de cuerpo por operación (bytes). UTF-8 ocupa como mucho 3 bytes por unidad UTF-16. */
export const MAX_BODY: Readonly<Record<OpName, number>> = Object.freeze({
  hello: 0, start: 0, close: 0, online: 0, plan: 0, error: 0, closed: 0,
  decode: SNAPSHOT_LIMITS.maxBytes,
  helper: SNAPSHOT_LIMITS.maxHelperChars * 3,
  tree: snapshotTreeChars(true) * 3,
});
/** Bytes en cola de escritura por encima de los cuales se deja de aceptar trabajo (contrapresión). */
export const MAX_QUEUED_BYTES = MAX_BODY.decode + MAX_HEAD_BYTES * 2;

export interface Frame { op: OpName; job: number; head: Record<string, unknown>; body: Buffer }

export function encodeFrame(op: OpName, job: number, head: Record<string, unknown> = {}, body: Uint8Array = new Uint8Array(0)): Buffer {
  const headBytes = Buffer.from(JSON.stringify(head), "utf8");
  if (headBytes.length > MAX_HEAD_BYTES) throw new RangeError("cabecera demasiado grande");
  if (body.byteLength > MAX_BODY[op]) throw new RangeError("cuerpo demasiado grande");
  if (!Number.isInteger(job) || job < 0 || job > 0xffffffff) throw new RangeError("trabajo inválido");
  const out = Buffer.allocUnsafe(4 + FIXED + headBytes.length + body.byteLength);
  out.writeUInt32BE(FIXED + headBytes.length + body.byteLength, 0);
  out.writeUInt8(TRANSPORT_VERSION, 4);
  out.writeUInt8(OP[op], 5);
  out.writeUInt32BE(job, 6);
  out.writeUInt32BE(headBytes.length, 10);
  headBytes.copy(out, 14);
  Buffer.from(body.buffer, body.byteOffset, body.byteLength).copy(out, 14 + headBytes.length);
  return out;
}

/** Códigos fijos del lector (nunca con contenido del marco). */
export type FrameFault = "version" | "opcode" | "size" | "head";

/** Lector incremental lineal: cada byte se copia una vez; un marco inválido llama a `onFault` y el lector muere. */
export function frameReader(onFrame: (frame: Frame) => void, onFault: (fault: FrameFault) => void): (chunk: Buffer) => void {
  const fixed = Buffer.allocUnsafe(4 + FIXED);
  let fixedBytes = 0;
  let rest: Buffer | null = null;
  let restBytes = 0;
  let op: OpName = "hello", job = 0, headLen = 0;
  let dead = false;
  const die = (f: FrameFault) => {
    dead = true;
    rest = null;
    onFault(f);
  };
  return (chunk: Buffer) => {
    let offset = 0;
    while (!dead && offset < chunk.length) {
      if (!rest) {
        const n = Math.min(fixed.length - fixedBytes, chunk.length - offset);
        chunk.copy(fixed, fixedBytes, offset, offset + n);
        fixedBytes += n; offset += n;
        if (fixedBytes < fixed.length) return;
        const len = fixed.readUInt32BE(0);
        if (fixed.readUInt8(4) !== TRANSPORT_VERSION) return die("version");
        const name = OP_NAME.get(fixed.readUInt8(5));
        if (!name) return die("opcode");
        op = name;
        job = fixed.readUInt32BE(6);
        headLen = fixed.readUInt32BE(10);
        if (len < FIXED || headLen > MAX_HEAD_BYTES || headLen > len - FIXED || len - FIXED - headLen > MAX_BODY[op]) return die("size");
        rest = Buffer.allocUnsafe(len - FIXED);
        restBytes = 0;
      }
      const n = Math.min(rest.length - restBytes, chunk.length - offset);
      chunk.copy(rest, restBytes, offset, offset + n);
      restBytes += n; offset += n;
      if (restBytes < rest.length) return;
      const whole = rest;
      rest = null; fixedBytes = 0;
      let head: unknown;
      try {
        head = headLen === 0 ? {} : JSON.parse(whole.subarray(0, headLen).toString("utf8"));
      } catch {
        return die("head");
      }
      if (head === null || typeof head !== "object" || Array.isArray(head)) return die("head");
      onFrame({ op, job, head: head as Record<string, unknown>, body: whole.subarray(headLen) });
    }
  };
}

/** Mensaje IPC de control con la capacidad del canal (`{ type: "jav:decoderCapability", capability }`, exacto). */
export function decoderCapabilityMessage(message: unknown): string | null {
  if (!message || typeof message !== "object" || Array.isArray(message)) return null;
  const keys = Object.keys(message);
  if (keys.length !== 2 || !keys.includes("type") || !keys.includes("capability")) return null;
  const { type, capability } = message as { type?: unknown; capability?: unknown };
  return type === "jav:decoderCapability" && typeof capability === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(capability) ? capability : null;
}

export const decoderCapabilityIpc = (capability: string) => ({ type: "jav:decoderCapability" as const, capability });

/**
 * El servidor pide la capacidad cuando ya escucha el IPC (sus oyentes se registran tras arrancar): Electron la envía
 * solo en respuesta a esta petición, una vez por hijo, y ningún mensaje se pierde por llegar antes de tiempo.
 */
export const decoderCapabilityRequestIpc = () => ({ type: "jav:decoderCapabilityRequest" as const });

export function isDecoderCapabilityRequest(message: unknown): boolean {
  return !!message && typeof message === "object" && !Array.isArray(message) && Object.keys(message).length === 1 && (message as { type?: unknown }).type === "jav:decoderCapabilityRequest";
}
