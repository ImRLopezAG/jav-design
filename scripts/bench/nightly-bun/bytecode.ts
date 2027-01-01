/** Comparación acotada del despachador de 6cf0c6eb: --build, luego --execute (sin ventana).
 * Reutiliza el muestreador v7, pero atribuye SOLO PID+arranque propios y descendientes.
 * Las cargas server.mjs/mcp.mjs siguen externas e idénticas: bytecode no las precompila.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { freePort, pinnedBun } from '../../bunBackend.ts';
import { assertSafePorts } from '../../safePorts.ts';
import { holdBenchLocks } from '../../benchmark/benchLock.ts';
import { BATCH } from './contract.ts';
import { makeProfile } from './exec.ts';
import { BASELINE_APP, V7_ROOT } from './run.ts';
import { loadV7, type Ident, type NativeSampler, type Usage } from './v7.ts';
import { key, ownedTree, reduceWindow, type Tick } from './mcpAccount.ts';
import { makeDoc } from '../fixtures.ts';
const outArg = process.argv.indexOf('--out');
const OUT = resolve(outArg < 0 ? '.factory/nightly-bun-bytecode' : process.argv[outArg + 1]!);
const APP = resolve('release-nightly/mac-arm64/Jav Design Nightly.app');
const COMMIT = '6cf0c6eb5ffa97ca28c0acace871c9cbcdb1232f';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const gzipBytes = (path: string) => execFileSync('/usr/bin/gzip', ['-9', '-n', '-c', path], { maxBuffer: 256 * 1024 * 1024 }).length;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
export interface Arm { name: string; binary: string; serverDir: string; node: boolean; flags: string[]; bytes: number; gzipBytes: number; sha256: string; extraEnv?: Record<string,string> }
interface Row { arm: string; mode: string; round: number; valid: boolean; error?: string; metrics: Record<string, number>; root?: Ident; descendants: Ident[]; leftovers: number; stderr: string }
function build() {
  const bun = pinnedBun();
  const identity = JSON.parse(readFileSync(join(APP, 'Contents/Resources/build-identity.json'), 'utf8'));
  if (identity.commit !== COMMIT || identity.dirty) throw Error('Se exige el paquete limpio medido de 6cf0c6eb');
  const entry = execFileSync('git', ['show', `${COMMIT}:src/server/desktopBackend.ts`]);
  const source = join(OUT, 'jav-backend.ts'); writeFileSync(source, entry);
  const arms: Arm[] = [];
  const specs = [['compile', []], ['minify', ['--minify']], ['bytecode', ['--minify', '--bytecode', '--format=esm']]] as const;
  for (const [name, extra] of specs) {
    const dir = join(OUT, name, 'server');
    if (existsSync(dir)) throw Error(`Ya existe ${dir}; no se sobrescribe`);
    cpSync(join(APP, 'Contents/Resources/server'), dir, { recursive: true, filter: p => !p.endsWith('/jav-backend') });
    const binary = join(dir, 'jav-backend');
    const flags = ['build', source, '--compile', '--target=bun', '--define', 'JAV_BACKEND_ENTRY=true', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig', '--no-compile-autoload-tsconfig', '--no-compile-autoload-package-json', ...extra, '--outfile', binary];
    const output = execFileSync(bun.path, flags, { cwd: OUT, env: { PATH: process.env.PATH, HOME: OUT }, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
    writeFileSync(join(OUT, `${name}-build.log`), output);
    const b = readFileSync(binary);
    arms.push({ name, binary, serverDir: dir, node: false, flags, bytes: b.length, gzipBytes: gzipBytes(binary), sha256: sha(b) });
  }
  const binary = join(BASELINE_APP, 'Contents/MacOS/Jav Design Nightly'), b = readFileSync(binary);
  arms.unshift({ name: 'node', binary, serverDir: join(BASELINE_APP, 'Contents/Resources/server'), node: true, flags: ['ELECTRON_RUN_AS_NODE=1'], bytes: b.length, gzipBytes: gzipBytes(binary), sha256: sha(b) });
  writeFileSync(join(OUT, 'build.json'), JSON.stringify({ commit: COMMIT, bun, compression: '/usr/bin/gzip -9 -n -c', entryHash: sha(entry), measuredBinaryHash: sha(readFileSync(join(APP, 'Contents/Resources/server/jav-backend'))), payloadHashes: Object.fromEntries(['server.mjs', 'mcp.mjs'].map(n => [n, sha(readFileSync(join(APP, 'Contents/Resources/server', n)))])), arms }, null, 2));
  console.log('Built', arms.map(a => a.name).join(', '));
}
function http(port: number, body?: unknown): Promise<{ status: number; value: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: body ? '/api/rpc' : '/api/health', method: body ? 'POST' : 'GET', agent: false,
      headers: { 'content-type': 'application/json', 'x-jav-client': 'mcp' } }, res => {
      let raw = ''; res.setEncoding('utf8'); res.on('data', d => { raw += d; if (raw.length > 1048576) req.destroy(Error('Respuesta excesiva')); });
      res.on('error', reject); res.on('end', () => { try { resolve({ status: res.statusCode ?? 0, value: JSON.parse(raw) }); } catch (e) { reject(e); } });
    }); req.setTimeout(1000, () => req.destroy(Error('HTTP timeout'))); req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined);
  });
}
function cpu(us: Usage[]) { return us.reduce((n, u) => n + u.userNs + u.systemNs, 0) / 1e9; }
export async function run(sampler: NativeSampler, arm: Arm, mode: 'mcp' | 'server', round: number): Promise<Row> {
  const port = await freePort(); assertSafePorts({ server: port });
  const prof = makeProfile(port, 0), doc = makeDoc(10), docPath = join(prof.docsDir, 'bench.jav');
  writeFileSync(docPath, JSON.stringify(doc));
  const row: Row = { arm: arm.name, mode, round, valid: false, metrics: {}, descendants: [], leftovers: 0, stderr: '' };
  const known = new Map<string, Ident>(); let child: ChildProcess | undefined;
  let closed = false, readyAt = 0;
  // Primera ejecución de cada modo desde una copia nueva; no vacía la caché del SO.
  if (round === 0 && process.argv.includes('--cold-copy')) {
    const copy = join(prof.tmp, 'cold-copy');
    if (arm.node) {
      cpSync(dirname(dirname(dirname(arm.binary))), copy, { recursive: true });
      arm = { ...arm, binary: join(copy, 'Contents/MacOS/Jav Design Nightly'), serverDir: join(copy, 'Contents/Resources/server') };
    } else {
      cpSync(arm.serverDir, copy, { recursive: true });
      arm = { ...arm, binary: join(copy, 'jav-backend'), serverDir: copy };
    }
  }
  const started = performance.now();
  try {
    const env = { ...prof.env, PATH: '/usr/bin:/bin', HOME: prof.home, TMPDIR: prof.home, JAV_DIST_DIR: join(APP, 'Contents/Resources/editor'), JAV_MCP_AUTOSTART: '0', JAV_MCP_PRESENCE_SESSION: '0', JAV_MCP_BUNDLE: join(arm.serverDir, 'mcp.mjs'), JAV_INSTANCE_ID: 'bytecode-bench', ...(arm.node ? { ELECTRON_RUN_AS_NODE: '1' } : {}), ...arm.extraEnv };
    child = spawn(arm.binary, arm.node ? [join(arm.serverDir, `${mode}.mjs`)] : [mode], { env, cwd: prof.home, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    child.on('close', () => { closed = true; }); child.on('error', e => { row.error = e.message; });
    child.stdin!.on('error', () => {}); child.stderr!.setEncoding('utf8').on('data', d => { if (row.stderr.length < 4096) row.stderr += d; });
    let buf = '';
    child.stdout!.setEncoding('utf8').on('data', d => {
      if (mode !== 'mcp') return;
      buf += d;
      if (buf.length > 1048576) { row.error = 'MCP response too large'; return; }
      let i: number; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(line); if (m.id === 1 && m.result?.serverInfo) readyAt ||= performance.now(); } catch { /* líneas incompletas/no JSON no acreditan ready */ } }
    });
    if (mode === 'mcp') child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bytecode-bench', version: '1' } } }) + '\n');
    for (const end = Date.now() + 20000; Date.now() < end && (!row.root || !readyAt);) {
      if (closed || row.error) throw Error(row.error ?? 'Exited before ready');
      if (!row.root) { const t = await sampler.tick([]); const p = t.procs.find(p => p.pid === child!.pid && p.ppid === process.pid); if (p) row.root = { pid: p.pid, startUs: p.startUs }; }
      if (mode === 'server' && !readyAt) { const h = await http(port).catch(() => undefined); if (h?.status === 200) readyAt = performance.now(); }
      if (!readyAt || !row.root) await sleep(5);
    }
    if (!row.root || !readyAt) throw Error('Ready/identity timeout');
    const sample = async (): Promise<Tick> => {
      const t = await sampler.tick([]), tree = ownedTree([row.root!], known, t.procs), u = await sampler.tick(tree.members);
      return { atMs: Date.now(), members: tree.members, missingRoots: tree.missingRoots, usage: u.usage, errors: u.errors };
    };
    const ready = await sample(); if (ready.errors.length || ready.missingRoots.length) throw Error('Unreadable ready process');
    row.metrics.readyMs = readyAt - started; row.metrics.cpuToReadySeconds = cpu(ready.usage); row.metrics.cpuReadyReadDelayMs = performance.now() - readyAt;
    await sleep(2000);
    const ticks: Tick[] = [];
    for (const end = Date.now() + 2000; Date.now() <= end;) { const t = Date.now(); ticks.push(await sample()); await sleep(Math.max(0, 100 - (Date.now() - t))); }
    const w = reduceWindow(ticks, [row.root], 100); if (!w.ok) throw Error(w.reason);
    Object.assign(row.metrics, { rssMiB: w.rssMiB.median, footprintMiB: w.footprintMiB.median, idleCpuSeconds: w.cpuSecondsWindow, cumulativeCpuSeconds: w.cpuSecondsCumulative, idleWindowMs: ticks.at(-1)!.atMs - ticks[0]!.atMs });
    if (mode === 'server') {
      const text = 'Bytecode disk save 01', start = performance.now();
      const result = await http(port, { method: 'batch', params: { docId: 'bench', agent: 'Bytecode benchmark', ops: [{ op: 'update', id: 'c0-title', props: { text } }] } });
      if (result.status !== 200 || result.value.ok !== true) throw Error(`Save RPC failed: ${JSON.stringify(result)}`);
      row.metrics.saveAckMs = performance.now() - start;
      for (const end = Date.now() + 10000; Date.now() < end && !readFileSync(docPath, 'utf8').includes(text);) await sleep(5);
      if (!readFileSync(docPath, 'utf8').includes(text)) throw Error('Save missing on disk');
      row.metrics.saveMs = performance.now() - start;
    }
    row.valid = true;
  } catch (e) { row.error = (e as Error).message; }
  finally {
    if (child && !closed) { if (mode === 'server' && child.connected) child.send({ type: 'jav:shutdown' }); else child.stdin?.end(); }
    for (const end = Date.now() + 5000; !closed && Date.now() < end;) await sleep(20);
    if (child && !closed) child.kill('SIGTERM');
    for (const end = Date.now() + 5000; !closed && Date.now() < end;) await sleep(20);
    if (row.root) known.set(key(row.root), row.root);
    const live = new Set((await sampler.tick([])).procs.map(key)); row.descendants = [...known.values()]; row.leftovers = [...known.keys()].filter(k => live.has(k)).length;
    if (!closed && child) row.leftovers = Math.max(1, row.leftovers);
    if (row.leftovers) { row.valid = false; row.error = 'Own processes remain; stopped, profile preserved'; } else rmSync(prof.tmp, { recursive: true, force: true });
  }
  return row;
}
async function execute() {
  const config = JSON.parse(readFileSync(join(OUT, 'build.json'), 'utf8')) as { arms: Arm[] };
  // Se verifica y carga v7 antes del candado (solo lectura); ninguna carga arranca sin los dos candados.
  const v7 = await loadV7(V7_ROOT);
  const locks = holdBenchLocks(`nightly-bun-bytecode:${process.pid}`, (f) => v7.platform.acquireBenchLock(f), { maxHoldMs: BATCH.maxHoldMs });
  let sampler: NativeSampler;
  try { sampler = v7.sampler.startNativeSampler(v7.sampler.buildHelper(resolve('.factory/bench'))); }
  catch (e) { const kept = locks.release(); if (kept) console.error(`candado conservado: ${kept}`); throw e; }
  let batchClosed = false, survivors = 0;
  const path = join(OUT, 'ledger.jsonl');
  const rows: Row[] = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Row) : [];
  try {
    for (let round = 0; round <= 10; round++) for (const mode of ['mcp', 'server'] as const) {
      const rotated = [...config.arms.slice(round % 4), ...config.arms.slice(0, round % 4)]; if (round % 2) rotated.reverse();
      for (const arm of rotated) {
        const prior = () => rows.filter(r => r.arm === arm.name && r.mode === mode && r.round === round);
        if (prior().some(r => r.valid)) continue;
        for (let attempt = prior().length; attempt < 4; attempt++) {
          if (locks.outer.remainingMs() < BATCH.slotBudgetMs) { batchClosed = true; throw Error('lote cerrado: la siguiente corrida no cabe en < 45 min de candado; reanuda con el mismo registro'); }
          survivors = 1; // limpieza desconocida hasta que la corrida devuelve su recibo
          const r = await run(sampler, arm, mode, round); survivors = r.leftovers; rows.push(r); appendFileSync(path, JSON.stringify(r) + '\n');
          console.log(`${round === 0 ? (process.argv.includes('--cold-copy') ? 'cold-ish copy' : 'warmup') : round} ${mode} ${arm.name} attempt ${attempt}: ${r.valid ? 'ok' : r.error}`);
          if (r.leftovers) { survivors = r.leftovers; throw Error(r.error); }
          if (r.valid) break;
        }
        if (!prior().some(r => r.valid)) throw Error(`No valid sample after bounded retries: ${arm.name}/${mode}/${round}`);
      }
    }
  } finally { await sampler.close(); const kept = locks.settle(survivors); if (kept) console.error(kept); }
  if (batchClosed) return;
  const stat = (ns: number[]) => { const a = ns.sort((a,b) => a-b); return { n:a.length, median: (a[Math.floor((a.length-1)/2)]! + a[Math.ceil((a.length-1)/2)]!) / 2, min:a[0], max:a.at(-1) }; };
  const cells = config.arms.flatMap(a => ['mcp', 'server'].map(mode => { const rs = rows.filter(r => r.arm === a.name && r.mode === mode && r.round > 0 && r.valid); const keys = [...new Set(rs.flatMap(r => Object.keys(r.metrics)))]; return { arm:a.name, mode, n:rs.length, metrics:Object.fromEntries(keys.map(k => [k,stat(rs.map(r => r.metrics[k]!))])) }; }));
  writeFileSync(join(OUT, 'summary.json'), JSON.stringify({ config, settleMs:2000, idleMs:2000, clients:1, cells, coldish: process.argv.includes('--cold-copy') ? rows.filter(r => r.round === 0 && r.valid) : undefined }, null, 2));
}
mkdirSync(OUT, { recursive:true, mode:0o700 });
if (process.argv.includes('--build')) build();
if (process.argv.includes('--execute')) await execute();
