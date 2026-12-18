import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { createTaskCache, taskPaths } from '../lib/task-cache.mjs'
import { createCache } from '../lib/cache.mjs'
import { Engine } from '../lib/engine.mjs'
import { paths, flushLogsSync } from '../lib/paths.mjs'
import { apply } from '../index.js'
import { BASE, actions } from '../lib/bridge.mjs'
const hash='a'.repeat(64)
function fixture(t){
  const tmp=fs.realpathSync.native(os.tmpdir())
  const home=fs.mkdtempSync(path.join(tmp,'study-task-'))
  const base=path.join(home,'.dsh-chaoxing')
  const old=process.env.CHAOXING_DATA_DIR
  process.env.CHAOXING_DATA_DIR=base
  const p=paths()
  const add=(file,content='fixture',hours=0)=>{
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,content)
    if(hours){const at=new Date(Date.now()-3600000*hours);fs.utimesSync(file,at,at)}
    return file
  }
  const stock=add(path.join(p.stemimg,'v3_'+hash+'.json'),'previous data',72)
  const keep=[stock,add(p.stateFile,'{}'),add(path.join(p.fonts,'font.ttf')),add(path.join(p.profiles,'Default','Cookies'))]
  const contents=keep.map(f=>fs.readFileSync(f,'utf8'))
  const check=()=>assert.deepEqual(keep.map(f=>fs.readFileSync(f,'utf8')),contents)
  const reports=[]
  const options={base,report:r=>reports.push(r)}
  const cache=createTaskCache(options)
  t.after(()=>{
    flushLogsSync()
    if(old===undefined)delete process.env.CHAOXING_DATA_DIR
    else process.env.CHAOXING_DATA_DIR=old
    assert.equal(path.relative(tmp,path.dirname(fs.realpathSync.native(home))),'')
    assert.match(path.basename(home),/^study-task-[\w-]+$/)
    fs.rmSync(home,{recursive:true,force:true})
  })
  const populate=(loc=taskPaths())=>[
    add(path.join(loc.captchas,'work_1765000000000.png')),
    add(path.join(loc.captchas,'cap_1765000000000_1.png')),
    add(path.join(loc.stemimg,'v3_'+hash+'.json')),
    add(path.join(loc.stemimg,'stemocr_ab34_1.png')),
    add(path.join(loc.stemimg,'img',hash+'.jpg')),
    add(path.join(loc.tmp,'stemimg-123-1765000000000-abc123.json')),
    add(path.join(loc.shots,'shot-1765000000000.png'))
  ]
  return {base,p,cache,populate,check,reports,add,home,options}
}
const wait=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
for(const state of ['done','stopped','error']){
  test('real Engine.start scope settles only on '+state+' and preserves unrelated files',async t=>{
    const {base,cache,populate,check,reports}=fixture(t)
    const engine=new Engine({hub:{},store:{},llm:{}})
    engine.taskCache=cache
    let files,dir
    const ready=wait(),release=wait()
    engine.run=async job=>{
      job.state='running'
      dir=path.dirname(taskPaths().tmp)
      assert.equal(path.dirname(dir),path.join(base,'task-cache'))
      files=populate()
      ready.resolve()
      await release.promise
      if(state==='error')throw Error('offline simulated failure')
      job.state=job.stopRequested?'stopped':'done'
      job.endedAt=Date.now()
    }
    const job=engine.start({account:'test',course:{courseid:'123'},kinds:state==='done'?[]:['video','document'],solveWorks:true})
    await ready.promise
    if(state==='stopped')engine.stop(job.id)
    assert.ok(cache.status().running)
    assert.throws(()=>cache.change(false),/任务结束/)
    assert.ok(files.every(f=>fs.existsSync(f)))
    release.resolve()
    await job.promise
    assert.equal(job.state,state)
    assert.ok(!fs.existsSync(dir));assert.equal(cache.busy(),false)
    assert.equal(reports.length,1)
    assert.equal(reports[0].deleted,7);assert.equal(reports[0].bytes,49)
    check()
  })
}
test('concurrent tasks with identical file names do not share temporary paths',async t=>{
  const {cache,populate,check}=fixture(t)
  const a=wait(),b=wait()
  let first,second
  const p=cache.run(async()=>{first=populate();await a.promise;assert.equal(taskPaths().captchas,path.dirname(first[0]))})
  const q=cache.run(async()=>{second=populate();await b.promise;assert.equal(taskPaths().captchas,path.dirname(second[0]))})
  assert.notEqual(first[0],second[0])
  a.resolve();await p
  assert.ok(first.every(f=>!fs.existsSync(f)));assert.ok(second.every(f=>fs.existsSync(f)));assert.ok(cache.busy())
  b.resolve();await q;assert.ok(second.every(f=>!fs.existsSync(f)));check()
})
test('preference persists on host, off retains shared cache, cleanup:false locks it',async t=>{
  const {cache,p,options,populate}=fixture(t)
  assert.equal(cache.status().enabled,true)
  cache.change(false)
  const next=createTaskCache(options)
  assert.equal(next.status().enabled,false)
  let file
  await next.run(()=>{assert.equal(taskPaths().tmp,p.tmp);file=populate()[0]})
  assert.ok(fs.existsSync(file))
  next.change(true)
  assert.equal(createTaskCache(options).status().enabled,true)
  const disabled=createTaskCache({...options,config:{cleanup:false}})
  assert.equal(disabled.status().enabled,false)
  assert.throws(()=>disabled.change(true),/关闭/)
})
test('unexpected files and junctions survive without following the redirected directory',async t=>{
  const {cache,populate,add,home,base,check}=fixture(t)
  const out=add(path.join(home,'outside',hash+'.png'))
  await cache.run(async()=>{
    const {stemimg,tmp}=taskPaths()
    add(path.join(tmp,'notes.txt'))
    fs.symlinkSync(path.dirname(out),path.join(stemimg,'img'),process.platform==='win32'?'junction':'dir')
    add(path.join(stemimg,'v3_'+hash+'.json'))
  })
  assert.equal(cache.status().last.retained,true)
  assert.equal(cache.status().last.deleted,1)
  assert.ok(fs.existsSync(out))
  const dirs=fs.readdirSync(path.join(base,'task-cache'))
  assert.equal(dirs.length,1);assert.match(dirs[0],/^done-/)
  assert.ok(fs.existsSync(path.join(base,'task-cache',dirs[0],'tmp','notes.txt')))
  check()
})
test('manual review recognizes work images and settled leftovers, never a live PID folder',async t=>{
  const {base,p,add}=fixture(t)
  const cache=createCache({dataDir:base,cwd:base,workDir:base})
  const names=['done-'+randomUUID(),'run-'+process.pid+'-'+randomUUID(),'not-a-task']
  const entries=names.map(n=>add(path.join(base,'task-cache',n,'captchas','work_1765000000000.png'),'work',48))
  const work=add(path.join(p.captchas,'work_1765000000000.png'),'work',48)
  const plan=await cache.prepare(24)
  assert.equal(plan.groups[0].count,2)
  assert.equal((await cache.remove(plan.ticket)).deleted,3)
  for(const f of [work,entries[0]])assert.ok(!fs.existsSync(f))
  for(const f of entries.slice(1))assert.ok(fs.existsSync(f))
})
test('a cancelled preview cannot be committed even if a caller kept a copy',async t=>{
  const {base,check}=fixture(t)
  const c=createCache({dataDir:base,cwd:base,workDir:base})
  const plan=await c.prepare(24)
  assert.equal(c.cancel('unknown').cancelled,false)
  assert.equal(c.cancel(plan.ticket).cancelled,true)
  await assert.rejects(c.remove(plan.ticket),/过期/)
  check()
})
test('double-clicks do not start two scans or two commits',async t=>{
  const {base}=fixture(t)
  const c=createCache({dataDir:base,cwd:base,workDir:base})
  const scan=c.prepare(24);await assert.rejects(c.prepare(24),/正在进行/)
  const p=await scan
  const commit=c.remove(p.ticket);await assert.rejects(c.remove(p.ticket),/正在进行/)
  assert.equal((await commit).deleted,1)
})
test('invalid explicit data directory never falls back to home',async t=>{
  const {home,check}=fixture(t)
  const c=createCache({home,dataDir:home,cwd:home,workDir:home})
  await assert.rejects(c.prepare(24),/配置无效/)
  check()
})
test('one plugin registers all features and authenticated routes, then unloads cleanly',async t=>{
  const {base}=fixture(t)
  const commands=new Map(),tools=new Map(),routes=new Map()
  const registry=map=>({register(spec){
    const key=spec.name||spec.path
    assert.ok(!map.has(key));map.set(key,spec);return ()=>map.delete(key)
  }})
  const services={tools:registry(tools),commands:registry(commands),connection:{fetch:registry(routes)}}
  const stop=apply({get:k=>services[k],tools:services.tools},{legacyBridge:false,autoStart:false,dataDir:base})
  t.after(stop)
  assert.equal(tools.size,7)
  assert.equal(commands.size,2)
  assert.equal(routes.size,actions.length+2)
  const calc=await commands.get('chaoxing').handler({rawInput:'calc 7*6'})
  assert.match(calc.text,/42/)
  const fetch=async(name,body,method='POST')=>{
    const route=routes.get(BASE+'/'+name)
    const res=await route.fetch(new Request('http://localhost'+route.path,{
      method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)
    }))
    return {code:res.status,data:await res.json()}
  }
  assert.equal((await fetch('tasks/snapshot',undefined,'GET')).data.state.ok,true)
  assert.equal((await fetch('tasks/action',{action:'refresh'})).data.ok,true)
  assert.equal((await fetch('tasks/action',[])).code,400)
  assert.equal((await fetch('cache-policy',{})).data.enabled,true)
  assert.equal((await fetch('cache-policy',{enabled:false})).code,403)
  assert.equal((await fetch('cache-policy',{enabled:false,confirmed:true})).data.enabled,false)
  const p=await fetch('cache-preview',{hours:24})
  assert.equal((await fetch('cache-cancel',{ticket:p.data.ticket})).data.cancelled,true)
  assert.equal((await fetch('cache-clean',{ticket:p.data.ticket,confirmed:true})).code,409)
  stop();stop()
  assert.deepEqual([commands.size,tools.size,routes.size],[0,0,0])
})

