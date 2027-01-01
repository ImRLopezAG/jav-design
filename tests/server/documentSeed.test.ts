// Fase B · siembra de documentos antes de abrir DocStore: sin pisar, sin enlaces, solo con la carpeta vacía de .jav.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { seedDocuments } from "../../src/server/documentSeed.ts";

test("copia solo .jav normales y nunca pisa ni siembra una carpeta con documentos", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "jav seed "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const seed = join(root, "seed"), docs = join(root, "docs");
  await mkdir(seed);
  await writeFile(join(seed, "a.jav"), "A");
  await writeFile(join(seed, "nota.txt"), "x");
  await writeFile(join(root, "fuera.jav"), "F");
  await symlink(join(root, "fuera.jav"), join(seed, "enlace.jav"));
  assert.equal(await seedDocuments(docs, seed), 1);
  assert.deepEqual((await readdir(docs)).sort(), ["a.jav"]);
  await writeFile(join(docs, "a.jav"), "mío");
  await writeFile(join(seed, "b.jav"), "B");
  assert.equal(await seedDocuments(docs, seed), 0);
  assert.equal(await readFile(join(docs, "a.jav"), "utf8"), "mío");
  assert.equal(await seedDocuments(join(root, "otra"), undefined), 0);
  assert.equal(await seedDocuments(join(root, "otra2"), "relativa"), 0);
});
