/** Carga en solo lectura de la herramienta v7 desde su worktree, SOLO tras `verifyV7` (cada archivo = su blob en el
 * commit fijado). Import dinámico: este repo compila sin el otro worktree, y no se copia su código. Los tipos son la
 * parte mínima que usa el banco; si v7 cambiara, el hash fijado lo detecta antes de cargar. */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyV7 } from "./plan.ts";
import { coveredHelpersOf, type CoveredHelpers } from "./coveredCollector.ts";

export interface Ident { pid: number; startUs: number }
export interface ProcEntry { pid: number; ppid: number; startUs: number; uid: number; comm: string; path: string | { errno: number } }
export interface Usage { pid: number; startUs: number; footprint: number; resident: number; userNs: number; systemNs: number }
export interface TickRead { seq: number; monoNs: number; procs: ProcEntry[]; usage: Usage[]; errors: Array<{ pid: number; startUs: number; code: string; errno: number }> }
export interface NativeSampler { tick(members: readonly Ident[]): Promise<TickRead>; coalitions(members: readonly Ident[]): Promise<unknown>; close(graceMs?: number): Promise<void> }
/** `unknown` solo aparece con `tolerateUnknown`; sin él, una ambigüedad devuelve `ok: false`. */
export type NativeAttribution = { ok: true; members: Array<Ident & { via: string }>; unknown?: ProcEntry[] } | { ok: false; reason: string; pids?: number[] };
export interface GateWindowResult {
  valid: boolean; reasons: string[]; incomplete: string[]; ticks: number; windowNs: number; unknown: unknown[];
  physFootprintBytes?: { median: number; peak: number; medianUpper: number | null; affectedTicks: number[] };
  residentBytes?: { median: number; peak: number };
  gate: { status: string; physFootprintMedianMiB?: number; physFootprintMedianUpperMiB?: number | null; cpuSeconds?: number; cpuSecondsUpper?: number; unknownCount?: number };
  [k: string]: unknown;
}
export interface GuardSample { atMs: number; lock: string; phase?: "pre" | "run"; visible?: boolean; focused?: boolean; pending?: boolean }
export interface GateCommand { scenario: string; nonce: string; windowMs: number; text: string; settleMs: number; [k: string]: unknown }
export interface GateMark { action: string; startMs: number; endMs: number; ok: boolean; evidence: Record<string, unknown> }
export interface GateReport { nonce: string; stage: string; env?: { w: number; h: number; dpr: number; outerW: number; outerH: number; vis: string; focus: boolean }; marks?: GateMark[]; invalid: string[]; typed?: string; t0Epoch?: number; ready?: unknown }
export interface Expect { innerWidth: number; innerHeight: number; dpr: number }

export interface V7 {
  root: string;
  sampler: { buildHelper(outDir?: string): string; startNativeSampler(helper: string, timeoutMs?: number): NativeSampler; attributeTable(rootPid: number, rootStartUs: number, procs: readonly ProcEntry[], uid: number, collector?: Ident, opts?: { tolerateUnknown?: boolean; known?: ReadonlyArray<Ident & { via: string }> }): NativeAttribution };
  collector: { sampleGateWindow(s: Pick<NativeSampler, "tick" | "coalitions">, o: Record<string, unknown>): Promise<GateWindowResult> };
  platform: { readLockState(): string; readLockStateAsync(): Promise<string>; visibilityOf(env: GateReport["env"], msSinceReady: number | undefined): Partial<GuardSample>; guardVerdict(s: GuardSample): string | undefined; GUARD_INTERVAL: { minMs: number; maxMs: number }; mayTerminate(id: Ident & { path: string }, table: readonly ProcEntry[]): boolean; acquireBenchLock(file?: string): { release(): void } };
  scenario: { gateCommand(id: string, sink: "cdp", nonce: string, expect: Expect): GateCommand | { missing: string }; gateDriverJs(cmd: GateCommand): string; startOverCdp(page: { send(m: string, p?: Record<string, unknown>): Promise<Record<string, unknown>> }, nonce: string): Promise<boolean>; finalReport(r: GateReport[]): GateReport | null };
  run: { launchArgs(app: string, env: Record<string, string>, stdout: string, stderr: string, extra: readonly string[], doc?: string): string[]; pickRoot(procs: readonly ProcEntry[], exe: string, after: number): (Ident & { path: string }) | undefined | "ambiguous"; ancestorChain(procs: readonly ProcEntry[], pid: number): Ident[]; receiptFrom(cmd: GateCommand, r: GateReport | null, saved: string | undefined, env?: unknown): { checks: Record<string, boolean>; invalid: string[]; refused?: string }; fixtureDocProof(entries: readonly string[], saved: string | undefined, fixture: { cards: number; nodes: number }): { problems: string[] }; identityOf(r: GateReport, fixture: string): { problems: string[] }; countNodes(doc: unknown): number };
  fixtures: { makeDoc(cards: number, seed?: number): unknown };
  /** Ayudantes v7 para `sampleCoveredWindow` (solo modo cubierto); los demás modos no los usan. */
  covered: CoveredHelpers;
}

export async function loadV7(root: string): Promise<V7> {
  const pin = verifyV7(root);
  if (pin.problems.length) throw new Error(`herramienta v7 no fijada: ${pin.problems.join("; ")}`);
  const m = (p: string) => import(pathToFileURL(join(root, p)).href);
  const [sampler, collector, platform, scenario, run, fixtures, probe, contract] = await Promise.all([
    m("scripts/bench/electrobun/nativeSampler.ts"), m("scripts/bench/electrobun/gateCollector.ts"), m("scripts/bench/electrobun/gatePlatform.ts"),
    m("scripts/bench/electrobun/gateScenario.ts"), m("scripts/bench/electrobun/gateRun.ts"), m("scripts/bench/fixtures.ts"),
    m("scripts/bench/electrobun/launchServicesProbe.ts"), m("scripts/bench/electrobun/contract.ts"),
  ]);
  return { root, sampler, collector, platform, scenario, run, fixtures, covered: coveredHelpersOf({ sampler, probe, contract }) } as V7;
}
