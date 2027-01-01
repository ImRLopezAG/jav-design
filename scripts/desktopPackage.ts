/**
 * Selección del artefacto de escritorio empaquetado para los arneses nativos: ruta de la app, identidad de build,
 * canal y backend esperados, y lanzadores del MCP y de la entrega tal como los fija el paquete. Reutiliza
 * `packagedMcpLaunchFor` (el mismo lanzador que registran el servidor y el puente nativo); no define otra política.
 *
 * `bun-embedded` exige que el paquete no lleve los bundles de aplicación externos (`server.mjs`, `mcp.mjs`,
 * `handoff.mjs`): si alguno está, el arnés no podría distinguir el ejecutable de Bun con todo dentro de un
 * despachador que los carga de disco, y una reserva a JS externo pasaría por éxito.
 */
import { existsSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { join, resolve } from "node:path";
import { channelIdentity, isDesktopChannel, type DesktopChannel } from "../desktop/channel.ts";
import type { McpLaunch } from "../src/server/agents/cli.ts";
import { PACKAGED_BACKEND_BINARY, packagedMcpLaunchFor, packagedServerLaunch } from "../src/server/mcpInstance.ts";
import { unpackedDir } from "./desktop-config.ts";
import { manifestChannel, PINNED_BUN, readBuildManifest, runtimeManifest, type DesktopBuildManifest } from "./desktopBuild.ts";

export type ExpectedBackend = "node" | "bun" | "bun-embedded";
export const EXTERNAL_APP_BUNDLES = ["server/server.mjs", "server/mcp.mjs", "server/handoff.mjs"] as const;
/** JS de aplicación que un backend embebido no puede llevar fuera del ejecutable (incluido el anfitrión de hilos). */
export const EMBEDDED_FORBIDDEN = [...EXTERNAL_APP_BUNDLES, "server/workerHost.mjs"] as const;
/** Bloque `runtime` exacto de un backend embebido: el mismo que escribe el build con el Bun fijado. */
export const embeddedRuntime = () => runtimeManifest("bun", PINNED_BUN, PACKAGED_BACKEND_BINARY);

/** Sin `channel` se acepta el del manifiesto; sin `backend`, el que declare el paquete. */
export interface PackageExpectation { channel?: DesktopChannel; backend?: ExpectedBackend }
export interface PackagePaths { exe: string; resources: string; appRoot: string }
export interface SelectedPackage extends PackagePaths {
  manifest: DesktopBuildManifest;
  channel: DesktopChannel;
  backend: ExpectedBackend;
  /** Orden del proceso servidor hijo, la misma con la que lo arranca Electron. */
  server: McpLaunch;
  mcp: McpLaunch;
  handoff: McpLaunch;
}

/** `--channel` y `--backend` de la línea de órdenes; sin `--backend` se acepta el que declare el manifiesto. */
export function expectationFromArgs(argv: readonly string[]): PackageExpectation {
  const value = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    if (i >= 0 && argv.indexOf(`--${name}`, i + 1) >= 0) throw new Error(`Opción repetida: --${name}`);
    return i < 0 ? undefined : argv[i + 1];
  };
  const channel = value("channel") ?? "production";
  if (!isDesktopChannel(channel)) throw new Error("--channel debe ser production o nightly");
  const backend = value("backend");
  if (backend !== undefined && backend !== "node" && backend !== "bun" && backend !== "bun-embedded")
    throw new Error("--backend debe ser node, bun o bun-embedded");
  if (channel === "production" && backend !== undefined && backend !== "node")
    throw new Error("Producción mantiene el backend con Node");
  return { channel, ...(backend && { backend }) };
}

/** Rutas del ejecutable y de Resources a partir de `--app` (carpeta de salida, `.app` o ejecutable) o del canal. */
export function packagePaths(root: string, channel: DesktopChannel, app?: string, os = hostOs(), arch = hostArch()): PackagePaths {
  const id = channelIdentity(channel);
  const out = app ? resolve(app) : join(root, id.releaseDir, unpackedDir(os, arch));
  if (os === "mac") {
    const macos = /\/Contents\/MacOS\/[^/]+$/.exec(out);
    const bundle = macos ? out.slice(0, macos.index) : out.endsWith(".app") ? out : join(out, `${id.productName}.app`);
    const exe = macos ? out : join(bundle, "Contents", "MacOS", id.productName);
    return { exe, resources: join(bundle, "Contents", "Resources"), appRoot: bundle };
  }
  const exe = join(out, os === "win" ? `${id.productName}.exe` : id.executableName);
  return { exe, resources: join(out, "resources"), appRoot: out };
}

/**
 * Comprueba identidad, canal y backend del paquete y devuelve sus lanzadores. Falla ante cualquier discrepancia en
 * vez de caer a otro runtime. `exists` se inyecta en las pruebas.
 */
export function selectPackage(paths: PackagePaths, expect: PackageExpectation, exists: (path: string) => boolean = existsSync,
  read: (file: string) => DesktopBuildManifest = readBuildManifest): SelectedPackage {
  if (!exists(paths.exe)) throw new Error(`No existe ${paths.exe}: compila antes el paquete del canal ${expect.channel ?? "elegido"}`);
  const manifest = read(join(paths.resources, "build-identity.json"));
  const channel = manifestChannel(manifest);
  if (expect.channel && channel !== expect.channel) throw new Error(`El paquete es del canal ${channel}, no de ${expect.channel}`);
  const runtime = manifest.runtime;
  const server = runtime?.server ?? "node";
  if ([runtime?.mcp ?? "node", runtime?.handoff ?? server].some((r) => r !== server))
    throw new Error("El paquete mezcla runtimes de servidor, MCP y entrega");
  if (channel === "production" && server !== "node") throw new Error("Un paquete de producción debe usar Node");
  const serverDir = join(paths.resources, "server");
  const external = EXTERNAL_APP_BUNDLES.filter((file) => exists(join(paths.resources, file)));
  let backend: ExpectedBackend;
  if (server === "node") backend = "node";
  else {
    const binary = runtime?.backendBinary;
    if (!binary || !exists(join(paths.resources, binary))) throw new Error("Falta el ejecutable de Bun declarado en el manifiesto");
    if (resolve(paths.resources, binary) !== packagedMcpLaunchFor("bun", paths.exe, serverDir).command)
      throw new Error(`Ejecutable de Bun inesperado: ${binary}`);
    if (runtime?.embedded === undefined && runtime?.decoder === undefined) backend = "bun";
    else {
      // El manifiesto declara el backend embebido: todo su bloque `runtime` (Bun fijado, ejecutable, argumentos del
      // MCP, modos y decodificador) debe ser el del build, antes de derivar ningún lanzador.
      const expected = embeddedRuntime();
      if (!isDeepStrictEqual(runtime, expected))
        throw new Error(`Runtime embebido inesperado: ${JSON.stringify(runtime)} (se esperaba ${JSON.stringify(expected)})`);
      const d = expected.decoder!;
      if (!exists(join(paths.resources, d.host)) || !exists(join(paths.resources, d.worker)))
        throw new Error("Faltan el anfitrión o el worker del decodificador declarados");
      const leftovers = EMBEDDED_FORBIDDEN.filter((file) => exists(join(paths.resources, file)));
      if (leftovers.length) throw new Error(`El backend embebido no puede llevar JS externo: ${leftovers.join(", ")}`);
      backend = "bun-embedded";
    }
  }
  const wanted = expect.backend;
  if (wanted && wanted !== backend) {
    const detail = wanted === "bun-embedded" && backend === "bun" ? " (el manifiesto no declara el backend embebido)" : "";
    throw new Error(`Backend del paquete ${backend}, se esperaba ${wanted}${detail}`);
  }
  if (backend === "node" && external.length !== EXTERNAL_APP_BUNDLES.length)
    throw new Error("Al paquete con Node le faltan bundles del servidor");
  const mcp = packagedMcpLaunchFor(server, paths.exe, serverDir);
  const handoff: McpLaunch = server === "bun"
    ? { command: mcp.command, args: ["handoff"], env: {} }
    : { command: paths.exe, args: [join(serverDir, "handoff.mjs")], env: { ELECTRON_RUN_AS_NODE: "1" } };
  return { ...paths, manifest, channel, backend, server: packagedServerLaunch(server, paths.exe, serverDir), mcp, handoff };
}

/** Carpeta de Resources de un paquete a partir de su editor incluido (`Resources/editor`). */
export const resourcesOfEditor = (editorDir: string) => resolve(editorDir, "..");

function hostOs(): "mac" | "win" | "linux" {
  return process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux";
}
function hostArch(): "arm64" | "x64" { return process.arch === "arm64" ? "arm64" : "x64"; }
