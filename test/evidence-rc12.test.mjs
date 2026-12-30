import test from 'node:test'
import assert from 'node:assert/strict'
import {Engine} from '../lib/engine.mjs'
import {Autopilot} from '../lib/autopilot.mjs'
import {actionEvidence,retryReaders,readerFinished} from '../lib/card-session.mjs'
import {frameTree,inferMedia} from '../lib/card-view.mjs'
import {bindView,documentEvidence,reconcileCatalog} from '../lib/course-check.mjs'
import {cardIssue,recordDocuments,syncNodes} from '../lib/course-progress.mjs'
import {cardsUrl,probeCard,readCardArgs} from '../lib/chaoxing.mjs'
import {FRAMES,CARD_ARGS,CAPTCHA_STATE} from '../lib/extract.mjs'
import {workLocked,startReport} from '../lib/work-drafts.mjs'
import {playbackSample} from '../lib/video-rate.mjs'
import {waitFrames} from '../lib/actions.mjs'
import {hasDiagram} from '../lib/question-media.mjs'

const course={courseid:'10',clazzid:'21',cpi:'33',title:'演示'}
const href=cardsUrl(course,'42',0)
const doc={jobid:'d',mid:'10',objectid:'x',role:'required',type:'document',passed:0}
const video={...doc,type:'video'},other={...doc,mid:'11',objectid:'y',jobid:'b'}
function store(){
 const db={}
 return {get:(k,d)=>db[k]??d,set:(k,v)=>db[k]=structuredClone(v),touch(){}}
}
const frame=(data,attrs={})=>({src:'https://example.invalid/modules/pdf/index.html',dataset:attrs,getAttribute:()=>data})
const root=els=>({querySelectorAll:()=>els})
test('frame pairing rejects a conflicting object identifier and duplicate reported IDs',()=>{
 const f=frameTree(root([frame('{"jobid":"d","objectid":"foreign"}')])).info
 assert.deepEqual(bindView(f,'pdf',[doc]),[])
 const dup=frameTree(root([frame('{"jobid":"d"}'),frame('{"jobid":"d"}')])).info
 assert.deepEqual(bindView(dup,'pdf',[doc]),[])
})
test('URI encoded frame data, dataset and mid-only attachment evidence',()=>{
 const f=frameTree(root([frame(encodeURIComponent('{"mid":"10"}')),frame('',{jobId:'b'})])).info
 assert.deepEqual(bindView(f,'pdf',[doc,other]).map(row=>row.index),[0,1])
 assert.equal(inferMedia([{type:'',mid:'10'}],f)[0].type,'document')
 assert.equal(inferMedia([{type:'',mid:'10'},{type:'',mid:'10'}],f)[0].type,'')
})
test('an ambiguous frame or a conflicting dataset never wins via ordinal fallback',()=>{
 for(const el of [frame('{bad}'),frame('{"jobid":"d"}',{jobId:'b'})]){
   const f=frameTree(root([el])).info
   assert.deepEqual(bindView(f,'pdf',[doc]),[])
 }
 assert.deepEqual(bindView({pdf:[1],ids:{pdf:['']}},'pdf',[doc,{...other,role:'material'}]),[])
})
test('one receipt cannot be attributed twice across job and object aliases',()=>{
 const result=documentEvidence([doc,{objectid:'x'}],[{...doc,passed:1}])
 assert.equal(result.passed,false)
 assert.deepEqual(result.accepted,[])
})
test('no pass field and a false pass field are distinguishable',()=>{
 const result=documentEvidence([doc,other],[{...doc,pass:{from:'missing',value:null}},other])
 assert.deepEqual(result.reasons,['missing-pass-flag','pending'])
 const job={progress:{}}
 recordDocuments(job,42,0,[doc,other],result)
 assert.equal(job.progress.docsMissingSignal,1)
 assert.equal(job.progress.documentsPending,2)
})
test('newer negative evidence and shuffled documents replace the previous card snapshot',()=>{
 const job={progress:{}}
 recordDocuments(job,42,0,[doc,other],{n:2,accepted:[0],passed:false})
 recordDocuments(job,42,0,[other,doc],{n:2,accepted:[],passed:false})
 assert.equal(job.progress.documentsConfirmed,0)
 assert.equal(job.progress.documentsPending,2)
})
test('only an unread and unacknowledged reader is retried',()=>{
 const expected=[doc,other,{...doc,jobid:'z'}],pairs=expected.map((att,index)=>({att,index}))
 const got=retryReaders(pairs,expected,new Set([doc]),{accepted:[1],reasons:['pending','attachment','pending']})
 assert.deepEqual(got,[pairs[2]])
 assert.equal(readerFinished({k:'pptpaged',atEnd:true}),true)
 assert.equal(readerFinished({k:'rolled',st:0,sh:600,ch:300}),false)
 assert.equal(readerFinished({k:'reader-unverified'}),false)
})
test('same card reload with changed role, object or pass is re-checked before action',()=>{
 const verdict=patch=>actionEvidence({href,args:{list:[{...video,...patch}]},frames:{vid:[0],ids:{vid:['d']}}},href,'vid',0,[video],video)
 assert.equal(verdict({}),'ready');assert.equal(verdict({objectid:'moved'}),'identity')
 assert.equal(verdict({role:'material'}),'changed-role')
 assert.equal(verdict({passed:1}),'completed')
})
test('fresh catalog can clear an unseen task without inventing an entered node',()=>{
 const job={nodes:{},progress:{nodesPlanned:2},ordinals:new Map([['42',1],['43',2]])}
 const initial=[{kid:'42',points:1},{kid:'43',points:2}]
 const after=[{kid:'42',done:true,points:0},initial[1]]
 const r=reconcileCatalog(job,initial,after)
 assert.equal(r.transitions[0].before,'unseen')
 assert.equal(job.progress.nodesEntered,0);assert.equal(job.progress.nodesDone,0)
 assert.equal(job.progress.nodesRemaining,1)
 assert.equal(reconcileCatalog(job,initial,after).transitions.length,0)
})
test('diagnostics retain section and card without identifiers or URLs',()=>{
 const job={nodes:{42:{state:'review',name:'5.6 private detail',ordinal:1,cardIssue:'unpaired'}},progress:{nodesPlanned:1}}
 recordDocuments(job,42,2,[doc],{n:1,passed:false,reason:'pending'})
 syncNodes(job)
 assert.equal(job.progress.cardReviews[0].section,'5.6')
 assert.equal(job.progress.cardReviews[0].missing[0].card,2)
 assert.doesNotMatch(JSON.stringify(job.progress.cardReviews),/private|jobid|https:|objectid/)
})
test('classification retains uncertainty and visible unsupported attachments',()=>{
 const check=(reason,cards=[])=>cardIssue({probes:[{reason}],cards,gaps:['empty','noarg-empty','attachments'].includes(reason)?[]:[{reason}]})
 for(const [reason,code] of [['noarg-empty','noargs'],['empty','empty'],['inaccessible','inaccessible'],['load-timeout','loading'],['unpaired','unpaired']]){
  assert.equal(check(reason),code)
 }
 assert.equal(check('attachments',[{list:[{type:'live'}]}]),'unsupported')
})
test('catalog update respects the class and preserves prior attachment names',()=>{
 const db=store(),e=new Engine({store:db,hub:{}})
 db.set('scans',{'a:10':{course,nodes:[{kid:'42',points:1,attachments:[{name:'reference'}]}]}})
 const rows=[{kid:'42',points:0,done:true}]
 e.recordCatalog({account:'a',course:{...course,clazzid:'2'}},rows)
 assert.equal(db.get('scans')['a:10'].nodes[0].points,1)
 e.recordCatalog({account:'a',course},rows)
 const r=db.get('scans')['a:10']
 assert.equal(r.pendingCount,0);assert.equal(r.nodes[0].attachments[0].name,'reference')
 assert.equal(r.nodes[0].done,true)
})
test('active course queue distinguishes original plan and live readings',()=>{
 const ap=new Autopilot({store:store(),engine:{},hub:{}})
 ap._current={courseid:'10',progress:{nodesRemaining:46,pointsNow:132,worksChecked:1}}
 const view=ap._queueView({courseid:'10',pendingNodes:129,pendingPoints:137,state:'working'})
 assert.deepEqual([view.initialNodes,view.initialPoints,view.remainingNodes,view.currentPoints,view.worksKnown],[129,137,46,132,true])
})
test('work hold is independent of a changed route, cpi, title and entry signature',()=>{
 const db=store()
 const work={title:'work',status:'未交',url:'https://mooc1.chaoxing.com/work/task?courseid=10&classid=21&cpi=33&workid=77&enc=a'}
 const r=startReport(db,{course,account:'a'},work)
 r.row.status='unknown';r.save()
 assert.ok(r.row.receiptKey)
 const changed={title:'new name',url:work.url.replace('task','new').replace('33','99').replace('enc=a','enc=b')}
 assert.equal(workLocked(db,'a',{...course,cpi:'99'},changed),true)
 assert.equal(workLocked(db,'b',{...course,cpi:'99'},changed),false)
})
test('repeating resets cannot extend the playback clock forever',()=>{
 let sample
 for(let i=0;i<=26;i++)sample=playbackSample(sample,{t:i%2?10:0,d:10750,now:i*5000,paused:false,rate:2})
 assert.equal(sample.stalled,true)
})
test('global deadline is enforced while waiting for a browser slot',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date']})
 const db=store(),e=new Engine({store:db,hub:{store:db}})
 e.logLine=()=>{}
 e.run=async job=>new Promise(resolve=>job.controller.signal.addEventListener('abort',resolve,{once:true}))
 const job=e.start({account:'a',course,maxMinutes:1,deadline:Date.now()+2500})
 t.mock.timers.tick(2500)
 assert.equal(job.stopRequested,true);assert.equal(job.budgetReached,true)
 await job.promise
})
async function clock(t,start){
 t.mock.timers.enable({apis:['setTimeout','Date']})
 const op=start()
 for(let i=0;i<12;i++){await new Promise(r=>setImmediate(r));t.mock.timers.tick(250)}
 return op
}
test('wait for actual target even when reference loads first',async t=>{
 let reads=0
 const p={evaluate:async()=>({vid:[0],ids:{vid:[++reads===3?'d':'wrong']},total:1,ready:true})}
 const v=await clock(t,()=>waitFrames(p,{required:['vid'],matches:f=>bindView(f,'vid',[video]).length===1}))
 assert.equal(v.ids.vid[0],'d');assert.equal(reads,3)
})
test('failed metadata probe differs from a verified empty card',async t=>{
 const page={evaluate:async e=>{if(e===CARD_ARGS)throw Error('detached');return {total:0,ready:true,href}}}
 const r=await clock(t,()=>probeCard(page,{},href))
 assert.equal(r.reason,'unavailable')
})
test('a navigation timeout can recover on the same card',async()=>{
 let visits=0
 const p={goto:async()=>{if(++visits===1)throw Error('Page.navigate timeout');return true},evaluate:async s=>
  s===CAPTCHA_STATE?{inCaptcha:false}:s===FRAMES?{ready:true,total:1,href}:{list:[doc],count:1}}
 assert.equal((await readCardArgs(p,course,42)).ok,true)
 assert.equal(visits,2)
})
test('network descriptions in options require independent verification',()=>{
 assert.ok(hasDiagram({opts:[{text:'【电路图，黑白矩形电阻网络，左端 N1】'}]}))
 assert.equal(hasDiagram({stem:'电路图课后练习'}),false)
})
