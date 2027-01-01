/** Banco Electron+Node (base exacta) frente a Electron Nightly con Bun (fase A: MCP Bun; fase B: servidor y MCP Bun).
 *   npx tsx scripts/bench/nightly-bun/run.ts --phase A --candidate <.app> [--stage quick|final] [--only a,b]       # plan, sin lanzar
 *   … --execute --expect 1440x872@2                                                                              # mide
 *   … --mode current --baseline <Node de reserva .app> --candidate <D .app> [--execute …]                        # código actual
 *   … --mode current … --focus emulated --window 80,80,1440x900 [--execute …]                                    # enmienda 2027-01-01
 *   … --mode current … --focus covered --window 80,80,1440x900 [--execute …]                                     # comparación relativa, ventana posiblemente cubierta
 * `--mode current` compara dos builds del mismo árbol limpio (commit, fuentes, editor y Electron idénticos; manifiestos
 * exactos B-Node y D) y añade el arranque desde copia nueva. El modo histórico (base 4885001c) no cambia.
 * Candado: directorio `/tmp/jav-bench.lock` (`scripts/benchmark/benchLock.ts`); el de archivo de v7 va dentro. Cada
 * lote dura < 45 min: al no caber otra corrida se detiene, libera y se reanuda desde el mismo registro.
 * Sin `--execute` solo planifica y verifica en solo lectura. Con `--execute`: candado de banco, ayudante nativo v7,
 * corridas interleavadas con registro reanudable en `<out>/<planHash>/ledger.jsonl` y `summary.json`. `final` exige
 * el resumen `quick` de los mismos artefactos y fase. Detalle: docs/research/nightly-bun-measurement-contract.md
 */
import { coveredGain } from "./coveredCollector.ts";
import { median } from "./measure.ts";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { holdBenchLocks } from "../../benchmark/benchLock.ts";
import { BASELINE_COMMIT, BATCH, CONTRACT_VERSION, COVERED_AMENDMENT, CURRENT_CONTRACT_VERSION, CURRENT_COVERED_CONTRACT_VERSION, currentCoveredContractDigest, CURRENT_FOCUS_CONTRACT_VERSION, FOCUS_AMENDMENT, RUNS, contractDigest, currentContractDigest, currentFocusContractDigest, scenariosFor } from "./contract.ts";
import { driftOf, freezeInputs, pinFreeze, type Freeze } from "./freeze.ts";
import { checkBaseline, checkCandidate, checkCurrentPair, readIdentity, type ArmSpec } from "./manifest.ts";
import { acceptedPairEntries, pairVerdicts, summarize, type LedgerEntry } from "./measure.ts";
import { nextPairSlots, packageSize, parseArgs, readLock, schedule, sha256, verifyV7, type Args, type Slot } from "./plan.ts";

/** Raíz de la herramienta v7 fijada: `--v7` explícito manda; si no, `JAV_BENCH_V7_ROOT` o `.factory/electrobun-v7`. */
export const V7_ROOT = resolve(process.env.JAV_BENCH_V7_ROOT || ".factory/electrobun-v7");
export const BASELINE_APP = join(V7_ROOT, ".factory/electrobun-baseline", BASELINE_COMMIT, "Jav Design Nightly.app");

export function parseExpect(v: string) {
  const m = /^(\d{3,4})x(\d{3,4})@([12](?:\.\d+)?)$/.exec(v);
  if (!m) throw new Error("--expect ANCHOxALTO@DPR (área de dibujo medida, p. ej. 1440x872@2)");
  return { innerWidth: Number(m[1]), innerHeight: Number(m[2]), dpr: Number(m[3]) };
}

/** Huella del plan: contrato + artefactos + fase + etapa + semilla + filtro. El registro de otra huella no se mezcla. */
export type Expect = ReturnType<typeof parseExpect>;
/** El modo histórico conserva exactamente su fórmula para seguir encontrando los registros ya guardados. */
/** Con `--focus emulated` la huella usa el contrato de la enmienda y la ventana pedida: nunca coincide con un registro
 * de foco nativo, así que no se puede reanudar ni mezclar. Sin ella, la fórmula es byte a byte la anterior. */
export const planHash = (a: Pick<Args, "stage" | "phase" | "seed" | "only"> & { mode?: Args["mode"]; focus?: Args["focus"]; window?: Args["window"] }, baseBuild: string, candBuild: string, expect: Expect | undefined, stage = a.stage) =>
  a.mode === "current" && a.focus === "covered"
    ? sha256(JSON.stringify({ mode: "current", focus: COVERED_AMENDMENT.label, c: currentCoveredContractDigest(), baseBuild, candBuild, stage, seed: a.seed, only: a.only ?? null, expect: expect ?? null, window: a.window ?? null })).slice(0, 16)
  : a.mode === "current" && a.focus === "emulated"
    ? sha256(JSON.stringify({ mode: "current", focus: FOCUS_AMENDMENT.label, c: currentFocusContractDigest(), baseBuild, candBuild, stage, seed: a.seed, only: a.only ?? null, expect: expect ?? null, window: a.window ?? null })).slice(0, 16)
  : a.mode === "current"
    ? sha256(JSON.stringify({ mode: "current", c: currentContractDigest(), baseBuild, candBuild, stage, seed: a.seed, only: a.only ?? null, expect: expect ?? null })).slice(0, 16)
    : sha256(JSON.stringify({ c: contractDigest(), baseBuild, candBuild, phase: a.phase, stage, seed: a.seed, only: a.only ?? null, expect: expect ?? null })).slice(0, 16);

/** Antes de cada corrida: ¿cabe otra dentro de la propiedad del candado? Puro. */
export const fitsBatch = (remainingMs: number) => remainingMs >= BATCH.slotBudgetMs;

/** Una etapa está completa si cada celda planificada (brazo × escenario) tiene al menos los calentamientos y las
 * repeticiones válidas del contrato. Un resumen incompleto nunca habilita `final`. Puro. */
export function completeness(order: readonly Slot[], ledger: readonly LedgerEntry[], reps: number): { complete: boolean; missing: string[] } {
  const cells = new Set(order.map((s) => `${s.arm}/${s.scenario}`)), missing: string[] = [];
  for (const c of cells) {
    const [arm, scenario] = c.split("/");
    const of = (warmup: boolean) => ledger.filter((e) => e.valid && e.arm === arm && e.scenario === scenario && e.warmup === warmup).length;
    if (of(true) < RUNS.warmupPerCell) missing.push(`${c}: calentamientos ${of(true)}/${RUNS.warmupPerCell}`);
    if (of(false) < reps) missing.push(`${c}: repeticiones ${of(false)}/${reps}`);
  }
  return { complete: missing.length === 0, missing };
}

/** caffeinate propio, con plazo y ligado a este proceso: se detiene solo si el banco muere. */
export function caffeinateArgs(pid: number, seconds: number): string[] {
  if (!Number.isInteger(pid) || pid <= 1 || !Number.isInteger(seconds) || seconds <= 0 || seconds > 6 * 3600) throw new Error("caffeinate: argumentos inválidos");
  return ["-d", "-i", "-m", "-s", "-u", "-t", String(seconds), "-w", String(pid)];
}

/** Reintentos: una corrida inválida se repite al final, hasta `maxRetriesPerRun` por corrida. Puro. */
export function nextSlots(order: readonly Slot[], ledger: readonly LedgerEntry[]): Array<{ slot: Slot; index: number }> {
  const done = new Set(ledger.map((e) => e.slot));
  const pending = order.map((slot, index) => ({ slot, index })).filter((x) => !done.has(x.index));
  const invalid = new Map<string, number>();
  for (const e of ledger) if (!e.valid) invalid.set(`${e.arm}/${e.scenario}/${e.warmup}/${e.round}`, (invalid.get(`${e.arm}/${e.scenario}/${e.warmup}/${e.round}`) ?? 0) + 1);
  const retries: Array<{ slot: Slot; index: number }> = [];
  let next = order.length + ledger.filter((e) => e.slot >= order.length).length;
  for (const e of ledger) {
    if (e.valid) continue;
    const k = `${e.arm}/${e.scenario}/${e.warmup}/${e.round}`, retried = ledger.some((x) => x.slot > e.slot && x.arm === e.arm && x.scenario === e.scenario && x.warmup === e.warmup && x.round === e.round);
    if (!retried && (invalid.get(k) ?? 0) <= RUNS.maxRetriesPerRun) retries.push({ slot: { arm: e.arm, scenario: e.scenario, round: e.round, warmup: e.warmup }, index: next++ });
  }
  return [...pending, ...retries];
}

async function main() {
  const raw = process.argv.slice(2);
  const ei = raw.indexOf("--expect");
  const expect = ei >= 0 ? parseExpect(raw[ei + 1] ?? "") : undefined;
  const a = parseArgs(ei >= 0 ? [...raw.slice(0, ei), ...raw.slice(ei + 2)] : raw, { baseline: BASELINE_APP, out: join(process.cwd(), ".factory/nightly-bun"), v7: V7_ROOT });
  const baseId = readIdentity(a.baseline), candId = a.candidate ? readIdentity(a.candidate) : null;
  let base: { arm?: ArmSpec; problems: string[] }, cand: { arm?: ArmSpec; problems: string[] };
  if (a.mode === "current") {
    const pair = checkCurrentPair({ app: a.baseline, id: baseId }, { app: a.candidate!, id: candId });
    base = { arm: pair.baseline, problems: pair.problems }; cand = { arm: pair.candidate, problems: [] };
  } else {
    base = checkBaseline(a.baseline, baseId);
    cand = a.candidate ? checkCandidate(a.candidate, candId, baseId, a.phase) : { problems: ["candidato ausente"] };
  }
  const v7 = verifyV7(a.v7), lock = readLock(), order = schedule(a.stage, a.seed, a.only, a.mode);
  const problems = [...base.problems, ...cand.problems, ...v7.problems, ...(lock === "unlocked" ? [] : [`pantalla ${lock}`])];
  const hash = planHash(a, baseId?.buildId ?? "-", candId?.buildId ?? "-", expect);
  const dir = join(a.out, hash);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const plan = {
    mode: a.mode,
    focus: a.focus === "covered" ? { label: COVERED_AMENDMENT.label, amendment: COVERED_AMENDMENT, window: a.window, nativeFocus: COVERED_AMENDMENT.nativeFocus }
      : a.focus === "emulated" ? { label: FOCUS_AMENDMENT.label, amendment: FOCUS_AMENDMENT, window: a.window, nativeFocus: FOCUS_AMENDMENT.nativeFocus } : { label: "native" },
    contract: a.mode === "current" && a.focus === "covered" ? { version: CURRENT_CONTRACT_VERSION, coveredVersion: CURRENT_COVERED_CONTRACT_VERSION, digest: currentCoveredContractDigest() }
      : a.mode === "current" && a.focus === "emulated" ? { version: CURRENT_CONTRACT_VERSION, focusVersion: CURRENT_FOCUS_CONTRACT_VERSION, digest: currentFocusContractDigest() }
      : a.mode === "current" ? { version: CURRENT_CONTRACT_VERSION, digest: currentContractDigest() } : { version: CONTRACT_VERSION, digest: contractDigest() }, stage: a.stage, phase: a.phase ?? null, seed: a.seed, only: a.only ?? null, slots: order.length, order,
    baseline: { app: a.baseline, identity: baseId, runtime: base.arm?.runtime ?? null, size: baseId ? packageSize(a.baseline) : null },
    candidate: a.candidate ? { app: a.candidate, identity: candId, runtime: cand.arm?.runtime ?? null, size: candId ? packageSize(a.candidate) : null } : null,
    v7, lock, problems,
  };
  writeFileSync(join(dir, "plan.json"), JSON.stringify(plan, null, 2), { mode: 0o600 });
  const focusLabel = a.focus === "covered" ? COVERED_AMENDMENT.label : a.focus === "emulated" ? FOCUS_AMENDMENT.label : undefined;
  console.log(`plan ${a.mode}${focusLabel ? ` (${focusLabel})` : ""} ${a.stage} fase ${a.phase ?? "?"}: ${order.length} corridas · base ${base.problems.length ? "✗" : "✓"} · candidato ${cand.problems.length ? "✗" : "✓"} · v7 ${v7.problems.length ? "✗" : "✓"} · pantalla ${lock} → ${dir}`);
  for (const p of problems) console.log(`  - ${p}`);
  if (!a.execute) return;
  if (problems.length) { console.error("--execute rechazado: resuelve los problemas del plan"); process.exit(2); }
  if (!expect) { console.error("--execute exige --expect ANCHOxALTO@DPR"); process.exit(2); }
  if (a.stage === "final" && a.focus !== "covered") {
    const f = join(a.out, planHash(a, baseId!.buildId, candId!.buildId, expect, "quick"), "summary.json");
    const q = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) as { complete?: unknown } : undefined;
    if (q?.complete !== true) { console.error("final exige antes un resumen quick COMPLETO de los mismos artefactos, fase, semilla y geometría"); process.exit(2); }
  }

  const { loadV7 } = await import("./v7.ts"), { runSlot } = await import("./exec.ts");
  const tool = await loadV7(a.v7);
  // Candado exterior (directorio) y el de v7 dentro, antes de cualquier proceso; ocupado = no se arranca ninguna carga.
  let locks: ReturnType<typeof holdBenchLocks>;
  try { locks = holdBenchLocks(process.env.JAV_BENCH_THREAD ?? `nightly-bun:${hash}`, (f) => tool.platform.acquireBenchLock(f), { maxHoldMs: BATCH.maxHoldMs }); }
  catch (e) { console.error((e as Error).message); process.exit(3); }
  let survivors = 0;
  const releaseLocks = () => { const kept = locks.settle(survivors); if (kept) console.error(kept); };
  const outer = locks.outer;
  // Código actual: contenido de paquetes, fuentes y v7 congelados; reanudar o medir con deriva se rechaza.
  const freezeOf = () => freezeInputs({ baseline: a.baseline, candidate: a.candidate! }, process.cwd(), a.v7);
  let frozen: Freeze | undefined;
  if (a.mode === "current") {
    try { frozen = freezeOf(); const p = pinFreeze(join(dir, "freeze.json"), frozen); if (p.length) throw new Error(p.join("; ")); }
    catch (e) { releaseLocks(); console.error((e as Error).message); process.exit(2); }
  }
  const stop = new AbortController();
  for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { console.error(`${s}: cerrando la corrida en curso…`); stop.abort(); });
  let caffeinate: ReturnType<typeof spawn>, sampler: Awaited<ReturnType<typeof tool.sampler.startNativeSampler>>;
  try {
  caffeinate = spawn("/usr/bin/caffeinate", caffeinateArgs(process.pid, Math.min(6 * 3600, Math.ceil(order.length * 3 * 240))), { stdio: "ignore" });
  caffeinate.on("error", (e) => { console.error(`caffeinate: ${e.message}`); stop.abort(); });
  sampler = tool.sampler.startNativeSampler(tool.sampler.buildHelper(join(process.cwd(), ".factory", "bench")));
  } catch (e) { if (caffeinate! && caffeinate.exitCode === null) caffeinate.kill("SIGTERM"); releaseLocks(); throw e; }
  const ledgerFile = join(dir, "ledger.jsonl"), rawDir = join(dir, "raw");
  mkdirSync(rawDir, { recursive: true, mode: 0o700 });
  const read = (): LedgerEntry[] => existsSync(ledgerFile) ? readFileSync(ledgerFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as LedgerEntry) : [];
  const arms: Record<"baseline" | "candidate", ArmSpec> = { baseline: base.arm!, candidate: cand.arm! };
  let batchClosed = false;
  try {
    // Modo cubierto: pares completos; un par rechazado se repite entero y un brazo huérfano nunca cuenta.
    const covered = a.focus === "covered";
    const todoOf = (l: LedgerEntry[]): Array<{ slot: Slot; index: number; pair?: string }> => { if (!covered) return nextSlots(order, l); const v = pairVerdicts(l); return nextPairSlots(order, l, (id) => v.get(id)?.accepted === false); };
    for (let todo = todoOf(read()); todo.length && !stop.signal.aborted; todo = todoOf(read())) {
      if (!fitsBatch(outer.remainingMs())) { console.error(`lote cerrado: la siguiente corrida no cabe en la propiedad del candado (< 45 min); reanuda con la misma orden`); batchClosed = true; break; }
      const { slot, index, pair } = todo[0]!;
      // Hasta recibir el resultado con limpieza confirmada, una excepción deja la propiedad pendiente.
      survivors = 1;
      const e = await runSlot({ v7: tool, sampler, raw: rawDir, expect, stop: stop.signal, ...(a.focus !== "native" ? { focus: { window: a.window!, covered } } : {}), ...(pair ? { pair } : {}) }, arms[slot.arm], slot, index);
      survivors = e.leftovers ? 1 : 0;
      const drift = frozen ? driftOf(frozen, freezeOf()) : [];
      if (drift.length) { e.valid = false; e.reasons.push(...drift.map((d) => `deriva: ${d}`)); stop.abort(); }
      appendFileSync(ledgerFile, JSON.stringify(e) + "\n", { mode: 0o600 });
      console.log(`[${index}] ${slot.arm} ${slot.scenario}${slot.warmup ? " (calentamiento)" : ""}: ${e.valid ? "válida" : `inválida — ${e.reasons.join("; ")}`}`);
      if (e.leftovers) { console.error("quedan procesos propios vivos: no se lanzan más corridas (perfil conservado)"); stop.abort(); }
    }
  } finally {
    await sampler.close(); if (caffeinate.exitCode === null) caffeinate.kill("SIGTERM");
    releaseLocks();
  }
  const ledger = read();
  const minN = a.stage === "quick" ? RUNS.quickPerCell : RUNS.finalPerCell;
  const counted = a.focus === "covered" ? acceptedPairEntries(ledger) : ledger;
  const done = completeness(order, counted, minN);
  const resourceGain = a.focus === "covered" ? [...new Set(counted.map(e => e.scenario))].flatMap(scenario => {
    const b = counted.filter(e => e.scenario === scenario && e.arm === "baseline" && !e.warmup);
    const c = counted.filter(e => e.scenario === scenario && e.arm === "candidate" && !e.warmup);
    if (!b.length || !c.length || !b.every(e => Number.isFinite(e.metrics.footprintMedianMiB))) return [];
    const upper = c.map(e => e.accounting?.footprintMedianUpperMiB);
    return [{ scenario, memory: coveredGain({ nominal: median(b.map(e => e.metrics.footprintMedianMiB!)) }, { upper: upper.every(v => v != null && Number.isFinite(v)) ? median(upper as number[]) : null }) }];
  }) : undefined;
  const summary = { ...(resourceGain ? { resourceGain, resourceScope: "nominal changes are descriptive; incomplete upper bounds never establish a gain" } : {}), focus: focusLabel ?? "native", ...(a.focus !== "native" ? { nativeFocus: FOCUS_AMENDMENT.nativeFocus } : {}), ...(a.focus === "covered" ? { pairs: [...pairVerdicts(ledger).values()] } : {}), stage: a.stage, phase: a.phase, expect, minN, mode: a.mode, batchClosed, complete: done.complete && !stop.signal.aborted && !batchClosed, missing: done.missing, rows: summarize(counted, minN), scenarios: scenariosFor(a.mode).map((s) => s.id), packageBytes: { baseline: plan.baseline.size?.bytes, candidate: plan.candidate?.size?.bytes } };
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2), { mode: 0o600 });
  console.table(summary.rows.map((r) => ({ scenario: r.scenario, metric: r.metric, base: r.baseline?.median, cand: r.candidate?.median, n: `${r.baseline?.n ?? 0}/${r.candidate?.n ?? 0}`, change: r.change === null ? "—" : `${(r.change * 100).toFixed(1)} %` })));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => { console.error((e as Error).message); process.exit(1); });
