import test from 'node:test'
import assert from 'node:assert/strict'
import {Autopilot} from '../lib/autopilot.mjs'
import {Engine} from '../lib/engine.mjs'
import {CARD_ARGS,FRAMES,CAPTCHA_STATE,pdfGeoExpr,pdfMetricExpr} from '../lib/extract.mjs'
import {cardsUrl} from '../lib/chaoxing.mjs'
import {collectQuizGaps} from '../lib/quizaudit.mjs'
import {sameCard,attachmentsConfirmed,documentStatus,trackDocuments,reconcileCatalog,priorQuiz,imageIssues} from '../lib/course-check.mjs'

const course={courseid:'123',clazzid:'456',cpi:'789',title:'合成课程'}
const sample=cardsUrl(course,42,0)
const doc={type:'document',jobid:'1',objectid:'a',passed:0}
const card=(passed=1)=>({href:sample,args:{list:[{...doc,passed}]}})
test('rc.10 card metadata distinguishes a string false from confirmed completion',()=>{
 const got=Function('window','return '+CARD_ARGS)({mArg:{attachments:['false',0,'0',null,true,'1',1].map(isPassed=>({type:'document',isPassed,jobid:'one',property:{objectid:'obj'}}))}})
 assert.deepEqual(got.list.map(a=>a.passed),[0,0,0,0,1,1,1])
 assert.equal(got.list[0].idx,0)
 assert.equal(got.list[0].jobid,'one')
 assert.equal(got.list[0].objectid,'obj')
})
test('rc.10 document checks bind the precise course, class, chapter and card',()=>{
 assert.equal(sameCard(sample+'&t=1',sample),true)
 for(const href of [sample+'&num=0',sample.replace('123','222'),sample.replace('456','789'),sample.replace('42','19'),sample.replace('num=0','num=1'),'about:blank'])assert.equal(sameCard(href,sample),false)
 assert.equal(attachmentsConfirmed([doc],[{...doc,passed:1,objectid:'b'}]),false)
 assert.equal(attachmentsConfirmed([doc],[{...doc,passed:'false'}]),false)
})
test('rc.10 only exact delayed status can confirm a document',async()=>{
 const seq=[null,card(0),card(1)]
 const view=await documentStatus({evaluate:async()=>seq.shift()},{},course,42,0,[doc],[0,0,0])
 assert.equal(view.passed,true)
 assert.equal(view.attempt,3)
 const changed=await documentStatus({evaluate:async()=>({...card(),href:sample+'&num=1'})},{},course,42,0,[doc],[0])
 assert.equal(changed.reason,'different-card')
 assert.equal(changed.passed,false)
})
test('rc.10 stop or human verification during document probe never yields success',async()=>{
 let stop=false
 const r=await documentStatus({evaluate:async()=>{stop=true;return card()}},{shouldStop:()=>stop},course,42,0,[doc],[0])
 assert.equal(r.stopped,true)
 assert.equal(r.passed,false)
 await assert.rejects(documentStatus({evaluate:async()=>assert.fail('must not read')},{checkHuman:async()=>{throw Error('human')}},course,42,0,[doc],[0]),/human/)
})
test('rc.10 deduplicates document gaps by node and never clears from incomplete or ambiguous catalog',()=>{
 const job={progress:{nodesDone:0},nodes:{42:{state:'review',docOnly:true}},reviewHolds:new Set(['42'])}
 for(const n of [1,2,2,2])trackDocuments(job,42,n,false,1)
 assert.equal(job.unconfirmedDocs.length,2)
 assert.equal(job.progress.nodesDocUnconfirmed,1)
 const init=[{kid:'42',points:2},{kid:'43',points:1}]
 const done=[{kid:'42',points:0,done:true},init[1]]
 assert.equal(reconcileCatalog(job,init,done.slice(0,1)),null)
 assert.equal(reconcileCatalog(job,init,[done[0],done[0]]),null)
 assert.equal(reconcileCatalog(job,init,[{kid:'42',points:0},init[1]]).recovered,0)
 assert.equal(job.progress.nodesDone,0)
 assert.equal(reconcileCatalog(job,init,done).recovered,1)
 assert.equal(reconcileCatalog(job,init,done).recovered,0)
 assert.equal(job.progress.nodesDone,1)
 assert.equal(job.progress.nodesDocUnconfirmed,0)
 assert.equal(job.reviewHolds.size,0)
})
test('rc.10 prior submission is separate from a new receipt and image gaps',()=>{
 const job={progress:{quizzesSolved:0}}
 const prev=priorQuiz(job,'slot')
 priorQuiz(job,'slot')
 assert.equal(job.progress.quizzesPreviouslySubmitted,1)
 assert.equal(job.progress.quizzesSolved,0)
 assert.deepEqual(collectQuizGaps([prev,{k:'quiz-stem-img-abort'}]),[{k:'quiz-stem-img-abort'}])
 const issues=imageIssues({items:[{imgs:[{src:'hidden'}],opts:[{imgs:[{src:'a'}]},{imgs:[{src:'b'}]}]}],images:[{src:'hidden',error:'complex-image'},{src:'a',ok:true},{src:'b',error:'private-path'}]})
 assert.deepEqual(issues,[{number:1,option:null,code:'complex-image'},{number:1,option:2,code:'unavailable'}])
})
test('rc.10 stopping a one-hour run freezes progress, clears queue, and never double counts on restart',async()=>{
 const db={},store={get:(k,d)=>db[k]??d,set:(k,v)=>{db[k]=structuredClone(v)}}
 const progress={nodesDone:0,nodesDocUnconfirmed:26,videosConfirmed:4,quizzesPreviouslySubmitted:3,quizImageBlocked:2,pointsAtStart:146,pointsNow:139}
 const calls=[]
 const engine={get:()=>({state:'running',progress}),stop:id=>calls.push(id)}
 const ap=new Autopilot({store,hub:{},engine})
 Object.assign(ap,{_running:true,_jobActive:true,_jobId:'demo',_queue:[{state:'working'}],_current:{jobId:'demo',progress:{nodesDocUnconfirmed:1}}})
 const stopped=await ap.abort('ui-stop')
 assert.deepEqual(calls,['demo'])
 assert.equal(stopped.stats.nodesDocUnconfirmed,26)
 assert.equal(stopped.stats.videosConfirmed,4)
 assert.equal(stopped.stats.gained,7)
 assert.equal(stopped.stats.live,false)
 assert.equal(db.auto.stats.quizImageBlocked,2)
 assert.deepEqual(db.auto.queue,[])
 assert.equal(db.auto.manualRestartRequired,true)
 await ap.abort('ui-stop')
 assert.equal(ap.snapshot().stats.videosConfirmed,4)
 const next=new Autopilot({store,hub:{},engine})
 assert.equal(next.snapshot().stats.nodesDocUnconfirmed,26)
 assert.equal(next.snapshot().running,false)
 assert.equal(new Autopilot({store,hub:{},engine,config:{account:'other'}}).snapshot().stats.nodesDocUnconfirmed,0)
})

async function scenario(t,mode){
 t.mock.timers.enable({apis:['setTimeout','Date']})
 const store={get:(k,d)=>d}
 const events=[],visits=[]
 let url='',num=0,reloaded=false,rolls=0,complete=false
 const quiz=mode==='image'||mode==='already'
 const page={
   async goto(address){url=address;num=Number(new URL(url).searchParams.get('num'));reloaded=url.includes('&t=');visits.push(num);return true},
   async evaluate(s){
     if(s===CAPTCHA_STATE)return {inCaptcha:false}
     if(s===FRAMES)return mode==='intro'&&num===0?{total:0,vid:[],pdf:[],work:[]}:{total:1,vid:[],pdf:quiz?[]:[0],work:quiz?[0]:[]}
     if(s===CARD_ARGS){
       if(mode==='intro' && num===0)return null
       return {count:1,list:num===(mode==='intro'?1:0)?[quiz?{type:'workid'}:doc]:[]}
     }
     if(s.includes('href:location.href,args:'))return {href:url,frames:await this.evaluate(FRAMES),
       args:{list:quiz?[{type:'workid'}]:card(mode==='pending'?0:Number(reloaded)).args.list}}
     if(s===pdfGeoExpr(0)){rolls++;return [5,5]}
     if(s===pdfMetricExpr(0))return [800,1000,200]
     if(s.includes('modules/work'))return 1
     if(s.includes('querySelectorAll("iframe").length'))return 0
     return {}
   },async close(){}
 }
 const engine=new Engine({hub:{store,openTaskPage:async()=>({page})},store})
 engine.logLine=(_,x)=>events.push(x)
 engine.checkHuman=async()=>{}
 engine.solveQuizNode=async job=>mode==='image'?{k:'quiz-stem-img-abort'}:priorQuiz(job,'old')
 const job={course,kinds:['document','quiz'],quizPolicy:'auto',account:'mock',current:[],nodes:{},
   progress:{nodesSkipped:0,nodesFailed:0,nodesDone:0,quizzesPlanned:0},quizzesHandled:new Set(),quizRetryKids:new Set()}
 const node={kid:'42',points:1,name:'示例节点'}
 const run=engine.runNode(job,engine.ctxFor(job),node).finally(()=>{complete=true})
 for(let i=0;i<200&&!complete;i++){await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(500)}
 assert.ok(complete,mode)
 await run
 assert.equal(job.progress.nodesFailed,0,JSON.stringify(events.slice(-2)))
 return {job,events,visits,rolls}
}
test('rc.10 completed scroll with no receipt remains pending and is not repeated',async t=>{
 const {job,events,rolls}=await scenario(t,'pending')
 assert.equal(rolls,1)
 assert.deepEqual(events.filter(x=>x.ev==='doc-verify').map(x=>x.stage),['reader','fresh'])
 assert.equal(job.progress.nodesDone,0)
 assert.equal(job.progress.nodesDocUnconfirmed,1)
 assert.equal(job.nodes['42'].state,'review')
})
test('rc.10 fresh platform confirmation avoids repeating a document',async t=>{
 const {job,rolls}=await scenario(t,'confirmed')
 assert.equal(rolls,1)
 assert.equal(job.progress.nodesDocUnconfirmed,0)
 assert.equal(job.progress.nodesDone,1)
})
test('rc.10 empty introductory card no longer hides a later document',async t=>{
 const {job,visits}=await scenario(t,'intro')
 assert.ok(visits.includes(1))
 assert.equal(job.progress.nodesDone,1)
})
test('rc.10 unreadable circuit diagrams require review without another submission attempt',async t=>{
 const {job,events}=await scenario(t,'image')
 assert.equal(job.progress.quizImageBlocked,1)
 assert.equal(job.progress.nodesDone,0)
 assert.equal(job.progress.nodesQuizUnconfirmed,1)
 assert.equal(events.some(e=>e.ev==='node-retry'),false)
})
test('rc.10 already submitted quiz never enters the missing quiz retry queue',async t=>{
 const {job}=await scenario(t,'already')
 assert.equal(job.quizRetryKids.size,0)
 assert.equal(job.progress.quizzesPreviouslySubmitted,1)
 assert.equal(job.progress.nodesQuizUnconfirmed||0,0)
})
