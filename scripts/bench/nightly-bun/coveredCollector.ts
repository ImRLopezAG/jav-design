/** Colector de ventana SOLO para la comparación cubierta (`--mode current --focus covered`).
 *
 * Procedencia: copia auditable de `scripts/bench/electrobun/gateCollector.ts · sampleGateWindow` de la herramienta v7
 * fijada (`V7_REFERENCE.commit` en `contract.ts`), adaptada de forma mínima. Los ayudantes (atribución, coalición,
 * ciclo de vida, patrón XPC) NO se copian: se inyectan desde los módulos v7 ya verificados por `loadV7`
 * (`coveredHelpersOf`). v7 y los modos históricos siguen usando `v7.collector.sampleGateWindow` sin cambios.
 *
 * Única diferencia de contrato: un proceso del usuario con responsable ilegible que sigue vivo tras dos relecturas
 * ya no invalida la ventana; se registra y se acota, nunca se ignora:
 * - no es miembro (atribución positiva propia intacta) y no suma a las cifras nominales;
 * - memoria: la cota superior de cada lectura suma su huella si se pudo leer; si no, esa lectura no tiene cota
 *   (`+∞` → `medianUpper` puede ser `null`);
 * - CPU: cota = vida posible dentro de la ventana × CPU lógicas, una sola vez por identidad (pid@arranque);
 * - si luego se vuelve legible y es nuestro, pasa a miembro y su cota de CPU se retira (la nominal solo suma incrementos observados; el tramo no observado conserva una cota aparte); si es ajeno, el registro queda con cota 0 y la resolución anotada.
 * Un miembro conocido ilegible sigue invalidando. De cotas incompletas nunca se infiere ganancia: ver `coveredGain`. */
import type { Ident } from "./v7.ts";

type Via = "root" | "descendant" | "responsible";
export type GateVia = Via | "external";
type Responsible = { kind: "pid"; pid: number; startUs: number } | { kind: "error"; errno: number; stage?: string } | { kind: "unavailable" };
export interface CProcEntry { pid: number; ppid: number; startUs: number; uid: number; responsible: Responsible; comm: string; path: string | { errno: number } }
export interface CUsage { pid: number; startUs: number; footprint: number; resident: number; userNs: number; systemNs: number; childUserNs: number; childSystemNs: number }
export interface CUsageError { pid: number; startUs: number; code: string; errno: number }
export interface CTickRead { seq: number; monoNs: number; procs: CProcEntry[]; usage: CUsage[]; errors: CUsageError[]; passNs?: { responsible: number; path: number } }
export interface CCoalitionUsage { id: number; tasksStarted: number; tasksExited: number; timeNonemptyNs: number; cpuNs: number }
export interface CCoalitionRead { seq: number; monoNs: number; usageSymbol: boolean; members: Array<Ident & { resourceId: number; jetsamId: number }>; usage: CCoalitionUsage[]; errors: CUsageError[]; usageErrors: Array<{ id: number; errno: number }> }
export interface Excused { pid: number; startUs: number; ppid: number; errno: number; comm: string; why: string }
export type CAttribution =
  | { ok: true; members: Array<Ident & { via: Via; responsible?: number }>; excused?: Excused[]; unknown?: CProcEntry[] }
  | { ok: false; reason: string; pids: number[]; detail?: string[] };
export interface LifecycleEvent { kind: "birth" | "exit" | "reaped-child-cpu"; pid: number; startUs: number; seq: number; detail?: string }
export interface CoveredSampler { tick(members: readonly Ident[]): Promise<CTickRead>; coalitions(members: readonly Ident[]): Promise<CCoalitionRead> }

/** Ayudantes v7 inyectados (nunca reimplementados aquí). */
export interface CoveredHelpers {
  attributeTable(rootPid: number, rootStartUs: number, procs: readonly CProcEntry[], uid: number, collector?: Ident, opts?: { tolerateUnknown?: boolean; known?: ReadonlyArray<Ident & { via: Via }> }): CAttribution;
  checkCoalitionClock(a: CCoalitionRead, b: CCoalitionRead, id: number): void;
  coalitionDelta(a: CCoalitionUsage, b: CCoalitionUsage): { tasksStarted: number; tasksExited: number };
  lifecycleDiff(prev: { seq: number; members: readonly Ident[]; usage: readonly CUsage[] }, next: { seq: number; members: readonly Ident[]; usage: readonly CUsage[] }): LifecycleEvent[];
  judgeCoalitions(root: Ident, members: readonly Ident[], ancestors: readonly Ident[], read: CCoalitionRead): { ok: boolean; failures: string[] };
  xpcPattern: RegExp;
}

/** Extrae los ayudantes de los módulos v7 cargados por `loadV7` (ya verificados contra el commit fijado). */
export function coveredHelpersOf(m: { sampler: Record<string, unknown>; probe: Record<string, unknown>; contract: Record<string, unknown> }): CoveredHelpers {
  const fn = (o: Record<string, unknown>, k: string) => { if (typeof o[k] !== "function") throw new Error(`v7 sin ${k}`); return o[k] as never; };
  if (!(m.contract.WEBKIT_XPC instanceof RegExp)) throw new Error("v7 sin WEBKIT_XPC");
  return {
    attributeTable: fn(m.sampler, "attributeTable"), checkCoalitionClock: fn(m.sampler, "checkCoalitionClock"), coalitionDelta: fn(m.sampler, "coalitionDelta"),
    lifecycleDiff: fn(m.sampler, "lifecycleDiff"), judgeCoalitions: fn(m.probe, "judgeCoalitions"), xpcPattern: m.contract.WEBKIT_XPC,
  };
}

export interface ValidityCheck { ok: boolean; reason?: string }
export interface GateCallbacks { onStart?: () => void | Promise<void>; onStop?: () => void | Promise<void>; checkValid?: () => ValidityCheck | Promise<ValidityCheck>; signal?: AbortSignal }
export interface CoveredWindowOptions {
  root: Ident; ancestors: readonly Ident[]; self?: Ident; durationMs: number; intervalMs: number;
  external?: ReadonlyArray<Ident & { label: string }>; uid?: number; maxLifetimeMs?: number; callbacks?: GateCallbacks;
  expected?: ReadonlyArray<{ label: string; name: RegExp; minCount?: number }>;
  /** Obligatorio (sin valor por defecto del sistema): la cota de CPU depende de él y debe quedar registrada. */
  logicalCpus: number;
  now?: () => number; sleep?: (ms: number) => Promise<void>;
}

export interface ProcSample { seq: number; monoNs: number; pid: number; startUs: number; via: GateVia; footprint: number; resident: number; cpuNs: number }
export interface XpcNote { pid: number; startUs: number; name: string; status: "attributed" | "foreign" | "unreadable" | "unknown-bounded" }
export interface ReadTiming { seq: number; atMs: number; lateMs: number; tickMs: number; coalMs: number; respPassMs?: number; pathPassMs?: number }
export interface CoalitionStep { seq: number; started: number; exited: number; observedBirths: number; observedExits: number; unseen: number }

/** Desconocido acotado. `state`: `gone` (desapareció), `live` (vivo al cerrar la ventana), `member` (se volvió legible y
 * nuestro: cota trasladada al tramo de promoción si era preexistente), `foreign` (legible y ajeno: cota 0). `cpuBoundNs` = vida posible × CPU lógicas. */
export interface UnknownRecord {
  pid: number; startUs: number; ppid: number; name: string; errno: number;
  seenSeq: number; seenMonoNs: number; bornAfterMonoNs: number; lastAliveMonoNs: number; goneMonoNs?: number;
  state: "gone" | "live" | "member" | "foreign";
  possibleLifetimeNs: number; cpuBoundNs: number;
  /** Lecturas finales en que estuvo vivo: con huella leída (cotada) o sin ella (sin cota). */
  readTicks: number[]; unreadTicks: number[]; maxFootprint?: number; observedCpuNs?: number;
}

export interface CoveredWindowResult {
  valid: boolean; reasons: string[]; complete: false; incomplete: string[]; coalitionId?: number; ticks: number; windowNs: number;
  samples: ProcSample[]; processes: Array<Ident & { via: GateVia; label?: string; name: string }>; xpc: XpcNote[]; events: LifecycleEvent[];
  coalitionSteps: CoalitionStep[]; timing: ReadTiming[]; excused: Excused[]; attributionDetail?: string[];
  physFootprintBytes?: { median: number; peak: number; medianUpper: number | null; peakUpper: number | null; affectedTicks: number[] };
  residentBytes?: { median: number; peak: number };
  coalitionCpuNs?: number; sampledCpuNs?: number; cpuUpperNs?: number;
  cpuBounds?: { exitedTailNs: number; unknownNs: number; unseenBirthNs: number; logicalCpus: number };
  unknown: UnknownRecord[];
  gate: { status: "diagnostic-all-process-bounded-unknown" | "invalid"; physFootprintMedianMiB?: number; physFootprintMedianUpperMiB?: number | null; cpuSeconds?: number; cpuSecondsUpper?: number; unknownCount?: number; upperComplete?: boolean; headlineMet: false };
}

const key = (p: Ident) => `${p.pid}@${p.startUs}`;
const idOf = (p: Ident): Ident => ({ pid: p.pid, startUs: p.startUs });
const nameOf = (p: CProcEntry): string | undefined => (typeof p.path === "string" ? p.path.split("/").pop() : undefined) ?? (p.comm || undefined);

export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Igual que v7 `classifyXpc`, salvo que un ilegible ya registrado como desconocido acotado se anota como tal. */
export function classifyXpc(procs: readonly CProcEntry[], memberKeys: ReadonlySet<string>, uid: number, pattern: RegExp, bounded: ReadonlySet<string> = new Set()): XpcNote[] {
  const out: XpcNote[] = [];
  for (const p of procs) {
    if (p.pid === 0) continue;
    const name = typeof p.path === "string" ? p.path : p.comm;
    const readable = typeof p.path === "string" || p.comm !== "";
    if (pattern.test(nameOf(p) ?? "") || (typeof p.path === "string" && /\/com\.apple\.WebKit\.[^/]+\.xpc\//.test(p.path) && pattern.test(p.path.split("/").find((s) => s.startsWith("com.apple.WebKit.")) ?? ""))) {
      out.push({ pid: p.pid, startUs: p.startUs, name, status: memberKeys.has(key(p)) ? "attributed" : bounded.has(key(p)) ? "unknown-bounded" : "foreign" });
    } else if (!readable && p.uid === uid && !memberKeys.has(key(p))) out.push({ pid: p.pid, startUs: p.startUs, name: "", status: bounded.has(key(p)) ? "unknown-bounded" : "unreadable" });
  }
  return out;
}

export function coalitionStep(h: Pick<CoveredHelpers, "coalitionDelta">, seq: number, a: CCoalitionUsage, b: CCoalitionUsage, events: readonly LifecycleEvent[]): CoalitionStep {
  const d = h.coalitionDelta(a, b);
  const observedBirths = events.filter((e) => e.seq === seq && e.kind === "birth").length;
  const observedExits = events.filter((e) => e.seq === seq && e.kind === "exit").length;
  return { seq, started: d.tasksStarted, exited: d.tasksExited, observedBirths, observedExits, unseen: Math.max(0, d.tasksStarted - observedBirths) };
}

export async function sampleCoveredWindow(h: CoveredHelpers, s: CoveredSampler, o: CoveredWindowOptions): Promise<CoveredWindowResult> {
  if (!Number.isInteger(o.logicalCpus) || o.logicalCpus < 1) throw new Error("logicalCpus debe ser un entero ≥ 1");
  const now = o.now ?? Date.now, sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const uid = o.uid ?? process.getuid!(), cb = o.callbacks ?? {};
  const deadline = now() + (o.maxLifetimeMs ?? o.durationMs + 30_000);
  const reasons: string[] = [], samples: ProcSample[] = [], events: LifecycleEvent[] = [], steps: CoalitionStep[] = [];
  const procs = new Map<string, Ident & { via: GateVia; label?: string; name: string }>();
  const xpc = new Map<string, XpcNote>();
  const fps: number[] = [], rss: number[] = [], readMono: number[] = [], extra: number[] = [];
  const cpus = o.logicalCpus;
  /** Desconocidos por identidad: uno por pid@arranque, nunca dos registros ni dos cotas. */
  const unknown = new Map<string, UnknownRecord & { entry: CProcEntry; cpuFirst?: number; boundedSince: number }>();
  const lastSeen = new Map<string, number>();
  let exitedTailNs = 0, firstMono: number | undefined;
  let promotedCpuBoundNs = 0;
  let initialIds: Set<string> | undefined;
  const cpuFirst = new Map<string, number>(), cpuLast = new Map<string, number>();
  const coal: Array<{ read: CCoalitionRead; usage: CCoalitionUsage }> = [];
  let coalitionId: number | undefined;
  let prev: { seq: number; members: Ident[]; usage: CUsage[] } | undefined;
  let members: Ident[] = [];
  let t0: number | undefined;
  let stopped = false;
  const coalMismatch: number[] = [];
  const timing: ReadTiming[] = [], excused = new Map<string, Excused>();
  let attributionDetail: string[] | undefined, due: number | undefined;
  const self = o.self ?? o.ancestors.find((a) => a.pid === process.pid);
  const fail = (r: string) => { if (!reasons.includes(r)) reasons.push(r); };

  let lastTable: { monoNs: number; ids: Set<string> } | undefined;
  /** Intervalos sin cota de memoria: (desde, hasta]. */
  const intervals: Array<[number, number]> = [];
  const externalIds = new Set((o.external ?? []).map(key));
  const attrib = (t: CTickRead) => {
    initialIds ??= new Set(t.procs.map(key));
    const a = h.attributeTable(o.root.pid, o.root.startUs, t.procs, uid, self, { tolerateUnknown: true, known: [...procs.values()].filter((p) => p.via !== "external").map((p) => ({ pid: p.pid, startUs: p.startUs, via: p.via as Via })) });
    return a.ok ? { ...a, unknown: a.unknown?.filter(p => !externalIds.has(key(p))) } : a;
  };
  const see = (t: CTickRead) => { lastTable = { monoNs: t.monoNs, ids: new Set(t.procs.map(key)) }; };
  const liveUnknown = () => [...unknown.values()].filter((u) => u.state === "live").map(idOf);
  const close = (u: UnknownRecord, state: "gone" | "member" | "foreign", atMono: number) => {
    u.state = state;
    if (state === "gone") { u.goneMonoNs = atMono; u.possibleLifetimeNs = atMono - u.bornAfterMonoNs; u.cpuBoundNs = u.possibleLifetimeNs * cpus; }
    else { u.possibleLifetimeNs = u.lastAliveMonoNs - u.bornAfterMonoNs; u.cpuBoundNs = 0; }
  };

  /** Atribuye una tabla; ante desconocidos relee hasta 2 veces (como v7). Tras eso, los vivos e ilegibles quedan
   * registrados y acotados (diferencia única con v7). Cada tick pide también el uso de los desconocidos vivos. */
  const settle = async (first: CTickRead): Promise<CTickRead & { attr: CAttribution }> => {
    let t = first, attr = attrib(t);
    for (let round = 0; ; round++) {
      const before = lastTable;
      const ids = new Set(t.procs.map(key));
      // Desconocidos ya registrados que no están en esta tabla: desaparecidos (memoria sin cota hasta aquí).
      for (const u of unknown.values()) if (u.state === "live" && !ids.has(key(u))) {
        intervals.push([u.boundedSince, t.monoNs]);
        close(u, "gone", t.monoNs);
      }
      const nowUnknown = new Set((attr.ok ? attr.unknown ?? [] : []).map(key));
      if (attr.ok) {
        const memberKeys = new Set(attr.members.map(key));
        for (const u of unknown.values()) if (u.state === "live" && ids.has(key(u)) && !nowUnknown.has(key(u))) close(u, memberKeys.has(key(u)) ? "member" : "foreign", t.monoNs);
        for (const p of attr.unknown ?? []) {
          const k = key(p), known = unknown.get(k);
          if (known) {
            // La resolución anterior no permite ignorar una nueva incertidumbre de la misma identidad.
            known.state = "live"; delete known.goneMonoNs;
            known.lastAliveMonoNs = t.monoNs; known.possibleLifetimeNs = t.monoNs - known.bornAfterMonoNs;
            known.cpuBoundNs = known.possibleLifetimeNs * cpus;
            continue;
          }
          const bornAfter = before && !before.ids.has(k) ? before.monoNs : (firstMono ?? t.monoNs);
          unknown.set(k, {
            pid: p.pid, startUs: p.startUs, ppid: p.ppid, name: nameOf(p) ?? "", errno: p.responsible.kind === "error" ? p.responsible.errno : 0,
            seenSeq: t.seq, seenMonoNs: t.monoNs, bornAfterMonoNs: bornAfter, lastAliveMonoNs: t.monoNs, state: "live",
            possibleLifetimeNs: t.monoNs - bornAfter, cpuBoundNs: (t.monoNs - bornAfter) * cpus, readTicks: [], unreadTicks: [], entry: p, boundedSince: bornAfter,
          });
        }
      }
      see(t);
      if (!attr.ok || !nowUnknown.size || round === 2) break;
      t = await s.tick([...attr.members.map(idOf), ...liveUnknown()]);
      attr = attrib(t);
    }
    return { ...t, attr };
  };

  const read = async (): Promise<boolean> => {
    const a0 = now(), late = due === undefined ? 0 : Math.max(0, a0 - due);
    let t = await settle(await s.tick([...members, ...liveUnknown()]));
    const attr = t.attr;
    if (!attr.ok) { attributionDetail = attr.detail; fail(`atribución: ${attr.reason} (${attr.pids.join(",")})`); return false; }
    for (const e of attr.excused ?? []) excused.set(key(e), e);
    const list: Array<Ident & { via: GateVia; label?: string }> = [...attr.members];
    const ids = new Set(list.map(key));
    for (const e of o.external ?? []) {
      if (ids.has(key(e))) { fail(`externo ${e.label} ya atribuido: declaración redundante o ambigua`); continue; }
      const p = t.procs.find((q) => q.pid === e.pid);
      if (!p || p.startUs !== e.startUs) { fail(`externo ${e.label} ausente o reciclado`); return false; }
      list.push({ ...e, via: "external" });
      ids.add(key(e));
    }
    const unk = () => new Set(liveUnknown().map(key));
    // Errores de lectura de un desconocido no invalidan (solo dejan la lectura sin cota); los de un miembro sí.
    const memberErrors = (x: CTickRead) => x.errors.filter((e) => ids.has(key(e)) || (!unk().has(key(e)) && e.code !== "gone"));
    const need = list.filter((m) => !t.usage.some((u) => key(u) === key(m)));
    const hard = memberErrors(t);
    if (hard.length) { fail(`lectura fallida: ${hard.map((e) => `${e.pid}:${e.code}:${e.errno}`).join(",")}`); return false; }
    if (need.length) {
      const t2 = await settle(await s.tick([...list.map(idOf), ...liveUnknown()]));
      t = t2;
      const h2 = memberErrors(t);
      if (h2.length) { fail(`lectura fallida: ${h2.map((e) => `${e.pid}:${e.code}:${e.errno}`).join(",")}`); return false; }
      const again = t.attr;
      if (!again.ok) { attributionDetail = again.detail; fail(`atribución (segunda lectura): ${again.reason} (${again.pids.join(",")})`); return false; }
      const a = new Set(attr.members.map(key)), b = new Set(again.members.map(key));
      if (a.size !== b.size || [...a].some((k) => !b.has(k))) { fail(`miembros distintos entre las dos lecturas de ${t.seq}: ${[...a].join(",")} ≠ ${[...b].join(",")}`); return false; }
      for (const e of again.excused ?? []) excused.set(key(e), e);
      const missing = o.external?.filter((e) => !t.procs.some((q) => q.pid === e.pid && q.startUs === e.startUs));
      if (missing?.length) { fail(`externo ${missing[0]!.label} ausente o reciclado`); return false; }
    }
    const usage = t.usage.filter((u) => ids.has(key(u)));
    if (usage.length !== list.length) { fail("miembro sin muestra"); return false; }
    const bounded = unk();
    for (const n of classifyXpc(t.procs, ids, uid, h.xpcPattern, bounded)) {
      xpc.set(key(n), n);
      if (n.status === "unreadable") fail(`proceso ${n.pid} del usuario sin nombre legible: posible XPC no atribuido`);
    }
    const a2 = now();
    const c = await s.coalitions([...list, ...o.ancestors]);
    timing.push({ seq: t.seq, atMs: a0, lateMs: late, tickMs: a2 - a0, coalMs: now() - a2, ...(t.passNs ? { respPassMs: t.passNs.responsible / 1e6, pathPassMs: t.passNs.path / 1e6 } : {}) });
    for (const e of o.expected ?? []) {
      const n = list.filter((m) => e.name.test(nameOf(t.procs.find((q) => key(q) === key(m))!) ?? "")).length;
      if (n < (e.minCount ?? 1)) { fail(`falta el proceso esperado ${e.label} en la lectura ${t.seq}: ${n} < ${e.minCount ?? 1}`); return false; }
    }
    const v = h.judgeCoalitions(o.root, list, o.ancestors, c);
    v.failures.forEach((f) => fail(`coalición: ${f}`));
    if (!v.ok) return false;
    const rc = c.members.find((m) => key(m) === key(o.root))!.resourceId;
    if (coalitionId !== undefined && rc !== coalitionId) { fail(`coalición de la raíz cambió ${coalitionId} → ${rc}`); return false; }
    coalitionId = rc;
    const u = c.usage.find((x) => x.id === rc);
    if (!u) { fail("coalición raíz sin contadores"); return false; }
    if (!c.usageSymbol) { fail("símbolo de uso de coalición no disponible"); return false; }
    if (u.tasksStarted - u.tasksExited !== list.length) coalMismatch.push(t.seq);
    const last = coal.at(-1);
    if (last) {
      try { h.checkCoalitionClock(last.read, c, rc); } catch (e) { fail(`reloj de coalición: ${(e as Error).message}`); return false; }
    }
    if (prev && (t.monoNs - samples.at(-1)!.monoNs) / 1e6 > o.intervalMs * 2) {
      const tm = timing.at(-1)!;
      fail(`hueco de muestreo en la lectura ${t.seq}: ${((t.monoNs - samples.at(-1)!.monoNs) / 1e6).toFixed(0)} ms (retraso del bucle ${tm.lateMs.toFixed(0)} ms, tick ${tm.tickMs.toFixed(0)} ms, coalición ${tm.coalMs.toFixed(0)} ms)`);
    }
    const cur = { seq: t.seq, members: list.map(idOf), usage };
    if (prev) {
      try {
        const ev = h.lifecycleDiff(prev, cur);
        for (const e of ev) if (e.kind === "exit") exitedTailNs += (t.monoNs - (lastSeen.get(key(e)) ?? t.monoNs)) * cpus;
        events.push(...ev);
      } catch (e) { fail((e as Error).message); return false; }
      if (last) {
        try {
          const st = coalitionStep(h, t.seq, last.usage, u, events);
          if (st.unseen > 0 || st.exited > st.observedExits) intervals.push([samples.at(-1)!.monoNs, t.monoNs]);
          steps.push(st);
        } catch (e) { fail((e as Error).message); return false; }
      }
    }
    coal.push({ read: c, usage: u });
    const names = new Map(t.procs.map((p) => [key(p), nameOf(p) ?? ""]));
    for (const m of list) procs.set(key(m), { pid: m.pid, startUs: m.startUs, via: m.via, ...(m.label ? { label: m.label } : {}), name: names.get(key(m)) ?? "" });
    for (const x of usage) {
      const k = key(x), cpu = x.userNs + x.systemNs;
      if (!cpuFirst.has(k)) {
        // Un proceso preexistente descubierto tarde no aporta CPU anterior a la ventana a la nominal.
        const preexisting = initialIds!.has(k);
        cpuFirst.set(k, prev && !preexisting ? 0 : cpu);
        if (prev && preexisting) promotedCpuBoundNs += Math.max(0, t.monoNs - (firstMono ?? t.monoNs)) * cpus;
      }
      cpuLast.set(k, cpu);
      lastSeen.set(k, t.monoNs);
      samples.push({ seq: t.seq, monoNs: t.monoNs, pid: x.pid, startUs: x.startUs, via: procs.get(k)!.via, footprint: x.footprint, resident: x.resident, cpuNs: cpu });
    }
    // Cota de memoria de los desconocidos vivos en esta lectura final: su huella si se leyó; si no, sin cota.
    let add = 0;
    for (const uk of unknown.values()) {
      if (uk.state !== "live") continue;
      const x = t.usage.find((q) => key(q) === key(uk));
      if (x && Number.isFinite(x.footprint)) {
        add += x.footprint; uk.readTicks.push(t.seq); uk.boundedSince = t.monoNs;
        uk.maxFootprint = Math.max(uk.maxFootprint ?? 0, x.footprint);
        const cpu = x.userNs + x.systemNs; uk.cpuFirst ??= cpu; uk.observedCpuNs = cpu - uk.cpuFirst;
      } else { add = Infinity; uk.unreadTicks.push(t.seq); }
    }
    firstMono ??= t.monoNs;
    readMono.push(t.monoNs);
    fps.push(usage.reduce((n, x) => n + x.footprint, 0));
    extra.push(add);
    rss.push(usage.reduce((n, x) => n + x.resident, 0));
    prev = cur;
    members = cur.members;
    return true;
  };

  const external = async (): Promise<boolean> => {
    if (cb.signal?.aborted) { fail("ventana cancelada"); return false; }
    if (now() > deadline) { fail("tope de vida del colector superado"); return false; }
    if (!cb.checkValid) return true;
    try {
      const r = await cb.checkValid();
      if (!r.ok) { fail(`validez externa: ${r.reason ?? "sin motivo"}`); return false; }
    } catch (e) { fail(`validez externa lanzó: ${(e as Error).message}`); return false; }
    return true;
  };

  try {
    if (await external() && await read()) {
      try { await cb.onStart?.(); t0 = now(); } catch (e) { fail(`onStart: ${(e as Error).message}`); }
      while (t0 !== undefined && reasons.length === 0) {
        const left = o.durationMs - (now() - t0);
        if (left <= 0) break;
        const lastAt = timing.at(-1)?.atMs ?? now();
        due = lastAt + o.intervalMs;
        await sleep(Math.max(0, Math.min(due - now(), left)));
        if (!(await external()) || !(await read())) break;
      }
    }
  } catch (e) {
    fail(`colector: ${(e as Error).message}`);
  } finally {
    if (t0 !== undefined) {
      stopped = true;
      try { await cb.onStop?.(); } catch (e) { fail(`onStop: ${(e as Error).message}`); }
    }
  }
  if (!stopped && t0 === undefined && reasons.length === 0) fail("el escenario no llegó a empezar");
  if (coal.length < 2) fail("menos de dos lecturas de coalición: no se afirma nada de un solo snapshot");
  const windowNs = coal.length >= 2 ? coal.at(-1)!.read.monoNs - coal[0]!.read.monoNs : 0;
  if (t0 !== undefined && windowNs < (o.durationMs - 2 * o.intervalMs) * 1e6 && reasons.length === 0) fail("ventana más corta que la duración pedida");

  const records: UnknownRecord[] = [...unknown.values()].map(({ entry: _e, cpuFirst: _c, boundedSince: _b, ...r }) => r);
  const incomplete = ["huella y pico por sondeo: un proceso de vida corta entre lecturas no aparece y el pico real puede ser mayor"];
  if (promotedCpuBoundNs) incomplete.push("CPU anterior a la primera lectura positiva de miembros preexistentes: solo en cota superior, nunca nominal");
  const unseen = steps.reduce((n, x) => n + x.unseen, 0);
  if (unseen) incomplete.push(`${unseen} tareas nacieron entre lecturas sin verse: su CPU está en la coalición, su memoria no`);
  if (events.some((e) => e.kind === "exit")) incomplete.push("procesos terminados en la ventana: huella hasta su última lectura; CPU completa por la coalición");
  if (excused.size) incomplete.push(`${excused.size} procesos del usuario con responsable ilegible descartados por identidad (hijos directos del colector)`);
  if (coalMismatch.length) incomplete.push(`tareas vivas de la coalición ≠ procesos atribuidos en ${coalMismatch.length} lecturas (contraste, no veto)`);
  const byState = (st: UnknownRecord["state"]) => records.filter((r) => r.state === st).length;
  if (records.length) incomplete.push(`${records.length} procesos desconocidos del usuario registrados y acotados (vivos ${byState("live")}, desaparecidos ${byState("gone")}, luego propios ${byState("member")}, luego ajenos ${byState("foreign")}); fuera de las cifras nominales, dentro de las superiores`);
  if ([...xpc.values()].some((x) => x.status === "foreign")) incomplete.push("XPC de WebKit ajenos visibles: no se cuentan (responsable fuera de la raíz)");

  let sampledCpuNs = 0;
  for (const [k, l] of cpuLast) sampledCpuNs += l - cpuFirst.get(k)!;
  const valid = reasons.length === 0;
  const coalitionCpuNs = coal.length >= 2 ? coal.at(-1)!.usage.cpuNs - coal[0]!.usage.cpuNs : undefined;
  const seqs = coal.map((c) => c.read.seq);
  const affected = seqs.filter((_, i) => extra[i] === Infinity || intervals.some(([a, b]) => readMono[i]! > a && readMono[i]! <= b));
  const up = fps.map((f, i) => (affected.includes(seqs[i]!) ? Infinity : f + extra[i]!));
  const mu = up.length ? median(up) : Infinity, pu = up.length ? Math.max(...up) : Infinity;
  const fp = fps.length ? { median: median(fps), peak: Math.max(...fps), medianUpper: Number.isFinite(mu) ? mu : null, peakUpper: Number.isFinite(pu) ? pu : null, affectedTicks: affected } : undefined;
  const unknownNs = records.reduce((n, u) => n + u.cpuBoundNs, 0) + promotedCpuBoundNs;
  const unseenBirthNs = unseen * o.intervalMs * 1e6 * 2 * cpus;
  const cpuUpperNs = sampledCpuNs + exitedTailNs + unknownNs + unseenBirthNs;
  return {
    valid, reasons, complete: false, incomplete, ticks: fps.length, windowNs, samples,
    processes: [...procs.values()], xpc: [...xpc.values()], events, coalitionSteps: steps, timing, excused: [...excused.values()],
    ...(attributionDetail ? { attributionDetail } : {}),
    ...(coalitionId !== undefined ? { coalitionId } : {}),
    ...(fp ? { physFootprintBytes: fp, residentBytes: { median: median(rss), peak: Math.max(...rss) } } : {}),
    ...(coalitionCpuNs !== undefined ? { coalitionCpuNs } : {}),
    sampledCpuNs, cpuUpperNs, cpuBounds: { exitedTailNs, unknownNs, unseenBirthNs, logicalCpus: cpus }, unknown: records,
    gate: valid && fp && coalitionCpuNs !== undefined
      ? { status: "diagnostic-all-process-bounded-unknown", physFootprintMedianMiB: fp.median / 2 ** 20, physFootprintMedianUpperMiB: fp.medianUpper === null ? null : fp.medianUpper / 2 ** 20, cpuSeconds: sampledCpuNs / 1e9, cpuSecondsUpper: cpuUpperNs / 1e9, unknownCount: records.length, upperComplete: fp.medianUpper !== null, headlineMet: false }
      : { status: "invalid", headlineMet: false },
  };
}

/** Ganancia del candidato frente a la base con incertidumbre: solo se afirma si la cota SUPERIOR del candidato queda
 * por debajo de la NOMINAL de la base (la nominal es cota inferior: los desconocidos nunca se suman a ella). Sin cota
 * superior (`null`) → `unproven`; nunca se deduce ganancia de cotas incompletas. */
export type CoveredGain = { verdict: "candidate-better"; marginLower: number } | { verdict: "unproven"; why: string };
export function coveredGain(base: { nominal: number }, candidate: { upper: number | null | undefined }): CoveredGain {
  if (candidate.upper === null || candidate.upper === undefined || !Number.isFinite(candidate.upper)) return { verdict: "unproven", why: "cota superior del candidato incompleta" };
  if (!Number.isFinite(base.nominal)) return { verdict: "unproven", why: "nominal de la base no finita" };
  return candidate.upper < base.nominal ? { verdict: "candidate-better", marginLower: base.nominal - candidate.upper } : { verdict: "unproven", why: "la cota superior del candidato no queda por debajo de la nominal de la base" };
}
