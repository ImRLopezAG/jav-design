import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test, { afterEach } from "node:test";
import { SNAPSHOT_LIMITS } from "../../../src/core/web/snapshot/snapshotTypes.ts";
import { createTransportDecoderPool as makePool } from "../../../src/server/runtime/decoderTransport.ts";
import {
  decoderCapabilityMessage,
  encodeFrame,
  type Frame,
  type FrameFault,
  frameReader,
  isDecoderCapabilityRequest,
  MAX_BODY,
} from "../../../src/server/runtime/decoderWire.ts";
import { DecoderError } from "../../../src/server/web/decoderPool.ts";


/** Todo puente y pool creado en una prueba se cierra al terminarla: nada queda vivo hasta el reloj de 60 s. */
const owned: { dispose(): void }[] = [];
afterEach(() => {
  for (const x of owned.splice(0)) x.dispose();
});

const createTransportDecoderPool = (...args: Parameters<typeof makePool>) => {
  const p = makePool(...args);
  owned.push(p);
  return p;
};

const opts = { viewport: { w: 100, h: 100 }, maxPageHeight: 100 };
const CAP = "a".repeat(43);

function collect() {
  const frames: Frame[] = [];
  const faults: FrameFault[] = [];
  return { frames, faults, read: frameReader((f) => frames.push(f), (f) => faults.push(f)) };
}

test("marco de ida y vuelta, también troceado byte a byte", () => {
  const frame = encodeFrame("decode", 7, { opts }, Buffer.from("{}"));
  const c = collect();
  for (const b of frame) c.read(Buffer.from([b]));
  assert.deepEqual(c.faults, []);
  assert.equal(c.frames.length, 1);
  assert.equal(c.frames[0]!.op, "decode");
  assert.equal(c.frames[0]!.job, 7);
  assert.deepEqual(c.frames[0]!.head, { opts });
  assert.equal(c.frames[0]!.body.toString(), "{}");
});

test("versión u operación desconocidas y cabecera ilegible matan el lector con un código fijo", () => {
  const bad = (mutate: (b: Buffer) => void, fault: FrameFault) => {
    const b = encodeFrame("start", 1);
    mutate(b);
    const c = collect();
    c.read(b);
    c.read(encodeFrame("start", 2)); // tras el fallo ya no se lee nada
    assert.deepEqual(c.faults, [fault]);
    assert.equal(c.frames.length, 0);
  };
  bad((b) => b.writeUInt8(9, 4), "version");
  bad((b) => b.writeUInt8(99, 5), "opcode");
  const head = encodeFrame("start", 1, { a: 1 });
  head.write("!", 14);
  const c = collect();
  c.read(head);
  assert.deepEqual(c.faults, ["head"]);
});

test("un tamaño declarado por encima del tope de su operación falla antes de reservar el cuerpo", () => {
  const fixed = Buffer.alloc(14);
  fixed.writeUInt32BE(10 + MAX_BODY.decode + 1, 0);
  fixed.writeUInt8(1, 4);
  fixed.writeUInt8(3, 5); // decode
  fixed.writeUInt32BE(1, 6);
  fixed.writeUInt32BE(0, 10);
  const c = collect();
  c.read(fixed); // solo la cabecera fija: sin el cuerpo, el fallo ya llega
  assert.deepEqual(c.faults, ["size"]);
  const plan = Buffer.alloc(14);
  plan.writeUInt32BE(10 + 1, 0);
  plan.writeUInt8(1, 4);
  plan.writeUInt8(17, 5); // plan no lleva cuerpo
  const d = collect();
  d.read(plan);
  assert.deepEqual(d.faults, ["size"]);
  assert.throws(() => encodeFrame("decode", 1, {}, new Uint8Array(SNAPSHOT_LIMITS.maxBytes + 1)), RangeError);
});

test("el mensaje de capacidad es exacto", () => {
  assert.equal(decoderCapabilityMessage({ type: "jav:decoderCapability", capability: CAP }), CAP);
  assert.equal(decoderCapabilityMessage({ type: "jav:decoderCapability", capability: CAP, extra: 1 }), null);
  assert.equal(decoderCapabilityMessage({ type: "jav:decoderCapability", capability: "corta" }), null);
  assert.equal(decoderCapabilityMessage({ type: "jav:captureToken", capability: CAP }), null);
  assert.equal(isDecoderCapabilityRequest({ type: "jav:decoderCapabilityRequest" }), true);
  assert.equal(isDecoderCapabilityRequest({ type: "jav:decoderCapabilityRequest", capability: CAP }), false);
});

test("cerrar el pool destruye las tuberías propias (no retienen el apagado)", () => {
  const input = new PassThrough(), output = new PassThrough();
  const pool = createTransportDecoderPool(() => ({ input, output }));
  pool.authenticate(CAP);
  pool.dispose();
  assert.equal(input.destroyed, true);
  assert.equal(output.destroyed, true);
});

test("Bun suelto: sin capacidad no hay decodificador; el trabajo falla como no disponible y fatal, sin abrir tuberías", async () => {
  let opened = 0;
  const pool = createTransportDecoderPool(() => {
    opened++;
    return null;
  });
  assert.equal(pool.available?.(), false);
  const job = pool.start();
  assert.equal(await job.ready, false);
  await assert.rejects(job.plan(Buffer.from("{}"), opts), (e: unknown) => e instanceof DecoderError && e.reason === "workerUnavailable" && e.fatal);
  assert.equal(opened, 0);
  // Con capacidad pero sin tuberías (ningún padre de escritorio): sigue sin estar disponible.
  pool.authenticate(CAP);
  assert.equal(opened, 1);
  assert.equal(pool.available?.(), false);
});

test("sin confirmación de Electron el canal no queda disponible", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const sent = collect();
  output.on("data", sent.read);
  const pool = createTransportDecoderPool(() => ({ input, output }), { helloMs: 30 });
  pool.authenticate(CAP);
  assert.equal(sent.frames[0]?.op, "hello");
  assert.deepEqual(sent.frames[0]?.head, { capability: CAP });
  assert.equal(pool.available?.(), false);
  await new Promise((r) => setTimeout(r, 60));
  input.write(encodeFrame("hello", 0)); // tarde: el canal ya murió
  assert.equal(pool.available?.(), false);
});
