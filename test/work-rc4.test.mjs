import test from 'node:test'
import assert from 'node:assert/strict'
import {assignmentKey,listVerdict,reconcile,openForWork,readBack} from '../lib/work-flow.mjs'
import {solveWithDraft,startReport,reports,draftView} from '../lib/work-drafts.mjs'
import {taskRoutes} from '../lib/task-channel.mjs'
import {startUiBridge} from '../lib/uibridge.mjs'
import {WORK_LIST} from '../lib/extract.mjs'

const course={courseid:'71',clazzid:'72',cpi:'73',title:'示例课程'}
const url='https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?courseId=71&classId=72&cpi=73&workId=8&answerId=5&enc=demo'
const work={url,title:'示例作业',status:'未交'}
const row={...work,status:'待批阅',url:url.replace('demo','refreshed').replace('answerId=5','answerId=6')}
const fresh=()=>({data:{},get(k,d){return this.data[k]??d},set(k,v){this.data[k]=v}})
const job={course,account:'default',minConfidence:0.75}
const log=()=>{}
const llm={route:{provider:'offline',model:'mock'},async text({user}){
  const items=JSON.parse(user.split('\n').find(s=>s.startsWith('[{')))
  return {text:JSON.stringify({answers:items.map(({i,qid})=>({i,letters:['A'],confidence:qid==='42'?0.61:0.96}))})}
}}
function paper(n=83){
  return {fingerprint:'same',items:Array.from({length:n},(_,i)=>({i,qid:String(i+1),type:'single',
    stem:'模拟题-'+(i+1),opts:[{letter:'A',text:'甲'},{letter:'B',text:'乙'}]}))}
}
test('work list matches one strong ID across token rotation, never by title or disappearance',()=>{
  assert.equal(assignmentKey(work.url,course),assignmentKey(row.url,course))
  assert.equal(listVerdict([row],work,course),'confirmed')
  assert.equal(listVerdict([work],work,course),'pending')
  assert.equal(listVerdict([row,work],work,course),'conflict')
  assert.equal(listVerdict([work,{...work,url:work.url+'#detail'}],work,course),'pending')
  for(const rows of [[],[row,row],[{...row,text:'退回重做'}],[{...row,status:'已完成'}],[{...row,status:'已截止'}],
    ...['classId=72','workId=8','cpi=73','courseId=71','mooc1.chaoxing.com'].map(s=>[{...row,url:row.url.replace(s,s+'9')}])])
    assert.equal(listVerdict(rows,work,course),'unknown')
})
test('conflicting page and list are uncertain, explicit rejection is never upgraded to success',()=>{
  assert.equal(reconcile({ok:true},'pending').unconfirmed,true)
  assert.equal(reconcile({ok:true},'conflict').unconfirmed,true)
  assert.equal(reconcile({ok:false,stage:'rejected'},'confirmed').unconfirmed,true)
  assert.equal(reconcile({ok:false,stage:'closed'},'confirmed').ok,true)
  assert.equal(reconcile({ok:false,stage:'unknown-dialog'},'confirmed').ok,false)
  assert.equal(reconcile({ok:false,stage:'timeout'},'unknown').ok,false)
  assert.equal(reconcile({ok:true},'confirmed').stage,'list-confirmed')
})
test('readback uses a new list tab, no action expressions, and leaves verification page alone',async()=>{
  let closed=0,checked=0,reads=0,stop=false
  const create=async()=>({async goto(u){assert.match(u,/\/work\/list\?/);this.u=u},
    async evaluate(e){assert.equal(e,WORK_LIST);reads++;return {href:this.u,items:[row]}},async close(){closed++}})
  const ctx={shouldStop:()=>stop,checkHuman:()=>{checked++}}
  assert.equal(await readBack({create,ctx,course,work}),'confirmed')
  ctx.checkHuman=()=>{stop=true;throw Error('human')}
  assert.equal(await readBack({create,ctx,course,work}),'unavailable')
  assert.deepEqual([checked,reads,closed],[1,1,1])
})
test('navigation timeout probes the previous tab, retries once on a fresh tab, and stops there',async()=>{
  for(const recover of [true,false]){
    const owned=new Set(),trace=[]
    let n=0
    const create=async()=>({async goto(u){assert.equal(u,url);n++;if(!recover||n===1)throw Error('CDP 命令超时(14000ms): Page.navigate')},
      async evaluate(s){if(s==='location.href')return url;if(s==='1')return 1;return {inCaptcha:false}}})
    const result=await openForWork({create,ctx:{log:e=>trace.push(e.ev)},course,url,owned})
    assert.equal(result.ok,recover)
    assert.equal(owned.size,2)
    assert.equal(n,2)
    assert.equal(trace.filter(t=>t==='work-navigation-retry').length,1)
  }
})
test('no retry when stopped, identity mismatch or verification intervenes',async()=>{
  let n=0,stop=false
  const create=async()=>({async goto(){n++;throw Error('Page.navigate timeout')},async evaluate(){return 1}})
  await openForWork({create,course,url,owned:new Set(),ctx:{shouldStop:()=>stop,checkHuman:()=>{stop=true}}})
  assert.equal(n,1)
  const result=await openForWork({create,course,url:url.replace('classId=72','classId=1'),owned:new Set(),ctx:{}})
  assert.equal(result.reason,'wrong-course');assert.equal(n,1)
})
test('83 questions retain one uncertain answer, then only that question is asked again',async()=>{
  const store=fresh(),f=paper()
  const report=startReport(store,job,work)
  const result=await solveWithDraft({report,job,work,f,llm,log})
  assert.equal(result.plan.length,82)
  assert.equal(result.gate.ok,false)
  assert.deepEqual(result.low,[42])
  const meta=reports(store,'default')[0]
  assert.equal(draftView(store,'default',meta.id,meta.at)[41].answer,'A')
  const sent=[]
  const retry={...llm,async text({user}){
    sent.push(JSON.parse(user.split('\n').find(s=>s.startsWith('[{'))))
    return {text:JSON.stringify({answers:[{i:0,letters:['B'],confidence:0.93}]})}
  }}
  const next=startReport(store,job,work)
  const fixed=await solveWithDraft({report:next,job,work,f,llm:retry,log})
  assert.equal(next.row.reused,82)
  assert.deepEqual(sent.map(s=>s.map(q=>q.qid)),[['42']])
  assert.equal(fixed.plan.length,83)
  assert.deepEqual(fixed.plan[41],{i:41,qid:'42',letters:['B']})
  assert.equal(fixed.gate.ok,true)
  const hit=await solveWithDraft({report:startReport(store,job,work),job,work,f,llm:retry,log})
  assert.equal(hit.plan.length,83);assert.equal(sent.length,1)
})
test('model, question, options, fingerprint, expiry and account isolate the cache',async()=>{
  const store=fresh(),f=paper(2)
  const report=startReport(store,job,work)
  await solveWithDraft({report,job,work,f,llm,log})
  assert.deepEqual(reports(store,'other'),[])
  for(const what of ['model','question','answer','paper','age','account','threshold','confirmed']){
    const changed=structuredClone(f),j={...job},m={...llm,route:{...llm.route}}
    if(what==='model')m.route.model='other'
    if(what==='question')changed.items[0].stem='其他'
    if(what==='answer')changed.items[0].opts[0].text='其他'
    if(what==='paper')changed.fingerprint='other'
    if(what==='account')j.account='other'
    if(what==='threshold')j.minConfidence=0.8
    const next=startReport(store,j,work)
    if(what==='age')next.previous={...next.previous,savedAt:Date.now()-86400001}
    if(what==='confirmed')next.previous={...next.previous,status:'confirmed'}
    await solveWithDraft({report:next,job:j,work,f:changed,llm:m,log})
    assert.equal(next.row.reused,0,what)
    report.save()
  }
})
test('weak free text is kept locally and never becomes eligible for automatic submission',async()=>{
  const store=fresh(),f=paper(1)
  f.items[0].type='text';f.items[0].opts=[]
  const report=startReport(store,job,work)
  const weak={...llm,async text(){return {text:JSON.stringify({answers:[{i:0,text:'候选段落',confidence:0.6}]})}}}
  const result=await solveWithDraft({report,job,work,f,llm:weak,log})
  assert.deepEqual(result.low,[1]);assert.equal(result.plan.length,0)
  assert.equal(report.row.draft[0].answer.text,'候选段落')
})
test('snapshot contains no answer or work URL, authenticated on-demand draft is account and version bound',async t=>{
  const store=fresh()
  const report=startReport(store,job,work)
  await solveWithDraft({report,job,work,f:paper(2),llm,log})
  const bridge=startUiBridge({deps:{store,hub:{},engine:{jobs:new Map()},autopilot:{snapshot(){return {phase:'idle'}}}},config:{legacyBridge:false}})
  t.after(()=>bridge.close())
  const [read,post]=taskRoutes(bridge)
  const snap=await (await read.fetch(new Request('http://localhost'+read.path))).json()
  assert.doesNotMatch(JSON.stringify(snap),/模拟题-|enc=demo|qid|letters/)
  const {id,at}=snap.state.workReports[0]
  async function request(at){
    return (await post.fetch(new Request('http://localhost'+post.path,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'work-draft',mode:'web',id,at})}))).json()
  }
  assert.equal((await request(at)).items[0].stem,'模拟题-1')
  assert.equal((await request('invalid')).ok,false)
  assert.equal(draftView(store,'other',id,at),null)
})

