import test from 'node:test'
import assert from 'node:assert/strict'
import {readBack,openForWork} from '../lib/work-flow.mjs'
import {WORK_LIST} from '../lib/extract.mjs'
import {workListUrl} from '../lib/chaoxing.mjs'
import {startReport,solveWithDraft,workLocked,observeWorkList} from '../lib/work-drafts.mjs'
import {paperFingerprint} from '../lib/submission.mjs'
import {createToolDefinitions} from '../lib/tools.mjs'

const account='sample',course={courseid:'201',clazzid:'202',cpi:'203',title:'示例班'}
const work={title:'离线练习',status:'未交',url:'https://mooc1.chaoxing.com/mooc2/work/task?courseId=201&classId=202&cpi=203&workId=204&enc=one'}
const job={course,account,minConfidence:.75}
function memory(){
  const db={accounts:{[account]:{name:account,port:9422,profileDir:'dummy'}}}
  return {db,get:(k,v)=>db[k]??v,set:(k,v)=>db[k]=structuredClone(v),flush:()=>true}
}
test('rc13 missing direct work identity cannot defeat a prior hold with or without a durable receipt key',async()=>{
  for(const kind of ['old','unknown','confirmed','previous']){
    const store=memory(),report=startReport(store,job,work)
    report.row.status=kind==='confirmed'?'confirmed':kind==='previous'?'draft':'unknown'
    if(kind==='old')delete report.row.receiptKey
    if(kind==='previous')report.row.previousAttempt={reason:'unresolved'}
    report.save()
    observeWorkList(store,account,course,[work])
    const before=structuredClone(store.db)
    let visits=0
    const hub={async openTaskPage(){return {page:{async goto(){visits++;return false},async close(){}}}}}
    const tool=createToolDefinitions({store,engine:{},hub}).find(t=>t.name==='chaoxing_exam')
    const workUrl=work.url.replace('workId=204&enc=one','enc=again')
    for(const action of ['work_fetch','work_submit']){
      const {result}=await tool.execute({action,workUrl,account,course:'201:202:203',confirm:true,answers:[{i:0,letters:['A']}]})
      assert.equal(result.ok,false)
      assert.match(result.error,/交卷|待核/,kind)
    }
    assert.equal(visits,0)
    assert.deepEqual(store.db,before)
    assert.equal(workLocked(store,'different',course,work),false)
  }
})
test('rc13 a failed list navigation cannot read a stale acknowledgement and is recoverable on a later check',async()=>{
  let reads=0,closed=0
  const url=workListUrl(course,'x')
  const probe=ready=>readBack({ctx:{},work,course,create:async()=>({
    async goto(){if(ready==='throw')throw Error('Page.navigate timeout');return ready},
    async evaluate(expr){assert.equal(expr,WORK_LIST);reads++;return {href:url,items:[{...work,status:'已交'}]}},
    async close(){closed++}
  })})
  assert.equal(await probe(false),'unavailable')
  assert.equal(await probe('throw'),'unavailable')
  assert.equal(reads,0)
  assert.equal(await probe(true),'confirmed')
  assert.deepEqual([reads,closed],[1,3])
})
test('rc13 first-page receipt login, verification and wrong class retain the tab and halt the job',async()=>{
  const url=workListUrl(course,'x')
  for(const [href,cxStop] of [
    ['https://passport2.chaoxing.com/login','LOGIN_REQUIRED'],
    ['https://mooc1.chaoxing.com/antispiderShowVerify','HUMAN_VERIFICATION'],
    [url.replace('classId=202','classId=999'),'COURSE_SCOPE']
  ]){
    let closed=0,detached=0,reads=0
    const page={async goto(){return true},async evaluate(){reads++;return {href,items:[]}},async close(){closed++},async detach(){detached++}}
    await assert.rejects(readBack({ctx:{},work,course,create:async()=>page}),{cxStop})
    assert.deepEqual([reads,closed,detached],[1,0,1])
  }
})
test('rc13 a protected stop cannot be retried as an ordinary navigation timeout',async()=>{
  let calls=0
  const create=async()=>{calls++;throw Object.assign(Error('Page.navigate timeout'),{cxStop:'HUMAN_VERIFICATION'})}
  await assert.rejects(openForWork({create,ctx:{},course,url:work.url,owned:new Set()}),{cxStop:'HUMAN_VERIFICATION'})
  assert.equal(calls,1)
})
test('rc13 only a fully bound landing URL can authorize individual reuse across rotated signatures',async()=>{
  for(const filter of [s=>s,s=>s.replace('cpi=203&',''),s=>s.replace('classId=202&',''),s=>s+'&courseId=201']){
    const store=memory()
    let count=0
    const llm={route:{provider:'local',model:'fake'},async text(){
      count++
      return {text:JSON.stringify({answers:[{i:0,qid:'11',letters:['A'],confidence:.99}]})}
    }}
    const solve=async enc=>{
      const entry={...work,url:work.url.replace('one',enc)}
      const f={url:filter(entry.url),ok:true,items:[{i:0,qid:'11',type:'single',stem:'合成题',opts:[{letter:'A',text:'选项'},{letter:'B',text:'乙'}]}]}
      f.fingerprint=paperFingerprint(f)
      const report=startReport(store,job,entry)
      await solveWithDraft({job,work:entry,f,llm,report,log(){}})
      return report.row.reused
    }
    assert.equal(await solve('first'),0)
    assert.equal(await solve('fresh'),filter(work.url)===work.url?1:0)
    assert.equal(count,filter(work.url)===work.url?1:2)
  }
})
test('rc13 failed starts never report a running job or cache a course, a later good start still works',async()=>{
  const store=memory()
  let reply
  const engine={start:()=>reply,startScan:()=>reply,snapshot:x=>x}
  const autopilot={start:async()=>reply}
  const tools=createToolDefinitions({store,engine,autopilot})
  const call=async(name,action)=> (await tools.find(t=>t.name==='chaoxing_'+name).execute({account,course,action})).result
  for(reply of [undefined,{}, {ok:false,text:'error'}]){
    assert.equal((await call('run')).ok,false)
    assert.equal((await call('tasks','scan')).ok,false)
    assert.equal((await call('auto','start')).ok,false)
    assert.equal(store.db.courses,undefined)
  }
  for(reply of [{persistError:true,phase:'starting-browser'},{running:false,phase:'stopped'}])
    assert.equal((await call('auto','start')).ok,false)
  reply={id:'synthetic',state:'running'}
  assert.equal((await call('tasks','scan')).jobId,reply.id)
  assert.equal((await call('run')).jobId,reply.id)
  reply={running:true,phase:'starting-browser'}
  assert.equal((await call('auto','start')).ok,true)
})
