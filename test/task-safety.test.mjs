// Pure fixtures only. No browser profile, remote course, model provider or OCR installation.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,existsSync,rmSync} from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {Engine,scanCourse} from '../lib/engine.mjs'
import {HUMAN_SCAN_EXPR,requireInteractivePage} from '../lib/guard.mjs'
import {Autopilot} from '../lib/autopilot.mjs'
import {LlmClient} from '../lib/llm.mjs'
import {solveWork} from '../lib/solver.mjs'
import {createTaskCache,taskPaths} from '../lib/task-cache.mjs'
import {createToolDefinitions} from '../lib/tools.mjs'
import {startUiBridge} from '../lib/uibridge.mjs'
import {registerChaoxingCommands} from '../lib/commands.mjs'
import {taskRoutes} from '../lib/task-channel.mjs'
import {answerCacheUsable,fillQuiz,submitQuiz,fillQuizReedit} from '../lib/quiz.mjs'
import {fillWork,listWorks,openWork,submitWork} from '../lib/work.mjs'
import {workReview,quizReceipt,paperFingerprint} from '../lib/submission.mjs'
import {readCatalog,discoverCourses,resolveCourse,readCardArgs,activateMyCoursesTab} from '../lib/chaoxing.mjs'
import {vidGeoExpr,vstateExpr,videoQuizExpr,WORK_LIST,WORK_EXTRACT,WORK_STATE,WORK_SUBMIT,
  QUIZ_CONFIRM,QUIZ_STATE,QUIZ_SUBMIT,QUIZ_EXTRACT,workCheckExpr,workFillExpr} from '../lib/extract.mjs'
import {playVideo,rollDoc} from '../lib/actions.mjs'

function temp(t) {
  const root=mkdtempSync(path.join(tmpdir(),'cx-web-only-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}
const makeStore=()=>{
  const data={accounts:{default:{name:'default',port:9422,profileDir:'mock'}},courses:{'default:1111':course},scans:{}}
  return {get:(k,d)=>data[k]??d,set:(k,v)=>{data[k]=v},touch(){},flush(){},pushLog(){}}
}
const course={courseid:'1111',clazzid:'2',cpi:'3',title:'离线课程'}
const url='https://mooc1.chaoxing.com/work/mock?id=1'
const question={i:0,qid:'123',stem:'1+1',type:'single',opts:[{letter:'A',text:'2'},{letter:'B',text:'3'}]}
const paper={ok:true,items:[question],url}
const plan=[{i:0,qid:'123',letters:['A']}]
const later=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
const human={url,dialogs:['请完成人脸识别后继续学习']}
const action=bridge=>{
  const [,write]=taskRoutes(bridge)
  return async body=>(await write.fetch(new Request('http://localhost'+write.path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}))).json()
}

test('work list filters closed, graded and future assignments while preserving active ones',async()=>{
  const statuses=['未交','待完成','已截止','已过期','已批阅','待批改','待批阅','已交','未开始','已结束','已提交','未完成']
  const page={async goto(){},async evaluate(s){
    if(s===WORK_LIST)return {items:statuses.map((status,i)=>({url:url+i,status}))}
    if(s==='location.href')return url
    return {}
  }}
  const list=await listWorks(page,course,{_workEnc:{'1111:2:3':'example'}})
  assert.deepEqual(list.items.filter(r=>r.canDo).map(r=>r.status),['未交','待完成','未完成'])
  page.evaluate=async s=>s===WORK_LIST?{items:[],text:'暂无作业'}:{}
  assert.equal((await listWorks(page,course,{_workEnc:{'1111:2:3':'example'}},{polls:1})).ok,true)
})

test('work and quiz fingerprints detect a paper switch even when count is unchanged',async()=>{
  const signature=paperFingerprint(paper)
  const other={...paper,items:[{...question,stem:'2+2'}]}
  assert.notEqual(paperFingerprint(other),signature)
  assert.notEqual(paperFingerprint({...paper,url:url+'0'}),signature)
  assert.notEqual(paperFingerprint({...paper,items:[{...question,opts:question.opts.slice().reverse()}]}),signature)
  assert.equal(paperFingerprint({...paper,items:[question,question]}),'')
  const more=[question,{...question,i:1,qid:'456'}]
  assert.equal(paperFingerprint({...paper,items:more}),paperFingerprint({...paper,items:more.slice().reverse()}))
  const calls=[]
  const page={async evaluate(s){calls.push(s);return other}}
  for (const fill of [fillWork,fillQuiz,fillQuizReedit]) assert.equal((await fill(page,plan,{},signature)).reason,'paper-changed')
  for (const submit of [submitWork,submitQuiz]) assert.equal((await submit(page,{},signature)).stage,'paper-changed')
  assert.equal(calls.length,5)
  assert.ok(calls.every(s=>s===QUIZ_EXTRACT||s===WORK_EXTRACT))
})

test('a missing question ID cannot fall through to a different question at the same index',()=>{
  const doc={querySelectorAll:()=>[{getAttribute:()=> 'wrong',querySelectorAll:()=>{throw Error('wrong question')}}]}
  const result=Function('document','return '+workFillExpr(plan))(doc)
  assert.deepEqual(result.missing,[0])
  assert.equal(result.clicked,0)
})

test('old or mismatched multiple-choice draft must not be submitted as a complete fill',()=>{
  const doc={querySelectorAll:()=>[{getAttribute:()=> '123'}],getElementById:()=>({value:'B,A'})}
  const probe=answers=>Function('document','return '+workCheckExpr(answers))(doc)
  const c=probe(plan)
  assert.equal(c.answered,0)
  assert.deepEqual(c.mismatch,[0])
  assert.deepEqual(c.missing,[])
  assert.equal(probe([{...plan[0],letters:['A','B']}]).answered,1)
  assert.equal(workReview({job:{autoSubmit:true},filled:{verified:true,expected:2,answered:1,unverified:[]},blanks:{total:2,blanks:0},total:2}),'unverified')
})

test('a prompt URL, visible unsubmitted paper, stale words or error text cannot act as receipts',()=>{
  const doc={body:{innerText:''},querySelector:()=>null,querySelectorAll:()=>[],getElementById:()=>null}
  const state=()=>Function('document','location','return '+WORK_STATE)(doc,{href:url+'/work/prompt'})
  assert.equal(state().success,false)
  for(const text of ['如果已提交请刷新','提交失败，请重试','已提交\n提交异常','未提交','同学已提交 1 份']){
    doc.body.innerText=text
    assert.equal(state().success,false,text)
    assert.equal(quizReceipt(null,text),false,text)
  }
  doc.body.innerText='作业已提交！'
  assert.equal(state().success,true)
  assert.equal(quizReceipt({ok:true,submitted:true,hasSubmit:true},'已提交'),false)
  assert.equal(quizReceipt({ok:true,answered:2,total:2}),true)
  assert.equal(quizReceipt(null,'提交成功'),true)
})

test('unknown dialog, interrupted submit or confirm, and page refusal never become success',async()=>{
  for(const fn of [submitWork,submitQuiz]){
    const result=await fn({async evaluate(){throw Error('lost response')}})
    assert.equal(result.ok,false)
    assert.equal(result.unconfirmed,true)
  }
  let n=0
  const unknown=await submitWork({async evaluate(){
    return [null,{ok:true},{pop:{visible:true}},{visible:true,text:'修改资料吗？',okVisible:true}][++n]
  }})
  assert.equal(unknown.stage,'unknown-dialog')
  assert.equal(n,3)
  const declined=await submitWork({async evaluate(s){return s===WORK_SUBMIT?{ok:true}:{failed:true,success:true}}})
  assert.equal(declined.stage,'rejected')
  const calls=[]
  const quiz=await submitQuiz({async evaluate(s){calls.push(s);if(s===QUIZ_SUBMIT)return {ok:true};throw Error('disconnected')}})
  assert.equal(quiz.unconfirmed,true)
  assert.deepEqual(calls,[QUIZ_SUBMIT,QUIZ_CONFIRM])
})

test('positive quiz receipt is accepted only once after a matching action',async()=>{
  const calls=[]
  const r=await submitQuiz({async evaluate(s){
    calls.push(s)
    if(s===QUIZ_SUBMIT||s===QUIZ_CONFIRM)return {ok:true}
    if(s===QUIZ_STATE)return {ok:true,total:2,answered:2,submitted:true}
    return {text:'待批阅',url}
  }})
  assert.equal(r.ok,true)
  assert.equal(calls.filter(x=>x===QUIZ_SUBMIT).length,1)
  assert.equal(calls.filter(x=>x===QUIZ_CONFIRM).length,1)
})

test('user stop during human check prevents side effects across all fill and submit paths',async()=>{
  let stop=false,hits=0
  const ctx={shouldStop:()=>stop,async checkHuman(){stop=true}}
  const page={async evaluate(){hits++}}
  for (const fn of [fillWork,fillQuiz,fillQuizReedit]) {stop=false;assert.equal((await fn(page,plan,ctx)).stopped,true)}
  for (const fn of [submitWork,submitQuiz]) {stop=false;assert.equal((await fn(page,ctx)).stopped,true)}
  assert.equal(hits,0)
})

test('human prompt or unavailable guard rejects actions and prevents model submissions',async()=>{
  const engine=new Engine({store:makeStore(),hub:{}})
  engine.logLine=()=>{}
  for(const raw of [human,null]){
    let writes=0
    const job={progress:{},controller:new AbortController(),stopRequested:false}
    const page={async evaluate(s){if(s===HUMAN_SCAN_EXPR)return raw;writes++}}
    await assert.rejects(fillWork(page,plan,engine.ctxFor(job)),e=>!!e.cxStop)
    assert.equal(job.stopReason,raw?'HUMAN_VERIFICATION':'PAGE_UNVERIFIED')
    assert.equal(job.stopRequested,true)
    assert.equal(job.controller.signal.aborted,true)
    assert.equal(writes,0)
  }
})

test('protection during course discovery prevents any following course and survives a reload',async()=>{
  const store=makeStore(),page={async evaluate(){return human}}
  const hub={async ensureBrowser(){return {port:9422}},async ensurePage(){return {page}}}
  const engine={start(){throw Error('should not run')}}
  let reads=0
  const ap=new Autopilot({store,hub,engine,llm:{},deps:{
    probeLogin:async()=>({loggedIn:true,href:url}),
    discoverCourses:async()=>({courses:[course,{...course,courseid:'2222'}]}),
    readCatalog:async(p,c,ctx)=>{reads++;await ctx.checkHuman(p);return []}
  }})
  await ap.start();await ap._loopPromise
  assert.equal(reads,1)
  assert.equal(ap.snapshot().stopReason,'HUMAN_VERIFICATION')
  const restored=new Autopilot({store,hub,engine})
  const state=await restored.start({automatic:true})
  assert.equal(state.running,false)
  assert.equal(state.manualRestartRequired,true)
  assert.equal(state.stopReason,'HUMAN_VERIFICATION')
})

test('stopping discovery and catalogue navigation ends all retries and leaves other entries alone',async()=>{
  for(const what of ['discover','catalog','resolve','card','open','list','tab']){
    let stopped=false
    const calls=[]
    const page={async goto(){calls.push('goto');stopped=true},async evaluate(){calls.push('read');stopped=true;return {}}}
    const ctx={shouldStop:()=>stopped}
    switch(what){
      case 'discover': await discoverCourses(page,ctx);break
      case 'catalog': await readCatalog(page,course,ctx);break
      case 'resolve': await resolveCourse(page,course,ctx);break
      case 'card': await readCardArgs(page,course,'44',0,ctx);break
      case 'open': await openWork(page,{url,ctx});break
      case 'list': await listWorks(page,course,ctx);break
      case 'tab': await activateMyCoursesTab(page,ctx);break
    }
    assert.equal(calls.length,1,what)
  }
})

test('cancelled scan never touches disk or retries login and another scan cannot steal a busy session',async()=>{
  let ops=0,stopped=false
  const store=makeStore()
  const page={async goto(){ops++;stopped=true},async evaluate(){ops++}}
  const hub={async ensurePage(){return {page}}}
  await assert.rejects(scanCourse({hub,store,account:'default',course,shouldStop:()=>stopped}),/停止/)
  assert.equal(ops,1)
  assert.deepEqual(store.get('scans'),{})
  const engine=new Engine({hub,store})
  engine.jobs.set('run',{state:'running',account:'default',id:'run'})
  assert.equal(engine.startScan({account:'default',course}).already,true)
  assert.equal(engine.jobs.size,1)
})

test('captcha waiter settles once on cancellation and cannot accept a late response',async()=>{
  const engine=new Engine({store:makeStore(),hub:{}})
  engine.logLine=()=>{}
  const job={id:'job',state:'running'}
  engine.jobs.set(job.id,job)
  const pending=engine.waitManualCaptcha(job,'mock')
  engine.stop(job.id)
  assert.equal(await pending,'')
  assert.equal(job.captcha,null)
  assert.equal((await engine.submitCaptchaCode(job.id,'mock')).ok,false)
  const next={id:'other',state:'running'}
  engine.jobs.set(next.id,next)
  const success=engine.waitManualCaptcha(next,'mock')
  assert.equal((await engine.submitCaptchaCode(next.id,'1234')).ok,true)
  assert.equal(await success,'1234')
  assert.equal(next.captcha,null)
  assert.equal((await engine.submitCaptchaCode(next.id,'again')).ok,false)
})

test('model cancellation is passed to the host and late stream segments cannot start more calls',async()=>{
  const started=later(),release=later()
  let count=0
  const llm={async *stream({signal}){
    count++;started.resolve(signal);await release.promise
    yield {type:'text-delta',text:'late'}
  }}
  const client=new LlmClient({ctx:{get:k=>k==='llm'?llm:null},provider:'test',model:'test',timeoutMs:2000})
  const controller=new AbortController()
  const work=client.text({signal:controller.signal,user:'fixture'})
  const hostSignal=await started.promise
  controller.abort()
  try {await assert.rejects(work,/aborted/i);assert.equal(hostSignal.aborted,true)}
  finally {release.resolve()}
  await assert.rejects(client.text({signal:controller.signal,user:'no-op'}),/aborted/i)
  assert.equal(count,1)
})

test('stop during a long assignment prevents retry, review, or later chunks',async()=>{
  const controller=new AbortController()
  let calls=0
  const items=Array.from({length:36},(_,i)=>({...question,i}))
  const llm={async text({signal}){calls++;assert.equal(signal,controller.signal);controller.abort();return {text:'bad'}}}
  const solved=await solveWork({llm,course,items,signal:controller.signal})
  assert.equal(solved.stopped,true)
  assert.equal(calls,1)
})

test('dry-run and no-plan video questions produce no clicks, guesses, or model retries',async()=>{
  const hit={kind:'choice',stem:'simulated',opts:[{letter:'A'}]}
  for(const allow of [false,true]){
    let clicks=0,models=0
    const page={async click(){clicks++},async evaluate(s){
      if(s===vidGeoExpr(0))return [10,10]
      if(s===vstateExpr(0))return [0,30,1,0]
      if(s===videoQuizExpr(0))return hit
      throw Error('unexpected action')
    }}
    const r=await playVideo(page,0,2,{requirePlan:true,allowQuizSubmit:allow,onQuiz:async()=>{models++;return null}})
    assert.equal(r.k,'quiz-pending')
    assert.equal(models,+allow)
    assert.equal(clicks,0)
  }
})

test('protected document scroll stops before the first wheel event',async()=>{
  let wheel=0
  const page={async evaluate(){return [1,1000,100]},async wheel(){wheel++}}
  await assert.rejects(rollDoc(page,0,{beforeAction:async()=>{throw Error('protected')}}),/protected/)
  assert.equal(wheel,0)
})

test('low actual confidence cannot be elevated by a previously requested threshold',()=>{
  const engine=new Engine({store:makeStore(),hub:{}})
  engine.logLine=()=>{}
  const job={minConfidence:0.75,progress:{}}
  assert.equal(engine.belowThreshold(job,{min:0.4},'work'),true)
  assert.equal(engine.belowThreshold(job,{min:0.75},'quiz'),false)
  assert.equal(job.progress.skippedLowConfidence,1)
  assert.equal(answerCacheUsable({answers:plan,minConfidence:0.9,gateMin:0.5},{},0.75).ok,false)
})

function environment(t,auto={}){
  const store=makeStore()
  const jobs=new Map()
  const engine={jobs,list:()=>[],start:()=>{throw Error('unexpected launch')}}
  const starts=[]
  const autopilot={phase:'idle',snapshot:()=>({phase:'idle',running:false,stats:{},queue:[]}),
    async start(opts){starts.push(opts);return {resumed:true, phase:'starting-browser'}},async abort(){return {queueCleared:true}}}
  const hub={}
  const deps={hub,engine,store,autopilot,config:{auto,legacyBridge:false}}
  const bridge=startUiBridge({deps,config:deps.config})
  const command=registerChaoxingCommands({get:k=>k==='commands'?{register(def){deps.command=def.handler;return ()=>{}}}:null},deps,deps.config)
  t.after(()=>{command?.();return bridge.close()})
  const tools=createToolDefinitions(deps)
  return {deps,call:action(bridge),starts,bridge,exam:tools.find(x=>x.name==='chaoxing_exam'),auto:tools.find(x=>x.name==='chaoxing_auto')}
}
test('idle after reload can resume through panel, command and tool and reports the actual decision',async t=>{
  const {deps,call,starts,auto}=environment(t)
  assert.match((await call({action:'start',mode:'web'})).text,/继续/)
  assert.match((await deps.command({rawInput:'auto'})).text,/恢复/)
  assert.equal((await auto.execute({action:'start'})).result.resumed,true)
  assert.equal(starts.length,3)
  assert.ok(starts.every(o=>o.resume===true))
  await call({action:'start',mode:'web',course:'1111'})
  assert.equal(starts.at(-1).resume,false)
  assert.deepEqual(starts.at(-1).courses,['1111'])
})

test('command stop vetoes a panel lookup even when a previous response arrives very late',async t=>{
  const {deps,call,starts}=environment(t)
  const entered=later(),released=later()
  let navigations=0
  deps.hub.ensurePage=async()=>{entered.resolve();await released.promise;return {page:{async goto(){navigations++}}}}
  const busy=call({action:'start',mode:'web',course:'lookup only'})
  await entered.promise
  const result=await deps.command({rawInput:'stop'})
  assert.match(result.text,/停止/)
  released.resolve()
  assert.equal((await busy).ok,false)
  assert.equal(navigations,0)
  assert.equal(starts.length,0)
})

test('a failed engine stop is reported, never silently acknowledged',async t=>{
  const {deps,call}=environment(t)
  deps.engine.list=()=>[{id:'x',state:'running'}]
  deps.engine.stop=()=>({ok:false})
  const result=await call({action:'stop',mode:'web'})
  assert.equal(result.ok,false)
  assert.match(result.text,/未能确认/)
})

test('snapshot distinguishes scan settings from the next task and reports pending stop',async t=>{
  const {deps,bridge}=environment(t)
  const j={id:'a',state:'running',account:'default',kind:'scan',stopRequested:true,startedAt:Date.now(),progress:{scanned:4}}
  deps.engine.jobs.set(j.id,j)
  deps.engine.latest=()=>j
  const [read]=taskRoutes(bridge)
  const result=await (await read.fetch(new Request('http://localhost'+read.path))).json()
  assert.equal(result.state.nextSubmissionMode,'自动提交已开启')
  assert.equal(result.state.submissionMode,'仅扫描')
  assert.equal(result.state.stopping,true)
  assert.equal(result.state.stats.nodesDone,4)
})

test('standalone exam tools use the main cleanup scope and reject read-only or unsafe pages',async t=>{
  const {deps,exam}=environment(t)
  const root=temp(t)
  deps.taskCache=createTaskCache({base:root})
  let clicks=0,closes=0,file
  const page={async goto(){},async close(){closes++},async evaluate(s){
    if(s==='location.href')return url
    if(s===WORK_EXTRACT)return {...paper,items:[{...question,view:true}]}
    if(s===HUMAN_SCAN_EXPR)return {url}
    if(s===WORK_SUBMIT)clicks++
    return {}
  }}
  deps.hub.openTaskPage=async()=>{
    file=path.join(taskPaths().captchas,'work_1700000000001.png')
    assert.ok(file.startsWith(root+path.sep))
    writeFileSync(file,'temporary')
    return {page}
  }
  const args={action:'work_submit',course:'1111:2:3',workUrl:url,answers:plan,confirm:true}
  const readonly=await exam.execute(args)
  assert.equal(readonly.result.ok,false)
  assert.match(readonly.result.error,/只读/)
  assert.equal(existsSync(file),false)
  assert.equal(deps.taskCache.status().last.deleted,1)
  const bad=await exam.execute({...args,workUrl:'https://wrong.invalid/work'})
  assert.match(bad.result.error,/unsafe-url/)
  assert.equal(clicks,0)
  assert.equal(closes,2)
  deps.taskCache.close()
})

test('standalone tool requests reject a second submission and respond to a stop from the panel',async t=>{
  const {deps,exam,call}=environment(t)
  const entered=later(),release=later()
  let navigations=0
  deps.hub.openTaskPage=async()=>{entered.resolve();await release.promise;return {page:{async goto(){navigations++},async close(){}}}}
  const args={action:'work_submit',course:'1111:2:3',workUrl:url,answers:plan,confirm:true}
  const busy=exam.execute(args)
  await entered.promise
  assert.equal((await exam.execute(args)).result.busy,true)
  assert.equal((await call({action:'start'})).ok,false)
  assert.equal((await call({action:'stop'})).ok,true)
  release.resolve()
  assert.equal((await busy).result.ok,false)
  assert.equal(navigations,0)
})

test('operator can take over a protected standalone page without it being closed',async t=>{
  const {deps,exam}=environment(t)
  let closes=0
  const page={async goto(){},async close(){closes++},async evaluate(s){return s==='location.href'?url:human}}
  deps.hub.openTaskPage=async()=>({page})
  const r=await exam.execute({action:'work_fetch',course:'1111:2:3',workUrl:url})
  assert.match(r.result.error,/人工验证/)
  assert.equal(closes,0)
  await assert.rejects(requireInteractivePage(page),e=>e.cxStop==='HUMAN_VERIFICATION')
})
