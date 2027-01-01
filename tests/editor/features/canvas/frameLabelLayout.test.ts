import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameLabelPosition, sameLabelCoordinate, frameLabelPositions } from '../../../../src/editor/features/canvas/frameLabelLayout.ts';

test('etiquetas comparten traslación conservando la posición visible y límites de anchura', () => {
  for (const origin of [{ x: 40, y: 50 }, { x: -999900.125, y: 999999.25 }, { x: 1500, y: -500 }]) {
    for (const r of [{ x: 120, y: 140, w: 200, h: 100 }, { x: -200, y: -10, w: 100, h: 200 }, { x: 790, y: 30, w: 300, h: 40 }]) {
      for (const inset of [4, 34]) {
        const p = frameLabelPosition(r, origin, 800, inset);
        assert.equal(p.x + origin.x, r.x);
        assert.equal(p.y + origin.y, p.clamped ? inset : r.y - 20);
        assert.equal(p.maxWidth, Math.max(0, Math.min(Math.max(r.w, 60), 320, 800 - r.x)));
      }
    }
  }
});

test('pan puro mantiene coordenadas locales; clamp y borde derecho siguen el viewport', () => {
  const before = frameLabelPosition({ x: 120, y: 200, w: 200, h: 100 }, { x: 40, y: 50 }, 800, 4);
  const after = frameLabelPosition({ x: 108, y: 194, w: 200, h: 100 }, { x: 28, y: 44 }, 800, 4);
  assert.deepEqual(after, before);
  assert.equal(frameLabelPosition({ x: 795, y: -40, w: 200, h: 200 }, { x: 0, y: 0 }, 800, 4).maxWidth, 5);
  assert.equal(frameLabelPosition({ x: 0, y: -40, w: 200, h: 200 }, { x: 0, y: 60 }, 800, 34).y, -26);
  assert.ok(sameLabelCoordinate(10, 10.0005));
  assert.ok(!sameLabelCoordinate(10, 10.002));
});

test("acciones de la etiqueta: alineadas al borde derecho de un frame ancho; fuera, a su derecha, en uno estrecho", async () => {
  const { FRAME_ACTIONS_W, frameActionsPosition } = await import("../../../../src/editor/features/canvas/frameLabelLayout.ts");
  const wide = frameActionsPosition({ x: 100, y: 200, w: 600, h: 400 }, { x: 0, y: 0 }, 1400, 4);
  assert.equal(wide.x, 700 - FRAME_ACTIONS_W);
  assert.equal(wide.y, 200 - 20 - 3);
  const narrow = frameActionsPosition({ x: 100, y: 200, w: 120, h: 400 }, { x: 0, y: 0 }, 1400, 4);
  assert.equal(narrow.x, 226);
  // Pegado al borde derecho del lienzo no se sale.
  const edge = frameActionsPosition({ x: 900, y: 200, w: 900, h: 400 }, { x: 0, y: 0 }, 1400, 4);
  assert.equal(edge.x, 1400 - 4 - FRAME_ACTIONS_W);
});

test('frameLabelPositions: la etiqueta de un frame estrecho acaba donde empieza la vecina de su fila', () => {
  const at = (x: number, y: number, w: number) => ({ x, y, w, h: 200 });
  const widths = (...rects: ReturnType<typeof at>[]) => frameLabelPositions(rects, { x: 0, y: 0 }, 1000, 0).map((p) => p.maxWidth);
  assert.deepEqual(widths(at(100, 100, 27), at(133, 100, 27), at(400, 100, 27)), [27, 60, 60]);
  assert.deepEqual(widths(at(133, 100, 27), at(100, 100, 27)), [60, 27]);
  assert.deepEqual(widths(at(100, 100, 27), at(133, 300, 27)), [60, 60]);
  // En el mismo sitio, la del frame de encima; en columna, la de arriba o la elegida.
  assert.deepEqual(widths(at(100, 100, 27), at(100, 100, 27)), [0, 60]);
  assert.deepEqual(widths(at(20, 100, 27), at(20, 110, 27), at(20, 120, 27)), [60, 0, 60]);
  const chosen = frameLabelPositions([at(20, 100, 27), at(20, 110, 27)], { x: 0, y: 0 }, 1000, 0, (i) => i === 1);
  assert.deepEqual(chosen.map((p) => p.maxWidth), [0, 60]);
});

/** Algoritmo previo (búsqueda lineal en `kept`), copiado literalmente como oráculo de la versión por cubos. */
function legacyPositions(rects: readonly { x: number; y: number; w: number; h: number }[], origin: { x: number; y: number }, viewportWidth: number, topInset: number, keep: (index: number) => boolean = () => false) {
  const out = rects.map((r) => frameLabelPosition(r, origin, viewportWidth, topInset));
  const order = out.map((_, i) => i).sort((a, b) => out[a]!.x - out[b]!.x);
  order.forEach((i, at) => {
    const label = out[i]!;
    for (let k = at + 1; k < order.length; k++) {
      const next = out[order[k]!]!;
      const room = next.x - label.x;
      if (room >= label.maxWidth + 6) break;
      if (room < 1 || Math.abs(next.y - label.y) >= 16) continue;
      label.maxWidth = Math.max(0, room - 6);
      break;
    }
  });
  const column = out.map((_, i) => i).sort((a, b) => Number(keep(b)) - Number(keep(a)) || out[a]!.y - out[b]!.y || b - a);
  const kept: typeof out = [];
  for (const i of column) {
    const label = out[i]!;
    if (kept.some((k) => Math.abs(k.x - label.x) < 1 && Math.abs(k.y - label.y) < 16)) label.maxWidth = 0;
    else kept.push(label);
  }
  return out;
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test('cubos de colisión equivalen al algoritmo lineal: rejillas, empates, negativos, fronteras subpíxel', () => {
  const cases: { x: number; y: number; w: number; h: number }[][] = [];
  // Rejilla del banco a varios zooms (tarjetas 340 × 260, ancho 320).
  for (const z of [0.05147, 0.02, 0.1, 0.5]) {
    const g = [];
    for (let i = 0; i < 1000; i++) g.push({ x: (i % 20) * 340 * z - 37.3, y: Math.floor(i / 20) * 260 * z - 11.7, w: 320 * z, h: 200 * z });
    cases.push(g);
  }
  // Fronteras exactas: |dx| = 1 − ε, 1, 1 + ε; |dy| = 16 − ε, 16, 16 + ε; cruces de celda y coordenadas negativas.
  const edges = [];
  for (const bx of [-17, -1, -0.5, 0, 0.999999, 15.9999, 16, 1e6]) {
    for (const dx of [0, 1 - 1e-9, 1, 1 + 1e-9, -(1 - 1e-9), -1]) {
      for (const dy of [0, 16 - 1e-9, 16, 16 + 1e-9, -(16 - 1e-9), -16, -0]) {
        edges.push({ x: bx, y: bx * 3, w: 10, h: 10 }, { x: bx + dx, y: bx * 3 + dy, w: 10, h: 10 });
      }
    }
  }
  cases.push(edges);
  // Aleatorios deterministas densos (muchos empates por y) y dispersos.
  for (const seed of [1, 2, 3, 4, 5]) {
    const r = rng(seed);
    const dense = [];
    for (let i = 0; i < 800; i++) dense.push({ x: Math.round(r() * 40) / 4 - 5, y: Math.round(r() * 80) / 2 - 20, w: r() * 100, h: r() * 60 });
    cases.push(dense);
    const sparse = [];
    for (let i = 0; i < 600; i++) sparse.push({ x: (r() - 0.5) * 4000, y: (r() - 0.5) * 3000, w: r() * 400, h: r() * 300 });
    cases.push(sparse);
  }
  // Valores no finitos: nunca chocan, igual que antes.
  cases.push([{ x: NaN, y: 0, w: 10, h: 10 }, { x: NaN, y: 0, w: 10, h: 10 }, { x: Infinity, y: 5, w: 10, h: 10 }, { x: 0, y: 5, w: 10, h: 10 }]);

  for (const rects of cases) {
    for (const origin of [{ x: 0, y: 0 }, { x: -999900.125, y: 12.5 }]) {
      for (const inset of [4, 34]) {
        for (const keep of [() => false, (i: number) => i % 7 === 3, (i: number) => i === rects.length - 1]) {
          assert.deepEqual(frameLabelPositions(rects, origin, 1440, inset, keep), legacyPositions(rects, origin, 1440, inset, keep));
        }
      }
    }
  }
});
