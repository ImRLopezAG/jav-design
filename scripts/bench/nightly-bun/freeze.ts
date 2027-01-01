/** Entradas congeladas de una serie de medidas: contenido de cada paquete (nombres, tipos y bytes de todo `.app`,
 * sin seguir enlaces), fuentes del árbol del banco (mismas entradas que el build) y archivos de la herramienta v7.
 * Se calcula al empezar, se guarda junto al registro y se recalcula tras cada corrida: cualquier deriva invalida esa
 * corrida y detiene la serie; reanudar con otra huella se rechaza. Las copias nuevas y perfiles viven en carpetas
 * temporales y no entran. Solo lectura. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hashTree, sourceIdentity } from "../../desktopBuild.ts";
import { sha256, verifyV7 } from "./plan.ts";

export interface Freeze { packages: Record<string, string>; source: string; v7: string }

export function freezeInputs(apps: Record<string, string>, benchRoot: string, v7Root: string, d = { hashTree, sourceIdentity, verifyV7 }): Freeze {
  const packages: Record<string, string> = {};
  for (const name of Object.keys(apps).sort()) packages[name] = d.hashTree(apps[name]!);
  const pin = d.verifyV7(v7Root);
  if (pin.problems.length) throw new Error(`herramienta v7 no fijada: ${pin.problems.join("; ")}`);
  return { packages, source: d.sourceIdentity(benchRoot).sourceHash, v7: sha256(JSON.stringify(pin.files.map((f) => [f.path, f.sha256]))) };
}

export function driftOf(want: Freeze, got: Freeze): string[] {
  const out: string[] = [];
  for (const k of new Set([...Object.keys(want.packages), ...Object.keys(got.packages)])) if (want.packages[k] !== got.packages[k]) out.push(`paquete ${k} cambió`);
  if (want.source !== got.source) out.push("fuentes del banco cambiaron");
  if (want.v7 !== got.v7) out.push("herramienta v7 cambió");
  return out;
}

/** Primera vez: guarda la huella. Reanudación: exige la misma. Devuelve los problemas (vacío = conforme). */
export function pinFreeze(file: string, now: Freeze): string[] {
  if (!existsSync(file)) { writeFileSync(file, JSON.stringify(now, null, 2), { mode: 0o600, flag: "wx" }); return []; }
  return driftOf(JSON.parse(readFileSync(file, "utf8")) as Freeze, now).map((p) => `reanudación rechazada: ${p}`);
}
