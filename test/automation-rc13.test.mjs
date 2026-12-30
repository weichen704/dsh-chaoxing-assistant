import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as turn} from 'node:timers/promises'
import {Autopilot,pickWanted,matchesWanted} from '../lib/autopilot.mjs'
import {Engine} from '../lib/engine.mjs'
import {createToolDefinitions} from '../lib/tools.mjs'
import {courseId,distinctCourses,slot,cached,resolveIndex} from '../lib/course-scope.mjs'
import {COURSE_SCAN} from '../lib/extract.mjs'
import {dispatchNodes,courseStages,saveOrder,mediaFailure} from '../lib/automation.mjs'

const a={courseid:'10',clazzid:'20',cpi:'30',title:'测试甲'}
const b={...a,clazzid:'21',title:'测试乙'}
const c={...a,cpi:'31',title:'测试丙'}
const account={name:'demo',port:9999,profileDir:'mock'}
const login={loggedIn:true,href:'https://local.invalid/'}
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
function setup({rows=[a],data={},config={},deps={},start}={}){
  data.accounts={demo:account}
  const calls=[],page={goto:async()=>true,evaluate:async()=>''}
  const store={get:(k,f)=>data[k]??f,set:(k,v)=>{data[k]=structuredClone(v)},flush:()=>true}
  const hub={ensureBrowser:async()=>({}),ensurePage:async()=>({page})}
  const engine={start(args){calls.push(args);return start?.(args,calls.length)??{id:'x',state:'done',progress:{}}}}
  const ap=new Autopilot({store,hub,engine,llm:{},config:{account:'demo',pollMs:2,...config},
    deps:{discoverCourses:async()=>({courses:rows}),probeLogin:async()=>login,
      readCatalog:async()=>[{kid:'1',points:1}],listWorks:async()=>({ok:true,items:[{canDo:true,status:'未交'}]}),...deps}})
  const run=async opts=>{await ap.start(opts);await ap._loopPromise;return ap.snapshot()}
  return {ap,run,engine,data,store,hub,calls,page}
}
test('rc13 both busy paths take precedence but missing or conflicted writers never start work',()=>{
  for(const start of ['start','startScan']){
    const e=Object.create(Engine.prototype)
    e.jobs=new Map([['x',{id:'x',state:'need_captcha',account}]])
    assert.equal(e[start]({account:'demo',course:a}).already,true)
    e.jobs.clear()
    assert.equal(e[start]({account,course:a}).ok,false)
    e.store={canRun:full=>{assert.equal(full,true);return false}}
    assert.equal(e[start]({account,course:a}).ok,false)
    assert.equal(e.jobs.size,0)
  }
})
test('rc13 class, cpi and owner are independent parts of every lookup',()=>{
  const ids=[a,b,c]
  assert.equal(pickWanted(ids,[]).picked.length,3)
  assert.deepEqual(pickWanted(ids,['10:20:31']).picked,[c])
  assert.equal(pickWanted(ids,['10:20']).ambiguous.length,1)
  assert.equal(matchesWanted(a,['10:20:31']),false)
  assert.equal(pickWanted(ids,['10:20:99']).picked.length,0)
  const map={'demo:10':a,'other:10':b}
  map[slot(map,'demo',b)]=b
  map[slot(map,'demo',c)]=c
  assert.equal(Object.keys(map).length,4)
  for(const r of ids)assert.deepEqual(cached(map,'demo',r),r)
  assert.throws(()=>cached(map,'demo',{courseid:'10'}),/班级/)
  assert.equal(cached(map,'other',a),undefined)
  assert.equal(cached({'demo:10:20:30':b},'demo',b),undefined)
  assert.equal(cached({'demo:10':a,'demo:10:20:30':{...a,enc:'fresh'}},'demo',a).enc,'fresh')
  assert.throws(()=>resolveIndex(new Map([['one',a]]),b),{code:'COURSE_SCOPE'})
  const index=new Map(ids.map(r=>[courseId(r),r]))
  assert.equal(resolveIndex(index,c),c)
  assert.throws(()=>resolveIndex(index,{courseid:'10'}),{code:'COURSE_SCOPE'})
})
test('rc13 the HTML scan preserves two CPIs without reusing incomplete entry tokens',()=>{
  const html=[a,c,{...a,cpi:'',enc:'1234567890abcdef'}].map(r=>({
    getAttribute:()=>'?courseid=10&clazzid=20&cpi='+r.cpi+'&enc='+(r.enc||''),innerText:r.title}))
  const scan=Function('document','location','return '+COURSE_SCAN)({querySelectorAll:q=>q.startsWith('a[')?html:[]},{})
  const rows=distinctCourses(scan.courses)
  assert.equal(rows.length,2)
  assert.ok(rows.every(r=>!r.enc))
})
test('rc13 real run tool honors the host account, explicit prohibitions, preference and upper bound',async()=>{
  const {store,engine,calls,data}=setup()
  saveOrder(store,'demo','chapters-first')
  data.courses={'demo:10':a,'default:10':b}
  engine.snapshot=j=>j
  const tools=createToolDefinitions({store,engine,config:{autoAccount:'demo',auto:{order:'works-first',scanLimit:2}}})
  const tool=tools.find(t=>t.name==='chaoxing_run')
  await tool.execute({course:'10',solveWorks:true,autoSubmit:false,scanLimit:10})
  assert.equal(calls.length,1)
  assert.equal(calls[0].account.name,'demo')
  assert.equal(calls[0].course.clazzid,'20')
  assert.equal(calls[0].order,'chapters-first')
  assert.equal(calls[0].scanLimit,2)
  assert.equal(calls[0].useWorkPreference,false)
  assert.equal(calls[0].autoSubmit,false)
  assert.equal((await tool.execute({course:'10:20:30',clazzid:'99'})).result.ok,false)
  engine.start=()=>({ok:false,text:'conflict'})
  assert.equal((await tool.execute({course:'10'})).result.ok,false)
})
for(const stage of ['discoverCourses','readCatalog','listWorks']){
  test('rc13 budget cancels in-flight '+stage+' and isolates late results at exactly 60 simulated seconds', async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
    const started=deferred(),late=deferred()
    const x=setup({config:{maxMinutes:1},deps:{[stage]:async(...args)=>{
      started.resolve({ctx:args[stage==='discoverCourses'?1:2],page:args[0]})
      return late.promise
    }}})
    await x.ap.start({courses:['10:20:30'],dryRun:true,autoSubmit:false})
    const {ctx,page}=await started.promise
    t.mock.timers.tick(59999)
    assert.equal(ctx.signal.aborted,false)
    t.mock.timers.tick(1);await turn()
    assert.equal(ctx.signal.aborted,true)
    assert.equal(x.ap.running,false)
    assert.equal(x.ap.phase,'stopped')
    assert.equal(x.ap.snapshot().elapsedSec,60)
    assert.equal(x.calls.length,0)
    await assert.rejects(page.goto('about:blank'),{name:'AbortError'})
    const saved=structuredClone(x.data.auto)
    late.resolve(stage==='discoverCourses'?{courses:[b]}:stage==='listWorks'?{ok:true,items:[]}:[])
    await turn()
    assert.deepEqual(x.data.auto,saved)
    const restored=setup({data:x.data,rows:[a,b]})
    const result=await restored.run()
    assert.equal(result.resumed,true)
    assert.equal(restored.calls.length,1)
    assert.equal(restored.calls[0].course.clazzid,'20')
    assert.equal(restored.calls[0].dryRun,true)
    assert.equal(restored.calls[0].workMode,'preview')
  })
}
test('rc13 two failed pre-reads persist an exact retry row; continue only rechecks the missed class',async()=>{
  let attempts=0
  const x=setup({rows:[a,b],deps:{readCatalog:async()=>[],listWorks:async(_,r)=>{
    if(r.clazzid==='21'){attempts++;return {ok:false,reason:'no-list'}}
    return {ok:true,items:[]}
  }}})
  const result=await x.run({courses:['10:20:30','10:21:30'],dryRun:true})
  assert.equal(attempts,2)
  assert.equal(result.outcome,'partial')
  assert.equal(x.data.auto.queue[0].rediscover,true)
  assert.equal(x.calls.length,0)
  const y=setup({rows:[a,b],data:x.data})
  assert.equal(y.ap.resumeInfo().count,1)
  await y.run({courses:['10:20:30','10:21:30']})
  assert.deepEqual(y.calls.map(v=>v.course.clazzid),['21'])
  assert.equal(y.calls[0].dryRun,true)
})
test('rc13 short read retries recover, but login/verification/class problems stop the entire queue',async()=>{
  let reads=0
  const x=setup({deps:{readCatalog:async()=>[],listWorks:async()=>++reads===1?{ok:false}:{ok:true,items:[{status:'未交'}]}}})
  assert.equal((await x.run()).stats.discoveryUnverified,0)
  assert.equal(x.calls.length,1)
  for(const reason of ['login','captcha','wrong-course','verify']){
    const y=setup({rows:[a,b],deps:{listWorks:async()=>({ok:false,reason})}})
    const s=await y.run()
    assert.equal(s.manualRestartRequired,true)
    assert.equal(y.calls.length,0)
  }
})
test('rc13 explicit homework priority runs both classes before any chapter and records the first failure once',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:20000})
  const x=setup({rows:[a,b],start:(_,i)=>({state:'done',id:'x',progress:i===1?{worksFailed:1}:i===2?{worksSolved:1}:{nodesDone:1}})})
  await x.ap.start({order:'works-first',maxMinutes:10})
  for(let i=0;i<300&&x.ap.running;i++){await turn();t.mock.timers.tick(200)}
  assert.equal(x.ap.running,false)
  assert.deepEqual(x.calls.map(v=>[v.course.clazzid,v.kinds.length,v.solveWorks]),[
    ['20',0,true],['21',0,true],['20',2,false],['21',2,false]])
  assert.equal(x.data.auto.stats.coursesDone,1)
  assert.equal(x.data.auto.stats.worksSolved,1)
  assert.equal(x.data.auto.stats.worksFailed,1)
  assert.equal(x.data.auto.stats.nodesDone,2)
  assert.equal(x.data.auto.queue[0].retryScope,'works')
  const y=setup({data:x.data})
  await y.run()
  assert.equal(y.calls.length,1)
  assert.deepEqual(y.calls[0].kinds,[])
  assert.equal(y.calls[0].solveWorks,true)
})
test('rc13 work and chapter scopes cannot expand and stop never dispatches a queued node',async()=>{
  const rows=[{state:'pending'},{state:'pending',worksOnly:true}]
  assert.equal(courseStages(rows,{order:'works-first',solveWorks:false}).length,2)
  assert.equal(courseStages(rows,{order:'works-first',worksOnly:true,solveWorks:true}).length,2)
  let stopped=false,live=0,peak=0
  const seen=[]
  await dispatchNodes({queue:[1,2,3,4,5,6],width:2,want:()=>true,stopped:()=>stopped,run:async n=>{
    peak=Math.max(peak,++live);seen.push(n);await turn();stopped=true;live--
  }})
  assert.deepEqual(seen,[1,2])
  assert.equal(peak,2)
  assert.equal(live,0)
  assert.equal(mediaFailure({k:'stuck',reason:'clock-stalled'}),'clock-stalled')
  assert.equal(mediaFailure({k:'fin'}),'')
})
test('rc13 pause before discovery keeps the target, blocks automatic timers and preserves explicit preview',async()=>{
  const entered=deferred(),late=deferred()
  const x=setup({deps:{probeLogin:async()=>{entered.resolve();return late.promise}}})
  await x.ap.start({courses:['10:20:30'],order:'chapters-first',scanLimit:1,autoSubmit:false})
  await entered.promise
  assert.equal((await x.ap.pause()).ok,true)
  const y=setup({rows:[a,b],data:x.data})
  assert.equal((await y.ap.start({automatic:true})).running,false)
  await y.run({order:'works-first',scanLimit:22})
  assert.equal(y.calls.length,1)
  assert.equal(y.calls[0].order,'chapters-first')
  assert.equal(y.calls[0].scanLimit,1)
  assert.equal(y.calls[0].autoSubmit,false)
  assert.equal(y.calls[0].course.clazzid,'20')
  late.resolve(login)
  await x.ap.abort()
  assert.equal(x.ap.resumeInfo(),null)
})
