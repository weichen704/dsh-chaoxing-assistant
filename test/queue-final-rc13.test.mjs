import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as turn} from 'node:timers/promises'
import {Autopilot} from '../lib/autopilot.mjs'
import {startUiBridge} from '../lib/uibridge.mjs'
import {taskRoutes} from '../lib/task-channel.mjs'
import {registerChaoxingCommands} from '../lib/commands.mjs'
import {captureCheckpoint,validCheckpoint} from '../lib/checkpoints.mjs'
import {createToolDefinitions} from '../lib/tools.mjs'
import {courseId} from '../lib/course-scope.mjs'
import {saveWorkPolicy} from '../lib/work-policy.mjs'

// In-memory host transport and real Autopilot, with inert pages and jobs.
// No sockets, profile access, model calls or course requests.
const a={courseid:'8123',clazzid:'21',cpi:'31',title:'模拟甲'}
const b={...a,clazzid:'22',title:'模拟乙'}
const account={name:'demo',profileDir:'fixture',port:9099}
const limit={kinds:['document'],order:'chapters-first',scanLimit:1,maxMinutes:2,concurrency:1,solveQuizzes:false,minConfidence:0.95}
function fixture(t,{data={},rows=[a,b],config={},deps={},start}={}){
  data.accounts={demo:account}
  data.courses=Object.fromEntries(rows.map(c=>['demo:'+courseId(c),c]))
  const calls=[],jobs=new Map(),reads=[]
  const store={get:(k,d)=>data[k]??d,set:(k,v)=>data[k]=structuredClone(v),flush:()=>true}
  const page={goto:async()=>true,evaluate:async()=>''}
  const hub={ensureBrowser:async()=>({}),ensurePage:async()=>({page})}
  const engine={jobs,get:id=>jobs.get(id),list:()=>[...jobs.values()],
    start(args){
      calls.push(args)
      const id=String(calls.length)
      const custom=start?.(args,calls.length)
      if(custom)return {id,...custom}
      const {promise,resolve}=Promise.withResolvers()
      const job={id,state:'running',account:account.name,course:args.course,progress:{},promise,resolve}
      jobs.set(id,job)
      return job
    },
    stop(id){
      const job=jobs.get(id)
      job.state='stopped'
      job.resolve()
      return {ok:true}
    }}
  const auto={account:account.name,pollMs:50,...config}
  const ap=new Autopilot({store,hub,engine,config:auto,llm:{},deps:{
    probeLogin:async()=>({loggedIn:true,href:'https://example.invalid/'}),
    discoverCourses:async()=>{reads.push('discover');return {courses:rows}},
    readCatalog:async(_,course)=>{reads.push(courseId(course));return [{kid:'123',points:1}]},
    listWorks:async()=>({ok:true,items:[{canDo:true,status:'未交'}]}),...deps
  }})
  const services={store,hub,engine,autopilot:ap,config:{legacyBridge:false,auto}}
  const bridge=startUiBridge({deps:services,config:services.config})
  const [get,post]=taskRoutes(bridge)
  const action=async(action,body={})=>(await post.fetch(new Request('http://localhost'+post.path,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,mode:'web',...body})
  }))).json()
  const state=async()=>(await (await get.fetch(new Request('http://localhost'+get.path))).json()).state
  let cmd
  const unregister=registerChaoxingCommands({get:()=>({register(def){cmd=def.handler;return ()=>{}}})},services,services.config)
  const command=rawInput=>cmd({rawInput})
  const tool=createToolDefinitions(services).find(x=>x.name==='chaoxing_auto')
  t.after(async()=>{if(ap.running)await ap.abort();unregister();bridge.close()})
  return {data,calls,reads,store,ap,auto,action,state,command,tool}
}
for(const restriction of [{dryRun:true},{autoSubmit:false}]){
  test('rc13 panel pause, same-class resume and hard stop preserve '+Object.keys(restriction)[0]+' and the checkpoint',async t=>{
    const x=fixture(t,{config:limit})
    assert.equal(saveWorkPolicy(x.store,'demo','auto').ok,true)
    assert.equal((await x.action('start',{course:courseId(b),...restriction})).ok,true)
    await turn()
    assert.equal((await x.state()).canPause,true)
    const [job]=x.calls
    const cp=captureCheckpoint({account:'demo',course:b,ordinals:new Map([['123',1]]),
      nodes:{123:{kid:'123',state:'running',attempts:1}},progress:{},provenAttachments:new Set(['a'.repeat(64)])})
    assert.equal(job.onCheckpoint(cp,a),false)
    assert.equal(job.onCheckpoint(cp,b),true)
    assert.equal((await x.action('pause')).ok,true)
    assert.equal(x.data.auto.manualRestartRequired,true)
    assert.equal(x.data.auto.stopReason,'manual-pause')
    assert.equal((await x.state()).resumeInfo.workMode,'preview')
    const saved=structuredClone(x.data.auto)
    assert.equal(job.onCheckpoint(null,b),false)
    const y=fixture(t,{data:x.data,config:{maxMinutes:60,concurrency:4,scanLimit:20}})
    assert.equal((await y.ap.start({automatic:true})).running,false)
    assert.deepEqual(y.data.auto,saved)
    const reply=await y.action('start',{courses:[b.title]})
    assert.match(reply.text,/检查点/)
    await turn()
    assert.deepEqual(y.reads,[])
    assert.equal(y.calls.length,1)
    const [next]=y.calls
    assert.equal(courseId(next.course),courseId(b))
    assert.ok(validCheckpoint(next.checkpoint,'demo',b))
    assert.deepEqual(next.checkpoint,cp)
    assert.deepEqual(next.kinds,['document'])
    assert.equal(next.quizPolicy,'skip')
    assert.equal(next.minConfidence,0.95)
    assert.equal(next.scanLimit,1)
    assert.equal(next.workMode,'preview')
    assert.equal(next.autoSubmit,false)
    assert.equal(next.order,'chapters-first')
    assert.equal(next.concurrency,1)
    assert.equal(next.deadline-y.ap._startedAt,120000)
    assert.equal((await y.action('stop')).ok,true)
    assert.deepEqual(y.data.auto.queue,[])
    assert.equal(y.ap.resumeInfo(),null)
    assert.equal((await y.ap.start({automatic:true})).running,false)
    assert.equal((await y.command('continue')).kind,'error')
    assert.equal(y.calls.length,1)
    assert.deepEqual(y.reads,[])
  })
}
test('rc13 a named course in another class never takes the paused class identity',async t=>{
  const x=fixture(t)
  await x.action('start',{course:courseId(a),dryRun:true})
  await turn()
  await x.action('pause')
  const reply=await x.action('start',{course:b.title,dryRun:true})
  await turn()
  assert.equal(reply.ok,true)
  assert.equal(courseId(x.calls[1].course),courseId(b))
  assert.equal(x.ap.snapshot().resumed,false)
})
test('rc13 course selectors repeated in a request cannot reinstate a different class',async t=>{
  const x=fixture(t)
  const A=courseId(a),B=courseId(b)
  await x.ap.start({courses:[A,B],dryRun:true})
  await turn()
  assert.equal((await x.command('pause')).kind,'success')
  assert.equal(x.ap.resumeInfo({courses:[A,A]}).count,1)
  const reply=await x.tool.execute({action:'start',courses:[A,A]})
  await turn()
  assert.equal(reply.result.resumed,true)
  assert.deepEqual(x.data.auto.queue.map(courseId),[A])
  assert.equal(x.calls.at(-1).workMode,'preview')
  assert.equal((await x.tool.execute({action:'pause'})).result.ok,true)
  assert.equal((await x.command('continue')).kind,'success')
  await turn()
  assert.deepEqual(x.data.auto.queue.map(courseId),[A])
  assert.equal((await x.command('stop')).kind,'success')
  assert.deepEqual(x.data.auto.queue,[])
})
test('rc13 works-first interrupted chapter resumes only the chapter and counts the course once',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:50000})
  const x=fixture(t,{start:(_,i)=>i<3?{state:'done',progress:{worksSolved:1}}:null})
  await x.ap.start({order:'works-first',courses:[courseId(a),courseId(b)],maxMinutes:5})
  for(let i=0;i<100&&x.calls.length<3;i++){await turn();t.mock.timers.tick(200)}
  assert.deepEqual(x.calls.map(r=>[r.course.clazzid,r.solveWorks]),[['21',true],['22',true],['21',false]])
  await x.action('pause')
  assert.deepEqual(x.data.auto.queue.map(r=>r.workStage?.state),['done','done'])
  const y=fixture(t,{data:x.data,start:()=>({state:'done',progress:{nodesDone:1}})})
  await y.action('start',{course:courseId(a)})
  await y.ap._loopPromise
  assert.equal(y.calls.length,1)
  assert.equal(y.calls[0].solveWorks,false)
  assert.equal(y.data.auto.stats.coursesDone,1)
  assert.equal(y.data.auto.results.length,1)
  assert.equal(y.data.auto.queue[0].state,'done')
})
for(const stage of ['discoverCourses','listWorks']){
  test('rc13 '+stage+' must not swallow class conflicts or human verification',async t=>{
    for(const reason of [{code:'COURSE_SCOPE'},{cxStop:'HUMAN_VERIFICATION'}]){
      let attempts=0
      const x=fixture(t,{deps:{[stage]:async()=>{attempts++;throw Object.assign(Error('fixture'),reason)}},
        start:()=>({state:'done',progress:{}})})
      await x.ap.start({courses:[courseId(a)]})
      await x.ap._loopPromise
      assert.equal(x.calls.length,0)
      assert.equal(attempts,1)
      assert.equal(x.data.auto.manualRestartRequired,true)
      assert.equal(x.data.auto.stopReason,reason.code||reason.cxStop)
      assert.equal(x.data.auto.phase,'error')
    }
  })
}
test('rc13 a last preflight save failure does not dispatch even if storage immediately recovers',async t=>{
  const x=fixture(t,{start:()=>({state:'done'})})
  let failed=false
  x.store.flush=()=>{
    if(!failed&&x.data.auto?.phase==='discovering'&&x.data.auto.scope.discoveryPending===false){
      failed=true
      return false
    }
    return true
  }
  await x.ap.start({courses:[courseId(a)],dryRun:true})
  await x.ap._loopPromise
  assert.equal(failed,true)
  assert.equal(x.calls.length,0)
  assert.equal(x.data.auto.manualRestartRequired,true)
  assert.equal(x.ap.resumeInfo().count,1)
  assert.equal((await x.command('continue')).kind,'success')
  await x.ap._loopPromise
  assert.equal(x.calls.length,1)
  assert.equal(x.calls[0].workMode,'preview')
})
test('rc13 command and targeted panel starts report initial save failure without browser access',async t=>{
  const x=fixture(t)
  x.store.flush=()=>false
  assert.equal((await x.command('auto')).kind,'error')
  assert.equal((await x.action('focus',{course:courseId(a)})).ok,false)
  assert.deepEqual(x.reads,[])
  assert.equal(x.calls.length,0)
})

test('rc13 cold sidebar separates saved dry run and new defaults without starting or rewriting a queue',async t=>{
  const auto={account:'demo',phase:'working',queue:[{...a,state:'working',worksOnly:true}],
    scope:{worksOnly:true,dryRun:true,autoSubmit:false}}
  const before=structuredClone(auto)
  const x=fixture(t,{data:{auto},config:{autoSubmit:true,dryRun:false}})
  const v=await x.state()
  assert.equal(v.submissionMode,'演练模式')
  assert.equal(v.nextSubmissionMode,'自动提交已开启')
  assert.equal(v.resumeInfo.mode,'演练模式')
  assert.equal(v.taskKind,'works')
  assert.equal(x.calls.length,0)
  assert.deepEqual(x.data.auto,before)
  const y=fixture(t,{data:{auto:{...auto,account:'other'}}})
  const other=await y.state()
  assert.equal(other.resumeInfo,null)
  assert.equal(other.submissionMode,other.nextSubmissionMode)
})
