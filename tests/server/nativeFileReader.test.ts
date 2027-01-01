// Fase B · el escritorio pasa la ruta por IPC y el servidor lee e importa; el canal no acepta otra cosa.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createNativeFileOpener } from "../../src/server/nativeFileReader.ts";
import { createNativeOpenClient } from "../../desktop/nativeOpen.ts";

function pair(
  importDocument = async (content: string, name: string) => ({ id: `${name}:${content.length}`, dropped: [] as string[] }),
  folder?: { docsDir: string; openDocument(id: string): Promise<{ active: string }> },
) {
  const parent = new EventEmitter() as EventEmitter & { connected: boolean; send(m: unknown, cb: (e: Error | null) => void): boolean };
  const imports: string[] = [];
  const server = createNativeFileOpener({
    ipc: { connected: true, send: ((m: unknown, cb?: () => void) => { setImmediate(() => parent.emit("message", m)); cb?.(); return true; }) as NodeJS.Process["send"] },
    importDocument: async (c, n) => { imports.push(n); return importDocument(c, n); },
    ...folder,
  });
  parent.connected = true;
  parent.send = (m, cb) => { setImmediate(() => server.receive(m)); cb(null); return true; };
  return { open: createNativeOpenClient(parent, 2000), parent, server, imports };
}

test("abre un .jav real por IPC y rechaza enlaces, rutas relativas y mensajes ajenos", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "jav native open "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "Mi diseño.jav");
  await writeFile(file, "{}");
  await symlink(file, join(dir, "enlace.jav"));
  const { open, server, imports } = pair();
  assert.deepEqual(await open(file), { id: "Mi diseño:2", dropped: [] });
  await assert.rejects(open(join(dir, "enlace.jav")), /no es un archivo .jav/);
  await assert.rejects(open(join(dir, "falta.jav")), /ENOENT/);
  await assert.rejects(open("relativo.jav"), /no respondió/);
  server.receive({ type: "jav:native-open", ref: crypto.randomUUID(), path: file, extra: 1 });
  assert.deepEqual(imports, ["Mi diseño"]);
});

test("la salida del servidor rechaza las aperturas pendientes", async () => {
  const { open, parent } = pair(() => new Promise(() => {}));
  const pending = open("/no/importa.jav");
  parent.emit("exit");
  await assert.rejects(pending, /se detuvo/);
});

test("un archivo de la propia carpeta se reabre con su id; importCopy y las copias externas se importan", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "jav native own "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docsDir = join(root, "docs");
  const outside = join(root, "fuera");
  await mkdir(docsDir);
  await mkdir(outside);
  await writeFile(join(docsDir, "demo-2.jav"), "{}");
  await writeFile(join(outside, "demo-2.jav"), "{\"x\":1}");
  await symlink(join(outside, "demo-2.jav"), join(docsDir, "enlace.jav"));
  const opened: string[] = [];
  let active: string | null = null;
  const { open, imports } = pair(undefined, { docsDir, openDocument: async (id) => { opened.push(id); return { active: active ?? id }; } });

  assert.deepEqual(await open(join(docsDir, "demo-2.jav")), { id: "demo-2", dropped: [] });
  assert.deepEqual(imports, [], "reabrir no debe importar una copia");
  assert.deepEqual(await open(join(docsDir, "demo-2.jav"), true), { id: "demo-2:2", dropped: [] });
  assert.deepEqual(await open(join(outside, "demo-2.jav")), { id: "demo-2:7", dropped: [] });
  await assert.rejects(open(join(docsDir, "enlace.jav")), /no es un archivo .jav/);
  assert.deepEqual(opened, ["demo-2"]);
  assert.deepEqual(imports, ["demo-2", "demo-2"]);

  active = "otro";
  await assert.rejects(open(join(docsDir, "demo-2.jav")), /activo cambió/);
});
