import test from 'node:test'
import assert from 'node:assert/strict'
import {readdirSync,readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {workReview,workKey,distinctWorks,submitOnce} from '../lib/submission.mjs'
import {playVideo,rollDoc,waitFrames} from '../lib/actions.mjs'
import {submitWork,fillWork} from '../lib/work.mjs'
import {submitQuiz} from '../lib/quiz.mjs'
import {Engine} from '../lib/engine.mjs'
import {Autopilot} from '../lib/autopilot.mjs'
import {startUiBridge} from '../lib/uibridge.mjs'
import {taskRoutes} from '../lib/task-channel.mjs'
import {registerChaoxingCommands} from '../lib/commands.mjs'
import {createToolDefinitions} from '../lib/tools.mjs'
const late=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
const seed=()=>({job:{autoSubmit:true,maxBlanks:0},filled:{ok:true,verified:true,unverified:[]},blanks:{total:3,blanks:0},total:3})
test('web build contains no native learning client, window controls or separate cleanup package',()=>{
  const root=fileURLToPath(new URL('..',import.meta.url))
  const files=readdirSync(root),lib=readdirSync(new URL('../lib/',import.meta.url))
  assert.ok(!files.includes('desktop'))
  assert.ok(!lib.some(f=>/^(?:desk|cu\.|screen\.)/.test(f)))
  for(const name of ['client.js','index.js','lib/uibridge.mjs','cordis.patch.yml','package.json']){
    const s=readFileSync(new URL('../'+name,import.meta.url),'utf8')
    assert.doesNotMatch(s,/cxstudy|deskengine|deskflow|deskv2|ComputerUse|uia2\.ps1|dsh-study-cache-care|\/api\/study-cache-care|桌面版|CHAOXING_DESKTOP/i)
  }
})
test('work duplicates across URL fragments and query ordering are suppressed without merging separate assignments',()=>{
  const a='https://example.invalid/task?id=7&course=9',b='https://example.invalid/task?course=9&id=7#details',c='https://example.invalid/task?id=8&course=9'
  assert.equal(workKey(a),workKey(b))
  assert.deepEqual(distinctWorks([{url:a},{url:b},{url:c},{url:''}]),[{url:a},{url:c}])
})
test('work totals, blank counts, fill verification, stop and dry run override normal submission',()=>{
  const x=seed()
  assert.equal(workReview(x),'ready')
  for(const blanks of [{total:0,blanks:0},{total:2,blanks:0},{total:3,blanks:null},{total:3,blanks:-1},{total:3,blanks:4},{total:3,ok:false,blanks:0}]){
    assert.equal(workReview({...x,blanks}),'unknown')
  }
  assert.equal(workReview({...x,filled:{verified:false}}),'unverified')
  assert.equal(workReview({...x,filled:{...x.filled,unverified:[0]}}),'unverified')
  x.blanks.blanks=1;assert.equal(workReview(x),'blank')
  x.job.maxBlanks=1;assert.equal(workReview(x),'ready')
  x.job.dryRun=true;assert.equal(workReview(x),'preview')
  x.job.stopRequested=true;assert.equal(workReview(x),'stopped')
})
test('one job gets one attempt per paper including in-flight and unconfirmed results',async()=>{
  const {job}=seed(),ready=late()
  let calls=0
  const send=async()=>{calls++;await ready.promise;throw Error('transport closed')}
  const first=submitOnce(job,'work:sample',send)
  assert.equal((await submitOnce(job,'work:sample',send)).duplicate,true)
  ready.resolve()
  assert.equal((await first).unconfirmed,true)
  assert.equal((await submitOnce(job,'work:sample',send)).duplicate,true)
  assert.equal(calls,1)
  assert.equal((await submitOnce({...job,stopRequested:true},'other',send)).stopped,true)
  assert.equal((await submitOnce({...job,autoSubmit:false},'other',send)).stage,'preview')
  assert.equal(calls,1)
})
test('page close and transport loss are never a success receipt for work or quiz',async()=>{
  for(const [fn,initial] of [[submitWork,1],[submitQuiz,2]]){
    let calls=0
    const mock={async evaluate(){if(++calls<=initial)return {ok:true};throw Error('lost')}}
    const r=await fn(mock)
    assert.equal(r.ok,false);assert.equal(r.unconfirmed,true)
  }
})
test('positive work receipt still completes, cancellation between dialog inspection and confirm prevents the click',async()=>{
  let n=0
  const result=await submitWork({async evaluate(){return ++n===1?{ok:true}:{success:true}}})
  assert.equal(result.ok,true);assert.equal(result.stage,'done')
  let cancelled=false;n=0
  const fake={async evaluate(){
    if(++n===1)return {ok:true}
    if(n===2)return {pop:{visible:true}}
    if(n===3){cancelled=true;return {text:'pending'}}
    throw Error('extra page operation')
  }}
  const stopped=await submitWork(fake,{shouldStop:()=>cancelled})
  assert.equal(stopped.stopped,true);assert.equal(stopped.unconfirmed,true)
  assert.equal(n,3)
})
test('a cancelled job performs no new player, document, frame, fill, or submit operations',async()=>{
  const opts={shouldStop:()=>true}
  let calls=0
  const page={async evaluate(){calls++},async click(){calls++},async wheel(){calls++}}
  assert.equal((await playVideo(page,0,1,opts)).k,'stopped')
  assert.equal((await rollDoc(page,0,opts)).k,'stopped')
  assert.equal(await waitFrames(page,opts),null)
  assert.equal((await fillWork(page,[],opts)).stopped,true)
  assert.equal((await submitWork(page,opts)).stopped,true)
  assert.equal((await submitQuiz(page,opts)).stopped,true)
  assert.equal(calls,0)
})
test('quiz guard will not submit based on a different or unreadable page even with a full plan',async()=>{
  const e=new Engine({store:{},hub:{}}),job={progress:{quizzesSkipped:0}}
  e.logLine=()=>{}
  let operations=0
  const p={async evaluate(){operations++;return {ok:true,total:0,blanks:0}}}
  const gate=await e.quizSubmitGate(job,{},p,{kid:1},1,[{i:0}],[{i:0}],{ok:true,verified:true,total:1,answered:1,missing:[]})
  assert.equal(gate.ok,false)
  assert.equal(job.progress.quizzesSkipped,1)
  assert.ok(operations>=1)
})
test('submission clicks without receipts never inflate counters, review counts remain stable after completion',()=>{
  const ap=new Autopilot({store:{get:(_k,d)=>d,set(){},flush(){}},hub:{},engine:{}})
  const counts=ap._jobStats({logs:[{ev:'quiz-submit',sub:{ok:true}},{ev:'work-submit',stage:'closed'}]}, {})
  assert.equal(counts.quizzesSolved,0);assert.equal(counts.worksSolved,0)
  const progress={worksPlanned:3,worksSolved:1,worksUnconfirmed:1,worksUnverified:1,workQuestionsUnverified:3,quizzesUnconfirmed:1,videosUnconfirmed:2,nodesDocUnconfirmed:1}
  ap._current={progress}
  const live=ap._liveStats()
  ap._current=null
  ap._record({key:'test',courseid:1},{state:'done',progress})
  const done=ap._liveStats()
  for(const [field,value] of Object.entries(progress)){assert.equal(live[field],value);assert.equal(done[field],value)}
})
const mockStore={get:(key,d)=>key==='accounts'?{default:{name:'default'}}:key==='courses'?{'default:333':{courseid:'333',clazzid:'1',cpi:'123',title:'Test'}}:d,set(){},flush(){}}
function fixture(t,auto={}){
  const calls=[],autoStarts=[]
  const autopilot={phase:'idle',snapshot:()=>({phase:'idle',running:false}),start:async opts=>{autoStarts.push(opts);return {ok:true}},abort:async()=>{calls.push('stop')}}
  const engine={jobs:new Map(),list:()=>[],start:opts=>{calls.push(opts);return {id:'test'}}}
  const deps={autopilot,store:mockStore,engine,hub:{},config:{auto}}
  const bridge=startUiBridge({deps,config:{legacyBridge:false,auto}})
  t.after(()=>bridge.close())
  const [read,write]=taskRoutes(bridge)
  const action=async body=>(await write.fetch(new Request('http://localhost'+write.path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}))).json()
  const snapshot=async ()=>(await read.fetch(new Request('http://localhost'+read.path))).json()
  return {action,autopilot,engine,calls,autoStarts,deps,snapshot}
}
test('authenticated task routes enforce web mode and dryRun on start, with no legacy listener',async t=>{
  const {action,autoStarts,snapshot}=fixture(t,{dryRun:true,autoSubmit:false})
  assert.equal((await action({action:'start',mode:'desktop'})).ok,false);assert.equal(autoStarts.length,0)
  assert.equal((await action({action:'start',mode:'web'})).ok,true)
  assert.equal(autoStarts[0].dryRun,true);assert.equal(autoStarts[0].autoSubmit,false)
  const snap=await snapshot()
  assert.equal(snap.state.submissionMode,'演练模式')
  assert.ok(!('desktop' in snap.state)&&!('input' in snap.state))
})
test('a stop preempts a pending action and withdraws older queued starts',async t=>{
  const {action,autopilot,calls,autoStarts}=fixture(t)
  const entered=late(),released=late()
  autopilot.start=async opt=>{autoStarts.push(opt);entered.resolve();await released.promise}
  const busy=action({action:'start',mode:'web'})
  await entered.promise
  const queued=action({action:'works',course:'333',mode:'web'})
  await new Promise(r=>setImmediate(r))
  const stop=await Promise.race([action({action:'stop',mode:'web'}),new Promise(r=>setTimeout(()=>r(null),1500).unref())])
  released.resolve()
  assert.equal(stop?.ok,true)
  await busy
  assert.equal((await queued).ok,false)
  assert.deepEqual(calls,['stop'])
  assert.equal(autoStarts.length,1)
})
test('command starts respect disabled submission, and direct submit tools stop in dry run before opening a page',async t=>{
  const auto={autoSubmit:false,dryRun:true}
  const {deps,autoStarts}=fixture(t,auto)
  let command
  registerChaoxingCommands({get:k=>k==='commands'?{register:def=>{command=def;return ()=>{}}}:null},deps,{auto})
  await command.handler({rawInput:'auto'})
  assert.equal(autoStarts[0].autoSubmit,false);assert.equal(autoStarts[0].dryRun,true)
  const tool=createToolDefinitions(deps).find(x=>x.name==='chaoxing_exam')
  for(const action of ['quiz_submit','work_submit']){
    const r=await tool.execute({action,courseid:'333',course:'333:1:123',account:'default',confirm:true,answers:[{i:0}]})
    assert.match(JSON.stringify(r),/演练/)
  }
})


test('failed queue persistence prevents a new course from replacing the active task',async t=>{
  const {action,autopilot,autoStarts}=fixture(t)
  autopilot.running=true
  autopilot.abort=async()=>({persistError:true,queueCleared:false})
  const result=await action({action:'focus',course:'333',mode:'web'})
  assert.equal(result.ok,false)
  assert.equal(autoStarts.length,0)
  assert.match(result.text,/未能保存/)
})
