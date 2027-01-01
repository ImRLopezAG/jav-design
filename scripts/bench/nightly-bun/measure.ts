/** Reductores puros de las medidas propias del banco (arranque, guardado, MCP) y del resumen. Sin E/S. */
import type { Ident, Usage } from "./v7.ts";

const MiB = 1024 * 1024;
export const median = (xs: readonly number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };

// ── Arranque ───────────────────────────────────────────────────────────────────────────────────
/** Marcas en ms de reloj del banco. `launch` = antes de `open`; `root` = raíz vista en la tabla; `health` = primer 200
 * de /api/health; `page` = página del editor en CDP; `barrier` = informe «barrier/armed» del conductor v7 en Inicio. */
export interface StartupMarks { launch?: number; root?: number; health?: number; page?: number; barrier?: number }
export type StartupResult = { ok: true; rootMs: number; healthMs: number; pageMs: number; homeReadyMs: number } | { ok: false; reason: string };
export function reduceStartup(m: StartupMarks): StartupResult {
  const order = ["launch", "root", "health", "page", "barrier"] as const;
  for (const k of order) if (typeof m[k] !== "number" || !Number.isFinite(m[k])) return { ok: false, reason: `falta la marca ${k}` };
  if (m.root! < m.launch! || m.page! < m.root! || m.barrier! < m.page! || m.health! < m.root!) return { ok: false, reason: "marcas de arranque fuera de orden" };
  return { ok: true, rootMs: m.root! - m.launch!, healthMs: m.health! - m.launch!, pageMs: m.page! - m.launch!, homeReadyMs: m.barrier! - m.launch! };
}

// ── Guardado ───────────────────────────────────────────────────────────────────────────────────
/** Latencia del guardado: desde el final de `type` hasta que el `.jav` en disco contiene el texto (sondeo del banco). */
export type SaveResult = { ok: true; saveMs: number; ackMs: number } | { ok: false; reason: string };
export function reduceSave(typeEndEpoch: number | undefined, ackEndEpoch: number | undefined, diskSeenEpoch: number | undefined): SaveResult {
  if (![typeEndEpoch, ackEndEpoch, diskSeenEpoch].every((n) => typeof n === "number" && Number.isFinite(n))) return { ok: false, reason: "guardado sin marcas completas (tecleo, acuse o disco)" };
  if (diskSeenEpoch! < typeEndEpoch! || ackEndEpoch! < typeEndEpoch!) return { ok: false, reason: "guardado anterior al tecleo" };
  return { ok: true, saveMs: diskSeenEpoch! - typeEndEpoch!, ackMs: ackEndEpoch! - typeEndEpoch! };
}

// ── MCP ────────────────────────────────────────────────────────────────────────────────────────
/** Marco stdio del MCP: una línea JSON por mensaje. Devuelve los mensajes completos y el resto sin terminar. */
export function splitFrames(buf: string): { frames: Array<{ id?: number; result?: unknown; error?: unknown }>; rest: string } {
  const lines = buf.split("\n"), rest = lines.pop() ?? "";
  const frames: Array<{ id?: number; result?: unknown; error?: unknown }> = [];
  for (const l of lines) { if (!l.trim()) continue; try { frames.push(JSON.parse(l)); } catch { /* línea no JSON: el SDK solo escribe JSON por stdout */ throw new Error("MCP: salida no JSON por stdout"); } }
  return { frames, rest };
}
export const MCP_GET_STATE_CALLS = 10;
export const mcpRequests = (): string[] => [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "jav-bench", version: "1" } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  ...Array.from({ length: MCP_GET_STATE_CALLS }, (_, i) => ({ jsonrpc: "2.0", id: 2 + i, method: "tools/call", params: { name: "jav_get_state", arguments: {} } })),
].map((m) => JSON.stringify(m) + "\n");

/** Un cliente MCP: arranque = spawn → respuesta a initialize; `calls` = respuestas sin error a jav_get_state. */
export interface McpClientMarks { spawnAt: number; initAt?: number; callsOk: number; callErrors: number; exitedEarly?: string }
export type McpClientResult = { ok: true; initMs: number } | { ok: false; reason: string };
export function reduceMcpClient(c: McpClientMarks): McpClientResult {
  if (c.exitedEarly) return { ok: false, reason: `MCP salió antes de tiempo: ${c.exitedEarly}` };
  if (c.initAt === undefined || c.initAt < c.spawnAt) return { ok: false, reason: "MCP sin respuesta a initialize" };
  if (c.callErrors || c.callsOk !== MCP_GET_STATE_CALLS) return { ok: false, reason: `jav_get_state: ${c.callsOk}/${MCP_GET_STATE_CALLS} sin error` };
  return { ok: true, initMs: c.initAt - c.spawnAt };
}

/** Contabilidad positiva de los procesos MCP (hijos del banco + sus descendientes atribuidos). Falla cerrada: cualquier
 * ambigüedad, muestra ausente o cambio del conjunto invalida; no hay cotas de desconocidos aquí. */
export interface McpTick { atMs: number; members: Ident[]; usage: Usage[]; ambiguous: number; errors: number }
export type McpWindow = { ok: true; rssMiB: { median: number; peak: number }; footprintMiB: { median: number; peak: number }; processes: number; ticks: number } | { ok: false; reason: string };
export function reduceMcpWindow(ticks: readonly McpTick[], expectedRoots: number, intervalMs: number): McpWindow {
  if (ticks.length < 2) return { ok: false, reason: "menos de dos lecturas MCP" };
  const k = (p: Ident) => `${p.pid}@${p.startUs}`;
  const set0 = ticks[0]!.members.map(k).sort().join(",");
  const rss: number[] = [], fp: number[] = [];
  for (let i = 0; i < ticks.length; i++) {
    const t = ticks[i]!;
    if (t.ambiguous) return { ok: false, reason: `proceso ambiguo en la lectura MCP ${i}` };
    if (t.errors) return { ok: false, reason: `uso ilegible en la lectura MCP ${i}` };
    if (i && t.atMs - ticks[i - 1]!.atMs > intervalMs * 2) return { ok: false, reason: `hueco de muestreo MCP en ${i}` };
    if (t.members.length < expectedRoots) return { ok: false, reason: `faltan raíces MCP en ${i}` };
    if (t.members.map(k).sort().join(",") !== set0) return { ok: false, reason: `conjunto MCP cambió en ${i}` };
    const u = new Map(t.usage.map((x) => [k(x), x]));
    if (t.members.some((m) => !u.has(k(m)))) return { ok: false, reason: `muestra MCP ausente en ${i}` };
    rss.push(t.members.reduce((n, m) => n + u.get(k(m))!.resident, 0) / MiB);
    fp.push(t.members.reduce((n, m) => n + u.get(k(m))!.footprint, 0) / MiB);
  }
  return { ok: true, rssMiB: { median: median(rss), peak: Math.max(...rss) }, footprintMiB: { median: median(fp), peak: Math.max(...fp) }, processes: ticks[0]!.members.length, ticks: ticks.length };
}

// ── Resumen ────────────────────────────────────────────────────────────────────────────────────
export interface LedgerEntry { slot: number; round: number; arm: "baseline" | "candidate"; scenario: string; warmup: boolean; valid: boolean; reasons: string[]; metrics: Record<string, number>;
  /** Solo con la enmienda 2027-01-01: «focus emulated». Ausente = foco nativo (registros históricos). */
  focus?: "focus emulated" | "relative comparison, window possibly covered";
  /** Solo en modo cubierto: intento de par (`escenario/ronda/w|m#intento`) y evidencia comparada entre brazos. */
  pair?: string; pairEvidence?: PairEvidence;
  /** Modo cubierto: las métricas de una corrida inválida (p. ej. rAF lento) se conservan aquí, nunca en `metrics`. */
  retainedMetrics?: Record<string, number>;
  accounting?: { footprintMedianUpperMiB: number | null; cpuSecondsUpper: number | null; unknownCount: number } }
/** Estado observado de una corrida en modo cubierto: obstrucción nativa, ventana y actividad del renderer. */
export interface PairEvidence { obstruction: string[]; window: string; renderer: { visibility: string; rafOk: boolean; fps: number[] } }
export type PairVerdict = { pair: string; accepted: true } | { pair: string; accepted: false; reason: string };
export interface CellStat { n: number; median: number; min: number; max: number }
export interface SummaryRow { scenario: string; metric: string; baseline: CellStat | null; candidate: CellStat | null; change: number | null }
const stat = (xs: number[]): CellStat | null => xs.length ? { n: xs.length, median: median(xs), min: Math.min(...xs), max: Math.max(...xs) } : null;
/** Solo corridas válidas y no de calentamiento. `change` = (candidato − base) / base sobre medianas; null si falta una celda o n < mínimo. */
export function summarize(entries: readonly LedgerEntry[], minN: number): SummaryRow[] {
  if (new Set(entries.map((e) => e.focus ?? "native")).size > 1) throw new Error("registro con modos de foco mezclados: no se resume");
  const keys = new Map<string, Set<string>>();
  for (const e of entries) if (e.valid && !e.warmup) for (const m of Object.keys(e.metrics)) (keys.get(e.scenario) ?? keys.set(e.scenario, new Set()).get(e.scenario)!).add(m);
  const rows: SummaryRow[] = [];
  for (const [scenario, ms] of keys) for (const metric of [...ms].sort()) {
    const of = (arm: string) => stat(entries.filter((e) => e.valid && !e.warmup && e.arm === arm && e.scenario === scenario && Number.isFinite(e.metrics[metric])).map((e) => e.metrics[metric]!));
    const baseline = of("baseline"), candidate = of("candidate");
    const change = baseline && candidate && baseline.n >= minN && candidate.n >= minN && baseline.median !== 0 ? (candidate.median - baseline.median) / baseline.median : null;
    rows.push({ scenario, metric, baseline, candidate, change });
  }
  return rows;
}

// ── rAF (enmienda de foco) ───────────────────────────────────────────────────────────────────────
/** Marcas de `requestAnimationFrame` durante `probeMs`: ritmo normal = ≥ `minFps` y mediana de intervalo ≤ el tope. */
export type RafResult = { ok: true; fps: number; medianIntervalMs: number; maxIntervalMs: number } | { ok: false; reason: string };
export function rafVerdict(stamps: unknown, limits: { minFps: number; maxMedianIntervalMs: number; probeMs: number }): RafResult {
  if (!Array.isArray(stamps) || stamps.length < 2 || !stamps.every((x) => typeof x === "number" && Number.isFinite(x))) return { ok: false, reason: "rAF: sin marcas legibles" };
  const xs = stamps as number[], d: number[] = [];
  for (let i = 1; i < xs.length; i++) { if (xs[i]! < xs[i - 1]!) return { ok: false, reason: "rAF: marcas fuera de orden" }; d.push(xs[i]! - xs[i - 1]!); }
  const span = xs.at(-1)! - xs[0]!;
  if (span < limits.probeMs * 0.9) return { ok: false, reason: `rAF: sondeo corto (${Math.round(span)} ms)` };
  const fps = (d.length * 1000) / span, med = median(d);
  if (fps < limits.minFps || med > limits.maxMedianIntervalMs) return { ok: false, reason: `rAF lento: ${fps.toFixed(1)} fps, mediana ${med.toFixed(1)} ms` };
  return { ok: true, fps, medianIntervalMs: med, maxIntervalMs: Math.max(...d) };
}
/** Sondeo del renderer (texto fijo, sin datos interpolados salvo el número). */
export const rafProbeJs = (probeMs: number) => `new Promise((r) => { const t = []; let s; const f = (n) => { s ??= n; t.push(n); if (n - s < ${Math.trunc(probeMs)}) requestAnimationFrame(f); else r(t); }; requestAnimationFrame(f); })`;

// ── Pares (modo cubierto) ─────────────────────────────────────────────────────────────────────────
const evKey = (e: PairEvidence) => JSON.stringify({ o: [...e.obstruction].sort(), w: e.window, r: { visibility: e.renderer.visibility, rafOk: e.renderer.rafOk } });
/** Un par se acepta solo si sus dos brazos son válidos y tienen obstrucción, ventana y renderer idénticos; si no, se
 * rechazan los dos juntos. Un intento con un solo brazo no tiene veredicto todavía. Puro. */
export function pairVerdicts(entries: readonly LedgerEntry[]): Map<string, PairVerdict> {
  const by = new Map<string, LedgerEntry[]>();
  for (const e of entries) if (e.pair) (by.get(e.pair) ?? by.set(e.pair, []).get(e.pair)!).push(e);
  const out = new Map<string, PairVerdict>();
  for (const [pair, es] of by) {
    const b = es.filter((e) => e.arm === "baseline"), c = es.filter((e) => e.arm === "candidate");
    if (!b.length || !c.length) continue;
    const reject = (reason: string) => out.set(pair, { pair, accepted: false, reason });
    if (b.length > 1 || c.length > 1) { reject("brazo repetido en el mismo intento"); continue; }
    const [x, y] = [b[0]!, c[0]!];
    if (!x.valid || !y.valid) { reject(`brazo inválido: ${[!x.valid && "base", !y.valid && "candidato"].filter(Boolean).join(", ")}`); continue; }
    if (!x.pairEvidence || !y.pairEvidence) { reject("evidencia de par ausente"); continue; }
    if (JSON.stringify([...x.pairEvidence.obstruction].sort()) !== JSON.stringify([...y.pairEvidence.obstruction].sort())) { reject("obstrucción distinta entre brazos"); continue; }
    if (x.pairEvidence.window !== y.pairEvidence.window) { reject("geometría distinta entre brazos"); continue; }
    if (evKey(x.pairEvidence) !== evKey(y.pairEvidence)) { reject("actividad del renderer distinta entre brazos"); continue; }
    const xf = x.pairEvidence.renderer.fps, yf = y.pairEvidence.renderer.fps;
    if (!xf.length || xf.length !== yf.length || xf.some((n, i) => !Number.isFinite(n) || !Number.isFinite(yf[i]) || Math.abs(n - yf[i]!) / Math.max(n, yf[i]!) > 0.1)) { reject("ritmo rAF distinto entre brazos (>10%) o ausente"); continue; }
    out.set(pair, { pair, accepted: true });
  }
  return out;
}
/** Solo las entradas de pares aceptados: lo que cuentan `completeness` y `summarize` en modo cubierto. Puro. */
export function acceptedPairEntries(entries: readonly LedgerEntry[]): LedgerEntry[] {
  const v = pairVerdicts(entries);
  return entries.filter((e) => e.pair !== undefined && v.get(e.pair)?.accepted === true);
}
