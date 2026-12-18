import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createCache } from '../lib/cache.mjs'
import { createTaskCache, taskPaths } from '../lib/task-cache.mjs'
import { TempCleaner } from '../lib/cleanup.mjs'
import { paths } from '../lib/paths.mjs'

const image='work_1765000000000.png'
function fixture(t){
  const tmp=fs.realpathSync.native(os.tmpdir())
  const home=fs.mkdtempSync(path.join(tmp,'cx-recovery-'))
  const base=path.join(home,'.dsh-chaoxing')
  const old=process.env.CHAOXING_DATA_DIR
  process.env.CHAOXING_DATA_DIR=base
  const p=paths()
  t.after(()=>{
    if(old===undefined)delete process.env.CHAOXING_DATA_DIR
    else process.env.CHAOXING_DATA_DIR=old
    const actual=fs.realpathSync.native(home)
    assert.equal(path.relative(actual,home),'')
    assert.equal(path.relative(tmp,path.dirname(actual)),'')
    assert.match(path.basename(actual),/^cx-recovery-[\w-]+$/)
    fs.rmSync(actual,{recursive:true,force:true})
  })
  function write(file,hours=48){
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,'fixture')
    const at=new Date(Date.now()-hours*3600000)
    fs.utimesSync(file,at,at)
    return file
  }
  const workDir=path.join(home,'.dsh-chaoxing-tmp')
  return {home,base,p,write,workDir,make:opts=>createCache({dataDir:base,cwd:home,workDir,...opts})}
}

test('confirmed cleanup reclaims an exited PID’s old files and empty task folders',async t=>{
  const {home,base,write,make}=fixture(t)
  const child=spawnSync(process.execPath,['-e','process.exit(0)'],{cwd:home})
  assert.equal(child.status,0)
  const run=pid=>path.join(base,'task-cache','run-'+pid+'-'+randomUUID())
  const exited=run(child.pid)
  const target=write(path.join(exited,'captchas',image))
  const keep=[process.pid,'0','9999999999','invalid'].map(pid=>write(path.join(run(pid),'captchas',image)))
  const cache=make()
  const preview=await cache.prepare()
  assert.equal(preview.count,1)
  assert.equal(fs.existsSync(target),true)
  assert.equal((await cache.remove(preview.ticket)).deleted,1)
  assert.equal(fs.existsSync(exited),false)
  assert.ok(keep.every(f=>fs.existsSync(f)))
})

test('an owner becoming inaccessible after preview protects the entire area',async t=>{
  const {base,make,write}=fixture(t)
  const root=path.join(base,'task-cache','run-123456-'+randomUUID())
  const target=write(path.join(root,'captchas',image))
  let alive=false
  const mock=t.mock.method(process,'kill',(pid,signal)=>{
    assert.equal(pid,123456)
    assert.equal(signal,0)
    throw Object.assign(Error('simulated'),{code:alive?'EPERM':'ESRCH'})
  })
  try{
    const cache=make()
    const plan=await cache.prepare()
    assert.equal(plan.count,1)
    alive=true
    assert.equal((await cache.remove(plan.ticket)).skipped,1)
    assert.equal(fs.existsSync(target),true)
  }finally{mock.mock.restore()}
})

test('locked artefacts are reported without paths and can be reviewed after the retention period',async t=>{
  const {base,write,make}=fixture(t)
  const cache=createTaskCache({base})
  const manual=make({now:()=>Date.now()+2*3600000})
  const unlink=fs.promises.unlink
  const mock=t.mock.method(fs.promises,'unlink',async file=>{
    if(path.basename(file)===image)throw Object.assign(new Error('fixture'),{code:'EBUSY'})
    return unlink(file)
  })
  try{
    await cache.run(()=>write(path.join(taskPaths().captchas,image),0))
    const report=cache.status().last
    assert.equal(report.retained,true)
    assert.equal(report.deleted,0)
    assert.equal(report.skipped,1)
    assert.equal(report.busyFiles,1)
    assert.ok(!JSON.stringify(report).includes(image))
    assert.equal((await manual.prepare(24)).recent,1)
    const plan=await manual.prepare(1)
    assert.equal(plan.count,1)
    assert.equal((await manual.remove(plan.ticket)).busyFiles,1)
  }finally{mock.mock.restore()}
  const retry=await manual.prepare(1)
  assert.equal((await manual.remove(retry.ticket)).deleted,1)
  assert.deepEqual(fs.readdirSync(path.join(base,'task-cache')),[])
})

test('replacement of a task directory or a subfolder before settlement preserves the replacement',async t=>{
  const {home,base,write}=fixture(t)
  const cache=createTaskCache({base})
  for(const replaceRoot of [true,false]){
    let file
    await cache.run(()=>{
      const {captchas}=taskPaths()
      const original=replaceRoot?path.dirname(captchas):captchas
      fs.renameSync(original,path.join(home,randomUUID()))
      file=write(path.join(captchas,image))
    })
    assert.equal(cache.status().last.retained,true)
    assert.equal(cache.status().last.deleted,0)
    assert.equal(fs.readFileSync(file,'utf8'),'fixture')
  }
})

test('limited previews advance past recent and unrelated files without background deletion',async t=>{
  const {p,base,write,make}=fixture(t)
  const files=Array.from({length:7},(_,i)=>write(path.join(p.shots,'note-'+i+'.txt')))
  files.push(write(path.join(p.captchas,image),0))
  const leftover=write(path.join(base,'task-cache','done-'+randomUUID(),'captchas',image))
  const cache=make({scanLimit:3})
  for(let i=0;i<3;i++){
    const page=await cache.prepare(24)
    assert.equal(page.count,0)
    assert.equal(page.limited,true)
    cache.cancel(page.ticket)
    assert.equal((await cache.sweep()).deferred,true)
    assert.equal(fs.existsSync(leftover),true)
  }
  const end=await cache.prepare(24)
  assert.equal(end.count,1)
  assert.equal(end.limited,false)
  assert.equal((await cache.remove(end.ticket)).deleted,1)
  assert.equal(fs.existsSync(leftover),false)
  assert.ok(files.every(f=>fs.existsSync(f)))
})

test('background maintenance cannot invalidate or execute an unexpired manual preview',async t=>{
  const {p,write,make}=fixture(t)
  const file=write(path.join(p.captchas,image))
  const cache=make()
  const plan=await cache.prepare()
  assert.equal((await cache.sweep()).deferred,true)
  assert.equal(fs.existsSync(file),true)
  assert.equal((await cache.remove(plan.ticket)).deleted,1)
})

test('an explicit work directory never falls back to cwd or includes a nested profile cache',async t=>{
  const {p,home,write,make,workDir}=fixture(t)
  const nested=path.join(p.profiles,'Default','.dsh-chaoxing-tmp')
  const outside=write(path.join(workDir,'act-12345678.json'))
  const profile=write(path.join(nested,'act-12345678.json'))
  for(const chosen of [nested,home]){
    const cache=make({workDir:chosen})
    const scan=await cache.prepare()
    assert.equal(scan.count,0)
    assert.equal((await cache.remove(scan.ticket)).deleted,0)
  }
  assert.equal(fs.existsSync(profile),true)
  assert.equal(fs.existsSync(outside),true)
})

test('a job starting during a commit stops remaining deletions',async t=>{
  const {p,write,make}=fixture(t)
  let running=false
  const cache=make({running:()=>running})
  const files=[write(path.join(p.captchas,image)),write(path.join(p.shots,'shot-12345678.png'))]
  const plan=await cache.prepare()
  const unlink=fs.promises.unlink
  const mock=t.mock.method(fs.promises,'unlink',async file=>{
    running=true
    return unlink(file)
  })
  try{
    const result=await cache.remove(plan.ticket)
    assert.equal(result.deleted,1)
    assert.equal(result.skipped,1)
    assert.equal(files.filter(f=>fs.existsSync(f)).length,1)
  }finally{mock.mock.restore()}
})

test('stop and TTL cannot promote task folders, profiles, or fonts to a work directory',t=>{
  const {base,p,write,home}=fixture(t)
  const keep=[write(path.join(p.captchas,'notes.png')),write(path.join(p.tmp,'export.json'))]
  const hard=write(path.join(home,'outside.png'))
  fs.linkSync(hard,path.join(p.captchas,image))
  keep.push(hard,path.join(p.captchas,image))
  for(const workDir of [p.profiles,p.fonts,path.join(base,'task-cache','done-'+randomUUID(),'tmp')]){
    keep.push(write(path.join(workDir,'act-12345678.json')))
    const cleaner=new TempCleaner({config:{cleanup:{workDir}}})
    try{cleaner.afterStop();cleaner.sweep()}finally{cleaner.dispose()}
  }
  assert.ok(keep.every(f=>fs.existsSync(f)))
})

test('delayed stop revisits only original shared files after the task exits',t=>{
  const {p,home,write,workDir}=fixture(t)
  let running=true
  const cleaner=new TempCleaner({deps:{taskCache:{busy:()=>running}},config:{cleanup:{workDir,deferMs:[1]}}})
  let retry
  cleaner._schedule=fn=>{retry=fn}
  const target=write(path.join(p.captchas,image))
  const replaced=write(path.join(p.shots,'shot-12345678.png'))
  cleaner.afterStop()
  assert.equal(fs.existsSync(target),true)
  fs.writeFileSync(replaced,'changed')
  const late=write(path.join(p.tmp,'act-12345678.json'))
  process.env.CHAOXING_DATA_DIR=path.join(home,'another-host','.dsh-chaoxing')
  const other=write(path.join(paths().captchas,image))
  running=false
  retry()
  assert.equal(fs.existsSync(target),false)
  assert.equal(fs.existsSync(late),true)
  assert.equal(fs.readFileSync(replaced,'utf8'),'changed')
  cleaner.sweep()
  assert.equal(fs.existsSync(other),true)
  cleaner.dispose()
})
