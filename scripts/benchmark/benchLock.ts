/** Candado compartido de bancos: el directorio `/tmp/jav-bench.lock`, creado con `mkdir` atómico y con un registro
 * de propiedad (`owner.json`: hilo, PID, arranque del proceso, hora y token). Reglas:
 * - Si la ruta existe con cualquier forma (directorio, archivo, enlace), no se adquiere ni se arranca trabajo.
 * - Nunca se borra un candado ajeno: liberar comprueba el inodo del directorio y el token antes de tocar nada.
 * - La propiedad dura menos de 45 minutos; el banco consulta `remainingMs()` antes de cada corrida y se detiene.
 * - Dentro del directorio propio puede vivir el candado de archivo de la herramienta v7 (`inner`), que así solo
 *   puede adquirirse después del exterior. */
import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

export const BENCH_LOCK_DIR = "/tmp/jav-bench.lock";
export const OWNER_FILE = "owner.json";
export const MAX_HOLD_MS = 45 * 60_000;
/** Candado de archivo de la herramienta v7 dentro del directorio propio (su ruta por defecto es el propio directorio). */
export const V7_INNER_LOCK = "v7-gate.lock";

export interface LockOwner { thread: string; pid: number; processStartMs: number; acquiredAtMs: number; token: string; maxHoldMs: number }
export interface BenchLock {
  readonly path: string; readonly owner: LockOwner;
  /** Ruta de un archivo interno propio (solo nombres simples). */
  inner(name: string): string;
  /** Tiempo restante de propiedad; negativo = vencido. Comprueba además que el candado sigue siendo nuestro. */
  remainingMs(now?: number): number;
  /** Idempotente; nunca borra un directorio reemplazado ni archivos que no reconoce. */
  release(): { released: boolean; reason?: string };
}

export interface LockFs {
  lstatSync: (p: string) => { ino: number; isDirectory(): boolean };
  mkdirSync: (p: string, o: { mode: number }) => unknown;
  openSync: (p: string, f: string, m: number) => number;
  writeSync: (fd: number, s: string) => unknown;
  closeSync: (fd: number) => void;
  readFileSync: (p: string, e: "utf8") => string;
  readdirSync: (p: string) => string[];
  unlinkSync: (p: string) => void;
  rmdirSync: (p: string) => void;
}
const realFs: LockFs = { lstatSync, mkdirSync, openSync, writeSync, closeSync, readFileSync: (p, e) => readFileSync(p, e), readdirSync: (p) => readdirSync(p), unlinkSync, rmdirSync };

const NAME_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;

/** Un candado ajeno solo se describe como ocupado: nunca se lee ni se sigue su contenido. */
export function describeHolder(path: string, fs: Pick<LockFs, "lstatSync"> = realFs): string {
  try { fs.lstatSync(path); return "ocupado"; } catch { return "libre"; }
}

export function acquireBenchLock(o: { thread: string; path?: string; now?: () => number; fs?: LockFs; maxHoldMs?: number }): BenchLock {
  const fs = o.fs ?? realFs, path = o.path ?? BENCH_LOCK_DIR, now = o.now ?? Date.now;
  const maxHoldMs = o.maxHoldMs ?? MAX_HOLD_MS;
  if (!o.thread || o.thread.length > 200) throw new Error("candado: hilo obligatorio");
  if (!(maxHoldMs > 0 && maxHoldMs <= MAX_HOLD_MS)) throw new Error("candado: propiedad máxima de 45 minutos");
  // mkdir falla con EEXIST ante directorio, archivo o enlace: la única comprobación que no compite.
  try { fs.mkdirSync(path, { mode: 0o700 }); }
  catch (e) { throw new Error(`candado de banco ocupado (${path}: ${describeHolder(path, fs)}); no se arranca nada${(e as NodeJS.ErrnoException).code === "EEXIST" ? "" : ` [${(e as NodeJS.ErrnoException).code}]`}`); }
  const ino = fs.lstatSync(path).ino;
  const t = now();
  const owner: LockOwner = { thread: o.thread, pid: process.pid, processStartMs: Math.round(t - process.uptime() * 1000), acquiredAtMs: t, token: randomUUID(), maxHoldMs };
  const fd = fs.openSync(join(path, OWNER_FILE), "wx", 0o600);
  try { fs.writeSync(fd, JSON.stringify(owner) + "\n"); } finally { fs.closeSync(fd); }
  let released = false;
  const ours = (): string | undefined => {
    try { if (fs.lstatSync(path).ino !== ino) return "el directorio del candado fue reemplazado"; } catch { return "el candado ya no existe"; }
    try { if ((JSON.parse(fs.readFileSync(join(path, OWNER_FILE), "utf8")) as LockOwner).token !== owner.token) return "el registro de propiedad no es nuestro"; } catch { return "registro de propiedad ilegible"; }
    return undefined;
  };
  const inners = new Set<string>();
  return {
    path, owner,
    inner(name) { if (!NAME_RE.test(name) || name === OWNER_FILE) throw new Error("candado: nombre interno inválido"); inners.add(name); return join(path, name); },
    remainingMs(at = now()) { if (released || ours()) return -1; return owner.acquiredAtMs + maxHoldMs - at; },
    release() {
      if (released) return { released: true };
      const why = ours();
      if (why) { released = true; return { released: false, reason: why }; }
      // Solo se borran archivos internos declarados; cualquier otro conserva el directorio (la persona decide).
      for (const n of fs.readdirSync(path)) if (inners.has(n)) { try { fs.unlinkSync(join(path, n)); } catch { /* ya liberado por su dueño */ } }
      const rest = fs.readdirSync(path).filter((n) => n !== OWNER_FILE);
      if (rest.length) return { released: false, reason: `contenido desconocido en el candado: ${rest.join(", ")}` };
      fs.unlinkSync(join(path, OWNER_FILE));
      fs.rmdirSync(path);
      released = true;
      return { released: true };
    },
  };
}

/** Candado exterior + candado de archivo v7 dentro, con limpieza segura: si el interior falla, se libera el exterior.
 * `release` libera los dos (interior primero) y es idempotente; devuelve el motivo si el exterior se conserva. */
export function holdBenchLocks(thread: string, acquireInner: (file: string) => { release(): void }, o: { path?: string; maxHoldMs?: number } = {}) {
  const outer = acquireBenchLock({ thread, path: o.path, maxHoldMs: o.maxHoldMs });
  let inner: { release(): void };
  try { inner = acquireInner(outer.inner(V7_INNER_LOCK)); }
  catch (e) { outer.release(); throw e; }
  let done = false;
  return {
    outer,
    /** Cierre del banco: con procesos propios vivos el candado se CONSERVA (ni interior ni exterior), para que ninguna
     * otra carga arranque junto a ellos; solo la persona lo retira tras cerrarlos. Devuelve el aviso o el motivo. */
    settle(survivors: number): string | undefined {
      if (survivors > 0) return `candado conservado en ${outer.path} (hilo ${outer.owner.thread}, token ${outer.owner.token}): ${survivors} proceso(s) propio(s) vivos o limpieza sin confirmar; comprueba su cierre antes de liberarlo`;
      return this.release();
    },
    release(): string | undefined {
      if (!done) { done = true; try { inner.release(); } catch { /* el exterior decide */ } }
      const r = outer.release();
      return r.released ? undefined : r.reason;
    },
  };
}
