/**
 * Marcos del canal entre el servidor y el proceso anfitrión de hilos (Bun): `u32` de longitud + `node:v8`
 * `serialize`. Los dos extremos son el mismo runtime, así que el formato de serialización coincide.
 */
import { deserialize, serialize } from "node:v8";

/** Tope de un marco: el mayor mensaje legítimo es el snapshot (32 MB) con holgura. */
export const MAX_FRAME_BYTES = 64 * 1024 * 1024;

export function encodeFrame(value: unknown): Buffer {
  const body = serialize(value);
  if (body.byteLength > MAX_FRAME_BYTES) throw new RangeError("marco demasiado grande");
  const head = Buffer.allocUnsafe(4);
  head.writeUInt32BE(body.byteLength, 0);
  return Buffer.concat([head, body]);
}

/** Lector incremental. Un marco que supera el tope o no se deserializa llama a `onError` y para. */
export function frameReader(onFrame: (value: unknown) => void, onError: (err: Error) => void): (chunk: Buffer) => void {
  const head = Buffer.allocUnsafe(4);
  let headBytes = 0, bodyBytes = 0;
  let body: Buffer | undefined;
  let dead = false;
  return (chunk: Buffer) => {
    if (dead) return;
    let offset = 0;
    while (offset < chunk.length) {
      if (!body) {
        const n = Math.min(4 - headBytes, chunk.length - offset);
        chunk.copy(head, headBytes, offset, offset + n);
        headBytes += n; offset += n;
        if (headBytes < 4) return;
        const len = head.readUInt32BE(0);
        if (len > MAX_FRAME_BYTES) {
          dead = true;
          return onError(new RangeError("marco demasiado grande"));
        }
        // Una sola reserva tras validar la cabecera; cada byte se copia una
        // vez aunque el transporte fragmente un snapshot grande.
        body = Buffer.allocUnsafe(len);
        bodyBytes = 0;
      }
      const n = Math.min(body.length - bodyBytes, chunk.length - offset);
      chunk.copy(body, bodyBytes, offset, offset + n);
      bodyBytes += n; offset += n;
      if (bodyBytes < body.length) return;
      let value: unknown;
      try {
        value = deserialize(body);
      } catch {
        dead = true;
        return onError(new Error("marco ilegible"));
      }
      body = undefined; headBytes = 0;
      onFrame(value);
    }
  };
}
