/**
 * Compila la app de escritorio:
 *   npx tsx scripts/build-desktop.ts                    → build/desktop (main de Electron + servidor y MCP empaquetados)
 *   npx tsx scripts/build-desktop.ts --channel nightly  → build/desktop-nightly (canal fijado en main.cjs y la identidad)
 *   … --backend-runtime node                           → solo Nightly: reserva explícita con servidor/MCP/entrega en Node
 * Nightly compila un único ejecutable de Bun fijado (`server/jav-backend <server|mcp|handoff|worker-host>`) con el
 * backend embebido en bytecode (`scripts/bunBackend.ts`): el paquete no lleva `server.mjs`, `mcp.mjs`, `handoff.mjs`
 * ni `workerHost.mjs`. Solo la decodificación hostil de la captura web sigue en el Node de Electron
 * (`decoderHost.cjs` + `webSnapshotWorker.mjs`). Producción siempre usa Node (Electron como Node).
 * El editor (dist/) lo compila `vite build` antes; electron-builder empaqueta el resultado.
 */
import { build, version as esbuildVersion } from "esbuild";
import { packageCodeRuntime, packageRegistryRuntime } from "./package-code-runtime.ts";
import { cpSync, existsSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { backendRuntimeFromArgs, hashTree, runtimeManifest, sourceIdentity, type DesktopBuildManifest } from "./desktopBuild.ts";
import { BYTECODE_PROBE_ENV, DECODER_ALLOWED_BUILTINS, DECODER_ALLOWED_INPUTS, buildEmbeddedBackend, decoderImportProblems, smokeEmbeddedCodeCompiler, embeddedInventoryProblems, freePort, pinnedBun, smokeBackendServer, smokeHandoffBinary, smokeMcpBinary } from "./bunBackend.ts";
import { PACKAGED_BACKEND_BINARY } from "../src/server/mcpInstance.ts";
import { compileMcp } from "../src/server/mcpWeb.ts";
import { channelFromArgs, channelIdentity } from "../desktop/channel.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const channel = channelFromArgs(process.argv.slice(2));
const identity = channelIdentity(channel);
const mcpRuntime = backendRuntimeFromArgs(process.argv.slice(2), channel);
// Antes de borrar nada: sin el Bun fijado, el build de Bun falla aquí y nunca cae a Node por su cuenta.
const bun = mcpRuntime === "bun" ? pinnedBun() : null;
// Cada canal compila en su carpeta: construir uno nunca borra el del otro.
const OUT = join(ROOT, identity.buildDir);
const source = sourceIdentity(ROOT);
const editorHash = hashTree(join(ROOT, "dist"));
const electronVersion = (JSON.parse(readFileSync(join(ROOT, "node_modules/electron/package.json"), "utf8")) as { version: string }).version;
rmSync(OUT, { recursive: true, force: true });

// Servidor y MCP: ESM con top-level await; las dependencias CommonJS necesitan require.
const esm = {
  bundle: true,
  platform: "node" as const,
  format: "esm" as const,
  target: "node22",
  external: ["bufferutil", "utf-8-validate", "esbuild", "esbuild-wasm", "@libsql/*"],
  banner: { js: 'import { createRequire as __jav_cr } from "node:module"; const require = __jav_cr(import.meta.url);' },
  logLevel: "warning" as const,
};
const serverDir = join(OUT, "server");
if (!bun) {
  await build({ ...esm, entryPoints: [join(ROOT, "src", "server", "main.ts")], outfile: join(serverDir, "server.mjs"), define: { JAV_MCP_RUNTIME: JSON.stringify(mcpRuntime) } });
  // `mcp.mjs` lo registra el lanzador de Node y lo usan las comprobaciones nativas y la CLI.
  writeFileSync(join(serverDir, "mcp.mjs"), await compileMcp(ROOT, false));
  // La utilidad trabaja en el repositorio del cliente, sin cargar su código en Electron.
  await build({
    ...esm,
    stdin: {contents: 'import { runHandoff } from "./src/server/cli/handoff.ts"; process.exitCode = await runHandoff(process.argv.slice(2));', resolveDir:ROOT, sourcefile:"handoff.ts", loader:"ts"},
    outfile: join(serverDir, "handoff.mjs"),
    banner: {js: `${esm.banner.js}\nimport {fileURLToPath as __jav_file} from "node:url"; const __filename = __jav_file(import.meta.url);`},
  });
}
// Hilo de decodificación de la captura web v2 (spec 066 · D4), en ambos runtimes: con Node `decoderPool.ts` lo busca
// junto a `server.mjs`; con Bun lo arranca el anfitrión de Electron, nunca el backend.
const decoder = await build({ ...esm, metafile: true, entryPoints: [join(ROOT, "src", "server", "web", "snapshotWorker.ts")], outfile: join(serverDir, "webSnapshotWorker.mjs") });
// La decodificación procesa datos hostiles: solo núcleo puro y `node:worker_threads`, sin red, disco ni procesos.
const decoderProblems = decoderImportProblems(decoder.metafile, DECODER_ALLOWED_INPUTS, DECODER_ALLOWED_BUILTINS);
if (decoderProblems.length) throw new Error(`El decodificador de la captura web importa módulos no permitidos:\n${decoderProblems.join("\n")}`);
if (bun) {
  // Anfitrión de la decodificación en el Node de Electron (`utilityProcess`): archivo fijo del paquete, sin argumentos.
  await build({
    ...esm, format: "cjs", banner: undefined, external: ["electron"],
    stdin: { contents: 'import { runDecoderHost } from "./desktop/decoderHost.ts"; runDecoderHost();', resolveDir: ROOT, sourcefile: "decoderHost.ts", loader: "ts" },
    outfile: join(serverDir, "decoderHost.cjs"),
  });
}
await packageCodeRuntime(join(OUT, "server"));
await packageRegistryRuntime(join(OUT, "server"));
// El driver JS se empaqueta en server.mjs y carga el binario N-API de su plataforma por nombre.
const driver = JSON.parse(readFileSync(join(ROOT, "node_modules/libsql/package.json"), "utf8")) as { optionalDependencies: Record<string, string> };
for (const name of Object.keys(driver.optionalDependencies)) {
  const binary = join(ROOT, "node_modules", name);
  if (existsSync(binary)) cpSync(binary, join(OUT, "server/node_modules", name), { recursive: true, dereference: true });
}

if (bun) {
  const bin = join(serverDir, PACKAGED_BACKEND_BINARY);
  await buildEmbeddedBackend(ROOT, bin, bun.path);
  // Arranques reales sin ningún `.mjs` de aplicación junto al ejecutable; cada modo debe usar el bytecode embebido.
  const mcp = await smokeMcpBinary(bin, ["mcp"], undefined, undefined, BYTECODE_PROBE_ENV);
  if (mcp.name !== "jav-design" || mcp.code !== 0) throw new Error(`El MCP de Bun no pasó la prueba de arranque: ${JSON.stringify(mcp)}`);
  const server = await smokeBackendServer(bin, ["server"], join(ROOT, "dist"), await freePort(), undefined, BYTECODE_PROBE_ENV);
  const handoff = smokeHandoffBinary(bin);
  const hits = { mcp: "bytecodeHits" in mcp ? mcp.bytecodeHits : 0, server: server.bytecodeHits, handoff: handoff.bytecodeHits };
  // Con los aciertos de cada modo y el registro de Bun: «sin bytecode» y «registro distinto» se distinguen sin repetir.
  if (Object.values(hits).some(n => !(n > 0))) throw new Error(`El backend de Bun no ejecutó el bytecode embebido en todos los modos: ${JSON.stringify(hits)}. Registro de la entrega:\n${handoff.log || "(vacío)"}`);
  // La capa de código compila con el hilo embebido y el WASM del paquete, sin ningún `node` en el PATH.
  const code = await smokeEmbeddedCodeCompiler(ROOT, bun.path, join(serverDir, "node_modules"));
  if (!(code.bytecodeHits > 0)) throw new Error("La capa de código embebida no ejecutó el bytecode");
  const problems = embeddedInventoryProblems(serverDir, PACKAGED_BACKEND_BINARY);
  if (problems.length) throw new Error(`El backend de Bun no tiene el inventario esperado:\n${problems.join("\n")}`);
}

// El id también fija el runtime realmente generado, no solo sus fuentes/configuración.
const serverHash = hashTree(join(OUT, "server"));
const builtAt = new Date().toISOString();
const runtime = runtimeManifest(mcpRuntime, bun?.version ?? null, PACKAGED_BACKEND_BINARY);
const buildId = createHash("sha256").update(JSON.stringify({ ...source, editorHash, serverHash, seedDirectory: join(ROOT, "documents"), channel, node: process.version, electronVersion, esbuildVersion, mcpRuntime, bun: bun?.version ?? null, runtime })).digest("hex");
await build({
  entryPoints: [join(ROOT, "desktop", "main.ts")],
  outfile: join(OUT, "main.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  define: {
    JAV_SEED_DIR: JSON.stringify(join(ROOT, "documents")), JAV_BUILD_ID: JSON.stringify(buildId),
    // El canal queda fijado en el binario: la app nunca lo toma del entorno.
    JAV_CHANNEL: JSON.stringify(channel), JAV_MCP_RUNTIME: JSON.stringify(mcpRuntime), JAV_BUILD_COMMIT: JSON.stringify(source.commit), JAV_BUILT_AT: JSON.stringify(builtAt),
  },
  logLevel: "warning",
});

if (sourceIdentity(ROOT).sourceHash !== source.sourceHash || hashTree(join(ROOT, "dist")) !== editorHash) {
  throw new Error("Las fuentes o el editor cambiaron durante la compilación. Repite el build cuando terminen las ediciones.");
}
const manifest: DesktopBuildManifest = {
  schema: 1, buildId, channel, ...source, builtAt, node: process.version, electron: electronVersion,
  runtime,
  hashes: { main: hashTree(join(OUT, "main.cjs")), server: serverHash, editor: editorHash },
};
writeFileSync(join(OUT, "build-identity.json"), `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`App de escritorio (${identity.productName}, backend ${mcpRuntime}${bun ? " " + bun.version : ""}) compilada en ${OUT}`);
