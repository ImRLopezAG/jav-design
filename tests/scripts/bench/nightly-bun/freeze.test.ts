import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { driftOf, freezeInputs, pinFreeze } from "../../../../scripts/bench/nightly-bun/freeze.ts";
import { hashTree } from "../../../../scripts/desktopBuild.ts";
import { parseMcpArgs } from "../../../../scripts/bench/nightly-bun/mcpAccount.ts";
import { resolveArms } from "../../../../scripts/bench/nightly-bun/mcpBench.ts";

const H = (c: string) => c.repeat(64);
const pinOk = { root: "/v", head: "h", files: [{ path: "a.ts", sha256: "1", matchesCommit: true }], problems: [] as string[] };

test("huella: un byte cambiado en el paquete es deriva; las mismas entradas no", () => {
  const root = mkdtempSync(join(tmpdir(), "jav-freeze-"));
  try {
    const app = join(root, "A.app"); mkdirSync(join(app, "Contents"), { recursive: true });
    writeFileSync(join(app, "Contents", "x"), "uno");
    const d = { hashTree, sourceIdentity: () => ({ sourceHash: "s", commit: "c", dirty: false }), verifyV7: () => pinOk };
    const a = freezeInputs({ base: app }, "/src", "/v", d);
    assert.deepEqual(driftOf(a, freezeInputs({ base: app }, "/src", "/v", d)), []);
    writeFileSync(join(app, "Contents", "x"), "unO");
    assert.deepEqual(driftOf(a, freezeInputs({ base: app }, "/src", "/v", d)), ["paquete base cambió"]);
    assert.deepEqual(driftOf(a, { ...a, source: "t" }), ["fuentes del banco cambiaron"]);
    assert.deepEqual(driftOf(a, { ...a, v7: "w" }), ["herramienta v7 cambió"]);
    assert.throws(() => freezeInputs({ base: app }, "/src", "/v", { ...d, verifyV7: () => ({ ...pinOk, problems: ["x difiere"] }) }), /v7/);
    const f = join(root, "freeze.json");
    assert.deepEqual(pinFreeze(f, a), []);
    assert.deepEqual(pinFreeze(f, a), [], "reanudar con la misma huella");
    assert.match(pinFreeze(f, { ...a, source: "t" })[0]!, /reanudación rechazada/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("banco MCP en modo actual: Node de reserva frente a D del mismo árbol; el histórico sigue igual", () => {
  const root = mkdtempSync(join(tmpdir(), "jav-mcp-cur-"));
  try {
    const app = (dir: string, runtime: unknown, buildId: string, files: string[]) => {
      const p = join(root, dir, "Jav Design Nightly.app"), res = join(p, "Contents", "Resources");
      mkdirSync(join(res, "server"), { recursive: true });
      writeFileSync(join(res, "build-identity.json"), JSON.stringify({ schema: 1, buildId, channel: "nightly", sourceHash: H("a"), commit: "c", dirty: false, electron: "44.10.0", hashes: { editor: H("e") }, runtime }));
      for (const f of files) { writeFileSync(join(res, f), "x"); chmodSync(join(res, f), 0o755); }
      return p;
    };
    const n = app("n", { server: "node", mcp: "node", handoff: "node", bun: null, backendBinary: null, mcpBinary: "server/mcp.mjs", mcpArgs: [] }, H("1"), ["server/mcp.mjs"]);
    const dRt = { server: "bun", mcp: "bun", handoff: "bun", bun: "1.5.0", backendBinary: "server/jav-backend", mcpBinary: "server/jav-backend", mcpArgs: ["mcp"],
      embedded: { bytecode: true, modes: ["server", "mcp", "handoff", "worker-host"] }, decoder: { runtime: "electron-node", host: "server/decoderHost.cjs", worker: "server/webSnapshotWorker.mjs" } };
    const d = app("d", dRt, H("2"), ["server/jav-backend", "server/decoderHost.cjs", "server/webSnapshotWorker.mjs"]);
    const args = parseMcpArgs(["--mode", "current", "--arm", `node=app:${n}`, "--arm", `d=app:${d}`], { out: "/o", v7: "/v" });
    const r = resolveArms(args.arms, args.phase, args.mode);
    assert.deepEqual(r.problems, []);
    assert.ok(r.launch?.node && r.launch.d);
    assert.ok(resolveArms(args.arms, undefined).problems.length, "sin el modo, el contrato histórico rechaza este par");
    const drifted = app("x", dRt, H("3"), ["server/jav-backend", "server/decoderHost.cjs", "server/webSnapshotWorker.mjs", "server/workerHost.mjs"]);
    assert.ok(resolveArms(parseMcpArgs(["--mode", "current", "--arm", `node=app:${n}`, "--arm", `d=app:${drifted}`], { out: "/o", v7: "/v" }).arms, undefined, "current").problems.some((p) => /workerHost/.test(p)));
    assert.throws(() => parseMcpArgs(["--mode", "current", "--phase", "B", "--arm", `node=app:${n}`, "--arm", `d=app:${d}`], { out: "/o", v7: "/v" }), /phase/);
    assert.throws(() => parseMcpArgs(["--mode", "current", "--arm", `node=app:${n}`, "--arm", "d=exec:/bin/x"], { out: "/o", v7: "/v" }), /app:/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
