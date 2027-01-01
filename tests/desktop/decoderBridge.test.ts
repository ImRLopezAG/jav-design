/**
 * Bun (pool del canal) ↔ puente de Electron ↔ anfitrión falso, con tuberías en memoria. Prueba el canal y el ciclo
 * de vida; el límite real de montón de V8 lo acredita `scripts/check-desktop-decoder.ts`, no esto.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test, { afterEach } from "node:test";
import { createDecoderBridge as makeBridge, type DecoderBridgeOptions, type HostProcess } from "../../desktop/decoderBridge.ts";
import { createTransportDecoderPool as makePool } from "../../src/server/runtime/decoderTransport.ts";
import { encodeFrame } from "../../src/server/runtime/decoderWire.ts";
import { DecoderError } from "../../src/server/web/decoderPool.ts";


/** Todo puente y pool creado en una prueba se cierra al terminarla: nada queda vivo hasta el reloj de 60 s. */
const owned: { dispose(): void }[] = [];
afterEach(() => {
  for (const x of owned.splice(0)) x.dispose();
});

const createDecoderBridge = (o: DecoderBridgeOptions) => {
  const b = makeBridge(o);
  owned.push(b);
  return b;
};
const createTransportDecoderPool = (...args: Parameters<typeof makePool>) => {
  const p = makePool(...args);
  owned.push(p);
  return p;
};

const opts = { viewport: { w: 100, h: 100 }, maxPageHeight: 100 };
const CAP = "b".repeat(43);

type Script = (req: { type: string; bytes?: ArrayBuffer; json?: string }, host: FakeHost) => void;

class FakeHost extends EventEmitter implements HostProcess {
  killed = false;
  /** Si es `true`, `kill()` no llega a producir `exit` (proceso que no muere). */
  stuck = false;
  received: unknown[] = [];
  constructor(private script: Script, online = true) {
    super();
    if (online) setImmediate(() => this.emit("message", { t: "online" }));
  }
  postMessage(message: unknown) {
    this.received.push(message);
    const m = message as { v: { type: string } };
    setImmediate(() => this.script(m.v, this));
  }
  reply(v: unknown) {
    if (!this.killed) this.emit("message", { t: "msg", v });
  }
  kill() {
    if (this.killed) return false;
    this.killed = true;
    if (!this.stuck) setImmediate(() => this.emit("exit", 0));
    return true;
  }
}

const happy: Script = (req, host) => {
  if (req.type === "decode") host.reply({ type: "plan", targets: { svg: [3, 3, -1], topLayer: [], select: [5] } });
  else host.reply({ type: "tree", json: `{"ok":${JSON.stringify(req.json)}}` });
};

async function wire(script: Script, { capability = CAP, online = true, failFork = 0 } = {}) {
  const toBun = new PassThrough(), toElectron = new PassThrough();
  const hosts: FakeHost[] = [];
  const bridge = createDecoderBridge({
    input: toElectron,
    output: toBun,
    capability: CAP,
    fork: () => {
      if (failFork-- > 0) throw new Error("sin anfitrión");
      const h = new FakeHost(script, online);
      hosts.push(h);
      return h;
    },
  });
  const pool = createTransportDecoderPool(() => ({ input: toBun, output: toElectron }));
  bridge.capabilitySent();
  pool.authenticate(capability);
  await new Promise((r) => setImmediate(r));
  return { bridge, pool, hosts, toElectron };
}

const reason = (r: string, fatal?: boolean) => (e: unknown) => e instanceof DecoderError && e.reason === r && (fatal === undefined || e.fatal === fatal);

test("camino feliz: plan limpio, árbol y un anfitrión nuevo por trabajo, matado al terminar", async () => {
  const { pool, hosts } = await wire(happy);
  assert.equal(pool.available?.(), true);
  for (let i = 0; i < 2; i++) {
    const job = pool.start();
    assert.equal(await job.ready, true);
    assert.deepEqual(await job.plan(Buffer.from("{}"), opts), { svg: [3], topLayer: [], select: [5] });
    assert.equal(await job.tree("[]"), '{"ok":"[]"}');
    assert.equal(job.closed, true);
    await job.close(); // espera la confirmación de que el anfitrión salió
  }
  assert.equal(hosts.length, 2);
  assert.ok(hosts.every((h) => h.killed));
  // El anfitrión recibe un ArrayBuffer propio (no el búfer del marco) y solo `decode`/`helper`.
  const first = hosts[0]!.received[0] as { t: string; v: { type: string; bytes: ArrayBuffer; opts: unknown } };
  assert.equal(first.t, "msg");
  assert.ok(first.v.bytes instanceof ArrayBuffer);
  assert.equal(Buffer.from(first.v.bytes).toString(), "{}");
  assert.deepEqual(first.v.opts, opts);
});

test("capacidad equivocada: el puente cierra el canal y Bun queda sin decodificador", async () => {
  const { pool, bridge, hosts } = await wire(happy, { capability: "c".repeat(43) });
  assert.equal(bridge.closed, true);
  assert.equal(pool.available?.(), false);
  const job = pool.start();
  await assert.rejects(job.plan(Buffer.from("{}"), opts), reason("workerUnavailable", true));
  assert.equal(hosts.length, 0);
});

test("memoria agotada en el anfitrión → workerMemory fatal; el siguiente trabajo arranca limpio", async () => {
  let first = true;
  const { pool, hosts } = await wire((req, host) => {
    if (first && req.type === "decode") {
      first = false;
      host.emit("message", { t: "error", code: "ERR_WORKER_OUT_OF_MEMORY" });
      return;
    }
    happy(req, host);
  });
  const job = pool.start();
  await assert.rejects(job.plan(Buffer.from("{}"), opts), reason("workerMemory", true));
  assert.equal(hosts[0]!.killed, true);
  await job.close();
  const next = pool.start();
  assert.deepEqual(await next.plan(Buffer.from("{}"), opts), { svg: [3], topLayer: [], select: [5] });
});

test("códigos del hilo → motivos no fatales (reserva normal); caída del anfitrión → fatal", async () => {
  const { pool } = await wire((req, host) => host.reply({ type: "error", code: "invalid" }));
  await assert.rejects(pool.start().plan(Buffer.from("{}"), opts), reason("treeInvalid", false));
  const crash = await wire((_req, host) => host.emit("exit", 1));
  await assert.rejects(crash.pool.start().plan(Buffer.from("{}"), opts), reason("workerUnavailable", true));
});

test("reloj: un anfitrión que no responde → workerTimeout fatal, anfitrión matado, el eco tardío no rompe el canal", async () => {
  const toBun = new PassThrough(), toElectron = new PassThrough();
  const hosts: FakeHost[] = [];
  let slow = true;
  createDecoderBridge({ input: toElectron, output: toBun, capability: CAP, fork: () => {
    const h = new FakeHost((req, host) => (slow ? setTimeout(() => happy(req, host), 80) : happy(req, host)));
    hosts.push(h);
    return h;
  } });
  const pool = createTransportDecoderPool(() => ({ input: toBun, output: toElectron }), { timeoutMs: 20 });
  pool.authenticate(CAP);
  await new Promise((r) => setImmediate(r));
  await assert.rejects(pool.start().plan(Buffer.from("{}"), opts), reason("workerTimeout", true));
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(hosts[0]!.killed, true);
  slow = false;
  assert.equal(pool.available?.(), true);
  assert.deepEqual(await pool.start().plan(Buffer.from("{}"), opts), { svg: [3], topLayer: [], select: [5] });
});

test("cancelar mata el anfitrión y rechaza con el motivo de la cancelación", async () => {
  const { pool, hosts } = await wire(() => {});
  const ctrl = new AbortController();
  const job = pool.start(ctrl.signal);
  await job.ready;
  const p = job.plan(Buffer.from("{}"), opts);
  await new Promise((r) => setImmediate(r));
  ctrl.abort(new Error("cancelado"));
  await assert.rejects(p, /cancelado/);
  await new Promise((r) => setImmediate(r));
  assert.equal(hosts[0]!.killed, true);
});

test("un segundo trabajo a la vez no llega al puente; topes antes de enviar", async () => {
  const { pool, hosts } = await wire(() => {});
  const a = pool.start();
  const b = pool.start();
  await assert.rejects(b.plan(Buffer.from("{}"), opts), reason("workerUnavailable", true));
  await a.ready;
  assert.equal(hosts.length, 1);
  await assert.rejects(a.plan(new Uint8Array(32 * 1024 * 1024 + 1), opts), reason("tooBig"));
});

test("marcos fuera de protocolo del lado Bun (trabajo repetido, decode sin start) cierran el canal y matan el anfitrión", async () => {
  const { bridge, hosts, toElectron } = await wire(() => {});
  toElectron.write(encodeFrame("start", 5));
  await new Promise((r) => setImmediate(r));
  toElectron.write(encodeFrame("start", 5)); // id repetido
  await new Promise((r) => setImmediate(r));
  assert.equal(bridge.closed, true);
  assert.equal(hosts[0]!.killed, true);
  const other = await wire(() => {});
  other.toElectron.write(encodeFrame("decode", 9, { opts }, Buffer.from("{}")));
  await new Promise((r) => setImmediate(r));
  assert.equal(other.bridge.closed, true);
  assert.equal(other.hosts.length, 0);
});

test("perder la tubería falla el trabajo en curso como no disponible y fatal", async () => {
  const { pool, toElectron } = await wire(() => {});
  const job = pool.start();
  await job.ready;
  const p = job.plan(Buffer.from("{}"), opts);
  toElectron.destroy();
  await assert.rejects(p, reason("workerUnavailable", true));
  assert.equal(pool.available?.(), false);
});

test("fallo al lanzar el anfitrión antes de online: falla solo ese trabajo; el siguiente arranca", async () => {
  const { pool, hosts } = await wire(happy, { failFork: 1 });
  const job = pool.start();
  assert.equal(await job.ready, false);
  await assert.rejects(job.plan(Buffer.from("{}"), opts), reason("workerUnavailable", true));
  assert.equal(pool.available?.(), true, "el canal sigue vivo");
  assert.deepEqual(await pool.start().plan(Buffer.from("{}"), opts), { svg: [3], topLayer: [], select: [5] });
  assert.equal(hosts.length, 1);
});

test("un segundo decode mientras el hilo trabaja cierra el canal y mata el anfitrión (una petición en vuelo)", async () => {
  const { bridge, pool, hosts, toElectron } = await wire(() => {});
  // El trabajo lo arranca el pool (id 1, ya en línea); luego llegan dos `decode` crudos seguidos.
  const job = pool.start();
  assert.equal(await job.ready, true);
  toElectron.write(encodeFrame("decode", 1, { opts }, Buffer.from("{}")));
  toElectron.write(encodeFrame("decode", 1, { opts }, Buffer.from("{}")));
  await new Promise((r) => setImmediate(r));
  assert.equal(bridge.closed, true);
  assert.equal(hosts[0]!.killed, true);
  assert.equal(hosts[0]!.received.length, 1);
});

test("el plazo del hello empieza al entregar la capacidad, no al crear el puente", async () => {
  const toBun = new PassThrough(), toElectron = new PassThrough();
  const bridge = createDecoderBridge({ input: toElectron, output: toBun, capability: CAP, fork: () => new FakeHost(happy), helloMs: 20 });
  await new Promise((r) => setTimeout(r, 50)); // arranque largo del servidor: el canal sigue abierto
  assert.equal(bridge.closed, false);
  bridge.capabilitySent();
  await new Promise((r) => setTimeout(r, 50)); // entregada y sin hello a tiempo: se cierra
  assert.equal(bridge.closed, true);
});

test("sin confirmación de salida no se solapa otro trabajo; el puente cierra al agotar el plazo y vuelve a matarlo", async () => {
  const toBun = new PassThrough(), toElectron = new PassThrough();
  const hosts: FakeHost[] = [];
  const bridge = createDecoderBridge({ input: toElectron, output: toBun, capability: CAP, exitMs: 40, fork: () => {
    const h = new FakeHost(happy);
    h.stuck = true;
    hosts.push(h);
    return h;
  } });
  bridge.capabilitySent();
  const pool = createTransportDecoderPool(() => ({ input: toBun, output: toElectron }), { closedMs: 1000 });
  pool.authenticate(CAP);
  await new Promise((r) => setImmediate(r));
  const job = pool.start();
  await job.plan(Buffer.from("{}"), opts);
  await job.tree("[]");
  // El anfitrión no salió: el siguiente trabajo no arranca (ni llega al puente).
  await assert.rejects(pool.start().plan(Buffer.from("{}"), opts), reason("workerUnavailable", true));
  assert.equal(hosts.length, 1);
  let kills = 0;
  const kill = hosts[0]!.kill.bind(hosts[0]!);
  hosts[0]!.kill = () => (kills++, kill());
  const t0 = Date.now();
  await job.close(); // acotado: se resuelve al cerrarse el canal
  assert.ok(Date.now() - t0 < 900);
  assert.equal(bridge.closed, true);
  assert.equal(kills, 1, "al cerrar, el puente vuelve a matar el anfitrión que conserva");
  assert.equal(pool.available?.(), false);
});
