/**
 * Cliente Bun de la sonda del canal (solo pruebas): monta el pool del backend igual que `src/server/main.ts`
 * (`createTransportDecoderPool` sobre los fd 4/5 heredados, capacidad pedida por el IPC de control) y ejecuta dos
 * trabajos cuando el padre lo pide. Al padre solo le devuelve códigos y cifras: nada del snapshot ni de la página.
 *
 *   trabajo 1 → el padre lo enruta al anfitrión INSTRUMENTADO (montón pequeño, hilo de asignación): se espera
 *               `workerMemory` fatal.
 *   trabajo 2 → anfitrión de PRODUCCIÓN (decodificador real, límites del producto) con un snapshot grabado: se
 *               espera un plan y un árbol decodificado usando el helper grabado.
 */
import { createReadStream, createWriteStream, readFileSync } from "node:fs";
import { createTransportDecoderPool } from "../../src/server/runtime/decoderTransport.ts";
import { decoderCapabilityMessage, decoderCapabilityRequestIpc } from "../../src/server/runtime/decoderWire.ts";
import { DecoderError } from "../../src/server/web/decoderProtocol.ts";

const pool = createTransportDecoderPool(() => ({ input: createReadStream("", { fd: 4 }), output: createWriteStream("", { fd: 5 }) }));
const send = (m: unknown) => process.send?.(m);
const outcome = (e: unknown) => (e instanceof DecoderError ? { reason: e.reason, code: e.code, fatal: e.fatal } : { reason: "other" });

async function waitAvailable(ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pool.available?.()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

async function run(snapshotFile: string) {
  const result: Record<string, unknown> = { bun: process.versions.bun ?? null, available: await waitAvailable(10_000) };
  const recording = JSON.parse(readFileSync(snapshotFile, "utf8")) as { snapshot: unknown; helper: string | null; meta: { viewport: { w: number; h: number } } };
  const opts = { viewport: recording.meta.viewport, maxPageHeight: 16_000 };
  // 1 · instrumentado
  const t1 = performance.now();
  const a = pool.start();
  result.job1Ready = await a.ready;
  try {
    await a.plan(Buffer.from("{}"), opts);
    result.job1 = { reason: "completed" };
  } catch (e) {
    result.job1 = outcome(e);
  }
  await a.close();
  result.job1Ms = Math.round(performance.now() - t1);
  result.availableAfterOom = pool.available?.() ?? null;
  // 2 · producción, proceso nuevo
  const t2 = performance.now();
  const b = pool.start();
  result.job2Ready = await b.ready;
  try {
    const plan = await b.plan(Buffer.from(JSON.stringify(recording.snapshot)), opts);
    result.job2Plan = { svg: plan.svg.length, topLayer: plan.topLayer.length, select: plan.select?.length ?? 0 };
    try {
      const tree = await b.tree(recording.helper ?? "null");
      result.job2Tree = { chars: tree.length };
    } catch (e) {
      result.job2Tree = outcome(e);
    }
  } catch (e) {
    result.job2Plan = outcome(e);
  }
  await b.close();
  result.job2Ms = Math.round(performance.now() - t2);
  result.availableAfterFresh = pool.available?.() ?? null;
  send({ type: "probe:result", result });
}

process.on("message", (m: unknown) => {
  const capability = decoderCapabilityMessage(m);
  if (capability !== null) return pool.authenticate(capability);
  const msg = m as { type?: unknown; snapshot?: unknown };
  if (msg?.type === "probe:run" && typeof msg.snapshot === "string") void run(msg.snapshot);
  if (msg?.type === "probe:ping") send({ type: "probe:pong", pid: process.pid });
  if (msg?.type === "probe:exit") {
    pool.dispose();
    process.exit(0);
  }
});
send(decoderCapabilityRequestIpc());
