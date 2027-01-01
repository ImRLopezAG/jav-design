/**
 * `npm run desktop:build [-- --channel nightly] [opciones de package-desktop]`: editor, build y paquete del canal.
 * `--backend-runtime node` (solo Nightly) compila servidor, MCP y entrega con Node en vez del ejecutable de Bun fijado.
 * npm solo pasa los argumentos al último comando de una cadena; este script los reparte.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { channelFromArgs, withoutChannel } from "../desktop/channel.ts";
import { backendRuntimeFromArgs, withoutBackendRuntime } from "./desktopBuild.ts";

const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const channel = channelFromArgs(args);
const tsx = resolve(root, "node_modules/.bin/tsx");
const run = (command: string, list: string[]) => execFileSync(command, list, { cwd: root, stdio: "inherit" });
run(resolve(root, "node_modules/.bin/vite"), ["build"]);
const runtime = backendRuntimeFromArgs(args, channel);
run(tsx, ["scripts/build-desktop.ts", "--channel", channel, "--backend-runtime", runtime]);
run(tsx, ["scripts/package-desktop.ts", "--channel", channel, ...withoutBackendRuntime(withoutChannel(args))]);
