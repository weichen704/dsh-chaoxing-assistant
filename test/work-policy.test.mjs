import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readWorkPolicy,saveWorkPolicy,resolveWorkMode,resumeWorkMode} from '../lib/work-policy.mjs'
import {startUiBridge} from '../lib/uibridge.mjs'
import {taskRoutes} from '../lib/task-channel.mjs'
import {digest} from '../lib/work-flow.mjs'
import {parseWorkPlan} from '../lib/solver.mjs'

function memory(){
  const values={}
  return {values,get:(k,d)=>values[k]??d,set:(k,v)=>{values[k]=v},flush:()=>true}
}
test('work settings are per account, survive a reload and roll back on disk errors',()=>{
  const s=memory()
  assert.equal(readWorkPolicy(s,'a'),'inherit')
  assert.equal(saveWorkPolicy(s,'a','auto').ok,true)
  const reload=memory()
  reload.set('workPolicies',JSON.parse(JSON.stringify(s.get('workPolicies'))))
  assert.equal(readWorkPolicy(reload,'a'),'auto')
  assert.equal(readWorkPolicy(reload,'b'),'inherit')
  assert.equal(saveWorkPolicy(reload,'b','invalid').ok,false)
  reload.flush=()=>false
  assert.equal(saveWorkPolicy(reload,'a','review').ok,false)
  assert.equal(readWorkPolicy(reload,'a'),'auto')
  reload.loadError=true
  assert.equal(readWorkPolicy(reload,'a'),'review')
  assert.equal(saveWorkPolicy(reload,'a','auto').ok,false)
})
test('only an opted-in default request can replace global dry-run for assignments; explicit preview always wins',()=>{
  const defaults={dryRun:true,autoSubmit:false}
  assert.equal(resolveWorkMode('auto',defaults),'preview')
  assert.equal(resolveWorkMode('auto',{autoSubmit:false}),'preview')
  assert.equal(resolveWorkMode('auto',{...defaults,useWorkPreference:true}),'auto')
  assert.equal(resolveWorkMode('auto',{...defaults,useWorkPreference:true,workMode:'preview'}),'preview')
  assert.equal(resolveWorkMode('review',{...defaults,useWorkPreference:true}),'review')
  assert.equal(resolveWorkMode('inherit',{...defaults,useWorkPreference:true}),'preview')
  assert.equal(resolveWorkMode('inherit',{workMode:'auto'}),'inherit')
  assert.equal(resolveWorkMode('review',{workMode:'auto'}),'review')
  assert.equal(resumeWorkMode('auto',{dryRun:true}),'preview')
  assert.equal(resumeWorkMode('auto',{workMode:'review'}),'review')
  assert.equal(resumeWorkMode('review',{workMode:'auto'}),'review')
  assert.equal(resumeWorkMode('auto',{workMode:'auto',dryRun:true}),'auto')
})
test('blank or invalid model answers must not fall back to a guessed choice on homework',()=>{
 const q={i:0,qid:'99',type:'single',stem:'模拟题',opts:[{letter:'A',text:'甲'},{letter:'B',text:'乙'}]}
 for(const entry of [{letters:[]},{letters:['Z']},{letters:['A','B']},{letters:['A','Z']},{i:8,letters:['A']}]){
   const r=parseWorkPlan(JSON.stringify({answers:[{i:0,...entry}]}),[q])
   assert.deepEqual(r.plan,[])
 }
 assert.equal(parseWorkPlan(JSON.stringify({answers:[{i:0,letters:['A'],confidence:0.22}]}),[q]).plan.length,1)
})
function routes(t){
  const store=memory(),account='demo',owner=digest(account)
  const row={id:'a'.repeat(64),title:'样例',course:'测试课',signature:'b'.repeat(64),at:'2026-12-18T00:00:00Z',
    status:'draft',platform:'未交',count:1,low:[],draft:[{i:0,answer:{i:0,qid:'1',text:'本地文本'},score:0.9}]}
  store.set('workReports',{[owner]:[row]})
  store.set('courses',{'demo:10':{courseid:'10',clazzid:'11',cpi:'12',title:'测试课'}})
  const calls=[],engine={jobs:new Map(),approveWork:r=>{calls.push(r);return {ok:true,id:'job'}}}
  const deps={engine,store,hub:{},autopilot:{snapshot:()=>({running:false,phase:'idle'})}}
  const bridge=startUiBridge({deps,config:{legacyBridge:false,auto:{account,dryRun:true,autoSubmit:false}}})
  t.after(()=>bridge.close())
  const [get,post]=taskRoutes(bridge)
  const action=async body=>(await post.fetch(new Request('http://localhost'+post.path,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'web',...body})
  }))).json()
  const snap=async()=>(await (await get.fetch(new Request('http://localhost'+get.path))).json()).state
  const ref={id:row.id,at:row.at}
  const read=()=>action({...ref,action:'work-draft'})
  return {read,snap,action,ref,engine,store,account,row,calls,deps}
}
test('review tickets are scoped, mandatory and single-use across panels, stop revokes them',async t=>{
  const {read,snap,action,ref,calls,deps}=routes(t)
  const a=await read(),b=await read()
  assert.equal(a.canSubmit,true)
  assert.notEqual(a.reviewToken,b.reviewToken)
  assert.doesNotMatch(JSON.stringify(await snap()),/reviewToken|本地文本/)
  const approve={action:'work-approve',...ref,confirmed:true,reviewToken:a.reviewToken}
  for(const patch of [{confirmed:false},{mode:'wrong'},{reviewToken:''},{at:'stale'},{id:'other'}])
    assert.equal((await action({...approve,...patch})).ok,false)
  assert.equal(calls.length,0)
  assert.equal((await action({...approve,answers:['ignore'],url:'https://invalid.invalid'})).ok,true)
  assert.equal(calls.length,1)
  assert.ok(!('url' in calls[0])&&!('answers' in calls[0]))
  assert.equal((await action(approve)).ok,false)
  assert.equal((await action({...approve,reviewToken:b.reviewToken})).ok,false)
  const c=await read()
  deps.cancelPendingTasks()
  assert.equal((await action({...approve,reviewToken:c.reviewToken})).ok,false)
  assert.equal(calls.length,1)
})
test('settings require a confirmed, idle, v3 request; changing a policy never initiates work',async t=>{
  const {read,snap,action,engine,store,account,calls,ref}=routes(t)
  assert.equal((await snap()).workPolicy.effective,'preview')
  const cmd={action:'work-policy',policy:'auto',confirmed:true}
  assert.equal((await action({...cmd,confirmed:false})).ok,false)
  assert.equal((await action({...cmd,policy:'invalid'})).ok,false)
  const draft=await read()
  engine.jobs.set('active',{state:'running'})
  assert.equal((await action(cmd)).ok,false)
  assert.equal((await action({action:'work-approve',...ref,confirmed:true,reviewToken:draft.reviewToken})).ok,false)
  assert.equal(readWorkPolicy(store,account),'inherit')
  engine.jobs.clear()
  assert.equal((await action(cmd)).workPolicy.effective,'auto')
  assert.equal((await snap()).workPolicy.mode,'auto')
  assert.equal((await snap()).nextSubmissionMode,'演练模式')
  assert.equal((await action({...cmd,policy:'review'})).workPolicy.effective,'review')
  assert.equal((await action({...cmd,policy:'inherit'})).workPolicy.effective,'preview')
  assert.equal(calls.length,0)
})


test('rc.11 speed action goes through the authenticated idle task channel without starting work',async t=>{
 const {snap,action,engine,calls}=routes(t)
 const cmd={action:'video-rate',rate:1.5,confirmed:true}
 assert.equal((await snap()).workPolicy.videoRate,1)
 for(const bad of [{confirmed:false},{rate:'2'},{rate:3},{rate:null}])assert.equal((await action({...cmd,...bad})).ok,false)
 engine.jobs.set('active',{state:'running'})
 assert.equal((await action(cmd)).ok,false)
 engine.jobs.clear()
 assert.equal((await action(cmd)).ok,true)
 assert.equal((await snap()).workPolicy.videoRate,1.5)
 assert.equal((await snap()).workPolicy.mode,'inherit')
 assert.equal(calls.length,0)
})
