import {fileURLToPath,pathToFileURL} from 'node:url'
import {mock} from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cx-fixture13-'))
process.env.CHAOXING_DATA_DIR=path.join(dir,'.dsh-chaoxing')
process.env.CHAOXING_WORKDIR=path.join(dir,'.dsh-chaoxing-tmp')
process.env.CHAOXING_PYDEPS_AUTO='0'
assert.equal(process.env.CHAOXING_PYDEPS_AUTO,'0')
globalThis.fetch=()=>{throw Error('external access denied')}
const moduleUrl=n=>pathToFileURL(path.join((process.argv[2]||fileURLToPath(new URL('../',import.meta.url))),'lib',n+'.mjs')).href
const load=n=>import(moduleUrl(n))
const original=await load('chaoxing')
const login={loggedIn:true,href:'https://example.invalid/mock'}
let rows=[],read=0
const lookup=async()=>{read++;return read===1?rows:rows.map(r=>({...r,done:true,points:0}))}
mock.module(moduleUrl('chaoxing'),{namedExports:{...original,resolveCourse:async(_,course)=>course,probeLogin:async()=>login,readCatalog:lookup}})
const solver=await load('solver')
let planned=[]
mock.module(moduleUrl('solver'),{namedExports:{...solver,solveWork:async({items})=>{
  planned.push(items.length)
  return {draftScores:items.map(({i})=>({i,confidence:0.99})),draftPlan:items.map(({i,qid})=>({i,qid,letters:['A']})),gate:{}}
}}})
const {Autopilot}=await load('autopilot')
const {Engine}=await load('engine')
const {workAvailable}=await load('work')
const {WORK_LIST}=await load('extract')
const at=Date.now()
const course=i=>({courseid:String(3100+i),clazzid:String(4100+i),cpi:String(1100+i),title:'synthetic'+i})
function setup({courses=1,catalog,works,opts={},job,real=false}){
 const memo={accounts:{default:{name:'default',port:9422,profileDir:'dummy'}},scans:{},courses:{}}
 const store={get:(key,f)=>memo[key]??f,set:(key,v)=>{memo[key]=structuredClone(v)},touch(){},flush:()=>true}
 const page={goto:async()=>true,evaluate:async()=>''}
 const hub={store,async ensurePage(){return{page}},async ensureBrowser(){return{port:9422}},async status(){return{port:9422}}}
 const list=[]
 const engine=real?new Engine({hub,store,llm:{ready:true}}):{start:a=>{list.push(a);return job??{id:'memory',state:'done'}}}
 if(real){engine.sweepTaskTabs=async()=>{};engine.logLine=()=>{}}
 const ap=new Autopilot({hub,store,llm:{},engine,config:{dryRun:true,autoSubmit:false,pollMs:1,order:'chapters-first',solveQuizzes:false,...opts},deps:{probeLogin:async()=>login,discoverCourses:async()=>({courses:Array.from({length:courses},(_,i)=>course(i))}),readCatalog:async(...a)=>catalog?.(...a)??[],listWorks:async(...a)=>works?.(...a)??{ok:true,items:[]}}})
 const run=async()=>{await ap.start({resume:false});await ap._loopPromise;return ap.snapshot({logLines:0})}
 return {store,memo,list,ap,engine,run}
}
const results={};const output=(caseName,row)=>{results[caseName]=row;console.log(JSON.stringify({caseName,...row}))}
// Keep the synchronous clock-jump probe, plus an actual outstanding Promise.
// Simulated timers allow the deadline callback to interrupt this second read.
async function asyncBudget(){
  mock.timers.enable({apis:['setTimeout','Date'],now:at})
  try{
    const starts=[]
    const x=setup({courses:5,opts:{maxMinutes:1,solveWorks:false},catalog:async()=>{
      starts.push((Date.now()-at)/1000)
      await new Promise(resolve=>setTimeout(resolve,25000))
      return [{kid:'1',points:2}]
    }})
    const task=x.run()
    await new Promise(resolve=>setImmediate(resolve))
    for(let i=0;i<140&&x.ap.running;i++){
      mock.timers.tick(1000)
      await new Promise(resolve=>setImmediate(resolve))
    }
    assert.equal(x.ap.running,false)
    const snapshot=await task
    const frozen=JSON.stringify(x.memo.auto)
    mock.timers.tick(60000)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(JSON.stringify(x.memo.auto),frozen)
    return {seconds:snapshot.elapsedSec,starts,jobs:x.list.length,lateWrite:false}
  }finally{mock.timers.reset()}
}
const inFlight=await asyncBudget()
{
 const originalNow=Date.now;let tick=0
 Date.now=()=>at+tick
 const reads=[]
 try{
 const x=setup({courses:5,opts:{maxMinutes:1,solveWorks:false},catalog:()=>{reads.push(tick/1000);tick+=25000;return [{kid:'1',points:2}]}})
 const s=await x.run()
 output('discovery-time',{inFlight,seconds:tick/1000,catalogStart:reads,maxMinutes:s.config.maxMinutes,phase:s.phase,queued:s.queue.length,jobs:x.list.length,elapsedSec:s.elapsedSec})
 }finally{Date.now=originalNow}
}
{
 const x=setup({works:()=>({ok:false,reason:'no-list'})})
 const s=await x.run()
 output('unreadable-list',{outcome:s.outcome,rediscover:x.memo.auto.queue[0]?.rediscover===true,phase:s.phase,missed:s.stats.discoveryUnverified,queued:s.queue.length,started:x.list.length,note:s.note})
}
{
 let calls=0
 const x=setup({works:()=>{calls++;return {ok:false,reason:'no-list'}},opts:{worksOnly:true}})
 const s=await x.run()
 output('unreadable-list-worksOnly',{phase:s.phase,missed:s.stats.discoveryUnverified,queued:s.queue.length,started:x.list.length,calls})
}
{
 const x=setup({catalog:()=>[{kid:'1',points:3}],job:{id:'m',state:'done',progress:{pointsAtStart:3,pointsNow:3,worksFailed:1,nodesFailed:1},error:'synthetic incomplete'}})
 const s=await x.run()
 output('engine-end-with-gaps',{phase:s.phase,coursesDone:s.stats.coursesDone,jobs:x.list.length,worksFailed:s.stats.worksFailed,nodesFailed:s.stats.nodesFailed,storedQueue:x.memo.auto.queue.map(q=>q.state),error:s.error})
}
{
 read=0;rows=Array.from({length:4},(_,i)=>({kid:String(i+1),points:1,done:false}))
 const x=setup({catalog:()=>rows,real:true,opts:{scanLimit:1,concurrency:4,solveWorks:false}})
 const entered=[]
 x.engine.runNode=async(job,ctx,node)=>{entered.push(node.kid);job.nodes[node.kid]={state:'done',counted:true,ordinal:entered.length}}
 const s=await x.run()
 output('scanLimit',{configured:s.config.scanLimit,pending:rows.length,entered:entered.length,phase:s.phase,diagnostic:s.error,planned:s.stats.nodesPlanned})
}
{
 const item=(ttl,status)=>({innerText:ttl+' '+status,getAttribute:n=>({onclick:'goTask()',data:'/work/dummy','aria-label':ttl+';'+status}[n])})
 const lis=[item('练习一','未交'),item('未完成的实验','待批阅'),item('如何判断已完成状态','未交'),item('练习四','未提交')]
 const {items}=Function('document','location','return '+WORK_LIST)({querySelectorAll:()=>lis,body:{innerText:''}},{href:'https://example.invalid/'})
 output('status-text',{rows:items.map((v,i)=>({label:lis[i].getAttribute('aria-label').split(';')[1],parsed:v.status,available:workAvailable(v)}))})
}
{
 read=0;rows=Array.from({length:4},(_,i)=>({kid:String(i+1),points:1,done:false}))
 const x=setup({catalog:()=>rows,real:true,opts:{concurrency:2}})
 let release,signal
 const block=new Promise(r=>{release=r}),gate=new Promise(r=>{signal=r})
 const trace=[]
 x.engine.runNode=async(job,ctx,node)=>{
   trace.push('start-'+node.kid)
   if(node.kid==='1')await block
   if(node.kid==='2')signal()
   job.nodes[node.kid]={state:'done',counted:true,ordinal:Number(node.kid)}
   trace.push('end-'+node.kid)
 }
 x.engine.runWorks=async()=>{trace.push('works')}
 const run=x.run()
 await Promise.race([gate,new Promise((r,j)=>{const t=setTimeout(()=>j(Error('no simulated node')),3500);t.unref()})])
 await new Promise(r=>setTimeout(r,60))
 trace.push('release-1');release()
 const s=await run
 output('batch-order',{trace,phase:s.phase})
}

{
 const key=await original.readCourseIndex({goto:async()=>true,evaluate:async()=>[['11001','710','101','same'],['11001','711','101','same']]},{})
 output('same-course-two-classes',{input:2,slots:key.size,firstHeld:[...key.values()][0].clazzid==='710'})
}
{
 const x=setup({real:true})
 read=0;rows=[]
 for(const cl of ['a','b']){
  const course={courseid:'71001',clazzid:cl==='a'?'17':'18',cpi:'32',title:'sample'}
  const j=x.engine.start({account:'default',course,assumeLogin:true,kinds:['document'],solveWorks:false,dryRun:true,autoSubmit:false,maxMinutes:1})
  await j.promise;assert.equal(j.state,'done')
 }
 output('catalog-cache-same-course',{inClasses:2,retained:Object.keys(x.memo.scans).length,lastOnly:Object.values(x.memo.scans)[0].course.clazzid==='18'})
}
{
 const {workReadIssue}=await load('work')
 const {paperFingerprint}=await load('submission')
 const {startReport,solveWithDraft}=await load('work-drafts')
 const {store}=setup({})
 const c=course(0)
 const job={account:'default',course:c,minConfidence:.75}
 const llm={route:{model:'synthetic',provider:'offline'}}
 const test=async(token,change)=>{
  const url='https://mooc1.chaoxing.com/work/dummy?courseId='+c.courseid+'&classId='+c.clazzid+'&cpi='+c.cpi+'&workId=12000&enc='+token
  const work={url,title:'synthetic',status:'未交'}
  const items=Array.from({length:25},(_,i)=>({qid:String(i+10),i,stem:'test-'+i+(i===4&&change?' changed':''),type:'single',opts:[{letter:'A',text:'one'},{letter:'B',text:'two'}]}))
  const f={ok:true,url,items}
  f.fingerprint=paperFingerprint(f)
  assert.ok(f.fingerprint)
  assert.equal(workReadIssue(f),'')
  const report=startReport(store,job,work)
  const prev=report.previous?.id===report.row.id
  planned=[]
  const result=await solveWithDraft({report,job,work,f,llm,log:()=>{}})
  assert.equal(result.answered,25)
  return {sameAssignment:prev,reused:report.row.reused,toMockSolver:planned[0]||0}
 }
 const first=await test('X',false),same=await test('X',false),newLink=await test('Y',false),oneChange=await test('Y',true)
 output('reused-draft',{first,same,newLink,oneChange})
}
{
 read=0;rows=[{kid:'1',done:false,points:1}]
 const realNow=Date.now;let elapsed=0
 Date.now=()=>at+elapsed
 try{
  const x=setup({catalog:()=>rows,real:true,opts:{maxMinutes:1,order:'works-first'}})
  let works=0
  x.engine.runNode=async(job,ctx)=>{elapsed=61000;ctx.shouldStop()}
  x.engine.runWorks=async()=>{works++}
  const snap=await x.run()
  output('one-long-node',{phase:snap.phase,webHomeworkStage:works,queueState:snap.queue.map(q=>q.state)})
 }finally{Date.now=realNow}
}
{
 const x=setup({real:true})
 const course={courseid:'711',clazzid:'101',cpi:'300'}
 const stub={lateDocs:new Map([['x',{kid:'11',num:0,expected:[{jobid:'mock'}],at:Date.now()-26000}]]),nodes:{'11':{ordinal:1,state:'review'}},unconfirmedDocs:[{kid:'11',num:0}],course}
 let counter=0
 const offline={goto:async()=>{counter++;return false}}
 for(let i=0;i<2;i++)await x.engine.lateReceipts(stub,{shouldStop:()=>false},offline,2)
 output('late-navigation-failure',{checkpointCount:2,visited:counter,lateCandidates:stub.lateDocs.size,unconfirmed:stub.unconfirmedDocs.length})
}
{
 read=0;rows=[]
 const x=setup({real:true,opts:{worksOnly:true},works:()=>({ok:true,items:[{status:'未交',canDo:true}]})})
 let tried=0
 x.engine.runWorks=async()=>{tried++;throw Error('simulated failure')}
 const snap=await x.run()
 output('single-works-stage-threw',{tried,phase:snap.phase,coursesDone:snap.stats.coursesDone,worksFailed:snap.stats.worksFailed,queueState:snap.queue.map(q=>q.state)})
}


if(!process.argv[2]){
 assert.equal(Object.keys(results).length,13)
 assert.deepEqual(inFlight,{seconds:60,starts:[0,25,50],jobs:0,lateWrite:false})
 assert.deepEqual(results['discovery-time'].catalogStart,[0,25,50])
 assert.equal(results['discovery-time'].jobs,0)
 assert.equal(results['discovery-time'].queued,5)
 assert.equal(results['unreadable-list'].rediscover,true)
 assert.equal(results['unreadable-list'].outcome,'partial')
 assert.equal(results['unreadable-list'].started,0)
 assert.equal(results['scanLimit'].planned,1)
 assert.equal(results['scanLimit'].entered,1)
 assert.equal(results['status-text'].rows[2].parsed,'未交')
 assert.equal(results['status-text'].rows[2].available,true)
 assert.equal(results['status-text'].rows[1].parsed,'待批阅')
 assert.equal(results['catalog-cache-same-course'].retained,2)
 assert.equal(results['same-course-two-classes'].slots,2)
 assert.equal(results['one-long-node'].webHomeworkStage,1)
 const trace=results['batch-order'].trace
 assert.ok(trace.includes('start-3')&&trace.includes('start-4')&&trace.includes('end-1'))
 assert.ok(trace.indexOf('start-3')<trace.indexOf('end-1')&&trace.indexOf('start-4')<trace.indexOf('end-1'))
 assert.ok(trace.indexOf('works')>trace.indexOf('end-4'))
 assert.equal(results['unreadable-list'].missed,1)
 assert.equal(results['unreadable-list-worksOnly'].started,1)
 assert.equal(results['engine-end-with-gaps'].coursesDone,0)
 assert.equal(results['single-works-stage-threw'].coursesDone,0)
 assert.equal(results['late-navigation-failure'].lateCandidates,1)
 assert.equal(results['late-navigation-failure'].unconfirmed,1)
 assert.deepEqual(results['engine-end-with-gaps'].storedQueue,['retryable'])
 assert.deepEqual(results['single-works-stage-threw'].queueState,['retryable'])
 assert.deepEqual(results['one-long-node'].queueState,['pending'])
 const d=results['reused-draft']
 assert.equal(d.same.reused,25);assert.equal(d.newLink.reused,25);assert.equal(d.oneChange.reused,24)
 assert.equal(d.oneChange.toMockSolver,1)
 assert.equal(d.newLink.toMockSolver,0)
 console.log('PASS 13 offline automation probes')
}else if(JSON.parse(fs.readFileSync(path.join(process.argv[2],'package.json'),'utf8')).version==='3.0.0-rc.12.1'){
 assert.equal(Object.keys(results).length,13)
 assert.deepEqual(inFlight.starts,[0,25,50,75,100])
 assert.equal(inFlight.seconds,125)
 assert.equal(results['unreadable-list'].queued,0)
 assert.equal(results['unreadable-list-worksOnly'].started,1)
 assert.equal(results['engine-end-with-gaps'].coursesDone,1)
 assert.equal(results.scanLimit.entered,4)
 assert.equal(results['status-text'].rows[2].available,false)
 const order=results['batch-order'].trace
 assert.ok(order.indexOf('end-1')<order.indexOf('start-3'))
 assert.equal(results['same-course-two-classes'].slots,1)
 assert.equal(results['catalog-cache-same-course'].retained,1)
 assert.equal(results['reused-draft'].oneChange.reused,0)
 assert.equal(results['reused-draft'].newLink.reused,0)
 assert.equal(results['one-long-node'].webHomeworkStage,0)
 assert.equal(results['late-navigation-failure'].lateCandidates,0)
 assert.equal(results['single-works-stage-threw'].coursesDone,1)
 console.log('PASS 13 rc.12.1 baseline observations')
}
