/** Geometría nativa de ventanas en macOS, SOLO LECTURA y reutilizable (sin dependencias del banco).
 * Lee `CGWindowListCopyWindowInfo(OnScreenOnly | ExcludeDesktopElements)` (orden de delante a atrás) y los marcos de
 * `NSScreen` por `osascript -l JavaScript`: no compila nada ni mueve, activa, cierra ni enfoca ventanas, y nunca
 * interactúa con SecurityAgent ni con el bloqueo. No lee títulos (exigirían permiso de grabación de pantalla).
 * `unobscuredVerdict` es puro: demuestra que una ventana propia está en pantalla, entera dentro de un monitor, en la
 * geometría pedida y sin ninguna ventana por encima que la cruce. Nunca se deduce de `document.hasFocus()`. */
import { execFile } from "node:child_process";

export interface Rect { x: number; y: number; width: number; height: number }
/** Una ventana de la lista del sistema, en el orden recibido (índice 0 = la de más delante). */
export interface WindowInfo { number: number; pid: number; owner: string; layer: number; alpha: number; bounds: Rect; onscreen: boolean }
/** Instantánea: ventanas de delante a atrás y monitores en coordenadas globales con origen arriba a la izquierda. */
export interface GeometrySnapshot { atMs: number; windows: WindowInfo[]; displays: Rect[] }
export type Unobscured = { ok: true; window: WindowInfo; display: Rect } | { ok: false; reason: string; coveredBy?: Array<{ owner: string; pid: number; layer: number }> };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
const rectOf = (b: unknown): Rect | null => {
  const o = (b ?? {}) as Record<string, unknown>;
  const r = { x: num(o.X), y: num(o.Y), width: num(o.Width), height: num(o.Height) };
  return Object.values(r).every(Number.isFinite) && r.width >= 0 && r.height >= 0 ? r : null;
};

/** Valida la salida del script. Falla cerrada: cualquier entrada ilegible invalida la instantánea entera. */
export function parseGeometry(json: string, atMs: number): GeometrySnapshot {
  const raw = JSON.parse(json) as { windows?: unknown; displays?: unknown };
  if (!Array.isArray(raw.windows) || !Array.isArray(raw.displays) || raw.displays.length === 0) throw new Error("geometría: lista de ventanas o monitores ausente");
  const windows = raw.windows.map((w, i): WindowInfo => {
    const o = w as Record<string, unknown>, bounds = rectOf(o.kCGWindowBounds);
    const info = { number: num(o.kCGWindowNumber), pid: num(o.kCGWindowOwnerPID), owner: typeof o.kCGWindowOwnerName === "string" ? o.kCGWindowOwnerName : "", layer: num(o.kCGWindowLayer), alpha: num(o.kCGWindowAlpha ?? 1), bounds: bounds!, onscreen: o.kCGWindowIsOnscreen !== false };
    if (!bounds || ![info.number, info.pid, info.layer, info.alpha].every(Number.isFinite)) throw new Error(`geometría: ventana ${i} ilegible`);
    return info;
  });
  const displays = raw.displays.map((d, i) => { const r = rectOf(d); if (!r || !r.width || !r.height) throw new Error(`geometría: monitor ${i} ilegible`); return r; });
  return { atMs, windows, displays };
}

const intersects = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const inside = (a: Rect, d: Rect) => a.x >= d.x && a.y >= d.y && a.x + a.width <= d.x + d.width && a.y + a.height <= d.y + d.height;
const same = (a: Rect, b: Rect, tol: number) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.width - b.width) <= tol && Math.abs(a.height - b.height) <= tol;

/** La ventana objetivo = la única ventana de capa 0 de `pids` con la geometría `expected`. Cualquier ventana de delante
 * (también propia o del sistema) con alfa > 0 y área que la cruce la tapa; SecurityAgent se nombra en el motivo. */
export function unobscuredVerdict(s: GeometrySnapshot, o: { pids: ReadonlySet<number>; expected: Rect; tolerancePx?: number }): Unobscured {
  const tol = o.tolerancePx ?? 0;
  const idx = s.windows.map((w, i) => ({ w, i })).filter(({ w }) => o.pids.has(w.pid) && w.layer === 0 && w.alpha > 0 && w.bounds.width > 0 && w.bounds.height > 0);
  const matches = idx.filter(({ w }) => same(w.bounds, o.expected, tol));
  if (!matches.length) return { ok: false, reason: idx.length ? `ventana propia fuera de la geometría pedida (${idx.map(({ w }) => `${w.bounds.x},${w.bounds.y},${w.bounds.width}x${w.bounds.height}`).join("; ")})` : "ninguna ventana propia en pantalla" };
  if (matches.length > 1) return { ok: false, reason: "varias ventanas propias con la geometría pedida" };
  const { w, i } = matches[0]!;
  if (!w.onscreen) return { ok: false, reason: "ventana propia fuera de pantalla" };
  const display = s.displays.find((d) => inside(w.bounds, d));
  if (!display) return { ok: false, reason: "ventana propia no cabe entera en un monitor" };
  const above = s.windows.slice(0, i).filter((x) => x.alpha > 0 && x.bounds.width > 0 && x.bounds.height > 0 && intersects(x.bounds, w.bounds));
  if (above.length) {
    const sa = above.some((x) => x.owner === "SecurityAgent");
    return { ok: false, reason: sa ? "ventana cubierta por un diálogo de SecurityAgent (no se toca)" : `ventana cubierta por ${above.map((x) => x.owner || `pid ${x.pid}`).join(", ")}`, coveredBy: above.map((x) => ({ owner: x.owner, pid: x.pid, layer: x.layer })) };
  }
  return { ok: true, window: w, display };
}

/** Lecturas con veredicto: hueco mayor que `maxGapMs` dentro de [inicio, fin] o cualquier lectura mala invalidan. Puro. */
export interface GeometrySample { atMs: number; ok: boolean; reason?: string; windowPresent?: boolean }
export function geometryProblems(samples: readonly GeometrySample[], startMs: number, endMs: number, maxGapMs: number): string[] {
  // La última lectura previa al inicio sirve de arranque del hueco; solo cuentan como malas las de dentro de la ventana.
  const before = samples.filter((s) => s.atMs < startMs).at(-1);
  const inWin = samples.filter((s) => s.atMs >= startMs && s.atMs <= endMs);
  if (!inWin.length && !before) return ["geometría: sin lecturas en la ventana"];
  const p: string[] = [];
  if (before && !before.ok && (inWin[0]?.atMs ?? endMs) > startMs) p.push(`geometría al inicio: ${before.reason ?? "inválida"}`);
  let last = before?.atMs ?? startMs;
  for (const s of inWin) {
    if (!s.ok) p.push(`geometría a ${s.atMs}: ${s.reason ?? "inválida"}`);
    if (s.atMs - last > maxGapMs) p.push(`geometría: hueco de ${s.atMs - last} ms`);
    last = s.atMs;
  }
  if (endMs - last > maxGapMs) p.push(`geometría: hueco final de ${endMs - last} ms`);
  return [...new Set(p)];
}

/** Script JXA fijo (sin interpolar datos). Convierte los marcos de NSScreen (origen abajo) al origen arriba de CG
 * usando la altura del monitor principal. 1 = OnScreenOnly, 16 = ExcludeDesktopElements, 0 = kCGNullWindowID. */
export const GEOMETRY_JXA = `ObjC.import("CoreGraphics"); ObjC.import("AppKit");
const w = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || [];
const screens = $.NSScreen.screens.js || [];
const H = screens.length ? screens[0].frame.size.height : 0;
const displays = screens.map((s) => { const f = s.frame; return { X: f.origin.x, Y: H - (f.origin.y + f.size.height), Width: f.size.width, Height: f.size.height }; });
JSON.stringify({ windows: w.map((x) => ({ kCGWindowNumber: x.kCGWindowNumber, kCGWindowOwnerPID: x.kCGWindowOwnerPID, kCGWindowOwnerName: x.kCGWindowOwnerName, kCGWindowLayer: x.kCGWindowLayer, kCGWindowAlpha: x.kCGWindowAlpha, kCGWindowBounds: x.kCGWindowBounds, kCGWindowIsOnscreen: x.kCGWindowIsOnscreen })), displays });`;

/** Una lectura nativa (≈ 100–300 ms). Entorno mínimo, plazo fijo, salida acotada. */
export function readWindowGeometry(timeoutMs = 2000, now: () => number = Date.now): Promise<GeometrySnapshot> {
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", GEOMETRY_JXA], { encoding: "utf8", timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" } }, (err, out) => {
      const at = now();
      if (err) return reject(new Error(`geometría: osascript falló (${(err as NodeJS.ErrnoException).code ?? "error"})`));
      try { resolve(parseGeometry(out.trim(), at)); } catch (e) { reject(e); }
    });
  });
}

/** Modo cubierto: como `unobscuredVerdict`, pero una ventana por encima no invalida; se registra como estado de
 * obstrucción (dueño, capa, alfa y rectángulo, ordenado) para compararlo entre muestras y entre brazos. Solo lectura. */
export type GeometryState = { ok: true; window: WindowInfo; display: Rect; obstruction: string[] } | { ok: false; reason: string };
export function geometryState(s: GeometrySnapshot, o: { pids: ReadonlySet<number>; expected: Rect; tolerancePx?: number }): GeometryState {
  const v = unobscuredVerdict(s, o);
  if (v.ok) return { ok: true, window: v.window, display: v.display, obstruction: [] };
  if (!v.coveredBy) return { ok: false, reason: v.reason };
  const tol = o.tolerancePx ?? 0;
  const i = s.windows.findIndex((w) => o.pids.has(w.pid) && w.layer === 0 && w.alpha > 0 && same(w.bounds, o.expected, tol));
  const w = s.windows[i]!, display = s.displays.find((d) => inside(w.bounds, d))!;
  return { ok: true, window: w, display, obstruction: s.windows.slice(0, i).filter((x) => x.alpha > 0 && x.bounds.width > 0 && x.bounds.height > 0 && intersects(x.bounds, w.bounds)).map((x) => JSON.stringify([x.owner, x.layer, x.alpha, x.bounds.x, x.bounds.y, x.bounds.width, x.bounds.height])).sort() };
}
/** Estado de obstrucción estable en las muestras válidas de [inicio, fin]. Puro. */
export function obstructionProblems(samples: ReadonlyArray<GeometrySample & { obstruction?: string[] }>, startMs: number, endMs: number): { obstruction?: string[]; problems: string[] } {
  const xs = samples.filter((s) => s.ok && s.atMs >= startMs && s.atMs <= endMs);
  if (!xs.length) return { problems: ["obstrucción: sin muestras válidas"] };
  const k = (s: { obstruction?: string[] }) => JSON.stringify(s.obstruction ?? null);
  if (xs.some((s) => !s.obstruction)) return { problems: ["obstrucción: muestra sin estado"] };
  if (new Set(xs.map(k)).size > 1) return { problems: ["obstrucción: cambió dentro de la corrida"] };
  return { obstruction: xs[0]!.obstruction, problems: [] };
}
