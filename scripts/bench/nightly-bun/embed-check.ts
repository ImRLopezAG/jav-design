/** Cobertura real y perfil corto, fuera del banco cronometrado. */
import {cpSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {run,type Arm} from './bytecode.ts';
import {loadV7} from './v7.ts';
import {V7_ROOT} from './run.ts';
const out=resolve('.factory/nightly-bun-embedded');
const config=JSON.parse(readFileSync(join(out,'build.json'),'utf8')) as {arms:Arm[]};
const v=await loadV7(V7_ROOT),s=v.sampler.startNativeSampler(v.sampler.buildHelper(resolve('.factory/bench')));
try {
 const coverage=[];
 for(const a of config.arms.filter(a=>a.name.startsWith('embedded')))for(const mode of ['mcp','server'] as const){
  for(const n of ['server.mjs','mcp.mjs','workerHost.mjs','webSnapshotWorker.mjs'])if(existsSync(join(a.serverDir,n)))throw Error('External backend bundle exists');
  const r=await run(s,{...a,extraEnv:{BUN_JSC_verboseDiskCache:'1'}},mode,1);coverage.push(r);console.log(a.name,mode,r.valid,r.error??'');if(!r.metrics.readyMs||r.leftovers)throw Error(r.stderr+' '+r.error);
 }
 writeFileSync(join(out,'coverage-modes.json'),JSON.stringify(coverage,null,2));
 const profiles=[];
 for(const a of config.arms.filter(a=>['node','compile'].includes(a.name))){
  const dir=join(out,'profile-'+a.name);mkdirSync(dir,{recursive:true});cpSync(a.serverDir,dir,{recursive:true});
  let code=readFileSync(join(dir,'server.mjs'),'utf8');
  code='const __profStart=performance.now();console.error("PROFILE body uptimeMs",process.uptime()*1000);\n'+code;
  for(const name of ['store.init','attachments.init','agents.init','shares.init','teams.init','peerPorts.ready','branchStore.init']){
   const token=`await ${name}();`;if(!code.includes(token))throw Error('Profile token absent '+name);
   code=code.replace(token,`console.error('PROFILE before ${name}',performance.now()-__profStart);${token}console.error('PROFILE after ${name}',performance.now()-__profStart);`);
  }
  code=code.replace('server.listen(JAV_PORT,',`console.error('PROFILE before listen',performance.now()-__profStart);server.listen(JAV_PORT,`);
  writeFileSync(join(dir,'server.mjs'),code);
  const arm={...a,serverDir:dir,binary:a.node?a.binary:join(dir,'jav-backend')};
  for(let i=0;i<3;i++){const r=await run(s,arm,'server',1);profiles.push(r);console.log('profile',a.name,i,r.valid);writeFileSync(join(out,'profile.json'),JSON.stringify(profiles,null,2));if(!r.metrics.readyMs)throw Error(r.error);}
 }
 writeFileSync(join(out,'profile.json'),JSON.stringify(profiles,null,2));
}finally{await s.close();}
