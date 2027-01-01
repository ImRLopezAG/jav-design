// La prueba de hilos empaquetados solo acepta un paquete Nightly con backend embebido intacto.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { selectEmbeddedPackage } from "../../scripts/check-packaged-bun-workers.ts";
import { hashTree, runtimeManifest } from "../../scripts/desktopBuild.ts";

async function fixture(t: import("node:test").TestContext, overrides: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "Jav Nightly Resources "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "server"));
  await writeFile(join(dir, "server", "jav-backend"), "bin");
  const h = "a".repeat(64);
  const manifest = { schema: 1, buildId: h, sourceHash: h, commit: "c", dirty: false, builtAt: "", node: "", electron: "", channel: "nightly",
    hashes: { main: h, editor: h, server: hashTree(join(dir, "server")) }, runtime: runtimeManifest("bun", "1.5.0", "jav-backend"), ...overrides };
  await writeFile(join(dir, "build-identity.json"), JSON.stringify(manifest));
  return dir;
}

test("acepta el paquete embebido y localiza el ejecutable del propio paquete", async (t) => {
  const dir = await fixture(t);
  assert.equal(selectEmbeddedPackage(dir).binary, join(dir, "server", "jav-backend"));
});

test("rechaza ruta relativa, Node, Producción, otro Bun y server/ modificado", async (t) => {
  const node = await fixture(t, { runtime: runtimeManifest("node", null, "jav-backend") });
  const production = await fixture(t, { channel: "production" });
  const otherBun = await fixture(t, { runtime: runtimeManifest("bun", "1.4.0", "jav-backend") });
  assert.throws(() => selectEmbeddedPackage("relativa"), /absoluta/);
  assert.throws(() => selectEmbeddedPackage(node), /embebido/);
  assert.throws(() => selectEmbeddedPackage(production), /Nightly/);
  assert.throws(() => selectEmbeddedPackage(otherBun), /1\.4\.0/);
  const changed = await fixture(t);
  await writeFile(join(changed, "server", "server.mjs"), "");
  assert.throws(() => selectEmbeddedPackage(changed), /identidad/);
});
