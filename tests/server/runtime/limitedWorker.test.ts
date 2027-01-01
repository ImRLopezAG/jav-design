import assert from "node:assert/strict";
import { test } from "node:test";
import { createLimitedWorker, hostRssBytes, IS_BUN } from "../../../src/server/runtime/limitedWorker.ts";

// La tarea de prueba también tiene presupuesto propio: como máximo ~320 MB de arrays, aunque falle el supervisor.
const LIMITS = { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8, stackSizeMb: 4 };
const HOG =
  "const {parentPort}=require('node:worker_threads');parentPort.on('message',m=>{if(m==='hog'){const a=[];for(let i=0;i<400;i++)a.push(new Array(1e5).fill(1));}parentPort.postMessage({echo:m});});";

function run(src: string, msg: unknown, cpuMs?: number) {
  return new Promise<{ events: string[]; ms: number }>((resolve) => {
    const t0 = Date.now();
    const w = createLimitedWorker(src, { eval: true, env: {}, resourceLimits: LIMITS, cpuMs });
    const events: string[] = [];
    w.on("online", () => {
      events.push("online");
      w.postMessage(msg);
    });
    w.on("message", (m: unknown) => {
      events.push("msg:" + JSON.stringify(m));
      void w.terminate();
    });
    w.on("error", (e: { code?: string }) => events.push("err:" + e.code));
    w.on("exit", () => resolve({ events, ms: Date.now() - t0 }));
  });
}

test("el hilo limitado responde mensajes y termina", async () => {
  const r = await run(HOG, { a: [1, 2], s: "x" });
  assert.deepEqual(r.events, ["online", 'msg:{"echo":{"a":[1,2],"s":"x"}}']);
});

test("la asignación acotada dispara ERR_WORKER_OUT_OF_MEMORY", async () => {
  const r = await run(HOG, "hog");
  assert.ok(r.events.includes("err:ERR_WORKER_OUT_OF_MEMORY"), r.events.join(" "));
  assert.ok(r.ms < 10_000);
});

// Solo existe en Bun (suite de Bun): en Node la CPU la mide el llamador con `cpuUsage`, no hay nada que saltar.
if (IS_BUN) test("Bun: el supervisor termina una tarea que supera el umbral de CPU", async () => {
  const r = await run("const end=Date.now()+2000;while(Date.now()<end){}", "x", 300);
  assert.ok(r.events.includes("err:ERR_JAV_WORKER_CPU_LIMIT"), r.events.join(" "));
});

test("techo de RSS = montón + pila + base", () => {
  assert.equal(hostRssBytes(LIMITS), (32 + 8 + 4 + 160) * 1024 * 1024);
});
