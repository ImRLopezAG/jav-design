import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { packageExpectation } from "../../scripts/benchmark/desktopSession.ts";
import { PINNED_BUN, runtimeManifest, type DesktopBuildManifest } from "../../scripts/desktopBuild.ts";
import { embeddedRuntime, EXTERNAL_APP_BUNDLES, expectationFromArgs, packagePaths, selectPackage } from "../../scripts/desktopPackage.ts";

const hex = "a".repeat(64);
const paths = packagePaths("/repo", "nightly", "/out/Jav Design Nightly.app", "mac", "arm64");
const binary = process.platform === "win32" ? "jav-backend.exe" : "jav-backend";
const manifest = (channel: "production" | "nightly", runtime: "node" | "bun"): DesktopBuildManifest => ({
  schema: 1, buildId: hex, channel, sourceHash: hex, commit: "c", dirty: false, builtAt: "t", node: "24", electron: "41",
  hashes: { main: hex, server: hex, editor: hex }, runtime: runtimeManifest(runtime, runtime === "bun" ? PINNED_BUN : null, binary),
});
/** Manifiesto de Bun anterior al embebido (despachador con bundles externos). */
const historicalBun = () => {
  const m = manifest("nightly", "bun");
  const { embedded: _e, decoder: _d, ...rest } = m.runtime!;
  return { ...m, runtime: rest };
};
const decoder = embeddedRuntime().decoder!;
const decoderFiles = [decoder.host, decoder.worker];
const files = (...rel: string[]) => new Set([paths.exe, ...rel.map((f) => join(paths.resources, f))]);
const pick = (m: DesktopBuildManifest, present: Set<string>, expect: Parameters<typeof selectPackage>[1]) =>
  selectPackage(paths, expect, (p) => present.has(p), () => m);

test("las rutas del paquete salen de la .app o del propio ejecutable", () => {
  assert.equal(paths.exe, "/out/Jav Design Nightly.app/Contents/MacOS/Jav Design Nightly");
  assert.equal(paths.resources, "/out/Jav Design Nightly.app/Contents/Resources");
  assert.deepEqual(packagePaths("/repo", "nightly", paths.exe, "mac", "arm64"), paths);
});

test("Bun con todo dentro: MCP, entrega y servidor usan jav-backend, sin Node ni bundles externos", () => {
  const pkg = pick(manifest("nightly", "bun"), files(`server/${binary}`, ...decoderFiles), { channel: "nightly", backend: "bun-embedded" });
  const backend = join(paths.resources, "server", binary);
  assert.equal(pkg.backend, "bun-embedded");
  assert.deepEqual(pkg.mcp, { command: backend, args: ["mcp"], env: {} });
  assert.deepEqual(pkg.handoff, { command: backend, args: ["handoff"], env: {} });
  assert.deepEqual(pkg.server, { command: backend, args: ["server"], env: {} });
});

test("el backend embebido exige sus metadatos exactos y ningún JS externo", () => {
  const ok = files(`server/${binary}`, ...decoderFiles);
  for (const leftover of [...EXTERNAL_APP_BUNDLES, "server/workerHost.mjs"])
    assert.throws(() => pick(manifest("nightly", "bun"), new Set([...ok, join(paths.resources, leftover)]), {}), /no puede llevar JS externo/);
  assert.throws(() => pick(manifest("nightly", "bun"), files(`server/${binary}`, decoder.host), {}), /Faltan el anfitrión o el worker/);
  // Cualquier campo del runtime distinto del que escribe el build se rechaza antes de derivar lanzadores.
  const variants: Record<string, Partial<NonNullable<DesktopBuildManifest["runtime"]>>> = {
    modos: { embedded: { bytecode: true, modes: ["server", "mcp"] } },
    decodificador: { decoder: { ...decoder, worker: "server/otro.mjs" } },
    "argumentos del MCP": { mcpArgs: ["mcp", "--otro"] },
    "ejecutable del MCP": { mcpBinary: "server/mcp.mjs" },
    "Bun fijado": { bun: "1.4.0" },
  };
  for (const [name, change] of Object.entries(variants)) {
    const m = manifest("nightly", "bun");
    m.runtime = { ...m.runtime!, ...change };
    assert.throws(() => pick(m, ok, {}), /Runtime embebido inesperado/, name);
  }
});

test("un Bun histórico sin metadatos sigue siendo bun, nunca embebido aunque falten sus bundles", () => {
  assert.equal(pick(historicalBun(), files(`server/${binary}`, ...EXTERNAL_APP_BUNDLES), {}).backend, "bun");
  assert.throws(() => pick(historicalBun(), files(`server/${binary}`), { backend: "bun-embedded" }), /no declara el backend embebido/);
});

test("canal, runtime o ejecutable que no coinciden con el manifiesto se rechazan", () => {
  assert.throws(() => pick(manifest("production", "node"), files(...EXTERNAL_APP_BUNDLES), { channel: "nightly" }), /canal production, no de nightly/);
  assert.throws(() => pick(manifest("nightly", "node"), files(...EXTERNAL_APP_BUNDLES), { channel: "nightly", backend: "bun" }), /Backend del paquete node/);
  assert.throws(() => pick(manifest("nightly", "bun"), files(), { channel: "nightly" }), /Falta el ejecutable de Bun/);
  const mixed = manifest("nightly", "bun");
  mixed.runtime = { ...mixed.runtime!, mcp: "node" };
  assert.throws(() => pick(mixed, files(`server/${binary}`, ...decoderFiles), {}), /mezcla runtimes/);
});

test("Node conserva Electron como Node con sus bundles, también como reserva explícita de Nightly", () => {
  const pkg = pick(manifest("nightly", "node"), files(...EXTERNAL_APP_BUNDLES), { channel: "nightly", backend: "node" });
  assert.deepEqual(pkg.mcp, { command: paths.exe, args: [join(paths.resources, "server", "mcp.mjs")], env: { ELECTRON_RUN_AS_NODE: "1" } });
  assert.deepEqual(pkg.handoff.args, [join(paths.resources, "server", "handoff.mjs")]);
  assert.throws(() => pick(manifest("nightly", "node"), files("server/mcp.mjs"), {}), /faltan bundles/);
});

test("opciones de línea de órdenes y de entorno", () => {
  assert.deepEqual(expectationFromArgs(["--channel", "nightly", "--backend", "bun-embedded"]), { channel: "nightly", backend: "bun-embedded" });
  assert.deepEqual(expectationFromArgs([]), { channel: "production" });
  assert.throws(() => expectationFromArgs(["--backend", "bun"]), /Producción mantiene/);
  assert.throws(() => expectationFromArgs(["--backend", "deno", "--channel", "nightly"]), /--backend debe ser/);
  assert.deepEqual(packageExpectation({}), {});
  assert.deepEqual(packageExpectation({ JAV_BENCH_CHANNEL: "nightly", JAV_BENCH_BACKEND: "bun-embedded" }), { channel: "nightly", backend: "bun-embedded" });
  assert.throws(() => packageExpectation({ JAV_BENCH_BACKEND: "x" }), /JAV_BENCH_BACKEND/);
});
