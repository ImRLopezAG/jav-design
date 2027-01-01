// Despachador del backend embebido de Nightly: cada modo es una carga fijada por el build; nada se lee de argv ni del disco.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKEND_MODES, runBackend, type BackendLoaders } from "../../src/server/desktopBackend.ts";

function loaders(calls: string[], host?: () => unknown): BackendLoaders {
  const entry = (mode: string, value: unknown = {}) => async () => { calls.push(mode); return value; };
  return { server: entry("server"), mcp: entry("mcp"), handoff: entry("handoff"), "worker-host": entry("worker-host", { runWorkerHost: host }) };
}

test("cada modo carga solo su módulo y retira el modo de argv", async () => {
  for (const mode of BACKEND_MODES.filter(m => m !== "worker-host")) {
    const calls: string[] = [];
    const argv = ["/x/jav-backend", "/$bunfs/root/entry", mode, "--help"];
    await runBackend(loaders(calls), argv);
    assert.deepEqual(calls, [mode]);
    assert.deepEqual(argv, ["/x/jav-backend", "/$bunfs/root/entry", "--help"]);
  }
});

test("worker-host arranca el anfitrión y falla si el módulo no lo trae", async () => {
  let started = 0;
  await runBackend(loaders([], () => { started++; }), ["b", "e", "worker-host"]);
  assert.equal(started, 1);
  await assert.rejects(runBackend(loaders([]), ["b", "e", "worker-host"]), /anfitrión/);
});

test("un modo desconocido, ausente o una ruta no cargan nada y salen con 2", async (t) => {
  const write = process.stderr.write;
  const exitCode = process.exitCode;
  // Bun no borra `exitCode` al asignarle `undefined`: se repone un valor explícito.
  t.after(() => { process.stderr.write = write; process.exitCode = exitCode ?? 0; });
  process.stderr.write = (() => true) as typeof process.stderr.write;
  for (const mode of [undefined, "otro", "/tmp/server.mjs", "__proto__", "toString"]) {
    const calls: string[] = [];
    process.exitCode = 0;
    await runBackend(loaders(calls), mode === undefined ? ["b", "e"] : ["b", "e", mode]);
    assert.deepEqual(calls, []);
    assert.equal(process.exitCode, 2);
  }
});
