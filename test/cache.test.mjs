import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, unlink, readFile, rm, link, symlink, utimes, realpath } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createCache } from '../lib/cache.mjs'
import { route, BASE } from '../lib/bridge.mjs'
const clock=Date.UTC(2026,11,14,0)
const shot='shots/shot-1700000000000.png'
const image='stemimg/img/'+'a'.repeat(64)+'.png'
const cached='stemimg/v2_'+'a'.repeat(64)+'.json'
const act='tmp/act-1234567890.out.json'
const captcha='captchas/cap_12345_abcd.png'
async function fixture(t){
  const tmp=await realpath(tmpdir())
  const home=await mkdtemp(path.join(tmp,'dsh-study-test-'))
  const root=path.join(home,'.dsh-chaoxing')
  const outside=path.join(home,'keep')
  const work=path.join(home,'.dsh-chaoxing-tmp')
  await mkdir(root);await mkdir(outside);await mkdir(work)
  t.after(async()=>{
    const actual=await realpath(home)
    assert.equal(path.relative(home,actual),'')
    assert.equal(path.relative(tmp,path.dirname(actual)),'')
    assert.match(path.basename(actual),/^dsh-study-test-[a-zA-Z0-9_-]+$/)
    await rm(actual,{recursive:true,force:true})
  })
  const loc=f=>path.join(root,f)
  const put=async(f,hours=48,dir=root)=>{
    const file=path.join(dir,f)
    await mkdir(path.dirname(file),{recursive:true})
    await writeFile(file,'fixture')
    const date=new Date(clock-hours*3600000)
    await utimes(file,date,date)
    return file
  }
  const make=overrides=>createCache({home,dataDir:root,cwd:home,workDir:work,now:()=>clock,...overrides})
  return {root,home,loc,put,outside,work,make}
}
test('preview shows categories only; permanent and unrelated files survive',async t=>{
  const {loc,put,make}=await fixture(t)
  const cache=make(),eligible=[shot,image,cached,act,captcha]
  const keep=['logs/job_1234.jsonl','logs/plugin.jsonl','profiles/default.db','fonts/local.woff','state.json',
    'tmp/note.txt','shots/photo.png','stemimg/1.json','tmp/sub/act-123456.json','tmp/uia2.cache.ps1','tmp/shot-123.png','tmp/act-123456.png']
  for(const path of eligible.concat(keep))await put(path)
  const scan=await cache.prepare()
  assert.equal(scan.count,eligible.length);assert.equal(scan.bytes,7*eligible.length)
  assert.deepEqual(scan.groups.map(g=>g.count),[2,2,1])
  assert.ok(!JSON.stringify(scan).includes('1700000000000'))
  for(const p of eligible)assert.equal(await readFile(loc(p),'utf8'),'fixture')
  assert.deepEqual(await cache.remove(scan.ticket),{deleted:5,bytes:35,skipped:0})
  for(const p of eligible)await assert.rejects(readFile(loc(p)),{code:'ENOENT'})
  for(const p of keep)assert.equal(await readFile(loc(p),'utf8'),'fixture')
})
test('age selection and immutable newer files',async t=>{
  const {put,make,loc}=await fixture(t)
  const cache=make()
  await put(shot,0.2);await put(act,4)
  assert.equal((await cache.prepare(24)).recent,2)
  const p=await cache.prepare(1);assert.equal(p.count,1)
  assert.equal((await cache.remove(p.ticket)).deleted,1)
  assert.equal(await readFile(loc(shot),'utf8'),'fixture')
  for(const invalid of [0,-1,'1',2,1000,null])await assert.rejects(cache.prepare(invalid))
})
test('new preview invalidates previous approval; tickets expire and cannot be reused',async t=>{
  const {put,make}=await fixture(t);await put(shot)
  let date=clock;const cache=make({now:()=>date})
  const stale=await cache.prepare()
  const valid=await cache.prepare()
  await assert.rejects(cache.remove(stale.ticket))
  await assert.rejects(cache.remove('../other'))
  date+=120001
  await assert.rejects(cache.remove(valid.ticket))
  const p=await cache.prepare()
  assert.equal((await cache.remove(p.ticket)).deleted,1)
  await assert.rejects(cache.remove(p.ticket))
})
test('changed, replaced and newly created files survive confirmation',async t=>{
  const {put,make,loc}=await fixture(t)
  await put(image);await put(cached)
  const cache=make(),p=await cache.prepare()
  await writeFile(loc(image),'changed')
  await unlink(loc(cached));await writeFile(loc(cached),'fresh')
  await put(shot)
  assert.deepEqual(await cache.remove(p.ticket),{deleted:0,bytes:0,skipped:2})
  assert.equal(await readFile(loc(shot),'utf8'),'fixture')
})
test('hard links and redirected directories are skipped',async t=>{
  const {put,make,outside,loc}=await fixture(t)
  const keep=await put('keep.png',48,outside)
  await mkdir(loc('shots'))
  await link(keep,loc(shot))
  await put('act-1234567890.out.json',48,outside)
  await symlink(outside,loc('tmp'),process.platform==='win32'?'junction':'dir')
  const scan=await make().prepare()
  assert.equal(scan.count,0)
  assert.ok(scan.skipped>=2)
  assert.equal(await readFile(keep,'utf8'),'fixture')
})
test('only the dedicated work directory qualifies',async t=>{
  const {put,make,outside,work}=await fixture(t)
  await put('act-135791.json',48,outside);await put('act-135791.json',48,work)
  assert.equal((await make({workDir:outside,cwd:outside}).prepare()).count,0)
  assert.equal((await make().prepare()).count,1)
})
test('busy guard applies before preview and at commit',async t=>{
  const {put,make}=await fixture(t);await put(cached)
  let running=false;const cache=make({running:()=>running})
  const p=await cache.prepare()
  running=true
  await assert.rejects(cache.prepare())
  await assert.rejects(cache.remove(p.ticket))
  await assert.rejects(cache.sweep())
})
test('automatic mode defers when recent activity exists',async t=>{
  const {put,make,loc}=await fixture(t)
  await put(cached);await put(shot,2)
  const cache=make()
  assert.equal((await cache.sweep()).deferred,true)
  assert.equal(await readFile(loc(cached),'utf8'),'fixture')
  await unlink(loc(shot))
  assert.equal((await cache.sweep()).deleted,1)
})
test('cleanup requests require explicit flags; client paths are ignored',async t=>{
  const {put,make,outside}=await fixture(t)
  const safe=await put('act-1234567890.out.json',48,outside)
  await put(act)
  const cache=make()
  const handler=route({cache,allowed:false})
  const post=(name,body)=>handler(new Request('http://localhost'+BASE+'/cache-'+name,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}))
  const p=await (await post('preview',{hours:24})).json()
  assert.equal((await post('clean',{ticket:p.ticket})).status,403)
  assert.equal((await post('sweep',{})).status,403)
  const res=await (await post('clean',{ticket:p.ticket,confirmed:true,path:safe})).json()
  assert.equal(res.deleted,1)
  assert.equal(await readFile(safe,'utf8'),'fixture')
  assert.equal((await post('clean',{ticket:p.ticket,confirmed:true})).status,409)
})
test('closing plugin withdraws pending approval',async t=>{
  const {put,make}=await fixture(t);await put(shot)
  const c=make();const p=await c.prepare()
  c.close();await assert.rejects(c.remove(p.ticket))
})

test('a missing workDir cannot claim a shared legacy folder even with cwd, environment or an approved ticket',async t=>{
  const {home,root,work,put}=await fixture(t)
  const original=process.env.CHAOXING_WORKDIR
  t.after(()=>{if(original===undefined)delete process.env.CHAOXING_WORKDIR;else process.env.CHAOXING_WORKDIR=original})
  const stash=await put('act-Stash123.json',48,work)
  const owned=await put('tmp/act-Owned123.json')
  const stamp=new Date(clock-48*3600000)
  for(const [f,n] of [[stash,18],[owned,64]]){
    await writeFile(f,Buffer.alloc(n,0x4d))
    await utimes(f,stamp,stamp)
  }
  for(const configured of [false,true]){
    if(configured)process.env.CHAOXING_WORKDIR=work
    else delete process.env.CHAOXING_WORKDIR
    const cache=createCache({dataDir:root,home,cwd:home,now:()=>clock})
    const scan=await cache.prepare()
    assert.deepEqual([scan.count,scan.bytes,scan.legacyCount??0],[1,64,0])
    if(!configured)cache.cancel(scan.ticket)
    else assert.deepEqual(await cache.remove(scan.ticket),{deleted:1,bytes:64,skipped:0})
    cache.close()
  }
  const auto=createCache({dataDir:root,cwd:home,now:()=>clock})
  assert.equal((await auto.prepare()).count,0)
  assert.equal((await auto.sweep()).deleted,0)
  assert.deepEqual(await readFile(stash),Buffer.alloc(18,0x4d))
  const allowed=createCache({dataDir:root,workDir:work,now:()=>clock})
  const preview=await allowed.prepare()
  assert.deepEqual([preview.count,preview.legacyCount,preview.bytes],[1,1,18])
  allowed.cancel(preview.ticket)
  assert.deepEqual(await readFile(stash),Buffer.alloc(18,0x4d))
})
test('cache refuses absent, blank, relative or malformed base paths without switching roots', async t=>{
  const {home,put,work}=await fixture(t)
  const f=await put('tmp/act-owned123.json')
  const g=await put('act-other123.json',48,work)
  for(const opts of [{},{workDir:work},{home,dataDir:''},{home,dataDir:null},{home:'relative'},{home,taskDir:''},{home,dataDir:'..'}]){
    const cache=createCache({...opts,now:()=>clock})
    await assert.rejects(cache.prepare(),{code:400})
    await assert.rejects(cache.sweep(),{code:400})
  }
  assert.equal(await readFile(f,'utf8'),'fixture')
  assert.equal(await readFile(g,'utf8'),'fixture')
})
test('legacy reporting never authorizes a directory containing the main data root',async t=>{
  const {home,put,work}=await fixture(t)
  const nested=path.join(work,'site','.dsh-chaoxing')
  await mkdir(nested,{recursive:true})
  const old=await put('act-shared123.json',48,work)
  const cache=createCache({home,dataDir:nested,workDir:work,now:()=>clock})
  const scan=await cache.prepare()
  assert.equal(scan.count,0)
  assert.equal(await readFile(old,'utf8'),'fixture')
})
