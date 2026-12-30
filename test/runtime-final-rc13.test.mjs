import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {AccountHub,accountGet} from '../lib/browser.mjs'
import {Cdp,Page,releaseTaskPage} from '../lib/cdp.mjs'
import {Store,appendLog,flushLogsSync} from '../lib/paths.mjs'
import {applyPanel} from '../lib/panel.mjs'
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cx-runtime-final-'))
process.env.CHAOXING_DATA_DIR=dir
after(()=>{flushLogsSync();fs.rmSync(dir,{force:true,recursive:true})})
test('rc13 sync and delayed log flushes release only their own exit listener, including after dispose',async()=>{
  const baseline=process.listeners('exit')
  const file=path.join(dir,'roll.jsonl')
  for(let i=0;i<4;i++){
    const s=new Store(path.join(dir,'state.json'),{exclusive:true})
    assert.ok(s.canRun())
    for(let j=0;j<401;j++)appendLog(file,{i,j})
    assert.equal(process.listenerCount('exit'),baseline.length+1)
    s.dispose();s.dispose()
    assert.deepEqual(process.listeners('exit'),baseline)
  }
  appendLog(file,{last:true})
  await delay(400)
  assert.deepEqual(process.listeners('exit'),baseline)
  assert.equal(fs.readFileSync(file,'utf8').trim().split('\n').length,1605)
})
test('rc13 socket loss releases waiters, pending commands and events without another close',async()=>{
  const callbacks=new Set()
  let down
  const on=cb=>{callbacks.add(cb);return ()=>callbacks.delete(cb)}
  const cdp=new Cdp({onMessage:on,onClose:cb=>on(down=cb),sendText(){}},0,{})
  cdp.onEvent(()=>{})
  const results=Promise.allSettled([cdp.send('mock'),cdp.waitEvent('mock')])
  down({reason:'fixture'})
  cdp.close()
  assert.ok((await results).every(r=>r.status==='rejected'))
  assert.deepEqual([cdp._pending.size,cdp._waiters.size,cdp._events.size,callbacks.size],[0,0,0,0])
})
function connection(url='about:blank'){
  const calls=[],listeners=new Set()
  return {calls,listeners,onEvent(cb){listeners.add(cb);return ()=>listeners.delete(cb)},
    async send(method){
      calls.push(method)
      if(method==='Target.createTarget')return {targetId:'owned'}
      if(method==='Target.attachToTarget')return {sessionId:'fixture'}
      if(method==='Target.getTargetInfo')return {targetInfo:{type:'page',targetId:'owned',url}}
      if(method==='Target.closeTarget')throw Error('timeout')
      if(method==='Runtime.enable')throw Error('initialization failed')
      return {}
    }}
}
for(const borrowed of [true,false])test('rc13 partial setup releases session without closing a moved or borrowed target '+borrowed,async()=>{
  const c=connection('https://example.invalid/review')
  await assert.rejects(Page.create(c,{targetId:borrowed?'borrowed':''}),/initialization failed/)
  assert.equal(c.listeners.size,0)
  assert.equal(c.calls.includes('Target.closeTarget'),false)
  assert.equal(c.calls.at(-1),'Target.detachFromTarget')
})
test('rc13 close timeout rechecks identity, detaches once and preserves pending tabs across disconnects',async()=>{
  const c=connection(),page=new Page(c,'owned','fixture')
  page._ownedTarget='owned'
  const events=[]
  await releaseTaskPage(page,false,r=>events.push(r.ev))
  assert.deepEqual(events,['task-tab-retained'])
  assert.equal(c.calls.filter(n=>n==='Target.getTargetInfo').length,2)
  assert.equal(c.calls.filter(n=>n==='Target.closeTarget').length,2)
  assert.equal(c.calls.filter(n=>n==='Target.detachFromTarget').length,1)
  assert.equal(c._preserved,true)
  const hub=new AccountHub({})
  hub.live.set('demo',{cdp:c})
  hub._launched.set('demo',{pid:0})
  await hub.stop({name:'demo'}, {kill:false})
  assert.equal(hub._launched.has('demo'),false)
})
test('rc13 two accounts cannot accidentally share a browser port or registered profile',async()=>{
  const data={}
  const store={get:(k,d)=>data[k]??d,set:(k,v)=>data[k]=v}
  const a=accountGet(store,'qa1',{create:true}),b=accountGet(store,'qa2',{create:true})
  assert.notEqual(a.port,b.port)
  const previous=structuredClone(b)
  assert.throws(()=>accountGet(store,'qa2',{port:a.port}),/端口/)
  assert.throws(()=>accountGet(store,'qa2',{profileDir:a.profileDir}),/目录/)
  assert.deepEqual(b,previous)
  const hub=new AccountHub(store)
  let connections=0
  hub._connect=async()=>{connections++;throw Error('unexpected connection')}
  b.port=a.port
  await assert.rejects(hub.ensureBrowser(b),/端口/)
  assert.equal(connections,0)
})
test('rc13 panel startup failure rolls back partially registered tools and routes, then retries cleanly',()=>{
  const names=new Set()
  let fail=true
  const reg={register(row){const name=row.name||row.path
    if(fail&&row.path?.endsWith('/status'))throw Error('registration conflict')
    assert(!names.has(name));names.add(name);return ()=>names.delete(name)}}
  const ctx={tools:reg,connection:{fetch:reg},commands:reg}
  assert.throws(()=>applyPanel(ctx),/registration conflict/)
  assert.equal(names.size,0)
  fail=false
  const dispose=applyPanel(ctx)
  assert.ok(names.size>3)
  dispose();dispose()
  assert.equal(names.size,0)
})

test('rc13 a cancelled navigation cannot return a stale completed document', async()=>{
  const p=new Page({},'stub','test')
  p.send=async()=>({errorText:'net::ERR_ABORTED'})
  p.evaluate=async()=> 'complete'
  assert.equal(await p.goto('https://example.invalid/'),false)
})
test('rc13 a stale workEnc, login, platform challenge or class mismatch cannot start a new listing',async()=>{
  const {resolveWorkEnc}=await import('../lib/chaoxing.mjs')
  const course={courseid:'1111',clazzid:'2222',cpi:'3333'}
  let polls=0
  assert.equal(await resolveWorkEnc({goto:async()=>false,evaluate:async()=>{polls++}},course), '')
  assert.equal(polls,0)
  for(const [href,cxStop] of [['https://example.invalid/login?x','LOGIN_REQUIRED'],['https://example.invalid/antispider','HUMAN_VERIFICATION'],['https://example.invalid/?clazzid=9999','COURSE_SCOPE']]){
    const page={goto:async()=>true,evaluate:async()=>({href,enc:'aaaaaaaa'})}
    await assert.rejects(resolveWorkEnc(page,course),{cxStop})
  }
})
test('rc13 structured challenge and post-click verification block automation before any image or follow-up request',async()=>{
  const {classifyHumanScan}=await import('../lib/guard.mjs')
  const {submitWork}=await import('../lib/work.mjs')
  assert.equal(classifyHumanScan({challenge:true}).hit,true)
  assert.equal(classifyHumanScan({url:'https://example.invalid/antispiderShowVerify'}).hit,true)
  let seen=0
  const ctx={}
  const page={evaluate:async()=>++seen===1?{ok:true}:{verify:true}}
  await assert.rejects(submitWork(page,ctx),{cxStop:'HUMAN_VERIFICATION',unconfirmed:true})
  assert.equal(seen,2)
  assert.equal(ctx.protected,true)
})

for(const delayed of [true,false])test('rc13 page close requires target disappearance after acknowledgement, delayed='+delayed,async()=>{
  const c=connection()
  const send=c.send.bind(c)
  let probes=0,clicks=0
  c.send=async m=>{
    if(m==='Target.closeTarget'){clicks++;return {success:true}}
    if(m==='Target.getTargets'){
      probes++
      return {targetInfos:delayed&&probes>1?[]:[{targetId:'owned',type:'page'}]}
    }
    return send(m)
  }
  const page=new Page(c,'owned','fixture')
  page._ownedTarget='owned'
  assert.equal(await page.close(),delayed)
  assert.equal(clicks,1)
  assert.ok(probes>=2)
  assert.equal(!!c._preserved,!delayed)
})
