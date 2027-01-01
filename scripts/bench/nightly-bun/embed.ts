/** Experimento D/E: adapta copias de los bundles de 6cf0c6eb; nunca modifica producto ni paquete. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { pinnedBun } from '../../bunBackend.ts';
const OUT=resolve('.factory/nightly-bun-embedded'), SRC=join(OUT,'source');
const PACK=resolve('release-nightly/mac-arm64/Jav Design Nightly.app/Contents/Resources/server');
mkdirSync(SRC,{recursive:true});
const sha=(s:Uint8Array|string)=>createHash('sha256').update(s).digest('hex');
const source=(n:string)=>readFileSync(join(PACK,n),'utf8');
const put=(n:string,s:string)=>writeFileSync(join(SRC,n),s);
function extract(code:string,name:string):string {
 const ast=ts.createSourceFile('bundle.mjs',code,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let expression:string|undefined;
 const visit=(n:ts.Node)=>{if(ts.isVariableDeclaration(n)&&n.name.getText(ast)===name&&n.initializer)expression=n.initializer.getText(ast);if(ts.isBinaryExpression(n)&&n.left.getText(ast)===name&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken)expression=n.right.getText(ast);ts.forEachChild(n,visit);};visit(ast);
 if(!expression)throw Error(`No initializer ${name}`);
 return runInNewContext(expression,{JSON,String,COMPACT_SNAPSHOT_MARK:'\u0000jav-compact-1\n'});
}
function replace(code:string,a:string|RegExp,b:string):string {const next=code.replace(a,b);if(next===code)throw Error('Adapter did not match: '+a);return next;}
function physical(code:string,name:string){code=code.replace(/require\d*\.resolve\("(tailwindcss|esbuild-wasm\/lib\/browser\.js|esbuild-wasm\/esbuild\.wasm)"\)/g,(_m,p)=>'(__embDir(process.execPath)+"/node_modules/'+(p==='tailwindcss'?'tailwindcss/dist/lib.js':p)+'")');return `import {dirname as __embDir} from 'node:path';import {pathToFileURL as __embUrl} from 'node:url';const __embPhysical=__embUrl(__embDir(process.execPath)+'/${name}').href;\n`+code.replaceAll('import.meta.url','__embPhysical').replaceAll('import.meta.dirname','__embDir(process.execPath)');}
let server=source('server.mjs'),host=source('workerHost.mjs');
put('serializer-worker.mjs',extract(server,'WORKER_SOURCE'));
put('registry-worker.mjs',extract(server,'REGISTRY_COMPILER_WORKER'));
put('watchdog-worker.mjs',extract(host,'WATCHDOG'));
put('webSnapshotWorker.mjs',source('webSnapshotWorker.mjs'));
server=replace(server,'new Worker(WORKER_SOURCE, { eval: true,','new Worker(new URL("file:///$bunfs/root/serializer-worker.mjs"), {');
server=replace(server,'new URL("data:text/javascript," + encodeURIComponent(REGISTRY_COMPILER_WORKER))','new URL("file:///$bunfs/root/registry-worker.mjs")');
server=replace(server,/function decoderWorkerUrl\(moduleUrl = import.meta.url\) \{[\s\S]*?\n\}/,'function decoderWorkerUrl() { return new URL("file:///$bunfs/root/webSnapshotWorker.mjs"); }');
host=replace(host,'new Worker(WATCHDOG, { eval: true,','new Worker(new URL("file:///$bunfs/root/watchdog-worker.mjs"), {');
put('server.mjs',physical(server,'server.mjs'));
put('mcp.mjs',physical(source('mcp.mjs'),'mcp.mjs'));
put('handoff.mjs',physical(source('handoff.mjs'),'handoff.mjs'));
put('workerHost.mjs',physical(host,'workerHost.mjs'));
// El probe solo ejercita workers reales; no forma parte del arranque de server/mcp.
put('probe.mjs',`import {Worker} from 'node:worker_threads';import {readFileSync} from 'node:fs';import {createRequire} from 'node:module';import {dirname} from 'node:path';import {pathToFileURL} from 'node:url';
const req=createRequire(pathToFileURL(dirname(process.execPath)+'/probe.mjs'));const results=[];
async function worker(name,data,msg){const w=new Worker(new URL('./'+name,import.meta.url),{workerData:data,env:{BUN_JSC_verboseDiskCache:'1'}});try{return await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error(name+' timeout')),10000);w.once('error',reject);w.once('message',v=>{clearTimeout(t);resolve(v)});if(msg)w.postMessage(msg);});}finally{await w.terminate();}}
const s=await worker('serializer-worker.mjs',undefined,{id:1,json:JSON.stringify({name:'embedded-proof'})});if(!s.bytes||!s.snapshot)throw Error('serializer');results.push({worker:'serializer',ok:true});
const snap=await worker('webSnapshotWorker.mjs','jav-web-snapshot/1',{type:'decode',bytes:new TextEncoder().encode('{}').buffer,opts:{viewport:{w:1440,h:900},maxPageHeight:20000}});if(snap.type!=='error')throw Error('snapshot');results.push({worker:'snapshot',reply:snap});
const r=await worker('registry-worker.mjs',{input:{files:{'entry.tsx':'export default function Test(){return <div>Hello</div>}'},entry:'entry.tsx',baseCss:'',customCss:'',allow:[]},wasm:readFileSync(dirname(process.execPath)+'/node_modules/esbuild-wasm/esbuild.wasm'),esbuild:pathToFileURL(dirname(process.execPath)+'/node_modules/esbuild-wasm/lib/browser.js').href,tailwind:pathToFileURL(dirname(process.execPath)+'/node_modules/tailwindcss/dist/lib.js').href});if(!r.ok)throw Error('registry '+JSON.stringify(r));results.push({worker:'registry',ok:true,jsBytes:r.js.length});console.log(JSON.stringify(results));`);
put('entry.mjs',`const mode=process.argv.splice(2,1)[0];switch(mode){case 'server':await import('./server.mjs');break;case 'mcp':await import('./mcp.mjs');break;case 'handoff':await import('./handoff.mjs');break;case 'worker-host':(await import('./workerHost.mjs')).runWorkerHost();break;case 'probe':await import('./probe.mjs');break;default:throw Error('mode');}`);
const old=JSON.parse(readFileSync(resolve('.factory/nightly-bun-bytecode/build.json'),'utf8'));
const arms=old.arms.filter((a:{name:string})=>['node','compile'].includes(a.name));
const bun=pinnedBun();
for(const [name,bytecode] of [['embedded-bytecode',true],['embedded',false]] as const){
 const dir=join(OUT,name,'server');if(existsSync(dir))throw Error('Refusing overwrite '+dir);
 cpSync(PACK,dir,{recursive:true,filter:p=>!['server.mjs','mcp.mjs','handoff.mjs','workerHost.mjs','webSnapshotWorker.mjs','jav-backend'].some(n=>p===join(PACK,n))});
 const binary=join(dir,'jav-backend');
 const flags=['build',join(SRC,'entry.mjs'),...['serializer-worker.mjs','registry-worker.mjs','watchdog-worker.mjs','webSnapshotWorker.mjs'].map(n=>join(SRC,n)),'--compile','--minify','--format=esm','--target=bun','--external','@libsql/*','--external','esbuild','--external','esbuild-wasm','--external','bufferutil','--external','utf-8-validate','--no-compile-autoload-dotenv','--no-compile-autoload-bunfig','--no-compile-autoload-tsconfig','--no-compile-autoload-package-json',...(bytecode?['--bytecode']:[]),'--outfile',binary];
 const log=execFileSync(bun.path,flags,{cwd:SRC,env:{PATH:process.env.PATH,HOME:OUT},stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:120000});writeFileSync(join(OUT,name+'-build.log'),log);
 const b=readFileSync(binary);arms.push({name,binary,serverDir:dir,node:false,flags,bytes:b.length,gzipBytes:execFileSync('/usr/bin/gzip',['-9','-n','-c',binary],{maxBuffer:256*1024*1024}).length,sha256:sha(b)});console.log(name,b.length);
}
writeFileSync(join(OUT,'build.json'),JSON.stringify({commit:old.commit,bun,compression:old.compression,arms,adaptations:['physical resource URLs','eval/data URL workers extracted as explicit compiled entrypoints','static mode imports'],originalPayloadHashes:Object.fromEntries(['server.mjs','mcp.mjs','workerHost.mjs','webSnapshotWorker.mjs'].map(n=>[n,sha(source(n))]))},null,2));
