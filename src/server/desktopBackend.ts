/**
 * Backend de Nightly: despachador de modos del único ejecutable de Bun fijado (`server/jav-backend`).
 *
 *   jav-backend server        → servidor (hijo de Electron con canal IPC)
 *   jav-backend mcp           → MCP stdio (lo lanzan los clientes registrados)
 *   jav-backend handoff …     → utilidad de entrega
 *   jav-backend worker-host   → anfitrión de hilos acotados
 *
 * El modo llega siempre por `argv`, nunca del entorno. Cada modo es una importación estática compilada dentro del
 * ejecutable (`scripts/bunBackend.ts · EMBEDDED_ENTRY`): no se carga ningún archivo de aplicación desde disco y un modo
 * desconocido no importa nada. `argv[1]` sigue siendo la ruta virtual de Bun (`channelHome.ts · entryPoint` usa
 * `execPath`) y el modo se retira antes de cargar, así cada modo ve sus propios argumentos.
 */
export const BACKEND_MODES = ["server", "mcp", "handoff", "worker-host"] as const;
export type BackendMode = (typeof BACKEND_MODES)[number];
export const isBackendMode = (value: unknown): value is BackendMode => typeof value === "string" && (BACKEND_MODES as readonly string[]).includes(value);

/** Carga de cada modo: importaciones estáticas fijadas por el build. */
export type BackendLoaders = Readonly<Record<BackendMode, () => Promise<unknown>>>;

export async function runBackend(loaders: BackendLoaders, argv: string[] = process.argv): Promise<void> {
  const mode = argv[2];
  if (!isBackendMode(mode)) {
    process.stderr.write(`Uso: jav-backend <${BACKEND_MODES.join("|")}>\n`);
    process.exitCode = 2;
    return;
  }
  argv.splice(2, 1);
  const loaded = await loaders[mode]() as { runWorkerHost?: () => unknown };
  if (mode === "worker-host") {
    if (typeof loaded.runWorkerHost !== "function") throw new Error("El anfitrión de hilos no está en este ejecutable");
    await loaded.runWorkerHost();
  }
}
