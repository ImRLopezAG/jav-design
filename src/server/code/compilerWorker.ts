/**
 * Hilo del compilador de capas de código en el backend embebido de Nightly. `esbuild-wasm` en su API de Node lanza
 * `node` del PATH; aquí se usa su API de navegador con el WASM del paquete (`worker: false`), como el compilador de
 * registry. Mismas reglas que `compileCode` en Node: solo `react` y `react/jsx-runtime`, resueltos a globales.
 */
export const CODE_COMPILER_WORKER = String.raw`
import {parentPort,workerData} from 'node:worker_threads';
try{
 const esbuild=await import(workerData.esbuild);const api=esbuild.default??esbuild;
 await api.initialize({wasmModule:await WebAssembly.compile(workerData.wasm),worker:false});
 const result=await api.build({stdin:{contents:workerData.source,loader:'tsx',sourcefile:'component.tsx',resolveDir:'/'},bundle:true,write:false,platform:'browser',format:'iife',globalName:'__JAV_MODULE__',jsx:'automatic',logLevel:'silent',sourcemap:false,tsconfigRaw:{},plugins:[{name:'closed-imports',setup(b){
  b.onResolve({filter:/.*/},a=>a.path!=='react'&&a.path!=='react/jsx-runtime'?{errors:[{text:'code: importación no permitida'}]}:{path:a.path,namespace:'jav-trusted-shim'});
  b.onLoad({filter:/.*/,namespace:'jav-trusted-shim'},a=>({contents:a.path==='react'?'module.exports=globalThis.__JAV_REACT__;':'module.exports=globalThis.__JAV_JSX__;',loader:'js'}));
 }}]});
 parentPort.postMessage({ok:true,js:result.outputFiles[0].text});
}catch{parentPort.postMessage({ok:false});}
`;
