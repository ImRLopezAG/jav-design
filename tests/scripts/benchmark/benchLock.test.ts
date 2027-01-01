import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireBenchLock, holdBenchLocks, OWNER_FILE, V7_INNER_LOCK } from "../../../scripts/benchmark/benchLock.ts";

const scratch = () => mkdtempSync(join(tmpdir(), "jav-lock-test-"));

test("ruta ocupada con cualquier forma: no se adquiere ni se toca", () => {
  const root = scratch();
  try {
    const dir = join(root, "d"); mkdirSync(dir);
    const file = join(root, "f"); writeFileSync(file, "123:gateRun\n");
    const link = join(root, "l"); symlinkSync(join(root, "nada"), link);
    for (const path of [dir, file, link]) assert.throws(() => acquireBenchLock({ thread: "t", path }), /ocupado/);
    assert.equal(readFileSync(file, "utf8"), "123:gateRun\n");
    assert.ok(existsSync(dir));
    assert.throws(() => acquireBenchLock({ thread: "t", path: file }), (err: Error) => {
      assert.doesNotMatch(err.message, /123:gateRun/); return true;
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("propiedad registrada, liberación idempotente y límite de 45 minutos", () => {
  const root = scratch(), path = join(root, "lock");
  try {
    let now = 1_000_000;
    const l = acquireBenchLock({ thread: "hilo-a", path, now: () => now });
    const owner = JSON.parse(readFileSync(join(path, OWNER_FILE), "utf8"));
    assert.equal(owner.thread, "hilo-a"); assert.equal(owner.pid, process.pid); assert.equal(owner.acquiredAtMs, now); assert.ok(owner.processStartMs <= now);
    assert.throws(() => acquireBenchLock({ thread: "hilo-b", path }), /ocupado/, "un segundo participante no arranca");
    assert.equal(l.remainingMs(now), 45 * 60_000);
    now += 45 * 60_000 + 1; assert.ok(l.remainingMs(now) < 0);
    assert.throws(() => acquireBenchLock({ thread: "x", path: join(root, "o"), maxHoldMs: 46 * 60_000 }), /45/);
    assert.deepEqual(l.release(), { released: true }); assert.ok(!existsSync(path));
    assert.deepEqual(l.release(), { released: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("un candado reemplazado por otro participante nunca se borra", () => {
  const root = scratch(), path = join(root, "lock");
  try {
    const l = acquireBenchLock({ thread: "a", path });
    renameSync(path, join(root, "viejo"));
    const other = acquireBenchLock({ thread: "b", path });
    const r = l.release();
    assert.equal(r.released, false); assert.match(r.reason!, /reemplazado/);
    assert.ok(existsSync(join(path, OWNER_FILE)), "el candado ajeno sigue");
    assert.equal(l.remainingMs(), -1);
    assert.deepEqual(other.release(), { released: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("candado de archivo v7: solo dentro del directorio propio; en la ruta exterior choca", () => {
  const root = scratch(), path = join(root, "lock");
  try {
    const l = acquireBenchLock({ thread: "a", path });
    // La herramienta v7 crea su candado con `openSync(file, "wx")`: en la ruta del directorio falla.
    assert.throws(() => openSync(path, "wx", 0o600));
    const inner = l.inner(V7_INNER_LOCK);
    writeFileSync(inner, "token\n", { flag: "wx" });
    assert.throws(() => l.inner("../fuera"));
    writeFileSync(join(path, "ajeno"), "x");
    const kept = l.release();
    assert.equal(kept.released, false, "contenido desconocido conserva el directorio");
    assert.ok(!existsSync(inner), "el interno declarado sí se quita");
    rmSync(join(path, "ajeno"));
    assert.deepEqual(l.release(), { released: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("dos candados: si el interior falla se libera el exterior; liberar quita ambos", () => {
  const root = scratch(), path = join(root, "lock");
  try {
    assert.throws(() => holdBenchLocks("a", () => { throw new Error("v7 ocupado"); }, { path }), /v7 ocupado/);
    assert.ok(!existsSync(path), "sin candado huérfano");
    let innerFile = "";
    const h = holdBenchLocks("a", (f) => { innerFile = f; writeFileSync(f, "t\n", { flag: "wx" }); return { release: () => rmSync(f) }; }, { path });
    assert.equal(innerFile, join(path, V7_INNER_LOCK));
    assert.equal(h.release(), undefined); assert.ok(!existsSync(path));
    assert.equal(h.release(), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("cierre con supervivientes: el candado se conserva y bloquea a otros", () => {
  const root = scratch(), path = join(root, "lock");
  try {
    const h = holdBenchLocks("a", (f) => { writeFileSync(f, "t\n", { flag: "wx" }); return { release: () => rmSync(f) }; }, { path });
    assert.match(h.settle(2)!, /conservado.*2 proceso/);
    assert.ok(existsSync(join(path, OWNER_FILE)) && existsSync(join(path, V7_INNER_LOCK)));
    assert.throws(() => acquireBenchLock({ thread: "b", path }), /ocupado/);
    assert.equal(h.settle(0), undefined); assert.ok(!existsSync(path));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
