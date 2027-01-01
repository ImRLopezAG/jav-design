/** Contrato de medición: Electron Nightly con servidor en Node (base) frente a Electron Nightly con servidor en Bun.
 * El renderer es el mismo Electron en los dos brazos; solo cambia el runtime del proceso hijo del servidor (y del MCP).
 * CONGELADO antes de medir: cambiar un valor exige subir `CONTRACT_VERSION`, anotarlo en
 * docs/research/nightly-bun-measurement-contract.md y descartar las corridas anteriores. Solo herramienta de desarrollo.
 */
import { createHash } from "node:crypto";

export const CONTRACT_VERSION = 5;

/** Base exacta (Electron + Node, `ELECTRON_RUN_AS_NODE`). */
export const BASELINE_COMMIT = "4885001c9e343cbb3a9a2af99270fe3f4c84e01a";
/** `build-identity.json · buildId` del artefacto base leído al preparar el contrato. */
export const BASELINE_BUILD_ID = "e6587c0e89a34751dabbcb7597d888ecf51c3c1bacc4d1e0646e57d65b128fb1";
export const BASELINE_ELECTRON = "44.10.0";

/** Herramienta v7 reutilizada en solo lectura: contabilidad positiva, colector nativo, conductor y vigilante. */
export const V7_REFERENCE = {
  branch: "feat/electrobun-nightly",
  commit: "ef1260c927c5d756e285e9fe19889a4ea2162fd9",
  contractVersion: 7,
  files: [
    "scripts/bench/electrobun/nativeSampler.ts",
    "scripts/bench/electrobun/native/procsampler.c",
    "scripts/bench/electrobun/gateCollector.ts",
    "scripts/bench/electrobun/gatePlatform.ts",
    "scripts/bench/electrobun/gateScenario.ts",
    "scripts/bench/electrobun/gateRun.ts",
    "scripts/bench/electrobun/launchServicesProbe.ts",
    "scripts/bench/electrobun/contract.ts",
    "scripts/bench/fixtures.ts",
  ],
} as const;

/** Brazos: la base exacta y un candidato. Los dos son el mismo Electron (renderer y shell). */
export const ARMS = ["baseline", "candidate"] as const;
export type Arm = (typeof ARMS)[number];

export type Runtime = "node" | "bun";
/** Fase elegida explícitamente; el manifiesto del candidato (`build-identity.json · runtime`) debe coincidir.
 * A: servidor Node + MCP Bun (números rápidos antes de portar el servidor). B: servidor y MCP en Bun. */
export const PHASES = {
  A: { server: "node", mcp: "bun" },
  B: { server: "bun", mcp: "bun" },
} as const satisfies Record<string, { server: Runtime; mcp: Runtime }>;
export type Phase = keyof typeof PHASES;

export const FIXTURES = {
  none: { cards: 0, nodes: 0 },
  normal: { cards: 10, nodes: 165 },
  large: { cards: 1000, nodes: 10_065 },
} as const;
export type FixtureId = keyof typeof FIXTURES;

export type ScenarioKind = "window" | "startup" | "save" | "mcp";
export interface Scenario { id: string; kind: ScenarioKind; fixture: FixtureId; windowMs: number; mcpClients?: number; freshCopy?: boolean; description: string }

/** Ventanas de memoria/CPU con la línea de tiempo v7 (`normal-doc`/`large-doc`) o en reposo. */
export const SCENARIOS: readonly Scenario[] = [
  { id: "home-idle", kind: "window", fixture: "none", windowMs: 30_000, description: "Inicio montado, sin interacción, tras el asentamiento" },
  { id: "editor-idle", kind: "window", fixture: "normal", windowMs: 30_000, description: "Editor con el documento normal, sin interacción" },
  { id: "normal-doc", kind: "window", fixture: "normal", windowMs: 30_000, description: "Documento normal: HEADLINE_TIMELINE v7" },
  { id: "large-doc", kind: "window", fixture: "large", windowMs: 30_000, description: "Documento de 10 065 capas: HEADLINE_TIMELINE v7" },
  { id: "startup", kind: "startup", fixture: "normal", windowMs: 0, description: "Lanzamiento → servidor sano (/api/health) → renderer listo en Inicio" },
  { id: "save", kind: "save", fixture: "normal", windowMs: 5_000, description: "Edición de 20 caracteres → .jav en disco con el texto" },
  { id: "mcp-1", kind: "mcp", fixture: "normal", windowMs: 15_000, mcpClients: 1, description: "1 MCP empaquetado: initialize + 10 jav_get_state; RSS y arranque" },
  { id: "mcp-5", kind: "mcp", fixture: "normal", windowMs: 15_000, mcpClients: 5, description: "5 MCP simultáneos: initialize + 10 jav_get_state cada uno; RSS y arranque" },
] as const;

/** El tamaño de paquete es estático: una lectura por artefacto, fuera del orden interleavado. */
export const STATIC_METRICS = ["packageBytes", "packageFiles", "serverRuntimeBytes"] as const;

export const RUNS = {
  warmupPerCell: 1,
  quickPerCell: 3,
  finalPerCell: 10,
  settleMs: 10_000,
  samplerIntervalMs: 100,
  maxRetriesPerRun: 3,
} as const;

/** Contabilidad positiva v7: miembros por PID+arranque, desconocidos acotados (`cpuSecondsUpper`, `medianUpper`). */
export const ACCOUNTING = {
  source: "v7 gateCollector.sampleGateWindow (contabilidad positiva)",
  memory: "median phys_footprint (MiB) + RSS; medianUpper null si no está asentada",
  cpu: "cpuSeconds nominal + cpuSecondsUpper",
  /** `expected[]` v7 derivado del manifiesto de cada brazo (`manifest.ts · expectedFor`), nunca supuesto. */
  expected: "manifest",
  /** MCP: procesos hijos del banco, contabilidad positiva propia por raíz MCP (+ descendientes); la app en paralelo
   * solo como instantánea antes/después (el colector v7 exige que un externo esté en la coalición de la raíz). */
  mcp: "children-of-bench, initialize + 10 jav_get_state",
} as const;

export const ISOLATION = {
  /** Todo bajo una carpeta temporal 0700 por corrida; nunca ~/Library, ~/.jav-design ni la app instalada. */
  env: ["JAV_DOCS_DIR", "JAV_PRIVATE_DIR", "JAV_FONTS_CACHE_DIR", "JAV_MODELS_DIR"],
  electronArgs: ["--user-data-dir=<tmp>/userdata", "--use-mock-keychain"],
  fontsOffline: true,
  ports: "puerto libre fuera de 4573/4583 comprobado con scripts/safePorts.ts",
} as const;

export const DISPLAY = { width: 1440, height: 900, deviceScaleFactor: 1, note: "misma pantalla, ventana en la misma posición, pantalla desbloqueada" } as const;
export const PLATFORM = { os: "darwin", arch: "arm64" } as const;

export function contractDigest(): string {
  const frozen = { CONTRACT_VERSION, BASELINE_COMMIT, BASELINE_BUILD_ID, BASELINE_ELECTRON, V7_REFERENCE, ARMS, PHASES, FIXTURES, SCENARIOS, STATIC_METRICS, RUNS, ACCOUNTING, ISOLATION, DISPLAY, PLATFORM };
  return createHash("sha256").update(JSON.stringify(frozen)).digest("hex");
}

/** Comparación del código actual (Node de reserva frente a D, mismas fuentes). Contrato aparte: el histórico de arriba
 * queda intacto y reproducible (su huella no cambia). Cambiar algo de aquí exige subir `CURRENT_CONTRACT_VERSION`. */
export const CURRENT_CONTRACT_VERSION = 1;
export const CURRENT_SCENARIOS: readonly Scenario[] = [
  ...SCENARIOS,
  { id: "startup-fresh", kind: "startup", fixture: "normal", windowMs: 0, freshCopy: true, description: "Arranque desde una copia nueva del paquete por corrida (ditto en la carpeta temporal); procedencia de la copia registrada" },
];
/** Tope del lote: nunca se empieza una corrida si no cabe en lo que queda de la propiedad del candado (< 45 min). */
export const BATCH = { maxHoldMs: 44 * 60_000, slotBudgetMs: 6 * 60_000 } as const;
export function currentContractDigest(): string {
  const frozen = { CURRENT_CONTRACT_VERSION, ARMS, FIXTURES, CURRENT_SCENARIOS, STATIC_METRICS, RUNS, ACCOUNTING, ISOLATION, DISPLAY, PLATFORM, BATCH, V7_REFERENCE };
  return createHash("sha256").update(JSON.stringify(frozen)).digest("hex");
}

/** Enmienda de foco (2027-01-01, autorizada antes de medir). Los dos brazos son Electron y reciben por igual
 * `Emulation.setFocusEmulationEnabled`: `document.hasFocus()` es verdadero por emulación, no por foco nativo. Se exige
 * además pantalla desbloqueada, la misma ventana libre y visible en pantalla (geometría nativa de solo lectura, nunca
 * deducida de CDP), `visibilityState` visible, rAF a ritmo normal y el trabajo del conductor completo. Lo que depende
 * del foco nativo queda PENDIENTE, nunca fallido ni bloqueante. Nunca se toca, cierra ni rodea SecurityAgent ni el
 * bloqueo. Contrato aparte: la huella de `currentContractDigest()` sin argumento no cambia. */
export type FocusMode = "native" | "emulated" | "covered";
export const CURRENT_FOCUS_CONTRACT_VERSION = 1;
export const FOCUS_AMENDMENT = {
  date: "2027-01-01",
  label: "focus emulated",
  cdp: { method: "Emulation.setFocusEmulationEnabled", params: { enabled: true } },
  arms: "ambos Electron, por igual",
  geometry: { source: "CGWindowListCopyWindowInfo(OnScreenOnly) + NSScreen, solo lectura", maxGapMs: 1500, layer: 0, uncovered: true, insideOneDisplay: true },
  raf: { minFps: 45, maxMedianIntervalMs: 20, probeMs: 1000 },
  visibility: "visible",
  startup: { geometry: "desde la primera ventana propia observada, obligatoriamente antes de conectar CDP", raf: "después del arranque; no acredita rAF anterior a CDP" },
  nativeFocus: { status: "pending", checks: ["foco nativo de la ventana (activación del sistema)", "eventos de teclado nativos", "anillo de foco del sistema"] },
  securityAgent: "nunca se toca, cierra ni rodea; si cubre la ventana, la corrida es inválida",
} as const;
export function currentFocusContractDigest(): string {
  return createHash("sha256").update(JSON.stringify({ current: currentContractDigest(), CURRENT_FOCUS_CONTRACT_VERSION, FOCUS_AMENDMENT })).digest("hex");
}
/** Enmienda «ventana posiblemente cubierta» (2027-01-01, opt-in explícito `--focus covered`). Comparación RELATIVA de
 * dos brazos del mismo árbol (Node de reserva frente a D): la ventana puede estar tapada por otra, pero el estado de
 * obstrucción nativo (leído en cada muestra de geometría) debe ser estable dentro de cada corrida e idéntico en los
 * dos brazos del par, igual que la geometría y la actividad del renderer; si no, se rechaza el par entero y se repite
 * entero. Los dos brazos se lanzan con los mismos interruptores de Chromium (solo en la línea de órdenes del banco,
 * nunca en el producto) para que una ventana tapada no estrangule el renderer. Se mantienen la pantalla desbloqueada,
 * `visibilityState` visible, rAF estricto, el conductor completo y el llavero simulado. SecurityAgent: solo aparece,
 * si aparece, en la lista de ventanas de solo lectura; nunca se interactúa con él. Contrato y huella aparte. */
export const CURRENT_COVERED_CONTRACT_VERSION = 2;
export const COVERED_AMENDMENT = {
  date: "2027-01-01",
  label: "relative comparison, window possibly covered",
  pairRafMaxRelativeDifference: 0.1,
  accounting: "positive membership; live unknown usage or null memory upper; CPU lifetime bounds; no gain from incomplete upper",
  startupObservation: "geometría exigida tras armed; preparación registrada; sin prueba de visibilidad anterior a CDP",
  obstructionFields: ["owner", "layer", "alpha", "x", "y", "width", "height"],
  cdp: FOCUS_AMENDMENT.cdp,
  arms: "ambos Electron, mismas fuentes, misma ventana, mismos interruptores",
  launchSwitches: ["--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows"],
  geometry: { source: FOCUS_AMENDMENT.geometry.source, maxGapMs: FOCUS_AMENDMENT.geometry.maxGapMs, layer: 0, insideOneDisplay: true, obstruction: "registrada en cada muestra; estable en la corrida; igual en el par" },
  raf: FOCUS_AMENDMENT.raf,
  visibility: "visible",
  pair: { rejectTogether: true, compare: ["obstruction", "window", "renderer"], retry: "par completo, nunca un brazo huérfano" },
  rafFailure: "corrida inválida; se conservan las muestras de proceso en el registro, sin contarlas",
  nativeFocus: FOCUS_AMENDMENT.nativeFocus,
  securityAgent: "ninguna interacción",
} as const;
export function currentCoveredContractDigest(): string {
  return createHash("sha256").update(JSON.stringify({ current: currentContractDigest(), CURRENT_COVERED_CONTRACT_VERSION, COVERED_AMENDMENT })).digest("hex");
}
export const scenariosFor = (mode: "historical" | "current") => (mode === "current" ? CURRENT_SCENARIOS : SCENARIOS);
