import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {paperFingerprint} from '../lib/submission.mjs'
import {completePlan,matchApprovedDraft,partialItems,reviewDraft,solveWithDraft,startReport} from '../lib/work-drafts.mjs'
import {workReadIssue} from '../lib/work.mjs'
import {Store} from '../lib/paths.mjs'
import {digest} from '../lib/work-flow.mjs'

const account='sample'
const course={courseid:'91',clazzid:'92',cpi:'93',title:'独立课程'}
const makeWork=(enc='start')=>({title:'离线练习',status:'未交',canDo:true,
  url:'https://mooc1.chaoxing.com/mooc2/work/task?courseId=91&classId=92&cpi=93&workId=94&answerId=95&enc='+enc})
const route={provider:'synthetic',model:'mock'}
const job=()=>({account,course,minConfidence:.75,controller:new AbortController(),progress:{}})
const memory=()=>({data:{},get(k,f){return this.data[k]??f},set(k,v){this.data[k]=structuredClone(v)},flush(){return true}})
const questions=n=>Array.from({length:n},(_,i)=>({i,qid:String(i+10),type:'single',typename:'单选题',
  stem:'教学材料 '+Math.floor(i/2)+'\n示例 '+i,opts:[{letter:'A',text:'甲'},{letter:'B',text:'乙'}],inputs:0,editors:0}))
function form(work,n,change=()=>{}){
  const f={url:work.url,ok:true,items:questions(n)}
  change(f)
  f.fingerprint=paperFingerprint(f)
  return f
}
function fake(sent,fn,model=route){
  return {route:model,async text({user}){
    const batch=JSON.parse(user.split('\n').find(s=>s.startsWith('[{')))
    sent.push(batch.map(q=>q.qid))
    fn?.(sent.length,batch)
    return {text:JSON.stringify({answers:batch.map(q=>({i:q.i,qid:q.qid,letters:['A'],confidence:.96}))})}
  }}
}
async function solve(store,{j=job(),n=8,work=makeWork(),change,fn,model=route,partial=false}={}){
  const sent=[],f=form(work,n,change)
  const llm=fake(sent,fn,model)
  const report=startReport(store,j,work)
  const result=await solveWithDraft({report,job:j,work,f,llm,eligible:partial?partialItems(f):null,log(){}})
  return {result,report,row:report.row,sent,f,j,llm,work}
}
test('rc13 actual solver stops after the first saved batch, reopens the store and only asks for unsolved questions',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rc13-draft-'))
  const file=path.join(dir,'state.json')
  const old=process.env.CHAOXING_SOLVE_CHUNK
  process.env.CHAOXING_SOLVE_CHUNK='6'
  let store=new Store(file,{exclusive:true})
  t.after(()=>{
    store.dispose()
    if(old==null)delete process.env.CHAOXING_SOLVE_CHUNK
    else process.env.CHAOXING_SOLVE_CHUNK=old
    for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name))
    fs.rmdirSync(dir)
  })
  const j=job()
  const first=await solve(store,{j,n:17,fn:k=>{if(k===2){j.stopRequested=true;j.controller.abort()}}})
  assert.equal(first.result,null)
  assert.equal(first.sent.length,2)
  store.dispose()
  store=new Store(file,{exclusive:true})
  assert.ok(store.canRun(true))
  const saved=store.get('workReports')[digest(account)][0]
  assert.equal(saved.binding.complete,false)
  assert.equal(saved.draft.filter(q=>q.answer).length,6)
  assert.equal(reviewDraft(store,account,saved.id,saved.at).canSubmit,false)
  const second=await solve(store,{work:makeWork('changed'),n:17})
  assert.equal(second.row.reused,6)
  assert.deepEqual(second.sent.flat(),questions(17).slice(6).map(q=>q.qid))
  assert.equal(second.j.progress.workGenerated,11)
  assert.equal(second.row.binding.complete,true)
  assert.equal(completePlan(second.row.draft,second.f.items).length,17)
  assert.equal(reviewDraft(store,account,second.row.id,second.row.at).canSubmit,true)
})
test('rc13 partial safe isolation, three unreadable controls, no approval, then only the three new questions',async()=>{
  const store=memory()
  const partial=await solve(store,{partial:true,change:f=>{
    f.expectedCount=f.items.length
    f.items[1].initializing=true
    f.items[2].type='unknown'
    f.items[6].choiceInvalid=true
  }})
  assert.equal(partial.result.answered,5)
  assert.equal(partial.row.binding.complete,false)
  assert.equal(reviewDraft(store,account,partial.row.id,partial.row.at).canSubmit,false)
  assert.deepEqual(partial.sent.flat(),['10','13','14','15','17'])
  const complete=await solve(store)
  assert.equal(complete.row.reused,5)
  assert.deepEqual(complete.sent.flat(),['11','12','16'])
  assert.equal(complete.row.binding.complete,true)
})
test('rc13 option, shared material, image and slot changes invalidate the affected answers',async()=>{
  for(const [ids,mutate] of [
    [['11'],f=>f.items[1].opts[0].text='新选项'],
    [['12','13'],f=>{for(const i of [2,3])f.items[i].stem='更新材料 '+i}],
    [['14'],f=>f.items[4].itemKey='map-v1:changed'],
    [['15'],f=>Object.assign(f.items[5],{type:'text',opts:[],inputs:2,typename:'填空题'})]
  ]){
    const store=memory()
    await solve(store)
    const later=await solve(store,{change:mutate})
    assert.deepEqual([...new Set(later.sent.flat())],ids)
    assert.equal(later.row.reused,8-ids.length)
  }
  const store=memory()
  await solve(store)
  const image=await solve(store,{partial:true,change:f=>Object.assign(f.items[4],{imgs:1,imageRefs:['-1|changed']})})
  assert.equal(image.row.reused,7)
  assert.equal(image.sent.length,0)
  assert.equal(image.row.binding.complete,false)
  assert.match(workReadIssue(image.f),/媒体/)
})
test('rc13 account, class, cpi, model, provider, threshold, attempt, expiry, answer edit and incomplete binding fail closed',async()=>{
  for(const reason of ['account','class','cpi','model','provider','threshold','attempt','age','future','tamper','seal','unsealed']){
    const store=memory(),j=job()
    const {row}=await solve(store)
    const saved=store.data.workReports[digest(account)][0]
    const model={...route},work=makeWork()
    if(reason==='account')j.account='other'
    if(reason==='class')j.course={...course,clazzid:'new'}
    if(reason==='cpi')j.course={...course,cpi:'other'}
    if(reason==='threshold')j.minConfidence=.91
    if(reason==='model')model.model='other'
    if(reason==='provider')model.provider='other'
    if(reason==='attempt')work.url=work.url.replace('answerId=95','answerId=96')
    if(reason==='age')saved.savedAt-=86400000
    if(reason==='future')saved.savedAt+=50000
    if(reason==='tamper')saved.draft[0].answer.letters=['B']
    if(reason==='seal')saved.binding.complete=false
    if(reason==='unsealed')delete saved.binding
    if(['tamper','seal','age','future'].includes(reason))assert.equal(reviewDraft(store,account,row.id,row.at).canSubmit,false,reason)
    const later=await solve(store,{j,work,model})
    assert.equal(later.row.reused,0,reason)
  }
})
test('rc13 incomplete paper, mixed read-only forms and duplicate question IDs cannot produce a partial plan',async()=>{
  for(const change of [f=>f.items[1].qid=f.items[0].qid,f=>f.items[1].view=true,f=>f.incomplete=true,
     f=>f.paged=true,f=>f.expectedCount=10]){
    const x=await solve(memory(),{change,partial:true})
    assert.equal(x.sent.length,0)
    assert.equal(x.result.ok,false)
    assert.deepEqual(partialItems(x.f),[])
  }
})
test('rc13 no authorization carries over with a cached answer, even when only one item changes',async()=>{
  const store=memory()
  const {row,llm}=await solve(store)
  const next=await solve(store,{change:f=>f.items[0].stem='changed'})
  assert.equal(next.row.reused,7)
  assert.ok(!matchApprovedDraft({row,account,course,work:next.work,f:next.f,llm,threshold:.75}).ok)
})
test('rc13 partial checkpoint flush failure stops further requests; a held receipt never enters the solver',async()=>{
  const store=memory()
  let calls=0
  store.flush=()=>false
  await assert.rejects(solve(store,{n:50,fn:()=>calls++}),{cxStop:'CHECKPOINT_FAILED'})
  assert.equal(calls,1)
  const ctx=memory()
  const r=startReport(ctx,job(),makeWork())
  r.row.status='unknown';r.save()
  const prior=structuredClone(ctx.data)
  const blocked=await solve(ctx)
  assert.equal(blocked.sent.length,0)
  assert.deepEqual(ctx.data,prior)
})
test('rc13 a timed out solver chunk does not discard verified answers from adjacent chunks',async()=>{
  const store=memory()
  const first=await solve(store,{n:64,fn:i=>{if(i===2)throw Error('timed out')}})
  const missing=first.sent[1]
  assert.equal(first.row.binding.complete,false)
  assert.equal(first.result.answered,64-missing.length)
  const resumed=await solve(store,{n:64})
  assert.equal(resumed.row.reused,64-missing.length)
  assert.deepEqual(resumed.sent.flat(),missing)
})
