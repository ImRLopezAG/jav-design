import assert from "node:assert/strict";
import { test } from "node:test";
import { childEnv, parseQuitArgs } from "../../scripts/check-packaged-quit.ts";

// Solo argumentos y entorno: la acreditación real exige el paquete compilado (scripts/check-packaged-quit.ts).
test("--backend es obligatorio y nunca se deduce", () => {
  assert.throws(() => parseQuitArgs(["--app", "/x/J D.app", "--channel", "nightly"]), /--backend/);
  assert.throws(() => parseQuitArgs(["--app", "/x/J D.app", "--channel", "nightly", "--backend", "bun"]), /--backend/);
  assert.throws(() => parseQuitArgs(["--channel", "nightly", "--backend", "bun-embedded"]), /--app/);
  assert.throws(() => parseQuitArgs(["--app", "/x", "--channel", "production", "--backend", "bun-embedded"]), /Node/);
  const a = parseQuitArgs(["--app", "/x/J D.app", "--channel", "nightly", "--backend", "bun-embedded"], "/r");
  assert.deepEqual(a, { app: "/x/J D.app", channel: "nightly", backend: "bun-embedded", out: "/r/.factory/packaged-quit" });
});

test("el hijo recibe solo carpetas temporales y el entorno del lanzador", () => {
  const prev = process.env.JAV_DOCS_DIR;
  process.env.JAV_DOCS_DIR = "/real/docs";
  try {
    const env = childEnv({ resources: "/p/Resources", server: { command: "/p/x", args: ["server"], env: {} }, mcp: { command: "/p/x", args: [], env: {} } }, "/t/a b", 4999);
    assert.equal(env.JAV_DOCS_DIR, "/t/a b/docs");
    assert.equal(env.JAV_PRIVATE_DIR, "/t/a b/private");
    assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
    const node = childEnv({ resources: "/p", server: { command: "/e", args: ["/p/server/server.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } }, mcp: { command: "/e", args: [], env: {} } }, "/t", 1);
    assert.equal(node.ELECTRON_RUN_AS_NODE, "1");
  } finally { if (prev === undefined) delete process.env.JAV_DOCS_DIR; else process.env.JAV_DOCS_DIR = prev; }
});
