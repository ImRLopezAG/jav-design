import { test } from "node:test";
import assert from "node:assert/strict";
import { COVERED_AMENDMENT, currentContractDigest, currentCoveredContractDigest, currentFocusContractDigest } from "../../../../scripts/bench/nightly-bun/contract.ts";
import { launchExtras } from "../../../../scripts/bench/nightly-bun/exec.ts";
import { acceptedPairEntries, pairVerdicts, summarize, type LedgerEntry, type PairEvidence } from "../../../../scripts/bench/nightly-bun/measure.ts";
import { nextPairSlots, parseArgs, schedule } from "../../../../scripts/bench/nightly-bun/plan.ts";
import { planHash } from "../../../../scripts/bench/nightly-bun/run.ts";
import { geometryState, obstructionProblems, parseGeometry } from "../../../../scripts/bench/nightly-bun/windowGeometry.ts";

const D = { baseline: "/b", out: "/o", v7: "/v" };
const CUR = ["--mode", "current", "--baseline", "/n", "--candidate", "/c"];
const W = { x: 80, y: 80, width: 1440, height: 900 };
const win = (pid: number, owner: string, b = W, layer = 0) => ({ kCGWindowNumber: pid * 10, kCGWindowOwnerPID: pid, kCGWindowOwnerName: owner, kCGWindowLayer: layer, kCGWindowAlpha: 1, kCGWindowBounds: { X: b.x, Y: b.y, Width: b.width, Height: b.height }, kCGWindowIsOnscreen: true });
const snap = (windows: unknown[]) => parseGeometry(JSON.stringify({ windows, displays: [{ X: 0, Y: 0, Width: 1728, Height: 1117 }] }), 1);
const ev = (o: Partial<PairEvidence> = {}): PairEvidence => ({ obstruction: ["Finder@0"], window: "80,80,1440x900", renderer: { visibility: "visible", rafOk: true, fps: [60,60] }, ...o });
const entry = (arm: "baseline" | "candidate", pair: string, o: Partial<LedgerEntry> = {}): LedgerEntry => ({ slot: 0, round: 1, arm, scenario: "home-idle", warmup: false, valid: true, reasons: [], metrics: { m: 1 }, focus: COVERED_AMENDMENT.label, pair, pairEvidence: ev(), ...o });

test("contrato cubierto: etiqueta, interruptores y huella propios", () => {
  assert.equal(COVERED_AMENDMENT.label, "relative comparison, window possibly covered");
  assert.deepEqual(COVERED_AMENDMENT.launchSwitches, ["--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows"]);
  assert.equal(COVERED_AMENDMENT.cdp.method, "Emulation.setFocusEmulationEnabled");
  assert.ok(COVERED_AMENDMENT.raf.minFps === 45 && COVERED_AMENDMENT.raf.maxMedianIntervalMs === 20);
  const d = currentCoveredContractDigest();
  assert.notEqual(d, currentContractDigest()); assert.notEqual(d, currentFocusContractDigest());
});

test("argumentos y huella del plan del modo cubierto", () => {
  const a = parseArgs([...CUR, "--focus", "covered", "--window", "80,80,1440x900"], D);
  assert.equal(a.focus, "covered"); assert.deepEqual(a.window, W);
  assert.throws(() => parseArgs([...CUR, "--focus", "covered"], D), /--window/);
  assert.throws(() => parseArgs(["--focus", "covered", "--window", "80,80,1440x900"], D), /--mode current/);
  const h = { stage: "quick" as const, seed: 1, mode: "current" as const, window: W };
  assert.notEqual(planHash({ ...h, focus: "covered" }, "x", "y", undefined), planHash({ ...h, focus: "emulated" }, "x", "y", undefined));
});

test("interruptores solo en modo cubierto, iguales para los dos brazos", () => {
  assert.deepEqual(launchExtras(9, false), ["--remote-debugging-port=9"]);
  assert.deepEqual(launchExtras(9, true), ["--remote-debugging-port=9", ...COVERED_AMENDMENT.launchSwitches]);
});

test("geometría cubierta: registra la obstrucción en vez de invalidar", () => {
  const pids = new Set([42]);
  const free = geometryState(snap([win(42, "Jav")]), { pids, expected: W });
  assert.ok(free.ok && free.obstruction.length === 0);
  const cov = geometryState(snap([win(7, "Finder", { x: 0, y: 0, width: 400, height: 400 }), win(42, "Jav")]), { pids, expected: W });
  assert.ok(cov.ok); assert.deepEqual(cov.ok && cov.obstruction, [JSON.stringify(["Finder", 0, 1, 0, 0, 400, 400])]);
  assert.equal(geometryState(snap([win(42, "Jav", { ...W, x: 90 })]), { pids, expected: W }).ok, false);
  assert.deepEqual(obstructionProblems([{ atMs: 1, ok: true, obstruction: ["a@0"] }, { atMs: 2, ok: true, obstruction: ["a@0"] }], 0, 3), { obstruction: ["a@0"], problems: [] });
  assert.match(obstructionProblems([{ atMs: 1, ok: true, obstruction: [] }, { atMs: 2, ok: true, obstruction: ["a@0"] }], 0, 3).problems[0]!, /cambió/);
  assert.match(obstructionProblems([{ atMs: 1, ok: true }], 0, 3).problems[0]!, /sin estado/);
});

test("pares: se aceptan o rechazan juntos por validez, obstrucción, geometría y renderer", () => {
  const ok = pairVerdicts([entry("baseline", "p#0"), entry("candidate", "p#0")]).get("p#0");
  assert.equal(ok?.accepted, true);
  const cases: Array<[Partial<LedgerEntry>, RegExp]> = [
    [{ valid: false }, /inválido/],
    [{ pairEvidence: ev({ renderer: { visibility: "visible", rafOk: true, fps: [48,48] } }) }, /rAF/],
    [{ pairEvidence: ev({ obstruction: [] }) }, /obstrucción/],
    [{ pairEvidence: ev({ window: "81,80,1440x900" }) }, /geometría/],
    [{ pairEvidence: ev({ renderer: { visibility: "visible", rafOk: false, fps: [60,60] } }) }, /renderer/],
  ];
  for (const [o, re] of cases) {
    const v = pairVerdicts([entry("baseline", "p#0"), entry("candidate", "p#0", o)]).get("p#0");
    assert.ok(v && !v.accepted); assert.match(v.accepted ? "" : v.reason, re);
    assert.equal(acceptedPairEntries([entry("baseline", "p#0"), entry("candidate", "p#0", o)]).length, 0);
  }
  // Un brazo huérfano no tiene veredicto ni cuenta.
  assert.equal(pairVerdicts([entry("baseline", "q#0")]).size, 0);
  assert.equal(acceptedPairEntries([entry("baseline", "q#0")]).length, 0);
  assert.equal(summarize(acceptedPairEntries([entry("baseline", "q#0")]), 1).length, 0);
});

test("reintento de par: repite los dos brazos y nunca mezcla intentos", () => {
  const order = schedule("quick", 1, ["home-idle"], "current");
  const first = nextPairSlots(order, [], () => false);
  assert.equal(first.length, order.length);
  assert.ok(first.every((x) => x.pair.endsWith("#0")));
  // Par de la ronda 0 rechazado: ambos brazos vuelven con intento #1 e índices nuevos.
  const p0 = first.filter((x) => x.slot.round === 0);
  const ledger = p0.map((x) => entry(x.slot.arm, x.pair, { slot: x.index, round: 0, warmup: true }));
  const next = nextPairSlots(order, ledger, (id) => id === p0[0]!.pair);
  const retry = next.filter((x) => x.slot.round === 0);
  assert.equal(retry.length, 2);
  assert.ok(retry.every((x) => x.pair.endsWith("#1") && x.index >= order.length));
  assert.notEqual(retry[0]!.index, retry[1]!.index);
  // Con un brazo del intento #1 hecho, solo falta el otro del MISMO intento.
  const half = nextPairSlots(order, [...ledger, entry(retry[0]!.slot.arm, retry[0]!.pair, { slot: retry[0]!.index, round: 0, warmup: true })], (id) => id === p0[0]!.pair);
  assert.deepEqual(half.filter((x) => x.slot.round === 0).map((x) => [x.slot.arm, x.pair]), [[retry[1]!.slot.arm, retry[1]!.pair]]);
  // Tope de reintentos: tras el último intento rechazado no queda nada de ese par.
  const all = [0, 1, 2, 3].flatMap((k) => p0.map((x, i) => entry(x.slot.arm, `${x.pair.slice(0, -2)}#${k}`, { slot: 100 + k * 2 + i, round: 0, warmup: true })));
  assert.equal(nextPairSlots(order, all, () => true).filter((x) => x.slot.round === 0).length, 0);
});
