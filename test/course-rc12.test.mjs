import test from 'node:test'
import assert from 'node:assert/strict'
import {Engine} from '../lib/engine.mjs'
import {Autopilot} from '../lib/autopilot.mjs'
import {discoverCards,cardsUrl,probeCard} from '../lib/chaoxing.mjs'
import {CARD_ARGS,FRAMES,CAPTCHA_STATE,vidNeedExpr} from '../lib/extract.mjs'
import {bindFrames,documentStatus,trackDocuments,reconcileCatalog,imageIssues} from '../lib/course-check.mjs'
import {recordPlan,nodeStats,recordDocuments,rememberQuiz} from '../lib/course-progress.mjs'
import {saveVideoRate,readVideoRate,playbackSample} from '../lib/video-rate.mjs'
import {startReport,workLocked,observeWorkList,reviewDraft} from '../lib/work-drafts.mjs'
import {downloadQuizImage,quizImageSignature} from '../lib/stemimg.mjs'
import {solveQuiz} from '../lib/solver.mjs'
const course={courseid:'11',clazzid:'22',cpi:'33',title:'合成课程'}
const href=cardsUrl(course,'4',0)
const read=(list,extra={})=>Function('window','return '+CARD_ARGS)({mArg:{attachments:list},...extra})
const att={type:'document',jobid:'d',objectid:'o',property:{mid:'m'},job:true,isPassed:false}
const doc=read([att]).list[0]
const done={...doc,passed:1}
const empty=()=>({progress:{nodesPlanned:1},nodes:{4:{state:'review',docOnly:true,ordinal:1,types:['document']}},reviewHolds:new Set(['4']),current:[]})
for(const [name,fields,role] of [
 ['required',{job:1},'required'],['false string',{job:'false'},'material'],['missing',{job:undefined},'unknown'],
 ['ambiguous',{job:'yes'},'unknown'],['passed wins',{job:false,isPassed:'true'},'completed'],
 ['different job ids',{property:{_jobid:'x'}},'unknown'],['disagreement',{property:{job:false}},'unknown']
])test('attachment evidence '+name,()=>assert.equal(read([{...att,...fields}]).list[0].role,role))

test('files and alternate attachment list, no implicit job from an identifier',()=>{
 const got=read([], {attachments:[{type:'file',jobid:'a'},{type:'ppt',property:{job:true}},{property:{name:'a.pdf'}},{type:'live'}]})
 assert.equal(got.source,'window')
 assert.deepEqual(got.list.map(x=>x.type),['document','document','document','live'])
 assert.deepEqual(got.list.map(x=>x.role),['unknown','required','unknown','unknown'])
 assert.equal(got.list[0].job.from,'missing')
 assert.equal(got.list[1].job.from,'window.property')
})
test('secondary pass conflict is indeterminate even when primary says true',()=>{
 const a=read([{...att,isPassed:true}],{attachments:[att]}).list[0]
 assert.equal(a.pass.from,'conflict')
 assert.equal(a.passed,0)
 assert.equal(a.role,'unknown')
})
test('duplicate cards deduplicate by mid, conflicts and optional references never become frame targets',()=>{
 const job=empty(), list=[doc,{...doc}, {...doc,jobid:'ref',mid:'r',role:'material'}, {...doc,passed:1,mid:'z',jobid:'z'}].map(a=>({...a}))
 const evidence=recordPlan(job,job.nodes[4],[{num:0,list:list.slice(0,1)},{num:1,list:list.slice(1)}])
 assert.equal(job.progress.requiredAttachments,1)
 assert.equal(job.progress.completedAttachments,1)
 assert.equal(job.progress.materialAttachments,1)
 assert.equal(evidence[1].duplicate,true)
 assert.doesNotMatch(JSON.stringify(evidence),/jobid|objectid|https:/)
 assert.deepEqual(bindFrames([0,1,2],['d','ref','z'],[list[0],...list.slice(2)]).map(x=>x.index),[0])
 assert.deepEqual(bindFrames([0],['other'],[doc]),[])
})
test('document read requires unambiguous identity, not a name or position',async()=>{
 for(const a of [{name:'n'},{},{...doc,mid:'wrong'}]){
   const s=await documentStatus({evaluate:async()=>({href,args:{list:[{...done,name:'n'}]}})},{},course,'4',0,[a],[0])
   assert.equal(s.passed,false)
 }
})
test('partial document receipt plus catalog completion does not upgrade the missing attachment',async()=>{
 const job=empty(),expected=[doc,{...doc,jobid:'b',mid:'m2'}]
 const status=await documentStatus({evaluate:async()=>({href,args:{list:[done,expected[1]]}})},{},course,'4',0,expected,[0])
 assert.deepEqual(status.accepted,[0])
 recordDocuments(job,'4',0,expected,status)
 trackDocuments(job,4,0,false,2)
 const check=reconcileCatalog(job,[{kid:'4',points:1}],[{kid:'4',done:true,points:0}])
 assert.deepEqual(check.transitions,[{ordinal:1,before:'review',after:'done',types:['document'],via:'catalog'}])
 assert.equal(job.progress.documentsConfirmed,1)
 assert.equal(job.progress.documentsPending,1)
 assert.equal(job.progress.catalogDocReleased,1)
 assert.equal(job.progress.nodesDone,1)
})
test('a mixed node remains under review when a chapter has a checkmark but a quiz is unresolved',()=>{
 const job=empty();job.nodes[4].docOnly=false;job.nodes[4].types.push('workid')
 trackDocuments(job,4,1,false,1)
 const init=[{kid:4,points:2}]
 assert.equal(reconcileCatalog(job,init,[{kid:4,points:0}]).recovered,0)
 assert.equal(reconcileCatalog(job,init,[{kid:4,points:0,done:true}]).transitions[0].after,'review')
 assert.equal(job.progress.nodesDone,0)
})
test('one bounded late read accepts the exact attachment without replay',async()=>{
 const job=empty(), engine=new Engine({store:{},hub:{}})
 let visits=0
 engine.ensureOkPage=async()=>({ok:true});engine.logLine=()=>{}
 job.course=course;job.lateDocs=new Map([['4',{kid:'4',num:0,at:Date.now()-20000,expected:[doc]}]])
 trackDocuments(job,'4',0,false,1)
 const page={goto:async()=>{visits++;return true},evaluate:async()=>({href,args:{list:[done]}})}
 await engine.lateReceipts(job,{shouldStop:()=>true},page,2)
 assert.equal(visits,0)
 for(let i=0;i<2;i++)await engine.lateReceipts(job,{shouldStop:()=>false},page,2)
 assert.equal(visits,1)
 assert.equal(job.progress.documentsConfirmed,1)
 assert.equal(job.progress.nodesDone,1)
})
async function clock(t,start,ms=250,max=250){
 t.mock.timers.enable({apis:['setTimeout','Date']})
 let done=false
 const run=start().finally(()=>done=true)
 for(let i=0;i<max&&!done;i++){await new Promise(r=>setImmediate(r));t.mock.timers.tick(ms)}
 assert.ok(done)
 return run
}
const view=(num=0,props={})=>({total:0,ready:true,href:cardsUrl(course,'4',num),...props})
for(const [name,frame,reason] of [['empty',{},'empty'],['loader',{loading:true},'loading'],['blocked',{blocked:1,total:1},'inaccessible'],['unmatched',{total:1},'unpaired'],['cross-class',{href:href.replace('22','44')},'different-card']]){
 test('card diagnostic '+name,async t=>{
  const p={evaluate:async e=>e===FRAMES?view(0,frame):read([])}
  const r=await clock(t,()=>probeCard(p,{},href))
  assert.equal(r.reason,reason)
  assert.ok(r.elapsedMs<12000)
 })
}
for(const position of [1,2])test('introduction does not hide card '+position,async t=>{
 let n=0,visits=[]
 const p={goto:async u=>{n=Number(new URL(u).searchParams.get('num'));visits.push(n);return true},
  evaluate:async e=>e===FRAMES?view(n):e===CAPTCHA_STATE?{inCaptcha:false}:n===position?read([att]):read([])}
 const r=await clock(t,()=>discoverCards(p,course,'4'))
 assert.deepEqual(r.cards.map(c=>c.num),[position]);assert.deepEqual(r.gaps,[])
 assert.equal(visits.length,position+3)
})
test('delayed attachment with a frame is polled and retained',async t=>{
 let n=0
 const p={evaluate:async e=>e===FRAMES?view(0,{total:1}):read(++n>=6?[att]:[])}
 const r=await clock(t,()=>probeCard(p,{},href))
 assert.equal(r.list[0].jobid,'d')
})
test('card probes stop on user verification and cancellation',async()=>{
 let reads=0
 const p={evaluate:async()=>{reads++}}
 await assert.rejects(probeCard(p,{checkHuman:async()=>{throw Error('human')}}),/human/)
 assert.equal((await probeCard(p,{shouldStop:()=>true})).stopped,true)
 assert.equal(reads,0)
})
test('video needs an explicit player signal',()=>{
 for(const [value,want] of [[false,'done'],[true,'need'],[null,'unk'],[undefined,'unk'],['false','unk']]){
  const document={querySelectorAll:()=>[{src:'/modules/video',contentWindow:{isUnFinishJob:()=>value}}]}
  assert.equal(Function('document','return '+vidNeedExpr(0))(document),want)
 }
})
test('player completion cannot transfer across cards or attachment identifiers',async()=>{
 const e=new Engine({store:{},hub:{}});e.logLine=()=>{}
 const a={...doc,type:'video'}
 for(const [actual,id,ok] of [[href,'v',false],[href+'&num=3','d',false],[href,'d',true]]){
  const page={evaluate:async s=>s.includes('href:location.href,args:')?{href:actual,args:{list:[a]},frames:{vid:[0],ids:{vid:[id]}}}:'done'}
  const r=await e.confirmVideoWatched({}, {},page,a,0,href,[a])
  assert.equal(r.ok,ok)
 }
})
test('10750s video adapts to real speed, switch, pause, drift, stall and hard deadline',()=>{
 const sample=(prev,now,t,rate=2,paused=0,deadline)=>playbackSample(prev,{now,t,rate,paused,d:10750,deadline})
 const start=sample(null,0,0)
 const fast=sample(start,5000,10)
 assert.equal(fast.observed,2);assert.ok(fast.budgetLeft>5400)
 const slow=sample(fast,10000,15,1)
 assert.ok(slow.budgetLeft>10735)
 const paused=sample(slow,18000,15,1,1)
 assert.equal(paused.end,slow.end)
 assert.equal(paused.observed,null)
 assert.equal(sample(paused,131000,15,1,1).stalled,true)
 assert.equal(sample(fast,10000,20,2,0,25000).budgetLeft,15)
 assert.equal(sample(fast,10000,15,16).observed,1)
 assert.ok(sample(null,0,10200).budgetLeft<800)
})
test('queued video cancels before the occupied slot is released',async()=>{
 const e=new Engine({store:{},hub:{}});e.logLine=()=>{}
 const release=await e.acquireVideoSlot({}, {},0)
 const job={controller:new AbortController()}
 const next=e.acquireVideoSlot(job,{},1)
 job.stopRequested=true;job.controller.abort()
 const cancel=await next
 cancel();release()
 const final=await e.acquireVideoSlot({}, {},2);final()
})
test('16x is explicit and isolated by account',()=>{
 const db={},store={get:(k,d)=>db[k]??d,set:(k,v)=>db[k]=v}
 assert.equal(saveVideoRate(store,'a',16).ok,true)
 assert.equal(readVideoRate(store,'a'),16);assert.equal(readVideoRate(store,'b'),null)
 assert.equal(saveVideoRate(store,'a',17).ok,false)
})
for(const [entered,done,active,remaining] of [[84,5,1,47],[86,6,2,46]])test('129 planned with '+entered+' distinct nodes reconciles',()=>{
 const nodes=['done','skipped','review','retry','running'].flatMap((state,i)=>Array.from({length:[done,41,36,1,active][i]},()=>({state})))
 const r=nodeStats(nodes,129,active===2?[{phase:'video-wait'}]:[])
 assert.equal(r.nodesEntered,entered);assert.equal(r.nodesRemaining,remaining)
 assert.equal(r.nodesUnseen,129-entered);assert.equal(r.nodesWaiting,active-1)
 assert.equal(r.nodesReview,36)
})
test('stop freezes the two active nodes as interrupted and keeps sanitized review across restart',async()=>{
 const db={},store={get:(k,d)=>db[k]??d,set:(k,v)=>db[k]=structuredClone(v)}
 const job=empty();job.minConfidence=.75
 rememberQuiz(job,{kid:4,name:'5.6 内部样本'},0,1,{k:'quiz-low-confidence',issues:[{number:4,score:40,code:'low',stem:'private'}]})
 const progress={...job.progress,nodesPlanned:129,nodesEntered:86,nodesActive:2,nodesWaiting:1,nodesUnseen:43,nodesReview:36}
 const engine={get:()=>({state:'running',progress}),stop:()=>{}}
 const ap=new Autopilot({store,hub:{},engine})
 Object.assign(ap,{_running:true,_jobActive:true,_jobId:'demo',_current:{jobId:'demo',progress}})
 await ap.abort('ui-stop')
 const s=new Autopilot({store,hub:{},engine}).snapshot()
 assert.equal(s.stats.nodesEntered,86);assert.equal(s.stats.nodesWaiting,0);assert.equal(s.stats.nodesInterrupted,2)
 assert.equal(s.stats.quizReview[0].issues[0].number,4)
 assert.doesNotMatch(JSON.stringify(s.stats),/private|内部样本/)
 assert.equal(s.running,false);assert.equal(s.manualRestartRequired,true)
})
test('receipt hold survives refreshed listing, new entry, 101 other drafts, restart and a stale approval',()=>{
 const db={},store={get:(k,d)=>db[k]??d,set:(k,v)=>db[k]=structuredClone(v)}
 const make=id=>({title:'练习'+id,url:'https://mooc1.chaoxing.com/work/task?courseId=11&classId=22&cpi=33&workId='+id+'&enc=test',status:'未交'})
 const w=make(7),r=startReport(store,{course,account:'a'},w)
 r.row.status='unknown';r.save()
 for(let i=10;i<=110;i++)startReport(store,{course,account:'a'},make(i)).save()
 observeWorkList(store,'a',course,[w])
 assert.equal(workLocked(store,'a',course,{...w,url:w.url.replace('test','fresh')}),true)
 assert.equal(workLocked(store,'a',course,{...w,url:w.url.replace('/task','/new')}),true)
 assert.equal(workLocked(store,'b',course,w),false);assert.equal(workLocked(store,'a',course,make(2)),false)
 assert.equal(reviewDraft(store,'a',r.row.id,r.row.at).canSubmit,false)
})
test('image diagnostics retain every unresolved location and no private text',()=>{
 const issue=imageIssues({items:Array.from({length:40},()=>({opts:[{imgs:[{src:'secret'}]}]})),images:[{src:'secret',error:'line-diagram'}]})
 assert.equal(issue.length,40);assert.equal(issue[39].code,'line-diagram');assert.doesNotMatch(JSON.stringify(issue),/secret/)
 assert.notEqual(quizImageSignature([{src:'x',sha:'one'}]),quizImageSignature([{src:'x',sha:'two'}]))
})
test('inline raster bytes are accepted locally, unsupported sources fail before fetching',async()=>{
 const img=await downloadQuizImage('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')
 assert.equal(img.ext,'png')
 await assert.rejects(downloadQuizImage('file:///not-an-image'))
 await assert.rejects(downloadQuizImage('https://local.invalid/x'))
})
for(const agree of [true,false])test('targeted independent review and original index mapping, agreement '+agree,async()=>{
 const calls=[]
 const items=[0,1].map(i=>({i,stem:'合成'+i,type:'single',opts:[{letter:'A',text:'one'},{letter:'B',text:'two'}]}))
 const llm={text:async({user})=>{
  const rows=JSON.parse(user.split('\n').find(s=>s.startsWith('[{')))
  calls.push(rows)
  return {text:JSON.stringify({answers:rows.map(({i})=>({i,letters:[calls.length===3&&!agree?'B':'A'],confidence:calls.length===3||calls.length===1&&i===0?.95:.4}))})}
 }}
 const r=await solveQuiz({llm,course,items,minConfidence:.75})
 assert.deepEqual(calls.map(x=>x.length),[2,1,1])
 assert.equal(calls[2][0].draft,undefined)
 assert.equal(r.gate.ok,agree)
 if(!agree)assert.deepEqual(r.gate.low.map(x=>x.i),[1])
})

