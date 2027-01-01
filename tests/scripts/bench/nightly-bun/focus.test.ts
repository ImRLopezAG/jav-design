import { test } from "node:test";
import assert from "node:assert/strict";
import { FOCUS_AMENDMENT, currentContractDigest, currentFocusContractDigest } from "../../../../scripts/bench/nightly-bun/contract.ts";
import { rafProbeJs, rafVerdict, summarize, type LedgerEntry } from "../../../../scripts/bench/nightly-bun/measure.ts";
import { parseArgs } from "../../../../scripts/bench/nightly-bun/plan.ts";
import { planHash } from "../../../../scripts/bench/nightly-bun/run.ts";
import { geometryProblems, parseGeometry, unobscuredVerdict, type GeometrySnapshot } from "../../../../scripts/bench/nightly-bun/windowGeometry.ts";

const D = { baseline: "/b", out: "/o", v7: "/v" };
const CUR = ["--mode", "current", "--baseline", "/n", "--candidate", "/c"];
const W = { x: 80, y: 80, width: 1440, height: 900 };
const win = (pid: number, owner: string, b = W, layer = 0, alpha = 1) => ({ kCGWindowNumber: pid * 10, kCGWindowOwnerPID: pid, kCGWindowOwnerName: owner, kCGWindowLayer: layer, kCGWindowAlpha: alpha, kCGWindowBounds: { X: b.x, Y: b.y, Width: b.width, Height: b.height }, kCGWindowIsOnscreen: true });
const snap = (windows: unknown[], displays = [{ X: 0, Y: 0, Width: 1728, Height: 1117 }]): GeometrySnapshot => parseGeometry(JSON.stringify({ windows, displays }), 1);
const pids = new Set([42]);

test("enmienda: fechada, etiquetada y con huella aparte que no cambia la del contrato actual", () => {
  assert.equal(FOCUS_AMENDMENT.date, "2027-01-01");
  assert.equal(FOCUS_AMENDMENT.label, "focus emulated");
  assert.equal(FOCUS_AMENDMENT.nativeFocus.status, "pending");
  assert.notEqual(currentFocusContractDigest(), currentContractDigest());
  assert.equal(currentFocusContractDigest(), currentFocusContractDigest());
});

test("argumentos: foco emulado explícito, solo en modo actual y con ventana", () => {
  assert.equal(parseArgs(CUR, D).focus, "native");
  const a = parseArgs([...CUR, "--focus", "emulated", "--window", "80,80,1440x900"], D);
  assert.equal(a.focus, "emulated"); assert.deepEqual(a.window, W);
  assert.throws(() => parseArgs([...CUR, "--focus", "emulated"], D), /--window/);
  assert.throws(() => parseArgs(["--focus", "emulated", "--window", "80,80,1440x900"], D), /--mode current/);
  assert.throws(() => parseArgs([...CUR, "--window", "80,80,1440x900"], D), /--focus emulated/);
  assert.throws(() => parseArgs([...CUR, "--focus", "yes"], D), /native\|emulated/);
});

test("huella del plan: la emulada nunca coincide con la nativa y la nativa no cambia", () => {
  const h = { stage: "quick" as const, seed: 1, mode: "current" as const };
  const native = planHash(h, "x", "y", undefined);
  assert.equal(planHash({ ...h, focus: "native" }, "x", "y", undefined), native);
  const em = planHash({ ...h, focus: "emulated", window: W }, "x", "y", undefined);
  assert.notEqual(em, native);
  assert.notEqual(planHash({ ...h, focus: "emulated", window: { ...W, x: 81 } }, "x", "y", undefined), em);
});

test("geometría: ventana propia libre, en la posición pedida y dentro de un monitor", () => {
  assert.equal(unobscuredVerdict(snap([win(1, "Dock", { x: 0, y: 1050, width: 1728, height: 67 }, 20), win(42, "Jav Design Nightly")]), { pids, expected: W }).ok, true);
  const moved = unobscuredVerdict(snap([win(42, "Jav", { ...W, x: 90 })]), { pids, expected: W });
  assert.ok(!moved.ok && /geometría pedida/.test(moved.reason));
  assert.ok(!unobscuredVerdict(snap([]), { pids, expected: W }).ok);
  const off = unobscuredVerdict(snap([win(42, "Jav")], [{ X: 0, Y: 0, Width: 1440, Height: 900 }]), { pids, expected: W });
  assert.ok(!off.ok && /monitor/.test(off.reason));
});

test("geometría: cualquier ventana delante que la cruce la tapa; SecurityAgent se nombra y no se toca", () => {
  const sa = unobscuredVerdict(snap([win(7, "SecurityAgent", { x: 500, y: 300, width: 400, height: 300 }, 1000), win(42, "Jav")]), { pids, expected: W });
  assert.ok(!sa.ok && /SecurityAgent/.test(sa.reason));
  assert.ok(!unobscuredVerdict(snap([win(8, "Otra", { x: 1400, y: 900, width: 200, height: 200 }), win(42, "Jav")]), { pids, expected: W }).ok);
  // Detrás, transparente o sin cruce: no tapa.
  assert.ok(unobscuredVerdict(snap([win(9, "X", W, 0, 0), win(42, "Jav"), win(8, "Detrás")]), { pids, expected: W }).ok);
  assert.throws(() => parseGeometry(JSON.stringify({ windows: [{ kCGWindowOwnerPID: "x" }], displays: [{ X: 0, Y: 0, Width: 1, Height: 1 }] }), 0), /ilegible/);
});

test("geometría: huecos y lecturas malas invalidan", () => {
  const ok = (atMs: number) => ({ atMs, ok: true });
  assert.deepEqual(geometryProblems([ok(900), ok(1400), ok(1900), ok(2400)], 1000, 2500, 1500), []);
  assert.ok(geometryProblems([ok(900), ok(3000)], 1000, 3000, 1500).some((p) => /hueco/.test(p)));
  assert.ok(geometryProblems([ok(900), { atMs: 1500, ok: false, reason: "cubierta" }], 1000, 1600, 1500).some((p) => /cubierta/.test(p)));
  assert.ok(geometryProblems([], 0, 10, 1500).length);
  // El intervalo incluye la primera ventana y los sondeos rAF, no solo el trabajo tras «armed».
  assert.ok(geometryProblems([{ atMs: 500, ok: false, reason: "cubierta al arrancar" }, ok(1000), ok(1500)], 500, 1700, 1500).some((p) => /cubierta al arrancar/.test(p)));
  assert.ok(geometryProblems([ok(500), ok(1000), ok(2700)], 500, 2800, 1500).some((p) => /hueco/.test(p)));
});

test("rAF: ritmo normal exigido", () => {
  const at = (n: number, dt: number) => Array.from({ length: n }, (_, i) => i * dt);
  assert.equal(rafVerdict(at(62, 16.7), FOCUS_AMENDMENT.raf).ok, true);
  assert.equal(rafVerdict(at(11, 100), FOCUS_AMENDMENT.raf).ok, false);
  assert.equal(rafVerdict(at(10, 16.7), FOCUS_AMENDMENT.raf).ok, false);
  assert.equal(rafVerdict("x", FOCUS_AMENDMENT.raf).ok, false);
  assert.match(rafProbeJs(1000), /requestAnimationFrame/);
});

test("resumen: no mezcla foco nativo y emulado", () => {
  const e = (focus?: "focus emulated"): LedgerEntry => ({ slot: 0, round: 1, arm: "baseline", scenario: "s", warmup: false, valid: true, reasons: [], metrics: { m: 1 }, ...(focus ? { focus } : {}) });
  assert.throws(() => summarize([e(), e("focus emulated")], 1), /mezclados/);
  assert.equal(summarize([e("focus emulated"), e("focus emulated")], 1).length, 1);
});
