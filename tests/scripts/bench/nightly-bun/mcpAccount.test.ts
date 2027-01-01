import { test } from "node:test";
import assert from "node:assert/strict";
import { MCP_RUNS, mcpSchedule, ownedTree, parseMcpArgs, reduceWindow, shouldRetry, summarizeMcp, type McpEntry, type Tick } from "../../../../scripts/bench/nightly-bun/mcpAccount.ts";
import { staleTargets } from "../../../../scripts/bench/nightly-bun/mcpBench.ts";
import type { Ident, ProcEntry } from "../../../../scripts/bench/nightly-bun/v7.ts";

const P = (pid: number, ppid: number, startUs: number, comm = "x"): ProcEntry => ({ pid, ppid, startUs, uid: 501, comm, path: "/p" });
const root: Ident = { pid: 100, startUs: 1000 };
const U = (id: Ident, resident = 10 * 2 ** 20, cpu = 1e9) => ({ ...id, footprint: resident / 2, resident, userNs: cpu, systemNs: 0, childUserNs: 0, childSystemNs: 0 });

test("árbol propio: raíz + descendientes por ppid; ajenos y PID reciclado fuera; conocidos reparentalizados dentro", () => {
  const known = new Map<string, Ident>();
  const procs = [P(100, 1, 1000), P(101, 100, 1100), P(102, 101, 1200), P(103, 100, 900), P(200, 1, 1050, "stickersd"), P(201, 999, 1300, "git")];
  const t = ownedTree([root], known, procs);
  assert.deepEqual(t.members.map((m) => m.pid).sort(), [100, 101, 102]);
  assert.equal(t.missingRoots.length, 0);
  const again = ownedTree([root], known, [P(100, 1, 1000), P(102, 1, 1200)]);
  assert.deepEqual(again.members.map((m) => m.pid).sort(), [100, 102]);
  assert.equal(ownedTree([root], known, [P(100, 1, 999)]).missingRoots.length, 1);
});

const tick = (atMs: number, members: Ident[], extra: Partial<Tick> = {}): Tick => ({ atMs, members, missingRoots: [], usage: members.map((m) => U(m)), errors: [], ...extra });

test("ventana: suma solo miembros; descendiente que sale se anota; raíz ausente o conocido ilegible invalidan", () => {
  const kid = { pid: 101, startUs: 1100 };
  const ok = reduceWindow([tick(0, [root, kid]), tick(100, [root, kid]), tick(200, [root], { errors: [] })], [root], 100);
  assert.ok(ok.ok); if (ok.ok) { assert.equal(ok.rssMiB.max, 20); assert.equal(ok.processes, 2); }
  const exited = reduceWindow([tick(0, [root, kid]), tick(100, [root, kid], { usage: [U(root)], errors: [{ ...kid, code: "gone", errno: 3 }] })], [root], 100);
  assert.ok(exited.ok && exited.exitedDescendants.length === 1);
  assert.equal(reduceWindow([tick(0, [root]), tick(100, [], { missingRoots: [root], usage: [] })], [root], 100).ok, false);
  assert.equal(reduceWindow([tick(0, [root]), tick(100, [root], { usage: [], errors: [{ ...root, code: "rusage", errno: 1 }] })], [root], 100).ok, false);
  assert.equal(reduceWindow([tick(0, [root]), tick(100, [root], { usage: [] })], [root], 100).ok, false, "muestra ausente sin error");
  assert.equal(reduceWindow([tick(0, [root]), tick(500, [root])], [root], 100).ok, false, "hueco");
});

test("CPU acumulada incluye hijos recogidos de la raíz; de ventana es la diferencia", () => {
  const a = tick(0, [root], { usage: [{ ...U(root, 1, 1e9), childUserNs: 5e8 }] }), b = tick(100, [root], { usage: [{ ...U(root, 1, 2e9), childUserNs: 5e8 }] });
  const w = reduceWindow([a, b], [root], 100);
  assert.ok(w.ok); if (w.ok) { assert.equal(w.cpuSecondsCumulative, 2.5); assert.equal(w.cpuSecondsWindow, 1); }
});

test("orden: 1 calentamiento + reps por brazo y cantidad, brazos alternos", () => {
  const s = mcpSchedule(["base", "cand"], 3);
  assert.equal(s.length, (1 + MCP_RUNS.reps) * 2 * 2);
  for (let i = 0; i < s.length; i += 2) { assert.equal(s[i]!.clients, s[i + 1]!.clients); assert.notEqual(s[i]!.arm, s[i + 1]!.arm); }
  assert.notEqual(s.find((x) => x.round === 0)!.arm, s.find((x) => x.round === 1)!.arm);
});

test("reintentos: hasta 3 y luego hueco declarado; resumen nunca completo con huecos", () => {
  assert.ok(shouldRetry(0, false) && shouldRetry(2, false) && !shouldRetry(3, false) && !shouldRetry(0, true));
  const slots = mcpSchedule(["a", "b"], 1, 1, [1]);
  const e = (arm: string, round: number, valid: boolean): McpEntry => ({ arm, clients: 1, round, warmup: round === 0, attempt: 0, valid, reasons: [], metrics: valid ? { rssMedianMiB: 10 } : {} });
  const full = summarizeMcp([e("a", 1, true), e("b", 1, true)], slots);
  assert.equal(full.complete, true);
  const gap = summarizeMcp([e("a", 1, true), e("b", 1, false)], slots);
  assert.equal(gap.complete, false);
  assert.equal(gap.cells.find((c) => c.arm === "b")!.missing, 1);
});

test("argumentos: app y exec con --mcp; dos brazos; rutas absolutas", () => {
  const a = parseMcpArgs(["--arm", "baseline=app:/b.app", "--arm", "cand=exec:/x/jav", "--arm-arg", "cand=--mcp", "--arm-env", "cand=ELECTRON_RUN_AS_NODE=1"], { out: "/o", v7: "/v" });
  assert.deepEqual(a.arms[1], { name: "cand", kind: "exec", path: "/x/jav", args: ["--mcp"], env: { ELECTRON_RUN_AS_NODE: "1" } });
  assert.throws(() => parseMcpArgs(["--arm", "a=app:/b.app"], { out: "/o", v7: "/v" }));
  assert.throws(() => parseMcpArgs(["--arm", "a=app:rel", "--arm", "b=app:/x"], { out: "/o", v7: "/v" }));
  assert.throws(() => parseMcpArgs(["--arm", "a=app:/a", "--arm", "b=app:/b", "--arm-arg", "a=--mcp"], { out: "/o", v7: "/v" }));
});

test("restos: solo identidades exactas vivas", () => {
  assert.deepEqual(staleTargets([{ pid: 100, startUs: 1000 }, { pid: 101, startUs: 5 }], [P(100, 1, 1000), P(101, 1, 6)]), [{ pid: 100, startUs: 1000 }]);
});
