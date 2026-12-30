import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'
import {Store} from '../lib/paths.mjs'
import {Engine} from '../lib/engine.mjs'
import {TempCleaner} from '../lib/cleanup.mjs'
import {createToolDefinitions} from '../lib/tools.mjs'

function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rc13-state-'))
  const file=path.join(dir,'state.json')
  const stores=[]
  t.after(()=>{
    for(const s of stores)s.dispose()
    assert.equal(path.dirname(dir),os.tmpdir())
    assert.match(path.basename(dir),/^rc13-state-/)
    for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name))
    fs.rmdirSync(dir)
  })
  const open=()=>{const store=new Store(file,{exclusive:true});stores.push(store);return store}
  return {dir,file,lock:file+'.rc13.writer',backup:file+'.rc13.previous',open}
}
const before={version:1,auto:{phase:'stopped',account:'demo',queue:[]},workReports:{user:[{id:'held',status:'unknown'}]}}
const write=(f,data=before)=>fs.writeFileSync(f,JSON.stringify(data))
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'))
test('rc13 same-process duplicate remains read-only, released lease transfers, stale timer cannot overwrite',async t=>{
  const {file,open,lock}=fixture(t)
  write(file)
  const owner=open(),other=open()
  assert.equal(owner.canRun(true),true)
  assert.equal(other.canRun(true),false)
  assert.equal(other.runtimeStatus().fault,'other-writer')
  other.set('stale',true)
  assert.equal(other.flush(),false)
  other.dispose()
  assert.ok(fs.existsSync(lock))
  owner.set('unflushed','stale')
  owner.dispose()
  assert.ok(!fs.existsSync(lock))
  owner.set('late',true)
  const replacement=open()
  assert.ok(replacement.canRun())
  replacement.set('new',1)
  assert.ok(replacement.flush())
  await delay(500)
  assert.equal(read(file).new,1)
  assert.equal(read(file).late,undefined)
  assert.equal(read(file).unflushed,undefined)
  assert.deepEqual(read(file).workReports,before.workReports)
})
test('rc13 trusted previous bytes, no-op write, corrupt previous blocks writes; no automatic restore',t=>{
  const {file,backup,open}=fixture(t)
  write(file)
  const x=open()
  x.set('sequence',1);assert.equal(x.flush(),true)
  assert.equal(read(backup).content,JSON.stringify(before))
  const current=fs.readFileSync(file)
  const stats=fs.statSync(file,{bigint:true})
  x.touch();assert.ok(x.flush())
  assert.equal(fs.statSync(file,{bigint:true}).ino,stats.ino)
  x.set('sequence',2);assert.ok(x.flush())
  assert.equal(read(backup).content,current.toString())
  x.dispose()
  const original=fs.readFileSync(file)
  const old=read(backup);old.content='{}';write(backup,old)
  const y=open()
  assert.equal(y.canRun(true),false)
  assert.equal(y.flush(),false)
  assert.deepEqual(fs.readFileSync(file),original)
  assert.equal(read(backup).content,'{}')
})
test('rc13 missing main file cannot silently create an empty state over a recovery copy',t=>{
  const {file,backup,open}=fixture(t)
  write(file)
  const x=open()
  x.set('sequence',1);assert.ok(x.flush());x.dispose()
  fs.unlinkSync(file)
  const y=open()
  assert.equal(y.runtimeStatus().fault,'state-missing')
  assert.equal(y.runtimeStatus().recovery,true)
  assert.equal(y.flush(),false)
  assert.ok(!fs.existsSync(file))
  assert.equal(read(backup).content,JSON.stringify(before))
})
test('rc13 state replacement stops a running context, stale cleanup and direct tool mutation',async t=>{
  const {file,open}=fixture(t)
  write(file)
  const store=open(),engine=new Engine({store})
  const job={account:'demo',kind:'scan',controller:new AbortController()}
  const ctx=engine.ctxFor(job)
  assert.ok(!ctx.shouldStop())
  const foreign={...before,other:'newer'}
  write(file+'.new',foreign);fs.renameSync(file+'.new',file)
  assert.equal(ctx.shouldStop(),true)
  assert.equal(job.stopReason,'STATE_CONFLICT')
  assert.equal(job.controller.signal.aborted,true)
  const cleaner=new TempCleaner({deps:{store,engine}})
  cleaner._jobLogFiles=()=>{throw Error('must not sweep')}
  assert.equal(cleaner.sweep().deleted,0)
  cleaner.dispose()
  const tools=createToolDefinitions({store,engine,hub:{stop(){throw Error('do not call')}}})
  for(const [name,action] of [['chaoxing_account','stop'],['chaoxing_auto','start'],['chaoxing_run','status'],['chaoxing_exam','work_submit']]){
    const response=await tools.find(t=>t.name===name).execute({action})
    assert.match(response.result.error,/状态冲突/)
  }
  assert.equal(store.flush(),false)
  assert.deepEqual(read(file),foreign)
})
for(const kind of ['EROFS','ENOSPC','EACCES']){
  test('rc13 simulated '+kind+' at commit preserves main bytes and leaves no temp files',t=>{
    const {file,dir,open}=fixture(t)
    write(file)
    const s=open()
    const original=fs.renameSync
    const mock=t.mock.method(fs,'renameSync',function(from,to){
      if(to===file)throw Object.assign(Error(kind),{code:kind})
      return original(from,to)
    })
    s.set('test',1)
    assert.equal(s.flush(),false)
    mock.mock.restore()
    assert.equal(s.runtimeStatus().fault,'save-failed')
    assert.deepEqual(read(file),before)
    assert.equal(fs.readdirSync(dir).some(x=>x.endsWith('.tmp')),false)
  })
}
test('rc13 unreadable content, invalid structures and linked states fail closed',t=>{
  for(const bad of ['{',Buffer.from([0xff]),'[]','{"version":2}','{"workReports":{"x":{}}}','{"auto":{"queue":{}}}']){
    const {file,open}=fixture(t)
    fs.writeFileSync(file,bad)
    const s=open()
    assert.equal(s.canRun(),false)
    assert.equal(s.flush(),false)
    assert.deepEqual(fs.readFileSync(file),Buffer.from(bad))
  }
  const {file,open}=fixture(t)
  write(file)
  fs.linkSync(file,file+'.alias')
  assert.equal(open().canRun(),false)
  assert.deepEqual(read(file),before)
})
test('rc13 unknown or replaced lease survives disposal',t=>{
  const {file,lock,open}=fixture(t)
  write(file)
  const s=open()
  const foreign={kind:'dsh-chaoxing-writer-v1',instance:randomUUID(),pid:process.pid}
  write(lock,foreign)
  assert.equal(s.canRun(),false)
  s.dispose()
  assert.deepEqual(read(lock),foreign)
  fs.writeFileSync(lock,'foreign')
  const y=open();assert.equal(y.canRun(),false);y.dispose()
  assert.equal(fs.readFileSync(lock,'utf8'),'foreign')
})
const moduleUrl=new URL('../lib/paths.mjs',import.meta.url).href
const childCode=`
  import {Store} from '${moduleUrl}'
  const store=new Store(process.argv[1],{exclusive:true})
  const owns=store.canRun(true)
  if(!process.send){
    if(!owns)process.exitCode=2
    // Simulate an ungraceful exit by deliberately omitting dispose.
  }else{
    process.send({owns})
    process.once('message',()=>{
      if(owns){
        store.set('winner',process.pid)
        if(!store.flush())process.exitCode=3
      }
      store.dispose()
      process.disconnect()
    })
  }
`
test('rc13 real child exits with stale lease; six competing processes elect exactly one new writer', {timeout:15000},async t=>{
  const {file,open,lock}=fixture(t)
  write(file)
  const args=['--input-type=module','-e',childCode,file]
  const crashed=spawnSync(process.execPath,args,{windowsHide:true,encoding:'utf8',timeout:4000})
  assert.equal(crashed.status,0,crashed.stderr)
  assert.equal(read(lock).pid,crashed.pid)
  const children=Array.from({length:6},()=>{
    const child=spawn(process.execPath,args,{windowsHide:true,stdio:['ignore','ignore','inherit','ipc']})
    return {child,result:once(child,'message'),exit:once(child,'exit')}
  })
  let responses
  try{
    responses=await Promise.all(children.map(c=>c.result))
    assert.equal(responses.filter(([x])=>x.owns).length,1)
    assert.equal(open().canRun(true),false)
  }finally{
    for(const {child} of children)if(child.connected)child.send('release')
    const exits=await Promise.all(children.map(c=>c.exit))
    for(const [code] of exits)assert.equal(code,0)
  }
  const winner=children[responses.findIndex(([x])=>x.owns)].child
  assert.equal(read(file).winner,winner.pid)
  assert.ok(!fs.existsSync(lock))
  assert.equal(open().canRun(true),true)
})
