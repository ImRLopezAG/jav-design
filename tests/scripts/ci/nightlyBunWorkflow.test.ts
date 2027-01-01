import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const dir = join(import.meta.dirname, "../../../.github/workflows");
const source = readFileSync(join(dir, "nightly-bun.yml"), "utf8");

test("las acciones externas van fijadas a un SHA completo", () => {
  const uses = Array.from(source.matchAll(/uses:\s*(\S+)/g), m => m[1]);
  assert.ok(uses.length > 0);
  for (const ref of uses) assert.match(ref, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, ref);
});

test("solo lectura, sin secretos ni publicación", () => {
  assert.match(source, /^permissions:\n {2}contents: read\n\n/m);
  assert.doesNotMatch(source, /:\s*write\b/);
  assert.doesNotMatch(source, /secrets\.|GITHUB_TOKEN|gh-pages/i);
  // Publicar: CLI de GitHub, acciones de release, electron-builder con --publish y npm/bun publish.
  assert.doesNotMatch(source, /\bgh (release|api)\b|uses: [\w.-]+\/[\w.-]*release|--publish|\b(npm|bun) publish\b/i);
  assert.match(source, /persist-credentials: false/);
  assert.doesNotMatch(source, /continue-on-error:\s*true/);
  for (const days of source.matchAll(/retention-days: (\d+)/g)) assert.ok(Number(days[1]) <= 7);
});

test("manual y por rutas del backend, Bun fijado", () => {
  assert.match(source, /^ {2}workflow_dispatch:/m);
  assert.match(source, /^ {2}pull_request:\n {4}paths:/m);
  for (const path of ["src/server/**", "desktop/**", "package-lock.json", ".github/workflows/nightly-bun.yml"])
    assert.ok(source.includes(`"${path}"`), path);
  assert.match(source, /bun-version: 1\.5\.0\n/);
  assert.match(source, /test "\$\(bun --version\)" = 1\.5\.0/);
});

test("una celda nativa por destino soportado, comprobada en su runner", () => {
  const cells = Array.from(source.matchAll(/- \{ target: ([\w-]+), runner: ([\w.-]+), os: (\w+), arch: (\w+), unpacked: [\w-]+ \}/g), m => [m[1], m[3], m[4], m[2]]);
  assert.deepEqual(cells.map(c => c[0]).sort(),
    ["linux-arm64", "linux-x64", "macos-arm64", "macos-x64", "windows-arm64", "windows-x64"]);
  for (const [target, , , runner] of cells) if (target.startsWith("macos")) assert.match(runner, /^macos-26/);
  for (const [target, os, arch] of cells) {
    assert.equal(os, { macos: "macOS", windows: "Windows", linux: "Linux" }[target.split("-")[0]]);
    assert.equal(arch, target.endsWith("arm64") ? "ARM64" : "X64");
  }
  assert.match(source, /"\$RUNNER_OS" != "\$WANT_OS" \|\| "\$RUNNER_ARCH" != "\$WANT_ARCH"/);
  assert.match(source, /fail-fast: false/);
  assert.match(source, /smoke-desktop-packaged\.ts --channel nightly --backend bun-embedded/);
});

test("cada celda prueba el bytecode del paquete y sube el paquete ejecutable con su recibo", () => {
  assert.match(source, /BUN_JSC_verboseDiskCache: "1"/);
  assert.match(source, /handoff --help/);
  assert.match(source, /grep -q "Cache hit for sourceCode"/);
  assert.match(source, /tar -C release-nightly -czf - "\$UNPACKED" "\$UNPACKED-receipt\.json" > "\$RUNNER_TEMP\/nightly-bun\/package\.tar\.gz"/);
  assert.match(source, /path: \$\{\{ runner\.temp \}\}\/nightly-bun\//);
});

test("el resultado exige éxito de toda la matriz, también si se omite o cancela", () => {
  const gate = source.split(/^ {2}result:\s*$/m)[1]!;
  assert.match(gate, /^ {4}needs: \[native\]$/m);
  assert.match(gate, /^ {4}if: always\(\)$/m);
  assert.match(gate, /if \[\[ "\$RESULT" != success \]\]; then/);
});

test("Required CI no depende de este flujo", () => {
  assert.doesNotMatch(readFileSync(join(dir, "ci.yml"), "utf8"), /nightly-bun/);
});
