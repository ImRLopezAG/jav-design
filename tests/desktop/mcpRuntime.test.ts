// Fase A · Nightly con MCP de Bun: selección al compilar, lanzador con espacios y actualización del registro propio.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { channelIdentity } from "../../desktop/channel.ts";
import { createDesktopRegistration } from "../../desktop/mcpRegistration.ts";
import { managedLaunch, packagedMcpLaunch, packagedMcpLaunchFor, packagedServerLaunch, previousMcpLaunches } from "../../src/server/mcpInstance.ts";
import { backendRuntimeFromArgs, withoutBackendRuntime, runtimeManifest } from "../../scripts/desktopBuild.ts";

const app = "/Applications/Jav Design Nightly.app";
const exe = `${app}/Contents/MacOS/Jav Design Nightly`;
const serverDir = `${app}/Contents/Resources/server`;

test("runtime del MCP: decidido al compilar, producción siempre Node y Nightly Bun salvo reserva explícita", () => {
  assert.equal(backendRuntimeFromArgs([], "production"), "node");
  assert.equal(backendRuntimeFromArgs(["--backend-runtime", "node"], "production"), "node");
  assert.throws(() => backendRuntimeFromArgs(["--backend-runtime", "bun"], "production"), /Producción/);
  assert.equal(backendRuntimeFromArgs([], "nightly"), "bun");
  assert.equal(backendRuntimeFromArgs(["--backend-runtime", "node"], "nightly"), "node");
  assert.throws(() => backendRuntimeFromArgs(["--backend-runtime"], "nightly"), /node o bun/);
  assert.throws(() => backendRuntimeFromArgs(["--backend-runtime", "deno"], "nightly"), /node o bun/);
  assert.throws(() => backendRuntimeFromArgs(["--backend-runtime", "bun", "--backend-runtime", "node"], "nightly"), /repetida/);
  assert.deepEqual(withoutBackendRuntime(["--arch", "arm64", "--backend-runtime", "node", "--x"]), ["--arch", "arm64", "--x"]);
});

test("lanzador empaquetado: Node igual que antes y Bun como ejecutable único con espacios en la ruta", () => {
  assert.deepEqual(packagedMcpLaunchFor("node", exe, serverDir), packagedMcpLaunch(exe, `${serverDir}/mcp.mjs`));
  const bun = packagedMcpLaunchFor("bun", exe, serverDir);
  assert.deepEqual(bun, { command: `${serverDir}/jav-backend`, args: ["mcp"], env: {} });
  // Sin ELECTRON_RUN_AS_NODE: el binario de Bun no es Electron.
  assert.equal(Object.keys(bun.env ?? {}).length, 0);
  const phaseA = { command: `${serverDir}/jav-mcp`, args: [], env: {} };
  assert.deepEqual(previousMcpLaunches("bun", exe, serverDir), [packagedMcpLaunchFor("node", exe, serverDir), phaseA]);
  assert.deepEqual(previousMcpLaunches("node", exe, serverDir), [bun, phaseA]);
});

test("fase B: servidor sin ELECTRON_RUN_AS_NODE con Bun, idéntico con Node; manifiesto y opción antigua", () => {
  assert.deepEqual(packagedServerLaunch("bun", exe, serverDir), { command: `${serverDir}/jav-backend`, args: ["server"], env: {} });
  assert.deepEqual(packagedServerLaunch("node", exe, serverDir), { command: exe, args: [`${serverDir}/server.mjs`], env: { ELECTRON_RUN_AS_NODE: "1" } });
  assert.throws(() => backendRuntimeFromArgs(["--mcp-runtime", "node"], "nightly"), /--backend-runtime/);
  assert.deepEqual(runtimeManifest("bun", "1.5.0", "jav-backend"), { server: "bun", mcp: "bun", handoff: "bun", bun: "1.5.0", backendBinary: "server/jav-backend", mcpBinary: "server/jav-backend", mcpArgs: ["mcp"],
    embedded: { bytecode: true, modes: ["server", "mcp", "handoff", "worker-host"] },
    decoder: { runtime: "electron-node", host: "server/decoderHost.cjs", worker: "server/webSnapshotWorker.mjs" } });
  assert.deepEqual(runtimeManifest("node", null, "jav-backend"), { server: "node", mcp: "node", handoff: "node", bun: null, backendBinary: null, mcpBinary: "server/mcp.mjs", mcpArgs: [] });
});

const NAME = channelIdentity("nightly").mcpServerName;

async function codexFixture(t: TestContext, previous: boolean) {
  const home = await mkdtemp(join(tmpdir(), "jav nightly cli "));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = join(home, ".local/bin");
  await mkdir(bin, { recursive: true });
  const log = join(home, "calls.log");
  await writeFile(join(bin, "codex"), `#!${process.execPath}
const fs = require("node:fs"), dir = process.env.HOME + "/", args = process.argv.slice(2), action = args[1];
fs.appendFileSync(dir + "calls.log", JSON.stringify(args) + "\\n");
const file = n => dir + "entry-" + n + ".json";
const name = args[action === "get" ? args.length - 1 : 2];
if (action === "get") {
  if (!fs.existsSync(file(name))) { console.error("Error: No MCP server named '" + name + "' found."); process.exit(1); }
  process.stdout.write(fs.readFileSync(file(name)));
} else if (action === "add") {
  if (fs.existsSync(file(name))) process.exit(1);
  const env = {};
  for (let i = 0; i < args.length; i++) if (args[i] === "--env") { const v = args[i + 1], p = v.indexOf("="); env[v.slice(0, p)] = v.slice(p + 1); }
  const [command, ...values] = args.slice(args.indexOf("--") + 1);
  fs.writeFileSync(file(name), JSON.stringify({ name, enabled: true, transport: { type: "stdio", command, args: values, env, env_vars: [], cwd: null } }));
} else if (action === "remove") fs.unlinkSync(file(name)); else process.exit(1);`, { mode: 0o700 });
  const privateDir = join(home, "privado nightly");
  const make = (runtime: "node" | "bun", launch = packagedMcpLaunchFor(runtime, exe, serverDir)) => createDesktopRegistration({
    home, env: { HOME: home, PATH: bin }, privateDir, name: NAME, confirm: async () => true,
    launch,
    previous: previous ? previousMcpLaunches(runtime, exe, serverDir) : [],
  });
  const entry = async (name = NAME) => JSON.parse(await readFile(join(home, `entry-${name}.json`), "utf8")) as { transport: { command: string; args: string[]; env: Record<string, string> } };
  const write = (name: string, value: unknown) => writeFile(join(home, `entry-${name}.json`), JSON.stringify(value));
  return { make, entry, write, privateDir, log, home };
}

test("Nightly con Bun registra el ejecutable único con espacios en la ruta", async t => {
  const f = await codexFixture(t, true);
  assert.equal((await f.make("bun")("codex", "connect")).registration, "managed");
  const saved = await f.entry();
  assert.equal(saved.transport.command, `${serverDir}/jav-backend`);
  assert.deepEqual(saved.transport.args, ["mcp"]);
  assert.equal(saved.transport.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.ok(saved.transport.env.JAV_MCP_PROFILE);
});

test("actualizar Nightly de Node a Bun sustituye solo la entrada propia anterior y conserva producción", async t => {
  const f = await codexFixture(t, true);
  // Entrada de producción (ajena a Nightly): nunca se toca.
  const production = { name: "jav-design", enabled: true, transport: { type: "stdio", command: "/Applications/Jav Design.app/x", args: ["y"], env: {}, env_vars: [], cwd: null } };
  await f.write("jav-design", production);
  assert.equal((await f.make("node")("codex", "connect")).registration, "managed");
  const upgraded = f.make("bun");
  const status = await upgraded("codex", "status");
  assert.equal(status.registration, "absent");
  assert.match(status.note ?? "", /se actualizará/);
  assert.equal((await upgraded("codex", "connect")).registration, "managed");
  assert.equal((await f.entry()).transport.command, `${serverDir}/jav-backend`);
  assert.deepEqual(await f.entry("jav-design"), production);
  // Y la reserva explícita a Node vuelve a reconocer como propia la entrada de Bun.
  assert.equal((await f.make("node")("codex", "connect")).registration, "managed");
  assert.equal((await f.entry()).transport.command, exe);
  assert.equal((await f.make("node")("codex", "disconnect")).registration, "absent");
});

test("una entrada anterior sin recibo propio o editada sigue siendo ajena y no se pisa", async t => {
  const f = await codexFixture(t, true);
  const old = managedLaunch({ privateDir: f.privateDir, launch: packagedMcpLaunchFor("node", exe, serverDir) }, "codex");
  // Igual a la anterior pero sin recibo (la escribió el usuario a mano).
  await f.write(NAME, { name: NAME, enabled: true, transport: { type: "stdio", ...old, env_vars: [], cwd: null } });
  const run = f.make("bun");
  assert.equal((await run("codex", "connect")).registration, "conflict");
  // Con recibo propio pero editada después.
  await rm(join(f.home, `entry-${NAME}.json`));
  assert.equal((await f.make("node")("codex", "connect")).registration, "managed");
  const edited = await f.entry();
  edited.transport.env.EXTRA = "1";
  await f.write(NAME, edited);
  const before = await readFile(join(f.home, `entry-${NAME}.json`), "utf8");
  assert.equal((await run("codex", "connect")).registration, "conflict");
  assert.equal((await run("codex", "disconnect")).registration, "conflict");
  assert.equal(await readFile(join(f.home, `entry-${NAME}.json`), "utf8"), before);
});

test("sin lanzadores anteriores (producción) una entrada distinta sigue en conflicto", async t => {
  const f = await codexFixture(t, false);
  assert.equal((await f.make("node")("codex", "connect")).registration, "managed");
  assert.equal((await f.make("bun")("codex", "connect")).registration, "conflict");
});

test("actualizar de la fase A (jav-mcp) a la fase B (jav-backend mcp) solo con el recibo propio exacto", async t => {
  const f = await codexFixture(t, true);
  const phaseA = { command: `${serverDir}/jav-mcp`, args: [], env: {} };
  assert.equal((await f.make("bun", phaseA)("codex", "connect")).registration, "managed");
  const next = f.make("bun");
  assert.match((await next("codex", "status")).note ?? "", /se actualizará/);
  assert.equal((await next("codex", "connect")).registration, "managed");
  const saved = await f.entry();
  assert.equal(saved.transport.command, `${serverDir}/jav-backend`);
  assert.deepEqual(saved.transport.args, ["mcp"]);
});
