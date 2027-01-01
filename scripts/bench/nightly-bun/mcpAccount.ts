/** Contabilidad del banco MCP independiente (puro, sin E/S). Solo se mide lo que el banco lanzó: cada raíz es un hijo
 * directo con PID + arranque conocidos, y sus descendientes se reconocen por la cadena `ppid` (con arranque posterior al
 * del padre, contra reciclado de PID) o porque ya se vieron antes con la misma identidad (sobreviven a una reparentalización).
 * Un proceso ajeno, transitorio o no, nunca entra ni invalida: no se usa la responsabilidad del sistema. */
import type { Ident, ProcEntry, Usage } from "./v7.ts";

export const key = (p: Ident) => `${p.pid}@${p.startUs}`;
const MiB = 1024 * 1024;

/** Miembros vigentes en una tabla: raíces vivas + descendientes por `ppid` + identidades ya conocidas. `known` se amplía. */
export function ownedTree(roots: readonly Ident[], known: Map<string, Ident>, procs: readonly ProcEntry[]): { members: Ident[]; missingRoots: Ident[] } {
  const live = new Map(procs.map((p) => [key(p), p]));
  const missingRoots = roots.filter((r) => !live.has(key(r)));
  const members = new Map<string, ProcEntry>();
  for (const r of roots) { const p = live.get(key(r)); if (p) members.set(key(p), p); }
  for (const k of known.keys()) { const p = live.get(k); if (p) members.set(k, p); }
  for (let grew = true; grew;) {
    grew = false;
    const byPid = new Map([...members.values()].map((m) => [m.pid, m]));
    for (const p of procs) {
      if (members.has(key(p))) continue;
      const parent = byPid.get(p.ppid);
      if (parent && p.startUs >= parent.startUs) { members.set(key(p), p); grew = true; }
    }
  }
  const out = [...members.values()].map((p) => ({ pid: p.pid, startUs: p.startUs }));
  for (const m of out) known.set(key(m), m);
  return { members: out, missingRoots };
}

/** `Usage` del ayudante v7 (incluye CPU de hijos ya recogidos de cada proceso). */
export type FullUsage = Usage & { childUserNs?: number; childSystemNs?: number };
export interface UsageErr { pid: number; startUs: number; code: string; errno: number }
export interface Tick { atMs: number; members: Ident[]; missingRoots: Ident[]; usage: FullUsage[]; errors: UsageErr[] }

/** Clasifica una lectura. Invalida: raíz ausente, error de lectura de un proceso conocido distinto de «se fue»,
 * o la salida de una raíz. La salida de un descendiente solo se anota (su CPU queda en el padre si la recoge). */
export function judgeTick(t: Tick, roots: readonly Ident[]): { invalid?: string; exited: Ident[] } {
  const rk = new Set(roots.map(key));
  if (t.missingRoots.length) return { invalid: `raíz MCP ausente: ${t.missingRoots.map(key).join(",")}`, exited: [] };
  const exited: Ident[] = [];
  for (const e of t.errors) {
    if (e.code === "gone" && !rk.has(key(e))) exited.push({ pid: e.pid, startUs: e.startUs });
    else return { invalid: `proceso conocido ilegible ${key(e)}: ${e.code}/${e.errno}`, exited };
  }
  const u = new Set(t.usage.map(key)), gone = new Set(exited.map(key));
  const lost = t.members.filter((m) => !u.has(key(m)) && !gone.has(key(m)));
  if (lost.length) return { invalid: `muestra ausente de un proceso conocido: ${lost.map(key).join(",")}`, exited };
  return { exited };
}

export interface WindowStat { median: number; min: number; max: number }
const med = (xs: readonly number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
const st = (xs: number[]): WindowStat => ({ median: med(xs), min: Math.min(...xs), max: Math.max(...xs) });
const cpuOf = (u: FullUsage, root: boolean) => u.userNs + u.systemNs + (root ? (u.childUserNs ?? 0) + (u.childSystemNs ?? 0) : 0);

export type WindowResult =
  | { ok: true; rssMiB: WindowStat; footprintMiB: WindowStat; cpuSecondsCumulative: number; cpuSecondsWindow: number; processes: number; exitedDescendants: string[]; ticks: number }
  | { ok: false; reason: string };

/** Ventana fija tras el asentamiento. CPU acumulada = desde el spawn hasta la última lectura (propia de cada miembro
 * vivo + hijos recogidos por cada raíz); CPU de ventana = diferencia entre la primera y la última lectura. */
export function reduceWindow(ticks: readonly Tick[], roots: readonly Ident[], intervalMs: number): WindowResult {
  if (ticks.length < 2) return { ok: false, reason: "menos de dos lecturas en la ventana" };
  const rk = new Set(roots.map(key)), rss: number[] = [], fp: number[] = [], exitedAll = new Set<string>();
  const cpu = (t: Tick) => t.usage.reduce((n, u) => n + cpuOf(u, rk.has(key(u))), 0) / 1e9;
  for (let i = 0; i < ticks.length; i++) {
    const t = ticks[i]!, j = judgeTick(t, roots);
    if (j.invalid) return { ok: false, reason: `lectura ${i}: ${j.invalid}` };
    for (const e of j.exited) exitedAll.add(key(e));
    if (i && t.atMs - ticks[i - 1]!.atMs > intervalMs * 2) return { ok: false, reason: `hueco de muestreo en la lectura ${i}` };
    rss.push(t.usage.reduce((n, u) => n + u.resident, 0) / MiB);
    fp.push(t.usage.reduce((n, u) => n + u.footprint, 0) / MiB);
  }
  const last = ticks.at(-1)!;
  return { ok: true, rssMiB: st(rss), footprintMiB: st(fp), cpuSecondsCumulative: cpu(last), cpuSecondsWindow: cpu(last) - cpu(ticks[0]!), processes: Math.max(...ticks.map((t) => t.members.length)), exitedDescendants: [...exitedAll], ticks: ticks.length };
}

// ── Orden y reintentos ─────────────────────────────────────────────────────────────────────────
export interface Cell { arm: string; clients: number }
export interface McpSlot extends Cell { round: number; warmup: boolean }
export const MCP_RUNS = { warmup: 1, reps: 10, clients: [1, 5], settleMs: 2000, windowMs: 5000, intervalMs: 100, maxRetries: 3, workTimeoutMs: 30_000 } as const;

function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/** Rondas con un calentamiento; en cada ronda las cantidades de clientes se barajan y los brazos alternan (ABBA). */
export function mcpSchedule(arms: readonly string[], seed: number, reps: number = MCP_RUNS.reps, clients: readonly number[] = MCP_RUNS.clients): McpSlot[] {
  const next = rng(seed), out: McpSlot[] = [];
  for (let round = 0; round < MCP_RUNS.warmup + reps; round++) {
    const cs = [...clients];
    for (let i = cs.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [cs[i], cs[j]] = [cs[j]!, cs[i]!]; }
    const pair = round % 2 ? [...arms].reverse() : arms;
    for (const c of cs) for (const arm of pair) out.push({ arm, clients: c, round, warmup: round < MCP_RUNS.warmup });
  }
  return out;
}

export interface McpEntry extends McpSlot { attempt: number; valid: boolean; reasons: string[]; metrics: Record<string, number> }
/** Una ranura inválida se repite en el acto hasta `maxRetries` veces; después la ranura queda como hueco declarado. */
export const shouldRetry = (attempt: number, valid: boolean) => !valid && attempt < MCP_RUNS.maxRetries;

export interface McpCellSummary { arm: string; clients: number; n: number; missing: number; metrics: Record<string, WindowStat> }
/** Medianas y rangos por celda con corridas válidas no de calentamiento; `missing` cuenta ranuras sin ninguna válida.
 * `complete` solo si ninguna celda tiene huecos: nunca se da por buena una muestra incompleta. */
export function summarizeMcp(entries: readonly McpEntry[], slots: readonly McpSlot[]): { complete: boolean; cells: McpCellSummary[] } {
  const cells: McpCellSummary[] = [];
  const ids = [...new Set(slots.map((s) => `${s.arm}\u0000${s.clients}`))];
  for (const id of ids) {
    const [arm, c] = id.split("\u0000"), clients = Number(c);
    const ok = entries.filter((e) => e.valid && !e.warmup && e.arm === arm && e.clients === clients);
    const planned = slots.filter((s) => !s.warmup && s.arm === arm && s.clients === clients);
    const missing = planned.filter((s) => !ok.some((e) => e.round === s.round)).length;
    const names = [...new Set(ok.flatMap((e) => Object.keys(e.metrics)))].sort();
    const metrics: Record<string, WindowStat> = {};
    for (const n of names) { const xs = ok.map((e) => e.metrics[n]).filter((x): x is number => Number.isFinite(x)); if (xs.length) metrics[n] = st(xs); }
    cells.push({ arm: arm!, clients, n: ok.length, missing, metrics });
  }
  return { complete: cells.every((c) => c.missing === 0), cells };
}

// ── Brazos ─────────────────────────────────────────────────────────────────────────────────────
/** `--arm nombre=app:<.app>` (lanzamiento del manifiesto) o `--arm nombre=exec:<archivo>` con `--arm-arg nombre=<arg>`
 * repetible (p. ej. un backend compartido con `--mcp`) y `--arm-env nombre=CLAVE=valor`. */
export interface ArmArg { name: string; kind: "app" | "exec"; path: string; args: string[]; env: Record<string, string> }
export interface McpArgs { arms: ArmArg[]; out: string; seed: number; reps: number; clients: number[]; execute: boolean; phase?: string; v7: string; reapStale: boolean;
  /** `current`: el primer `--arm` es el Node de reserva y el segundo D, del mismo árbol (`checkCurrentPair`). */
  mode?: "current" }
export function parseMcpArgs(argv: readonly string[], d: { out: string; v7: string }): McpArgs {
  const o: McpArgs = { arms: [], out: d.out, seed: 20261231, reps: MCP_RUNS.reps, clients: [...MCP_RUNS.clients], execute: false, v7: d.v7, reapStale: false };
  const arm = (n: string) => { const a = o.arms.find((x) => x.name === n); if (!a) throw new Error(`brazo desconocido ${n} (declara antes --arm)`); return a; };
  const split = (s: string, flag: string) => { const i = s.indexOf("="); if (i <= 0) throw new Error(`${flag} nombre=valor`); return [s.slice(0, i), s.slice(i + 1)] as const; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!, v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${a} sin valor`); return x; };
    if (a === "--arm") {
      const [name, spec] = split(v(), a), m = /^(app|exec):(.+)$/.exec(spec);
      if (!m || !/^[a-z][a-z0-9-]{0,31}$/.test(name) || o.arms.some((x) => x.name === name)) throw new Error("--arm nombre=app:<ruta>|exec:<ruta> (nombre único en minúsculas)");
      if (!m[2]!.startsWith("/")) throw new Error("--arm: ruta absoluta");
      o.arms.push({ name, kind: m[1] as "app" | "exec", path: m[2]!, args: [], env: {} });
    } else if (a === "--arm-arg") { const [n, x] = split(v(), a); const t = arm(n); if (t.kind !== "exec") throw new Error("--arm-arg solo con exec:"); t.args.push(x); }
    else if (a === "--arm-env") { const [n, kv] = split(v(), a); const [k, x] = split(kv, a); if (!/^[A-Z][A-Z0-9_]*$/.test(k)) throw new Error("--arm-env: clave inválida"); arm(n).env[k] = x; }
    else if (a === "--out") o.out = v();
    else if (a === "--seed") { o.seed = Number(v()); if (!Number.isSafeInteger(o.seed)) throw new Error("--seed entero"); }
    else if (a === "--reps") { o.reps = Number(v()); if (!Number.isInteger(o.reps) || o.reps < 1 || o.reps > 50) throw new Error("--reps 1..50"); }
    else if (a === "--clients") { o.clients = v().split(",").map(Number); if (!o.clients.length || o.clients.some((c) => !Number.isInteger(c) || c < 1 || c > 8)) throw new Error("--clients 1..8"); }
    else if (a === "--phase") o.phase = v();
    else if (a === "--mode") { if (v() !== "current") throw new Error("--mode current (sin él, contrato histórico)"); o.mode = "current"; }
    else if (a === "--v7") o.v7 = v();
    else if (a === "--execute") o.execute = true;
    else if (a === "--reap-stale") o.reapStale = true;
    else throw new Error(`argumento desconocido: ${a}`);
  }
  if (o.arms.length !== 2) throw new Error("hacen falta exactamente dos --arm (base y candidato)");
  if (o.mode === "current" && (o.phase || o.arms.some((x) => x.kind !== "app"))) throw new Error("--mode current: dos --arm app: (Node de reserva y D) y sin --phase");
  return o;
}
