import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Engine} from '../lib/engine.mjs'
import {cardsUrl} from '../lib/chaoxing.mjs'
import {trackDocuments,reconcileCatalog} from '../lib/course-check.mjs'
import {captureCheckpoint,inspectAttachments,validCheckpoint,rememberAttachment} from '../lib/checkpoints.mjs'
import {conditionPlan,dispatchNodes} from '../lib/automation.mjs'

const course={courseid:'11',clazzid:'22',cpi:'33'}
const href=cardsUrl(course,'4',0)
const doc={type:'document',jobid:'private-doc-id',objectid:'obj',mid:'medium',passed:0,role:'required'}
const done={...doc,passed:1}
const node=()=>({kid:'4',state:'review',docOnly:true,ordinal:1,types:['document']})
function setup(){
  const engine=new Engine({store:{},hub:{}})
  engine.ensureOkPage=async()=>({ok:true})
  engine.logLine=()=>{}
  const job={account:'demo',progress:{nodesPlanned:1},ordinals:new Map([['4',1]]),nodes:{4:node()},
    reviewHolds:new Set(['4']),current:[],course,controller:new AbortController(),
    lateDocs:new Map([['d',{kid:'4',num:0,at:Date.now()-25000,expected:[doc]}]])}
  trackDocuments(job,'4',0,false,1)
  const ctx={shouldStop:()=>!!job.stopRequested}
  return {job,engine,ctx}
}
for(const scenario of ['second-confirmed','both-fail','stop','wrong-card','expired','final']){
  test('rc13 late receipt '+scenario+': bounded navigation, no action, no inferred credit',async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout'],now:50000})
    const {job,engine,ctx}=setup()
    let visits=0,reads=0
    const page={goto:async()=>{visits++;return visits>1&&scenario!=='both-fail'},evaluate:async()=>{
      reads++;return {href:scenario==='wrong-card'?cardsUrl(course,'5',0):href,args:{list:[done]}}
    }}
    if(scenario==='expired')job.deadline=Date.now()
    await engine.lateReceipts(job,ctx,page,1,scenario==='final')
    assert.equal(job.progress.nodesDone||0,0)
    if(scenario==='expired'){assert.equal(visits,0);return}
    assert.equal(job.lateDocs.size,scenario==='final'?0:1)
    await engine.lateReceipts(job,ctx,page,1,true)
    assert.equal(visits,1,'no immediate duplicate final request')
    if(scenario==='stop')job.stopRequested=true
    t.mock.timers.tick(5001)
    await engine.lateReceipts(job,ctx,page,1)
    t.mock.timers.tick(6000)
    await engine.lateReceipts(job,ctx,page,1,true)
    const success=scenario==='second-confirmed'
    assert.equal(visits,['stop','final'].includes(scenario)?1:2)
    assert.equal(reads,Number(success||scenario==='wrong-card'))
    assert.equal(job.progress.documentsConfirmed||0,Number(success))
    assert.equal(job.progress.nodesDone||0,Number(success))
    assert.equal(job.progress.nodesDocUnconfirmed,Number(!success))
    assert.equal(job.provenAttachments?.size||0,Number(success))
  })
}
test('rc13 opaque checkpoint identity, validation, scope and monotone node limit',()=>{
  const {job,engine}=setup()
  job.ordinals=new Map([['4',1],['5',2],['6',3]])
  job.nodes[5]={kid:'5',state:'running',attempts:1}
  const saves=[]
  job.onCheckpoint=cp=>saves.push(cp)
  engine.noteAttachments(job,'4',0,[doc,doc])
  engine.checkpoint(job)
  assert.equal(saves.length,1)
  const cp=JSON.parse(JSON.stringify(saves[0]))
  assert.equal(JSON.stringify(cp).includes(doc.jobid),false)
  assert.equal(cp.evidence.length,1)
  assert.ok(validCheckpoint(cp,'demo',course))
  for(const key of ['courseid','clazzid','cpi'])assert.equal(validCheckpoint(cp,'demo',{...course,[key]:'other'}),false)
  assert.equal(validCheckpoint(cp,'different',course),false)
  const tampered={...cp,plan:['7']}
  assert.equal(engine.start({course,account:'demo',checkpoint:tampered}).ok,false)
  assert.ok(!validCheckpoint({...cp,evidence:[]},'demo',course))
  const list=['4','5','6','7'].map(kid=>({kid}))
  assert.deepEqual(conditionPlan({checkpoint:cp,progress:{},scanLimit:2},list).map(r=>r.kid),['5','6'])
  assert.deepEqual(conditionPlan({checkpoint:{version:1,plan:['4'],nodes:[]},progress:{}},list).map(r=>r.kid),['4'])
  assert.throws(()=>conditionPlan({progress:{}},[list[0],list[0]]),/重复/)
  const empty=captureCheckpoint({...job,ordinals:new Map(),nodes:{}})
  assert.deepEqual(conditionPlan({progress:{},checkpoint:empty},list),[])
})
test('rc13 fresh attachment evidence is mandatory even when the exact receipt was saved',()=>{
  const {job}=setup()
  assert.equal(rememberAttachment(job,'4',0,{type:'document',name:'title'}),false)
  assert.equal(rememberAttachment(job,'4',0,done),true)
  for(const [item,rechecked,changed,conflict] of [[done,1,0,false],[doc,0,1,true],[{...doc,pass:{value:false}},0,1,false],[{...done,objectid:'other'},0,0,false]]){
    const resumed={...job,progress:{},priorAttachments:new Set(job.provenAttachments),provenAttachments:new Set(job.provenAttachments)}
    const att={...item}
    inspectAttachments(resumed,'4',[{num:0,list:[att]}])
    assert.equal(resumed.progress.attachmentsRechecked||0,rechecked)
    assert.equal(resumed.progress.attachmentsChanged||0,changed)
    assert.equal(!!att.conflict,conflict)
    assert.equal(resumed.progress.nodesDone,undefined)
  }
})
test('rc13 checkpoint failure cancels the task; a catalog refresh cannot complete active siblings',async()=>{
  const {job,engine}=setup()
  job.nodes[4].state='running'
  const fresh=[{kid:'4',points:0,done:true}]
  assert.equal(reconcileCatalog(job,[{kid:'4',points:1}],fresh).recovered,0)
  assert.equal(job.unconfirmedDocs.length,1)
  job.onCheckpoint=()=>false
  assert.throws(()=>engine.checkpoint(job),{cxStop:'CHECKPOINT_FAILED'})
  assert.equal(job.controller.signal.aborted,true)
  const started=[]
  let stopped=false
  await dispatchNodes({queue:[1,2,3],width:1,every:1,want:()=>true,run:async n=>started.push(n),
    checkpoint:async()=>{stopped=true},stopped:()=>stopped})
  assert.deepEqual(started,[1])
})
test('rc13 video slot serializes concurrent callers; abort releases waiters without granting an extra slot',async()=>{
  const {engine,job}=setup()
  const release=await engine.acquireVideoSlot(job,node(),0)
  const cancelled={...job,controller:new AbortController()}
  let got=false
  const second=engine.acquireVideoSlot(cancelled,node(),1)
  const third=engine.acquireVideoSlot(job,node(),2).then(fn=>{got=true;return fn})
  cancelled.stopRequested=true;cancelled.controller.abort()
  const off=await second;off()
  await Promise.resolve()
  assert.equal(got,false)
  release();release()
  const last=await third
  assert.equal(got,true)
  last()
})
