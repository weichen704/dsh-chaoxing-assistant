import path from 'node:path'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
export const name='cx-sandbox-probe'
export const inject=['pluginManager','tools','profileContext']
export function apply(ctx) {
 const home=process.env.DSH_HOME,base=path.dirname(home),lab=path.basename(base)
 assert.match(lab,/^qa-up13-[a-z0-9-]+$/)
 const dir=path.join(home,'profiles','web')
 assert.equal(path.resolve(ctx.profileContext.dir),dir)
 assert.equal(fs.realpathSync.native(dir),dir)
 assert.equal(process.env.CHAOXING_DATA_DIR,path.join(base,'.dsh-chaoxing'))
 const fixture=JSON.parse(fs.readFileSync(path.join(home,'.upgrade-qa.json'),'utf8'))
 assert.equal(fixture.type,'synthetic-only')
 assert.ok(['3.0.0-rc.11','3.0.0-rc.12.1'].includes(fixture.from))
 const tgz=path.join(base,'stage','dsh-chaoxing-assistant-3.0.0-rc.13.tgz')
 const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex')
 assert.equal(digest(tgz),fixture.sha256.toLowerCase())
 const log=obj=>fs.appendFileSync(path.join(base,'probe.jsonl'),JSON.stringify(obj)+'\n')
 const pkg='dsh-chaoxing-assistant',entry='include:chaoxing-assistant'
 const state=path.join(process.env.CHAOXING_DATA_DIR,'state.json')
 const list=()=>JSON.parse(fs.readFileSync(path.join(dir,'package.json'))).dsh.profile.bundles.filter(x=>x.includes('chaoxing'))
 const disk=()=>JSON.parse(fs.readFileSync(path.join(dir,'node_modules',pkg,'package.json'))).version
 const get=n=>ctx.tools.get(n)
 const record=async phase=>{
   const rows=(await ctx.pluginManager.listPlugins()).filter(x=>x.entryId?.includes('chaoxing'))
   const inventory=rows.map(({entryId,moduleName,enabled,fiberPhase})=>({entryId,moduleName,enabled,fiberPhase}))
   const status=get('chaoxing_status'),auto=get('chaoxing_auto'),tasks=get('chaoxing_tasks')
   const version=status?(await status.execute({})).split('\n')[0]:'none'
   const snap=auto?(await auto.execute({action:'status',logLines:0})).result:null
   const jobs=tasks?(await tasks.execute({action:'list'})).result.jobs:null
   const row={phase,inventory,selected:list(),disk:disk(),version,fields:snap?['resumed','persistError','manualRestartRequired','stopReason','finishedAt'].filter(k=>Object.hasOwn(snap,k)).length:0,
     running:snap?.running,queue:snap?.queue.length,jobs:jobs?.length,manual:snap?.manualRestartRequired,tools:ctx.tools.getAll().filter(t=>t.name.startsWith('chaoxing_')).length,hmr:!!ctx.get('hmr'),state:digest(state)}
   row.writer=snap?.runtime?.writable
   row.lease=fs.existsSync(state+'.rc13.writer')
   if(snap){
     assert.equal(snap.persistError,false)
     assert.equal(snap.current,null)
     assert.equal(rows[0].fiberPhase,'active')
     if(row.disk==='3.0.0-rc.13'){assert.equal(row.writer,true);assert.equal(row.lease,true)}
   }else assert.equal(row.lease,false)
   log(row)
   assert.deepEqual(row.selected,[pkg])
   assert.equal(rows.length,1)
   assert.equal(rows[0].entryId,entry)
   if(snap){assert.equal(row.running,false);assert.equal(row.queue,0);assert.equal(row.jobs,0)}
   return row
 }
 async function check(action){
   const before=await record('before-'+action)
   assert.equal(before.disk,action==='update'?fixture.from:'3.0.0-rc.13')
   assert.equal(before.tools,7)
   assert.equal(before.manual,before.disk!=='3.0.0-rc.11')
   assert.equal(before.fields,5)
   assert.equal(before.version,'学习通助手 '+before.disk)
   if(action.startsWith('gate')){
     const off=await ctx.pluginManager.setPluginEnabled(entry,false)
     log({phase:'off',application:off.application})
     assert.equal(off.application,'applied')
     const stopped=await record('inactive')
     assert.equal(stopped.tools,0)
     assert.equal(stopped.state,before.state)
     await new Promise(r=>setTimeout(r,2800))
     const on=await ctx.pluginManager.setPluginEnabled(entry,true)
     log({phase:'on',application:on.application})
     assert.equal(on.application,'applied')
     const restored=await record('active-again')
     assert.equal(restored.tools,7);assert.equal(restored.version,before.version);assert.equal(restored.state,before.state);assert.equal(restored.manual,true)
   }
   if(action==='update'){
     const out=await ctx.pluginManager.installBundle(tgz,{enabled:true})
     log({phase:'install',application:out.application,changed:out.changed,version:out.version,stage:out.stage,problem:out.problem,reason:out.restartReason,exitCode:out.packageResult?.exitCode})
     assert.equal(out.application,'applied');assert.equal(out.version,'3.0.0-rc.13');assert.equal(out.changed,true)
     await new Promise(r=>setTimeout(r,1800))
     const after=await record('after-update')
     assert.equal(after.state,before.state);assert.equal(after.tools,7);assert.equal(after.version,'学习通助手 3.0.0-rc.13');assert.equal(after.manual,true);assert.equal(after.fields,5)
   }
   log({done:action})
 }
 let pending=false
 const timer=setInterval(()=>{
   if(pending)return
   for(const a of ['gate','gate2','update']){
     const start=path.join(base,a+'.flag')
     if(!fs.existsSync(start)||fs.existsSync(start+'.seen'))continue
     fs.writeFileSync(start+'.seen','1',{flag:'wx'})
     pending=true
     check(a).catch(e=>log({error:e.message?.slice(0,160),location:e.stack?.split('\n').find(l=>l.includes('probe'))?.slice(-65)})).finally(()=>{pending=false})
     break
   }
 },160)
 log({started:true})
 ctx.effect(()=>()=>clearInterval(timer))
}

