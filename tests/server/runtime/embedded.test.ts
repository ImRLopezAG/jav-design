// Costura del backend embebido: fuera del ejecutable de Bun no se activa; hilos y recursos por listas cerradas.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EMBEDDED_BACKEND, EMBEDDED_VENDOR, EMBEDDED_WORKERS, embeddedVendorPath, embeddedWorkerUrl } from "../../../src/server/runtime/embedded.ts";

test("fuera del ejecutable embebido el modo está apagado", () => {
  assert.equal(EMBEDDED_BACKEND, false);
});

test("los hilos embebidos viven en la raíz virtual de Bun", () => {
  assert.equal(embeddedWorkerUrl("serializer", "darwin").href, "file:///$bunfs/root/serializer-worker.mjs");
  assert.equal(embeddedWorkerUrl("watchdog", "linux").href, "file:///$bunfs/root/watchdog-worker.mjs");
  assert.equal(embeddedWorkerUrl("registry", "win32").href, "file:///B:/~BUN/root/registry-worker.mjs");
  assert.equal(embeddedWorkerUrl("code", "darwin").href, "file:///$bunfs/root/code-worker.mjs");
});

test("los recursos de terceros se buscan junto al ejecutable real, también con espacios", () => {
  assert.equal(embeddedVendorPath("tailwindcss", "/Apps/Jav Nightly.app/Contents/Resources/server/jav-backend"),
    "/Apps/Jav Nightly.app/Contents/Resources/server/node_modules/tailwindcss/dist/lib.js");
  assert.equal(embeddedVendorPath("esbuild-wasm/esbuild.wasm", "/r/server/jav-backend"), "/r/server/node_modules/esbuild-wasm/esbuild.wasm");
});

test("el backend embebido no usa la API de Node de esbuild-wasm (lanzaría node del PATH)", () => {
  assert.ok(!Object.keys(EMBEDDED_VENDOR).includes("esbuild-wasm"));
  assert.deepEqual(Object.keys(EMBEDDED_WORKERS).sort(), ["code", "registry", "serializer", "watchdog"]);
});
