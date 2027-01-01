import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeFrame, frameReader, MAX_FRAME_BYTES } from "../../../src/server/runtime/frames.ts";

test("marcos fragmentados: cabeceras parciales, cuerpo grande y marcos consecutivos", () => {
  const values = [{ bytes: new Uint8Array(2 * 1024 * 1024).fill(42) }, "fin", { ok: true }];
  const all = Buffer.concat(values.map(encodeFrame));
  const received: unknown[] = [];
  const read = frameReader(v => received.push(v), e => { throw e; });
  read(all.subarray(0, 1)); read(all.subarray(1, 3));
  for (let i = 3; i < all.length; i += 4093) read(all.subarray(i, i + 4093));
  assert.deepEqual(received, values);
});

test("el límite se comprueba antes del cuerpo y un error detiene el lector", () => {
  const head = Buffer.alloc(4); head.writeUInt32BE(MAX_FRAME_BYTES + 1);
  const errors: Error[] = [], received: unknown[] = [];
  const read = frameReader(v => received.push(v), e => errors.push(e));
  read(head); read(encodeFrame("ignorado"));
  assert.equal(errors.length, 1); assert.equal(received.length, 0);
});
