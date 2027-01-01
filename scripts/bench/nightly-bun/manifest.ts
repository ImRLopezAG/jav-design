/** Detección de runtime por manifiesto (puro salvo `readIdentity`). Nunca se deducen procesos por suposición: el
 * candidato declara en `build-identity.json · runtime` lo que escribe `scripts/desktopBuild.ts · runtimeManifest`.
 * Dos esquemas exactos, rutas relativas a `Contents/Resources`:
 * - A (8a093c41): `{ server: "node", mcp: "bun"|"node", bun, mcpBinary: "server/jav-mcp"|"server/mcp.mjs" }`.
 * - B (3b8e8825): `{ server, mcp, handoff, bun, backendBinary, mcpBinary, mcpArgs }`, los tres runtimes iguales; con Bun
 *   un único `server/jav-backend` con modo en argv (`server|mcp|handoff|worker-host`) y `mcpArgs: ["mcp"]`; con Node
 *   `backendBinary: null`, `server/mcp.mjs` y `mcpArgs: []`.
 * El banco exige que coincida con la fase pedida explícitamente (`--phase`). */
import { lstatSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { BASELINE_BUILD_ID, BASELINE_COMMIT, BASELINE_ELECTRON, PHASES, type Phase, type Runtime } from "./contract.ts";

/** Espejo normalizado de `runtime`. `schema` dice qué forma exacta se leyó; `mcpArgs` van tras el binario (Bun). */
export interface RuntimeManifest { schema: "A" | "B" | "D"; server: Runtime; mcp: Runtime; bun: string | null; mcpBinary: string; mcpArgs: string[]; backendBinary: string | null }
/** Rutas fijas del empaquetado, relativas a Resources: fase A (`jav-mcp`), fase B (`jav-backend`) y el bundle de Node. */
export const MCP_BINARY = { bun: "server/jav-mcp", node: "server/mcp.mjs" } as const;
export const BACKEND_BINARY = "server/jav-backend";
export const BACKEND_NAME = "jav-backend";
const NODE_RUNTIME: RuntimeManifest = { schema: "A", server: "node", mcp: "node", bun: null, mcpBinary: MCP_BINARY.node, mcpArgs: [], backendBinary: null };
export interface BuildIdentity {
  schema: number; buildId: string; channel: string; sourceHash: string; commit: string; dirty: boolean; electron: string; node?: string;
  hashes?: { main?: string; server?: string; editor?: string };
  /** Manifiesto crudo tal como está en disco; solo `parseRuntime` lo interpreta. */
  runtime?: Record<string, unknown>;
}

export function readIdentity(app: string): BuildIdentity | null {
  try { return JSON.parse(readFileSync(join(app, "Contents", "Resources", "build-identity.json"), "utf8")) as BuildIdentity; } catch { return null; }
}

const BUN_RE = /^\d+\.\d+\.\d+$/;
export function parseRuntime(m: unknown): { runtime?: RuntimeManifest; problems: string[] } {
  if (!m || typeof m !== "object") return { problems: ["sin manifiesto runtime en build-identity.json"] };
  const r = m as Record<string, unknown>, problems: string[] = [];
  const keys = Object.keys(r).sort().join(",");
  if (keys === "bun,mcp,mcpBinary,server") {
    if (r.server !== "node") problems.push(`runtime.server ${JSON.stringify(r.server)}: el esquema A solo admite "node"`);
    if (r.mcp !== "node" && r.mcp !== "bun") problems.push(`runtime.mcp ilegible: ${JSON.stringify(r.mcp)}`);
    else {
      if (r.mcpBinary !== MCP_BINARY[r.mcp]) problems.push(`runtime.mcpBinary ${JSON.stringify(r.mcpBinary)} ≠ ${MCP_BINARY[r.mcp]} para mcp=${r.mcp}`);
      if (r.mcp === "bun" && (typeof r.bun !== "string" || !BUN_RE.test(r.bun))) problems.push(`runtime.bun ${JSON.stringify(r.bun)}: versión exacta obligatoria con mcp=bun`);
      if (r.mcp === "node" && r.bun !== null) problems.push("runtime.bun debe ser null con mcp=node");
    }
    if (problems.length) return { problems };
    return { runtime: { schema: "A", server: "node", mcp: r.mcp as Runtime, bun: r.bun as string | null, mcpBinary: r.mcpBinary as string, mcpArgs: [], backendBinary: null }, problems };
  }
  if (keys === "backendBinary,bun,handoff,mcp,mcpArgs,mcpBinary,server") {
    const rt = r.server;
    if (rt !== "node" && rt !== "bun") return { problems: [`runtime.server ilegible: ${JSON.stringify(rt)}`] };
    if (r.mcp !== rt || r.handoff !== rt) problems.push(`esquema B sin runtimes mezclados: server=${JSON.stringify(rt)} mcp=${JSON.stringify(r.mcp)} handoff=${JSON.stringify(r.handoff)}`);
    const args = Array.isArray(r.mcpArgs) && r.mcpArgs.every((x) => typeof x === "string") ? (r.mcpArgs as string[]) : null;
    if (rt === "bun") {
      if (typeof r.bun !== "string" || !BUN_RE.test(r.bun)) problems.push(`runtime.bun ${JSON.stringify(r.bun)}: versión exacta obligatoria con Bun`);
      if (r.backendBinary !== BACKEND_BINARY) problems.push(`runtime.backendBinary ${JSON.stringify(r.backendBinary)} ≠ ${BACKEND_BINARY}`);
      if (r.mcpBinary !== BACKEND_BINARY) problems.push(`runtime.mcpBinary ${JSON.stringify(r.mcpBinary)} ≠ ${BACKEND_BINARY}`);
      if (!args || args.join("\u0000") !== "mcp") problems.push(`runtime.mcpArgs ${JSON.stringify(r.mcpArgs)} ≠ ["mcp"]`);
    } else {
      if (r.bun !== null || r.backendBinary !== null) problems.push("runtime.bun y runtime.backendBinary deben ser null con Node");
      if (r.mcpBinary !== MCP_BINARY.node) problems.push(`runtime.mcpBinary ${JSON.stringify(r.mcpBinary)} ≠ ${MCP_BINARY.node}`);
      if (!args || args.length) problems.push(`runtime.mcpArgs ${JSON.stringify(r.mcpArgs)} ≠ []`);
    }
    if (problems.length) return { problems };
    return { runtime: { schema: "B", server: rt, mcp: rt, bun: r.bun as string | null, mcpBinary: r.mcpBinary as string, mcpArgs: [...args!], backendBinary: r.backendBinary as string | null }, problems };
  }
  if (keys === "backendBinary,bun,decoder,embedded,handoff,mcp,mcpArgs,mcpBinary,server") return parseEmbedded(r);
  return { problems: [`runtime con claves inesperadas: ${keys}`] };
}

/** Backend embebido (D, `scripts/desktopBuild.ts · runtimeManifest`): un único `jav-backend` con bytecode y modos
 * fijos; la decodificación hostil es la única excepción y corre en el Node de Electron con rutas fijas. */
export const EMBEDDED_MODES = ["server", "mcp", "handoff", "worker-host"] as const;
export const DECODER = { runtime: "electron-node", host: "server/decoderHost.cjs", worker: "server/webSnapshotWorker.mjs" } as const;
/** JS de aplicación que D ya no debe llevar fuera del ejecutable. */
export const EMBEDDED_ABSENT = ["server/server.mjs", "server/mcp.mjs", "server/handoff.mjs", "server/workerHost.mjs"] as const;
function parseEmbedded(r: Record<string, unknown>): { runtime?: RuntimeManifest; problems: string[] } {
  const problems: string[] = [];
  if (r.server !== "bun" || r.mcp !== "bun" || r.handoff !== "bun") problems.push("esquema D exige server, mcp y handoff en bun");
  if (typeof r.bun !== "string" || !BUN_RE.test(r.bun)) problems.push(`runtime.bun ${JSON.stringify(r.bun)}: versión exacta obligatoria`);
  if (r.backendBinary !== BACKEND_BINARY || r.mcpBinary !== BACKEND_BINARY) problems.push(`esquema D exige backendBinary y mcpBinary = ${BACKEND_BINARY}`);
  if (!Array.isArray(r.mcpArgs) || r.mcpArgs.length !== 1 || r.mcpArgs[0] !== "mcp") problems.push(`runtime.mcpArgs ${JSON.stringify(r.mcpArgs)} ≠ ["mcp"]`);
  const e = r.embedded as Record<string, unknown> | null;
  if (!e || typeof e !== "object" || Object.keys(e).sort().join(",") !== "bytecode,modes" || e.bytecode !== true || !Array.isArray(e.modes) || e.modes.join(",") !== EMBEDDED_MODES.join(","))
    problems.push(`runtime.embedded ${JSON.stringify(e)} ≠ {bytecode:true, modes:${JSON.stringify(EMBEDDED_MODES)}}`);
  if (JSON.stringify(r.decoder) !== JSON.stringify(DECODER)) problems.push(`runtime.decoder ${JSON.stringify(r.decoder)} ≠ ${JSON.stringify(DECODER)}`);
  if (problems.length) return { problems };
  return { runtime: { schema: "D", server: "bun", mcp: "bun", bun: r.bun as string, mcpBinary: BACKEND_BINARY, mcpArgs: ["mcp"], backendBinary: BACKEND_BINARY }, problems };
}

export interface ArmSpec {
  role: "baseline" | "candidate"; app: string; exe: string; identity: BuildIdentity; runtime: RuntimeManifest;
  /** Ruta absoluta de `Resources/<mcpBinary>`: ejecutable compilado (bun) o bundle `mcp.mjs` (node). */
  mcpPath: string;
}
export interface Checked { arm?: ArmSpec; problems: string[] }

const exeOf = (app: string) => join(app, "Contents", "MacOS", basename(app, ".app"));
const resourcesPath = (app: string, rel: string) => join(app, "Contents", "Resources", rel);

/** Base: el único caso sin manifiesto admitido es el build exacto del contrato, que es Node/Node por construcción. */
export function checkBaseline(app: string, id: BuildIdentity | null): Checked {
  const problems: string[] = [];
  if (!id) return { problems: ["base sin build-identity.json"] };
  if (id.commit !== BASELINE_COMMIT) problems.push(`commit base ${id.commit} ≠ ${BASELINE_COMMIT}`);
  if (id.buildId !== BASELINE_BUILD_ID) problems.push(`buildId base ${id.buildId} ≠ contrato`);
  if (id.dirty) problems.push("base compilada con árbol sucio");
  if (id.channel !== "nightly") problems.push(`canal base ${id.channel}`);
  if (id.electron !== BASELINE_ELECTRON) problems.push(`Electron base ${id.electron} ≠ ${BASELINE_ELECTRON}`);
  let runtime: RuntimeManifest = NODE_RUNTIME;
  if (id.runtime !== undefined) {
    const p = parseRuntime(id.runtime);
    problems.push(...p.problems);
    if (p.runtime) runtime = p.runtime;
  }
  if (runtime.server !== "node" || runtime.mcp !== "node") problems.push("la base debe ser node/node");
  return problems.length ? { problems } : { arm: { role: "baseline", app, exe: exeOf(app), identity: id, runtime, mcpPath: resourcesPath(app, runtime.mcpBinary) }, problems };
}

/** Candidato: manifiesto obligatorio y conforme a la fase; mismo Electron y mismo bundle de editor que la base. */
export function checkCandidate(app: string, id: BuildIdentity | null, base: BuildIdentity | null, phase: Phase | undefined, fs: { lstat: (p: string) => { isFile(): boolean; isSymbolicLink(): boolean; mode: number } } = { lstat: lstatSync }): Checked {
  const problems: string[] = [];
  if (!phase) return { problems: ["falta --phase A|B: la fase se elige explícitamente"] };
  if (!id) return { problems: ["candidato sin build-identity.json"] };
  if (id.dirty) problems.push("candidato compilado con árbol sucio");
  if (id.channel !== "nightly") problems.push(`canal candidato ${id.channel}`);
  if (base && id.electron !== base.electron) problems.push(`Electron distinto: ${id.electron} ≠ ${base.electron}`);
  if (base && id.buildId === base.buildId) problems.push("candidato y base son el mismo build");
  if (!id.hashes?.editor || id.hashes.editor !== base?.hashes?.editor) problems.push("bundle del editor distinto o sin hash: el renderer no es el mismo");
  const p = parseRuntime(id.runtime);
  problems.push(...p.problems);
  let mcpPath: string | undefined;
  if (p.runtime) {
    const want = PHASES[phase];
    if (p.runtime.schema !== phase) problems.push(`fase ${phase} exige el esquema de manifiesto ${phase}; el build declara el ${p.runtime.schema}`);
    if (p.runtime.server !== want.server || p.runtime.mcp !== want.mcp) problems.push(`fase ${phase} exige server=${want.server} mcp=${want.mcp}; el manifiesto declara server=${p.runtime.server} mcp=${p.runtime.mcp}`);
    mcpPath = resourcesPath(app, p.runtime.mcpBinary);
    try {
      const st = fs.lstat(mcpPath);
      if (st.isSymbolicLink() || !st.isFile()) problems.push(`${p.runtime.mcpBinary} no es un archivo regular`);
      else if (p.runtime.mcp === "bun" && !(st.mode & 0o111)) problems.push(`${p.runtime.mcpBinary} no es ejecutable`);
    } catch { problems.push(`${p.runtime.mcpBinary} ausente`); }
  }
  return problems.length || !p.runtime || !mcpPath ? { problems } : { arm: { role: "candidate", app, exe: exeOf(app), identity: id, runtime: p.runtime, mcpPath }, problems };
}

/** Procesos que deben estar vivos en cada lectura (`expected[]` v7), derivados del manifiesto. El servidor Node es un
 * segundo proceso con el ejecutable principal (ELECTRON_RUN_AS_NODE); el Bun (fase B), `jav-backend server`. */
export function expectedFor(arm: Pick<ArmSpec, "exe" | "runtime">): Array<{ label: string; name: RegExp; minCount?: number }> {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const main = basename(arm.exe);
  const helpers = [
    { label: "renderer", name: new RegExp(`^${esc(main)} Helper \\(Renderer\\)$`) },
    { label: "GPU y red", name: new RegExp(`^${esc(main)} Helper$`), minCount: 2 },
  ];
  if (arm.runtime.server === "node") return [{ label: "shell y servidor node", name: new RegExp(`^${esc(main)}$`), minCount: 2 }, ...helpers];
  if (arm.runtime.schema === "A" || arm.runtime.backendBinary !== BACKEND_BINARY) throw new Error("servidor Bun sin backendBinary del esquema B");
  return [{ label: "shell", name: new RegExp(`^${esc(main)}$`) }, { label: "servidor bun", name: new RegExp(`^${BACKEND_NAME}$`) }, ...helpers];
}

/** Orden para lanzar un MCP empaquetado, igual que `packagedMcpLaunchFor` (src/server/mcpInstance.ts): Bun A →
 * `server/jav-mcp` sin argumentos; Bun B (3b8e8825) → `server/jav-backend mcp`; Node → el ejecutable de la app como
 * Node con `server/mcp.mjs`. Sin shell; entorno mínimo explícito. */
/** El MCP recibe el MISMO perfil aislado que la app (JAV_* del perfil + HOME temporal) para no resolver nunca rutas
 * reales de Nightly (`~/.jav-design`, `~/Library`). `profile.JAV_PORT` y `home` son obligatorios. */
export const MCP_PROFILE_KEYS = ["JAV_PORT", "JAV_DOCS_DIR", "JAV_PRIVATE_DIR", "JAV_CHANNELS_DIR", "JAV_FONTS_CACHE_DIR", "JAV_FONTS_OFFLINE", "JAV_MODELS_DIR", "JAV_SKILLS_DIR", "JAV_EXPORT_ROOT", "JAV_AGENT_WORKDIR", "JAV_USER_DATA_DIR"] as const;
/** Entorno mínimo del MCP con el perfil aislado (compartido por `mcpCommand` y los brazos `exec:` del banco MCP). */
export function mcpEnv(profile: Record<string, string>, home: string, agentName: string): Record<string, string> {
  for (const k of ["JAV_PORT", "JAV_PRIVATE_DIR", "JAV_EXPORT_ROOT", "JAV_DOCS_DIR"]) if (!profile[k]) throw new Error(`MCP sin ${k} del perfil aislado`);
  if (!isAbsolute(home)) throw new Error("MCP sin HOME temporal absoluto");
  const env: Record<string, string> = { PATH: "/usr/bin:/bin", LC_ALL: "C", HOME: home, TMPDIR: home, JAV_AGENT_NAME: agentName, JAV_MCP_PRESENCE_SESSION: "0" };
  for (const k of MCP_PROFILE_KEYS) if (profile[k] !== undefined) env[k] = profile[k]!;
  return env;
}
export function mcpCommand(arm: Pick<ArmSpec, "exe" | "runtime" | "mcpPath">, profile: Record<string, string>, home: string, agentName: string): { file: string; args: string[]; env: Record<string, string> } {
  const env = mcpEnv(profile, home, agentName);
  if (basename(arm.mcpPath) !== basename(arm.runtime.mcpBinary)) throw new Error("ruta del MCP distinta de la declarada");
  if (arm.runtime.mcp === "node") return { file: arm.exe, args: [arm.mcpPath], env: { ...env, ELECTRON_RUN_AS_NODE: "1" } };
  return { file: arm.mcpPath, args: [...arm.runtime.mcpArgs], env };
}

type Lstat = { lstat: (p: string) => { isFile(): boolean; isSymbolicLink(): boolean; mode: number } };
const HEX64 = /^[a-f0-9]{64}$/;

/** Comparación del código actual: Node de reserva (esquema B con Node) frente a D, compilados del MISMO árbol limpio.
 * Exige commit, `sourceHash`, hash del editor y Electron idénticos, manifiestos exactos y archivos regulares donde el
 * manifiesto los declara. No sustituye a `checkBaseline`/`checkCandidate`, que siguen fijando la base histórica. */
export function checkCurrentPair(base: { app: string; id: BuildIdentity | null }, cand: { app: string; id: BuildIdentity | null }, fs: Lstat = { lstat: lstatSync }): { baseline?: ArmSpec; candidate?: ArmSpec; problems: string[] } {
  const problems: string[] = [];
  const b = base.id, c = cand.id;
  if (!b || !c) return { problems: [`${!b ? "base" : "candidato"} sin build-identity.json`] };
  for (const [role, id] of [["base", b], ["candidato", c]] as const) {
    if (id.dirty) problems.push(`${role} compilado con árbol sucio`);
    if (id.channel !== "nightly") problems.push(`canal ${role} ${id.channel}`);
    if (!HEX64.test(id.sourceHash ?? "")) problems.push(`${role} sin sourceHash`);
    if (!HEX64.test(id.hashes?.editor ?? "")) problems.push(`${role} sin hash del editor`);
  }
  if (b.commit !== c.commit) problems.push(`commit distinto: ${b.commit} ≠ ${c.commit}`);
  if (b.sourceHash !== c.sourceHash) problems.push("sourceHash distinto: no son las mismas fuentes");
  if (b.hashes?.editor !== c.hashes?.editor) problems.push("hash del editor distinto: el renderer no es el mismo");
  if (b.electron !== c.electron) problems.push(`Electron distinto: ${b.electron} ≠ ${c.electron}`);
  if (b.buildId === c.buildId) problems.push("base y candidato son el mismo build");
  const pb = parseRuntime(b.runtime), pc = parseRuntime(c.runtime);
  problems.push(...pb.problems.map((p) => `base: ${p}`), ...pc.problems.map((p) => `candidato: ${p}`));
  if (pb.runtime && (pb.runtime.schema !== "B" || pb.runtime.server !== "node")) problems.push("la base actual debe ser el Node de reserva (esquema B con node)");
  if (pc.runtime && pc.runtime.schema !== "D") problems.push("el candidato actual debe declarar el backend embebido (esquema D)");
  const regular = (app: string, rel: string, exec: boolean) => {
    try {
      const st = fs.lstat(resourcesPath(app, rel));
      if (st.isSymbolicLink() || !st.isFile()) problems.push(`${rel} no es un archivo regular`);
      else if (exec && !(st.mode & 0o111)) problems.push(`${rel} no es ejecutable`);
    } catch { problems.push(`${rel} ausente`); }
  };
  if (pb.runtime) regular(base.app, pb.runtime.mcpBinary, false);
  if (pc.runtime?.schema === "D") {
    regular(cand.app, BACKEND_BINARY, true);
    regular(cand.app, DECODER.host, false);
    regular(cand.app, DECODER.worker, false);
    for (const rel of EMBEDDED_ABSENT) { let present = true; try { fs.lstat(resourcesPath(cand.app, rel)); } catch { present = false; } if (present) problems.push(`${rel} presente: D no debe duplicar JS de aplicación`); }
  }
  if (problems.length || !pb.runtime || !pc.runtime) return { problems };
  return {
    baseline: { role: "baseline", app: base.app, exe: exeOf(base.app), identity: b, runtime: pb.runtime, mcpPath: resourcesPath(base.app, pb.runtime.mcpBinary) },
    candidate: { role: "candidate", app: cand.app, exe: exeOf(cand.app), identity: c, runtime: pc.runtime, mcpPath: resourcesPath(cand.app, pc.runtime.mcpBinary) },
    problems,
  };
}

export const phaseOf = (v: string): Phase => { if (!(v in PHASES)) throw new Error("--phase A|B"); return v as Phase; };
