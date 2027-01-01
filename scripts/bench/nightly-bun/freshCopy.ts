/** Copia nueva del paquete para el arranque «desde copia nueva»: `ditto` a la carpeta temporal de la corrida (se borra
 * con ella) y registro de procedencia. No vacía cachés del sistema ni cambia ajustes de seguridad: solo anota el
 * estado observado (atributos extendidos del bundle, firma) para separar carga del runtime, firma/cuarentena/caché,
 * servidor sano y renderer listo. Un resultado sin explicar queda como residuo, nunca como causa. */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { readIdentity, type ArmSpec } from "./manifest.ts";
import { sha256 } from "./plan.ts";

export interface FreshProvenance { source: string; copy: string; identitySha256: string; sameBuild: boolean; xattrs: string[]; signature: string; copyMs: number }
type Exec = (file: string, args: string[]) => string;
const ENV = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" };
const realExec: Exec = (file, args) => execFileSync(file, args, { encoding: "utf8", timeout: 120_000, env: ENV, stdio: ["ignore", "pipe", "pipe"] });

/** Reescribe las rutas del brazo hacia la copia; el build de la copia debe ser el mismo que el del original. */
export function rebindArm(arm: ArmSpec, copyApp: string): ArmSpec {
  const rel = (p: string) => { if (!p.startsWith(arm.app + "/")) throw new Error("ruta fuera del paquete"); return copyApp + p.slice(arm.app.length); };
  return { ...arm, app: copyApp, exe: rel(arm.exe), mcpPath: rel(arm.mcpPath) };
}

export function freshCopy(arm: ArmSpec, tmp: string, exec: Exec = realExec): { arm: ArmSpec; provenance: FreshProvenance } {
  const dir = join(tmp, "fresh");
  mkdirSync(dir, { mode: 0o700 });
  const copy = join(dir, basename(arm.app));
  const t0 = Date.now();
  exec("/usr/bin/ditto", [arm.app, copy]);
  const copyMs = Date.now() - t0;
  const id = readIdentity(copy);
  const sameBuild = id?.buildId === arm.identity.buildId;
  if (!sameBuild) throw new Error("la copia nueva no tiene el mismo build que el artefacto congelado");
  let xattrs: string[] = [], signature = "ilegible";
  try { xattrs = exec("/usr/bin/xattr", [copy]).split("\n").filter(Boolean).sort(); } catch { /* sin atributos o ilegible */ }
  try { signature = exec("/usr/bin/codesign", ["--verify", "--strict", copy]) === "" ? "verificada" : "con salida"; } catch { signature = "no verificada"; }
  return {
    arm: rebindArm(arm, copy),
    provenance: { source: arm.app, copy, identitySha256: sha256(readFileSync(join(copy, "Contents", "Resources", "build-identity.json"))), sameBuild, xattrs, signature, copyMs },
  };
}
