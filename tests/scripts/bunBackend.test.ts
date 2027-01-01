// Fase B · el backend empaquetado: MCP que sale limpio al morir su cliente (Node y Bun) y servidor de Bun por IPC.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compileMcp } from "../../src/server/mcpWeb.ts";
import { BYTECODE_HIT, BYTECODE_PROBE_ENV, bytecodeHitCounter, buildEmbeddedBackend, embeddedInventoryProblems, freePort, pinnedBun, smokeBackendServer, smokeEmbeddedCodeCompiler, smokeHandoffBinary, smokeMcpBinary } from "../../scripts/bunBackend.ts";
import { PACKAGED_BACKEND_BINARY } from "../../src/server/mcpInstance.ts";
import { PINNED_BUN } from "../../scripts/desktopBuild.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const bunVersion = (() => { try { return execFileSync("bun", ["--version"], { encoding: "utf8" }).trim(); } catch { return null; } })();

test("smoke consume líneas fragmentadas y limpia al fallar initialize o spawn", { timeout: 15_000 }, async (t) => {
  const { readFile } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "jav-mcp-smoke-failure-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fragmented = `process.stdin.once('data', () => { process.stdout.write('{"id":1,"result":'); setTimeout(() => process.stdout.write('{"serverInfo":{"name":"test"}}}\\n'), 30); }); process.stdin.on('end', () => process.exit(0));`;
  assert.deepEqual(await smokeMcpBinary(process.execPath, ["-e", fragmented]), { name: "test", code: 0 });
  const pidFile = join(dir, "pid");
  const hanging = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000); process.stdin.resume();`;
  await assert.rejects(smokeMcpBinary(process.execPath, ["-e", hanging], 500, 1000), /initialize/);
  const pid = Number(await readFile(pidFile, "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await assert.rejects(smokeMcpBinary(join(dir, "missing"), [], 500, 1000), /ENOENT/);
});

test("pinnedBun rechaza otra versión o un Bun inexistente sin caer a Node", () => {
  assert.throws(() => pinnedBun({ JAV_BUN: "/nonexistent/bun" }), /--backend-runtime node/);
});

test("MCP de Node (mcp.mjs del paquete) responde y sale al cerrarse stdin", { timeout: 60_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "jav mcp node "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "mcp.mjs");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(file, await compileMcp(ROOT, false));
  const result = await smokeMcpBinary(process.execPath, [file]);
  assert.deepEqual(result, { name: "jav-design", code: 0 });
});

test("backend embebido con el Bun fijado: modos por argv y bytecode, sin ningún .mjs de aplicación junto al ejecutable",
  { skip: bunVersion !== PINNED_BUN && `necesita Bun ${PINNED_BUN} (hay ${bunVersion ?? "ninguno"})`, timeout: 600_000 }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "Jav Design Nightly "));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const server = join(dir, "server dir");
    const { mkdir, readdir, rename } = await import("node:fs/promises");
    await mkdir(server);
    const built = join(server, PACKAGED_BACKEND_BINARY);
    await buildEmbeddedBackend(ROOT, built, pinnedBun().path);
    // Se mueve a otra carpeta con espacios: nada depende de la ruta del build ni del repositorio.
    const moved = join(dir, "otra carpeta", "server");
    await mkdir(join(dir, "otra carpeta"));
    await rename(server, moved);
    const bin = join(moved, PACKAGED_BACKEND_BINARY);
    assert.deepEqual(await readdir(moved), [PACKAGED_BACKEND_BINARY]);
    const mcp = await smokeMcpBinary(bin, ["mcp"], undefined, undefined, BYTECODE_PROBE_ENV);
    assert.equal(mcp.name, "jav-design");
    assert.equal(mcp.code, 0);
    assert.ok("bytecodeHits" in mcp && mcp.bytecodeHits > 0, "el MCP no usó el bytecode embebido");
    assert.ok(smokeHandoffBinary(bin).bytecodeHits > 0, "la entrega no usó el bytecode embebido");
    // Sin modo o con uno desconocido (también una ruta) no arranca nada.
    for (const args of [[], ["otro"], [join(ROOT, "src/server/main.ts")]]) {
      assert.throws(() => execFileSync(bin, args, { stdio: "pipe" }), (e: { status?: number }) => e.status === 2);
    }
    const health = await smokeBackendServer(bin, ["server"], join(ROOT, "dist"), await freePort(), 60_000, BYTECODE_PROBE_ENV);
    assert.equal(health.code, 0);
    assert.ok(health.bytecodeHits > 0, "el servidor no usó el bytecode embebido");
  });

test("capa de código embebida: compila con el hilo y el WASM del paquete sin ningún node en el PATH",
  { skip: bunVersion !== PINNED_BUN && `necesita Bun ${PINNED_BUN} (hay ${bunVersion ?? "ninguno"})`, timeout: 300_000 }, async () => {
    const result = await smokeEmbeddedCodeCompiler(ROOT, pinnedBun().path, join(ROOT, "node_modules"));
    assert.ok(result.jsBytes > 0);
    assert.ok(result.bytecodeHits > 0, "la capa de código no usó el bytecode embebido");
  });

test("inventario del backend embebido: solo el ejecutable, la decodificación y recursos enumerados", async (t) => {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "jav-inventory-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of [PACKAGED_BACKEND_BINARY, "webSnapshotWorker.mjs", "decoderHost.cjs", "code-react.js", "registry-runtime.js", "registry-font.css"]) await writeFile(join(dir, name), "");
  await mkdir(join(dir, "node_modules", "tailwindcss"), { recursive: true });
  await mkdir(join(dir, "reference-images"));
  assert.deepEqual(embeddedInventoryProblems(dir, PACKAGED_BACKEND_BINARY), []);
  await writeFile(join(dir, "server.mjs"), "");
  await mkdir(join(dir, "node_modules", "left-pad"));
  assert.deepEqual(embeddedInventoryProblems(dir, PACKAGED_BACKEND_BINARY), [
    "JavaScript de aplicación fuera del ejecutable: server.mjs", "paquete no enumerado: node_modules/left-pad"]);
  await rm(join(dir, "decoderHost.cjs"));
  assert.ok(embeddedInventoryProblems(dir, PACKAGED_BACKEND_BINARY).includes("falta decoderHost.cjs"));
});

test("entryPoint: en un ejecutable de Bun el paquete se localiza por execPath, no por la ruta virtual", async () => {
  const { entryPoint, packagedChannelOf } = await import("../../src/server/channelHome.ts");
  const exe = "/Applications/Jav Design Nightly.app/Contents/Resources/server/jav-mcp";
  assert.equal(entryPoint(["bun", "/$bunfs/root/jav-mcp"], exe, "1.5.0"), exe);
  assert.equal(entryPoint(["bun", "B:\\~BUN\\root\\jav-mcp.exe"], "C:\\x\\server\\jav-mcp.exe", "1.5.0"), "C:\\x\\server\\jav-mcp.exe");
  assert.equal(entryPoint(["node", "/r/server/mcp.mjs"], "/usr/bin/node", undefined), "/r/server/mcp.mjs");
  // Un script normal ejecutado con Bun conserva su ruta.
  assert.equal(entryPoint(["bun", "/r/server/mcp.mjs"], "/opt/bun", "1.5.0"), "/r/server/mcp.mjs");
  assert.equal(entryPoint(["bun", "/$bunfs/root/jav-backend"], "/r/server/jav-backend", "1.5.0"), "/r/server/jav-backend");
  // Otro nombre de ejecutable junto a server/ no es un paquete.
  assert.equal(packagedChannelOf("/r/server/otro"), null);
});

test("el ejecutable de Bun en Resources/server de Nightly deriva el canal Nightly de build-identity.json",
  { skip: bunVersion !== PINNED_BUN && `necesita Bun ${PINNED_BUN}`, timeout: 120_000 }, async (t) => {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const dir = await mkdtemp(join(tmpdir(), "Jav Nightly Resources "));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await mkdir(join(dir, "server"));
    await writeFile(join(dir, "build-identity.json"), JSON.stringify({ channel: "nightly" }));
    const entry = join(dir, "entry.ts");
    await writeFile(entry, `import { channelDirs, runtimeChannel } from ${JSON.stringify(join(ROOT, "src/server/channelHome.ts"))};\nconsole.log(JSON.stringify({ channel: runtimeChannel(), exports: channelDirs({}, undefined, "/h").exports }));\n`);
    const bin = join(dir, "server", "jav-mcp");
    execFileSync(pinnedBun().path, ["build", entry, "--compile", "--outfile", bin], { stdio: "ignore" });
    const out = JSON.parse(execFileSync(bin, { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } })) as { channel: string; exports: string };
    assert.deepEqual(out, { channel: "nightly", exports: "/h/.jav-design-nightly/exports" });
  });

test("los aciertos de bytecode se cuentan una vez aunque el registro llegue partido", () => {
  const log = `[Disk Cache] ${BYTECODE_HIT}\n\n[Disk Cache] Cache miss for sourceCode\n${BYTECODE_HIT}${BYTECODE_HIT}\n`;
  for (let size = 1; size <= log.length; size++) {
    const counter = bytecodeHitCounter();
    for (let i = 0; i < log.length; i += size) counter.push(log.slice(i, i + size));
    assert.equal(counter.hits, 3, `trozos de ${size}`);
  }
});
