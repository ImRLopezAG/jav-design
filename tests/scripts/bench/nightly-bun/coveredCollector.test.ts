import { test } from "node:test";
import assert from "node:assert/strict";
import { coveredGain, coveredHelpersOf, sampleCoveredWindow, type CAttribution, type CCoalitionRead, type CProcEntry, type CTickRead, type CUsage, type CoveredHelpers } from "../../../../scripts/bench/nightly-bun/coveredCollector.ts";

const UID = 501, ROOT = { pid: 100, startUs: 1000 }, ANC = { pid: 1, startUs: 1 }, CPUS = 4, MS = 1e6;
const key = (p: { pid: number; startUs: number }) => `${p.pid}@${p.startUs}`;

/** Atribución mínima con la semántica de v7 usada aquí: raíz, hijos por ppid, responsable = miembro; del mismo uid con
 * responsable ilegible → `unknown` (con `tolerateUnknown`). */
const helpers: CoveredHelpers = {
  attributeTable(rootPid, rootStartUs, procs, uid, _c, opts) {
    const root = procs.find((p) => p.pid === rootPid);
    if (!root || root.startUs !== rootStartUs) return { ok: false, reason: "raíz ausente o reciclada", pids: [rootPid] };
    const m = new Map<number, { pid: number; startUs: number; via: "root" | "descendant" | "responsible" }>([[root.pid, { pid: root.pid, startUs: root.startUs, via: "root" }]]);
    for (const k of opts?.known ?? []) if (procs.some((p) => key(p) === key(k))) m.set(k.pid, { ...k });
    for (const p of procs) if (!m.has(p.pid) && (m.has(p.ppid) || (p.responsible.kind === "pid" && m.has(p.responsible.pid)))) m.set(p.pid, { pid: p.pid, startUs: p.startUs, via: m.has(p.ppid) ? "descendant" : "responsible" });
    const unknown = procs.filter((p) => !m.has(p.pid) && p.uid === uid && p.responsible.kind === "error");
    const r: CAttribution = { ok: true, members: [...m.values()], ...(unknown.length ? { unknown } : {}) };
    return unknown.length && !opts?.tolerateUnknown ? { ok: false, reason: "ambiguo", pids: unknown.map((p) => p.pid) } : r;
  },
  checkCoalitionClock() {},
  coalitionDelta: (a, b) => ({ tasksStarted: b.tasksStarted - a.tasksStarted, tasksExited: b.tasksExited - a.tasksExited }),
  lifecycleDiff(prev, next) {
    const a = new Set(prev.members.map(key)), b = new Set(next.members.map(key));
    return [...prev.members.filter((x) => !b.has(key(x))).map((x) => ({ kind: "exit" as const, ...x, seq: next.seq })), ...next.members.filter((x) => !a.has(key(x))).map((x) => ({ kind: "birth" as const, ...x, seq: next.seq }))];
  },
  judgeCoalitions: () => ({ ok: true, failures: [] }),
  xpcPattern: /^com\.apple\.WebKit\.(WebContent|GPU|Networking)/,
};

const proc = (pid: number, o: Partial<CProcEntry> = {}): CProcEntry => ({ pid, ppid: 1, startUs: pid * 10, uid: UID, responsible: { kind: "pid", pid, startUs: pid * 10 }, comm: `p${pid}`, path: `/x/p${pid}`, ...o });
const rootP = proc(ROOT.pid, { startUs: ROOT.startUs, comm: "Jav", path: "/A/Jav" });
const unk = (pid: number) => proc(pid, { ppid: 1, responsible: { kind: "error", errno: 3 } });

/** Sampler falso: `table(seq)` da la tabla de cada tick; el uso sale de los pedidos presentes con huella fija. */
function fakeSampler(table: (seq: number) => CProcEntry[], o: { unreadable?: Set<number>; footprint?: (pid: number) => number; cpuPerTick?: number } = {}) {
  let seq = 0, mono = 0, coalSeq = 0, started = 1;
  return {
    async tick(members: readonly { pid: number; startUs: number }[]): Promise<CTickRead> {
      seq++; mono += MS;
      const procs = table(seq), errors: CTickRead["errors"] = [], usage: CUsage[] = [];
      for (const m of members) {
        const p = procs.find((q) => key(q) === key(m));
        if (!p) { errors.push({ ...m, code: "gone", errno: 3 }); continue; }
        if (o.unreadable?.has(m.pid)) { errors.push({ ...m, code: "rusage", errno: 1 }); continue; }
        usage.push({ ...m, footprint: o.footprint?.(m.pid) ?? 10, resident: 20, userNs: seq * (o.cpuPerTick ?? 1000), systemNs: 0, childUserNs: 0, childSystemNs: 0 });
      }
      return { seq, monoNs: mono, procs, usage, errors };
    },
    async coalitions(ms: readonly { pid: number; startUs: number }[]): Promise<CCoalitionRead> {
      coalSeq++; mono += 99 * MS;
      return { seq: coalSeq, monoNs: mono, usageSymbol: true, members: ms.map((m) => ({ ...m, resourceId: m.pid === ANC.pid ? 9 : 7, jetsamId: 0 })), usage: [{ id: 7, tasksStarted: started, tasksExited: 0, timeNonemptyNs: 0, cpuNs: coalSeq * 1000 }], errors: [], usageErrors: [] };
    },
  };
}

const opts = (over: Record<string, unknown> = {}) => {
  let t = 0;
  return { root: ROOT, ancestors: [ANC], self: ANC, durationMs: 500, intervalMs: 100, uid: UID, logicalCpus: CPUS, now: () => t, sleep: async (ms: number) => { t += Math.max(ms, 100); }, ...over };
};

test("sin desconocidos: cifras nominales y superiores coinciden en memoria", async () => {
  const r = await sampleCoveredWindow(helpers, fakeSampler(() => [rootP, proc(200, { ppid: 100 })]), opts());
  assert.equal(r.valid, true, r.reasons.join());
  assert.equal(r.unknown.length, 0);
  assert.equal(r.physFootprintBytes!.median, 20);
  assert.equal(r.physFootprintBytes!.medianUpper, 20);
  assert.equal(r.gate.status, "diagnostic-all-process-bounded-unknown");
  assert.equal(r.gate.upperComplete, true);
});

test("desconocido vivo tras dos relecturas: no invalida, se registra una vez y suma solo a la cota superior", async () => {
  const r = await sampleCoveredWindow(helpers, fakeSampler(() => [rootP, unk(300)], { footprint: (pid) => (pid === 300 ? 5 : 10) }), opts());
  assert.equal(r.valid, true, r.reasons.join());
  assert.equal(r.unknown.length, 1);
  const u = r.unknown[0]!;
  assert.equal(u.state, "live");
  assert.ok(u.readTicks.length >= 2 && u.unreadTicks.length === 0);
  assert.ok(!r.processes.some((p) => p.pid === 300), "nunca es miembro");
  assert.equal(r.physFootprintBytes!.median, 10, "nominal sin el desconocido");
  assert.equal(r.physFootprintBytes!.medianUpper, 15, "superior con su huella leída");
  assert.equal(u.cpuBoundNs, u.possibleLifetimeNs * CPUS);
  assert.equal(r.cpuBounds!.unknownNs, u.cpuBoundNs, "una sola cota por identidad");
  assert.ok(r.cpuUpperNs! >= r.sampledCpuNs! + u.cpuBoundNs);
  assert.ok(r.incomplete.some((s) => /desconocidos.*acotados/.test(s)));
});

test("desconocido con uso ilegible: lectura sin cota y mediana superior null; no se infiere ganancia", async () => {
  const r = await sampleCoveredWindow(helpers, fakeSampler(() => [rootP, unk(300)], { unreadable: new Set([300]) }), opts());
  assert.equal(r.valid, true, r.reasons.join());
  assert.equal(r.physFootprintBytes!.medianUpper, null);
  assert.equal(r.physFootprintBytes!.peakUpper, null);
  assert.equal(r.gate.upperComplete, false);
  assert.deepEqual(coveredGain({ nominal: 1e9 }, { upper: r.gate.physFootprintMedianUpperMiB }), { verdict: "unproven", why: "cota superior del candidato incompleta" });
});

test("desconocido que desaparece: cota de CPU por vida posible y memoria sin cota en su intervalo", async () => {
  const r = await sampleCoveredWindow(helpers, fakeSampler((seq) => (seq >= 3 && seq <= 6 ? [rootP, unk(300)] : [rootP])), opts());
  assert.equal(r.valid, true, r.reasons.join());
  const u = r.unknown.find((x) => x.pid === 300)!;
  assert.equal(u.state, "gone");
  assert.ok(u.goneMonoNs! > u.seenMonoNs && u.cpuBoundNs === (u.goneMonoNs! - u.bornAfterMonoNs) * CPUS);
  assert.ok(r.physFootprintBytes!.affectedTicks.length >= 1);
});

test("desconocido que pasa a ser propio: cota de CPU retirada (sin doble cuenta) y entra como miembro", async () => {
  const table = (seq: number) => [rootP, seq < 6 ? unk(300) : proc(300, { responsible: { kind: "pid", pid: 100, startUs: 1000 } })];
  const r = await sampleCoveredWindow(helpers, fakeSampler(table), opts({ durationMs: 900 }));
  assert.equal(r.valid, true, r.reasons.join());
  const u = r.unknown.find((x) => x.pid === 300)!;
  assert.equal(u.state, "member");
  assert.equal(u.cpuBoundNs, 0);
  assert.ok(r.cpuBounds!.unknownNs > 0, "tramo anterior a promoción solo en cota superior");
  assert.ok(r.processes.some((p) => p.pid === 300 && p.via === "responsible"));
});

test("miembro conocido ilegible sigue invalidando", async () => {
  const r = await sampleCoveredWindow(helpers, fakeSampler(() => [rootP, proc(200, { ppid: 100 })], { unreadable: new Set([200]) }), opts());
  assert.equal(r.valid, false);
  assert.ok(r.reasons.some((s) => /lectura fallida: 200:rusage/.test(s)));
  assert.equal(r.gate.status, "invalid");
});

test("raíz reciclada, esperado ausente y hueco de cadencia invalidan como en v7", async () => {
  const recycled = await sampleCoveredWindow(helpers, fakeSampler((seq) => [seq > 2 ? { ...rootP, startUs: 5 } : rootP]), opts());
  assert.ok(!recycled.valid && recycled.reasons.some((s) => /raíz ausente/.test(s)));
  const exp = await sampleCoveredWindow(helpers, fakeSampler(() => [rootP]), opts({ expected: [{ label: "gpu", name: /GPU/ }] }));
  assert.ok(!exp.valid && exp.reasons.some((s) => /esperado gpu/.test(s)));
  let t = 0;
  const gap = await sampleCoveredWindow(helpers, (() => { const f = fakeSampler(() => [rootP]); let n = 0; return { tick: async (m: readonly { pid: number; startUs: number }[]) => { const r = await f.tick(m); if (++n === 3) r.monoNs += 500 * MS; return r; }, coalitions: f.coalitions }; })(), opts({ now: () => t, sleep: async (ms: number) => { t += Math.max(ms, 100); } }));
  assert.ok(!gap.valid && gap.reasons.some((s) => /hueco de muestreo/.test(s)));
});

test("logicalCpus explícito y ayudantes v7 obligatorios", async () => {
  await assert.rejects(sampleCoveredWindow(helpers, fakeSampler(() => [rootP]), opts({ logicalCpus: 0 })), /logicalCpus/);
  assert.throws(() => coveredHelpersOf({ sampler: {}, probe: {}, contract: {} }), /v7 sin/);
  const h = coveredHelpersOf({ sampler: { attributeTable: helpers.attributeTable, checkCoalitionClock: helpers.checkCoalitionClock, coalitionDelta: helpers.coalitionDelta, lifecycleDiff: helpers.lifecycleDiff }, probe: { judgeCoalitions: helpers.judgeCoalitions }, contract: { WEBKIT_XPC: /x/ } });
  assert.equal(h.attributeTable, helpers.attributeTable);
});

test("coveredGain: solo con cota superior completa por debajo de la nominal de la base", () => {
  assert.deepEqual(coveredGain({ nominal: 100 }, { upper: 80 }), { verdict: "candidate-better", marginLower: 20 });
  assert.equal(coveredGain({ nominal: 100 }, { upper: 100 }).verdict, "unproven");
  assert.equal(coveredGain({ nominal: 100 }, { upper: null }).verdict, "unproven");
  assert.equal(coveredGain({ nominal: 100 }, { upper: Infinity }).verdict, "unproven");
});


test("desconocido resuelto ajeno que vuelve a ser ilegible recupera su cota", async () => {
  const r = await sampleCoveredWindow(helpers, fakeSampler(seq => [rootP, seq >= 5 && seq <= 7 ? proc(300) : unk(300)]), opts({ durationMs: 900 }));
  assert.equal(r.valid, true, r.reasons.join());
  const u = r.unknown.find(x => x.pid === 300)!;
  assert.equal(u.state, "live"); assert.ok(u.cpuBoundNs > 0);
  assert.ok(u.readTicks.some(n => n > 7));
  assert.ok(r.physFootprintBytes!.medianUpper! > r.physFootprintBytes!.median);
});

test("promover un proceso preexistente no suma su CPU histórica a la nominal", async () => {
  const f = fakeSampler(seq => [rootP, seq < 6 ? unk(300) : proc(300, { ppid: 100 })]);
  const r = await sampleCoveredWindow(helpers, { ...f, tick: async ids => {
    const t = await f.tick(ids);
    for (const u of t.usage) if (u.pid === 300) u.userNs += 1e12;
    return t;
  } }, opts({ durationMs: 900 }));
  assert.equal(r.valid, true, r.reasons.join());
  assert.ok(r.sampledCpuNs! < 1e9); assert.ok(r.cpuBounds!.unknownNs > 0);
});

test("externo declarado ilegible no se duplica como desconocido", async () => {
  const r = await sampleCoveredWindow(helpers, fakeSampler(() => [rootP, unk(300)]), opts({ external: [{ pid: 300, startUs: 3000, label: "mcp" }] }));
  assert.equal(r.valid, true, r.reasons.join());
  assert.equal(r.unknown.length, 0);
  assert.equal(r.physFootprintBytes!.median, 20);
  assert.equal(r.physFootprintBytes!.medianUpper, 20);
});
