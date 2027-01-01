import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CODE_LIMITS } from "../../core/model/codeLayer.ts";
import { Worker } from "node:worker_threads";
import { EMBEDDED_BACKEND, embeddedVendorPath, embeddedWorkerUrl } from "../runtime/embedded.ts";

const CODE_FAILED = "code: compilación fallida; sintaxis o importación no permitida (solo react y react/jsx-runtime)";
const EMBEDDED_COMPILE_MS = 20_000;

/**
 * Backend embebido: la API de Node de esbuild-wasm lanzaría `node` del PATH, que no existe en el paquete. Se compila en
 * el hilo embebido con la API de navegador y el WASM junto al ejecutable; un hilo por compilación, siempre terminado.
 */
async function compileEmbedded(source: string): Promise<string> {
  const wasm = await readFile(embeddedVendorPath("esbuild-wasm/esbuild.wasm"));
  const worker = new Worker(embeddedWorkerUrl("code"), { name: "jav-code-compiler", env: {},
    workerData: { source, wasm, esbuild: pathToFileURL(embeddedVendorPath("esbuild-wasm/lib/browser.js")).href } });
  try {
    const reply = await new Promise<{ ok: boolean; js?: unknown }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout")), EMBEDDED_COMPILE_MS);
      worker.once("message", (value) => { clearTimeout(timer); resolve(value); });
      worker.once("error", (error) => { clearTimeout(timer); reject(error); });
      worker.once("exit", () => { clearTimeout(timer); reject(new Error("exit")); });
    });
    if (!reply.ok || typeof reply.js !== "string") throw new Error(CODE_FAILED);
    return reply.js;
  } finally { await worker.terminate().catch(() => {}); }
}

let trusted: Promise<string> | undefined;
/** Trusted project dependencies only. Packaged servers ship this bundle beside server.mjs. */
export function trustedReactBundle(): Promise<string> {
  return trusted ??= (async () => {
    try { return await readFile(new URL("./code-react.js", import.meta.url), "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const { build } = await import("esbuild");
    const result = await build({
      stdin: { contents: 'import * as React from "react"; import * as DOM from "react-dom/client"; import * as JSX from "react/jsx-runtime"; globalThis.__JAV_REACT__=React;globalThis.__JAV_DOM__=DOM;globalThis.__JAV_JSX__=JSX;', resolveDir: fileURLToPath(new URL("../../../", import.meta.url)) },
      bundle: true, write: false, platform: "browser", format: "iife", minify: true,
      define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
    });
    return result.outputFiles[0]!.text;
  })();
}

export async function compileCode(source: string): Promise<string> {
  if (!source || source.length > CODE_LIMITS.sourceChars) throw new Error("code: source inválido");
  if (EMBEDDED_BACKEND) return compileEmbedded(source).catch(() => { throw new Error(CODE_FAILED); });
  try {
    const { build: compile } = await import("esbuild-wasm");
    const result = await compile({
      stdin: { contents: source, loader: "tsx", sourcefile: "component.tsx", resolveDir: "/" },
      bundle: true, write: false, platform: "browser", format: "iife", globalName: "__JAV_MODULE__",
      jsx: "automatic", logLevel: "silent", sourcemap: false,
      tsconfigRaw: {},
      plugins: [{ name: "closed-imports", setup(builder) {
        builder.onResolve({ filter: /.*/ }, args => {
          if (args.path !== "react" && args.path !== "react/jsx-runtime") return { errors: [{ text: "code: importación no permitida" }] };
          return { path: args.path, namespace: "jav-trusted-shim" };
        });
        builder.onLoad({ filter: /.*/, namespace: "jav-trusted-shim" }, args => ({
          contents: args.path === "react" ? "module.exports=globalThis.__JAV_REACT__;" : "module.exports=globalThis.__JAV_JSX__;", loader: "js",
        }));
      } }],
    });
    return result.outputFiles[0]!.text;
  } catch { throw new Error(CODE_FAILED); }
}
