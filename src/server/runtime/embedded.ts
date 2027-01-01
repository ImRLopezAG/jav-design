/**
 * Backend embebido de Nightly: el servidor, el MCP, la utilidad de entrega y los hilos corrientes viven dentro del
 * ejecutable de Bun (`jav-backend`, compilado con bytecode). Este módulo es la única costura entre ese modo y el resto:
 *
 * - Los hilos se cargan por su URL virtual dentro del ejecutable (`$bunfs`), nunca desde disco ni como `eval`.
 * - Los recursos de terceros que siguen fuera (esbuild-wasm, Tailwind) se buscan en `node_modules` junto al
 *   ejecutable real (`process.execPath`), no junto a la ruta virtual del módulo.
 *
 * Fuera del ejecutable embebido (`tsx`, los bundles `.mjs` de Node, la CLI, la extensión) `EMBEDDED_BACKEND` es
 * `false` y nada de esto se usa.
 */
import { dirname, join } from "node:path";

declare const JAV_EMBEDDED_BACKEND: boolean | undefined;
/** `true` solo en el backend embebido: lo fija el build de Bun (`scripts/bunBackend.ts`), nunca el entorno. */
export const EMBEDDED_BACKEND = typeof JAV_EMBEDDED_BACKEND !== "undefined" && JAV_EMBEDDED_BACKEND === true;

/** Hilos corrientes compilados dentro del ejecutable: nombre lógico → archivo en la raíz virtual. */
export const EMBEDDED_WORKERS = {
  serializer: "serializer-worker.mjs",
  registry: "registry-worker.mjs",
  watchdog: "watchdog-worker.mjs",
  code: "code-worker.mjs",
} as const;
export type EmbeddedWorker = keyof typeof EMBEDDED_WORKERS;

/** Raíz virtual de los módulos de un ejecutable de Bun (`/$bunfs/root/`; `B:\~BUN\root\` en Windows). */
export function embeddedRoot(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "file:///B:/~BUN/root/" : "file:///$bunfs/root/";
}

/** URL de un hilo embebido. Solo nombres de la lista cerrada: nunca una ruta recibida. */
export function embeddedWorkerUrl(worker: EmbeddedWorker, platform: NodeJS.Platform = process.platform): URL {
  return new URL(EMBEDDED_WORKERS[worker], embeddedRoot(platform));
}

/** Archivos de terceros que siguen fuera del ejecutable, junto a él en `node_modules` (lista cerrada). */
export const EMBEDDED_VENDOR = {
  "tailwindcss": "tailwindcss/dist/lib.js",
  "esbuild-wasm/lib/browser.js": "esbuild-wasm/lib/browser.js",
  "esbuild-wasm/esbuild.wasm": "esbuild-wasm/esbuild.wasm",
} as const;
export type EmbeddedVendor = keyof typeof EMBEDDED_VENDOR;

/** Ruta física de un recurso de terceros del paquete, relativa al ejecutable real. */
export function embeddedVendorPath(spec: EmbeddedVendor, execPath: string = process.execPath): string {
  return join(dirname(execPath), "node_modules", ...EMBEDDED_VENDOR[spec].split("/"));
}
