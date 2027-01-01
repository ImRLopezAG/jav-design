/** Parte pura y de solo lectura del banco Node frente a Bun: orden interleavado, argumentos, procedencia de
 * artefactos, tamaño de paquete y fijación de la herramienta v7. No lanza apps ni procesos salvo `git`/`ioreg` de lectura. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ARMS, RUNS, V7_REFERENCE, scenariosFor, type Arm, type FocusMode, type Phase } from "./contract.ts";
import { phaseOf } from "./manifest.ts";

export type Stage = "quick" | "final";
export interface Slot { arm: Arm; scenario: string; round: number; warmup: boolean }

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cada ronda tiene una corrida de cada celda en orden barajado; dentro de un escenario los dos brazos van seguidos
 * en orden alterno (ABBA), así ningún brazo se mide en bloque ni siempre primero. */
export type Mode = "historical" | "current";
export function schedule(stage: Stage, seed: number, only?: readonly string[], mode: Mode = "historical"): Slot[] {
  const reps = stage === "quick" ? RUNS.quickPerCell : RUNS.finalPerCell;
  const rounds = RUNS.warmupPerCell + reps;
  const next = rng(seed);
  const out: Slot[] = [];
  for (let round = 0; round < rounds; round++) {
    const ids = scenariosFor(mode).map((s) => s.id).filter((id) => !only || only.includes(id));
    for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [ids[i], ids[j]] = [ids[j]!, ids[i]!]; }
    const pair = round % 2 === 0 ? ARMS : ([...ARMS].reverse() as unknown as typeof ARMS);
    for (const scenario of ids) for (const arm of pair) out.push({ arm, scenario, round, warmup: round < RUNS.warmupPerCell });
  }
  return out;
}

export interface WindowBounds { x: number; y: number; width: number; height: number }
export function parseWindow(v: string): WindowBounds {
  const m = /^(-?\d{1,5}),(-?\d{1,5}),(\d{3,5})x(\d{3,5})$/.exec(v);
  if (!m) throw new Error("--window X,Y,ANCHOxALTO (ventana exterior en puntos, p. ej. 80,80,1440x900)");
  return { x: Number(m[1]), y: Number(m[2]), width: Number(m[3]), height: Number(m[4]) };
}
export interface Args { mode: Mode; stage: Stage; phase?: Phase; baseline: string; candidate?: string; out: string; v7: string; seed: number; execute: boolean; only?: string[]; focus: FocusMode; window?: WindowBounds }
export function parseArgs(argv: readonly string[], defaults: { baseline: string; out: string; v7: string }): Args {
  const o: Args = { mode: "historical", stage: "quick", baseline: defaults.baseline, out: defaults.out, v7: defaults.v7, seed: 20261231, execute: false, focus: "native" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!, v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${a} sin valor`); return x; };
    if (a === "--stage") { const s = v(); if (s !== "quick" && s !== "final") throw new Error("--stage quick|final"); o.stage = s; }
    else if (a === "--baseline") o.baseline = resolve(v());
    else if (a === "--candidate") o.candidate = resolve(v());
    else if (a === "--out") o.out = resolve(v());
    else if (a === "--seed") { o.seed = Number(v()); if (!Number.isSafeInteger(o.seed)) throw new Error("--seed entero"); }
    else if (a === "--phase") o.phase = phaseOf(v());
    else if (a === "--v7") o.v7 = resolve(v());
    else if (a === "--only") o.only = v().split(",");
    else if (a === "--execute") o.execute = true;
    else if (a === "--mode") { const m = v(); if (m !== "historical" && m !== "current") throw new Error("--mode historical|current"); o.mode = m; }
    else if (a === "--focus") { const f = v(); if (f !== "native" && f !== "emulated" && f !== "covered") throw new Error("--focus native|emulated|covered"); o.focus = f; }
    else if (a === "--window") o.window = parseWindow(v());
    else throw new Error(`argumento desconocido: ${a}`);
  }
  if (o.focus !== "native") {
    if (o.mode !== "current") throw new Error(`--focus ${o.focus} solo con --mode current (enmienda 2027-01-01)`);
    if (!o.window) throw new Error(`--focus ${o.focus} exige --window X,Y,ANCHOxALTO`);
  } else if (o.window) throw new Error("--window solo con --focus emulated|covered");
  for (const id of o.only ?? []) if (!scenariosFor(o.mode).some((s) => s.id === id)) throw new Error(`--only: escenario desconocido ${id}`);
  if (o.mode === "current") {
    if (o.phase) throw new Error("--mode current no usa --phase: los manifiestos exactos deciden");
    if (o.baseline === defaults.baseline || !o.candidate) throw new Error("--mode current exige --baseline (Node de reserva) y --candidate (D) explícitos");
  }
  if (o.execute && o.mode === "historical" && !o.phase) throw new Error("--execute exige --phase A|B");
  if (o.execute && !o.candidate) throw new Error("--execute exige --candidate");
  return o;
}

// ── Tamaño de paquete (estático, sin seguir enlaces) ───────────────────────────────────────────
export interface PackageSize { bytes: number; files: number; symlinks: number; byTop: Record<string, number> }
export function packageSize(app: string, fs = { lstatSync, readdirSync }): PackageSize {
  const out: PackageSize = { bytes: 0, files: 0, symlinks: 0, byTop: {} };
  const walk = (dir: string, top: string) => {
    for (const name of fs.readdirSync(dir)) {
      const p = join(dir, name), st = fs.lstatSync(p), t = top || name;
      if (st.isSymbolicLink()) { out.symlinks++; continue; }
      if (st.isDirectory()) walk(p, t);
      else if (st.isFile()) { out.files++; out.bytes += st.size; out.byTop[t] = (out.byTop[t] ?? 0) + st.size; }
    }
  };
  walk(join(app, "Contents"), "");
  return out;
}

// ── Herramienta v7 fijada ───────────────────────────────────────────────────────────────────────
export interface PinCheck { root: string; head: string | null; files: Array<{ path: string; sha256: string | null; matchesCommit: boolean }>; problems: string[] }
type Git = (args: string[]) => Buffer;
export const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** Compara cada archivo reutilizado del árbol de trabajo con su blob en el commit fijado (`git show`, solo lectura). */
export function verifyV7(root: string, git: Git = (args) => execFileSync("/usr/bin/git", ["-C", root, ...args], { timeout: 10_000 })): PinCheck {
  const problems: string[] = [];
  let head: string | null = null;
  try { head = git(["rev-parse", "HEAD"]).toString().trim(); } catch { problems.push("referencia v7 no es un repositorio git legible"); }
  try { git(["cat-file", "-e", `${V7_REFERENCE.commit}^{commit}`]); } catch { problems.push(`commit v7 ${V7_REFERENCE.commit} ausente`); }
  const files = V7_REFERENCE.files.map((path) => {
    let disk: string | null = null, blob: string | null = null;
    try { disk = sha256(readFileSync(join(root, path))); } catch { /* ausente */ }
    try { blob = sha256(git(["show", `${V7_REFERENCE.commit}:${path}`])); } catch { /* ausente */ }
    const matchesCommit = disk !== null && disk === blob;
    if (!matchesCommit) problems.push(`${path} difiere del commit fijado o falta`);
    return { path, sha256: disk, matchesCommit };
  });
  return { root, head, files, problems };
}

/** Bloqueo de pantalla, solo lectura (mismo criterio que v7 `parseIoregLock`). */
export function parseLock(out: string): "locked" | "unlocked" | "unknown" {
  const m = /"CGSSessionScreenIsLocked"\s*=\s*(Yes|No|1|0|true|false)/i.exec(out);
  if (m) return /^(yes|1|true)$/i.test(m[1]!) ? "locked" : "unlocked";
  if (/"kCGSSessionOnConsoleKey"\s*=\s*Yes/i.test(out)) return "unlocked";
  return "unknown";
}
export function readLock(): ReturnType<typeof parseLock> {
  try { return parseLock(execFileSync("/usr/sbin/ioreg", ["-n", "Root", "-d1"], { encoding: "utf8", timeout: 2000, env: { PATH: "/usr/bin:/bin:/usr/sbin" } })); } catch { return "unknown"; }
}

// ── Pares (enmienda «ventana posiblemente cubierta») ───────────────────────────────────────────
/** Una tarea de par: mismo escenario, ronda y calentamiento; `attempt` 0 es el orden original. */
export interface PairSlot { slot: Slot; index: number; pair: string }
export const pairKey = (s: Pick<Slot, "scenario" | "round" | "warmup">) => `${s.scenario}/${s.round}/${s.warmup ? "w" : "m"}`;
interface PairEntryLike { slot: number; arm: Arm; scenario: string; round: number; warmup: boolean; pair?: string }

/** Siguientes corridas en modo de pares. El orden planificado ya tiene los dos brazos seguidos (ABBA por ronda). Un par
 * rechazado (`rejected(pairId)`) se repite entero, en el mismo orden de brazos, hasta `maxRetries` veces; un brazo de
 * un intento anterior nunca se empareja con otro intento. Puro. */
export function nextPairSlots(order: readonly Slot[], ledger: readonly PairEntryLike[], rejected: (pairId: string) => boolean, maxRetries: number = RUNS.maxRetriesPerRun): PairSlot[] {
  const groups = new Map<string, Array<{ slot: Slot; index: number }>>();
  order.forEach((slot, index) => { const k = pairKey(slot); (groups.get(k) ?? groups.set(k, []).get(k)!).push({ slot, index }); });
  let next = Math.max(order.length, ...ledger.map((e) => e.slot + 1));
  const out: PairSlot[] = [];
  for (const [k, g] of groups) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const id = `${k}#${attempt}`, done = ledger.filter((e) => e.pair === id);
      const missing = g.filter(({ slot }) => !done.some((e) => e.arm === slot.arm));
      if (missing.length) {
        for (const m of missing) out.push({ slot: m.slot, index: attempt === 0 ? m.index : next++, pair: id });
        break;
      }
      if (!rejected(id)) break;
    }
  }
  return out;
}
