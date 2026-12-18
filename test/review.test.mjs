import test from 'node:test'
import assert from 'node:assert/strict'
import {paperFingerprint,workReview,quizReceipt,quizFillVerified} from '../lib/submission.mjs'
import {answerCacheUsable} from '../lib/quiz.mjs'
import {listWorks,workReadIssue} from '../lib/work.mjs'
import {WORK_LIST} from '../lib/extract.mjs'
import {stopWebTasks} from '../lib/stop.mjs'
import {answerVideoQuiz} from '../lib/actions.mjs'
import {classifyHumanScan} from '../lib/guard.mjs'

const url='https://mooc1.chaoxing.com/work/mock?id=1'
const item={i:0,stem:'unit',type:'single',opts:[{letter:'A',text:'1',imgs:[{src:'x'}]}]}
const raw={ok:true,items:[item],url}
const fingerprint=paperFingerprint(raw)
test('an image, editor, document or item change invalidates a live quiz fingerprint',()=>{
  for(const props of [
    {items:[{...item,imgs:[{src:'y'}]}]},
    {items:[{...item,opts:[{...item.opts[0],imgs:[{src:'y'}]}]}]},
    {items:[{...item,inputs:2}]},{items:[{...item,itemKey:'different'}]},
    {targetUrl:'https://example.invalid/other'},{font:'other'}]){
    assert.notEqual(paperFingerprint({...raw,...props}),fingerprint)
  }
})

test('live cache reuse needs actual confidence and a matching fingerprint',()=>{
  const cached={answers:[{i:0,letters:['A']}],minConfidence:.8,gateMin:.92,fingerprint}
  assert.equal(answerCacheUsable(cached,{fingerprint},.7).ok,true)
  for(const props of [{gateMin:.4},{gateMin:null},{gateMin:undefined},{gateMin:1.2},{fingerprint:''},{fingerprint:'other'}])
    assert.equal(answerCacheUsable({...cached,...props},{fingerprint},.7).ok,false)
})
test('a conflicting closed row vetoes a stale pending row and invalid links never run',async()=>{
  const page={goto:async()=>{},evaluate:async s=>s===WORK_LIST?{items:[
    {url,status:'未提交'},{url:url+'#more',status:'已截止'},{url:url+'0',text:'未交 已结束',status:'未交'},
    {url:'https://outside.invalid/work',status:'未交'},{url:url+'1',status:'未交'}]}:{}}
  const list=await listWorks(page,{courseid:'1'},{_workEnc:{1:'a'}})
  assert.deepEqual(list.items.filter(r=>r.canDo).map(r=>r.url),[url+'1'])
})
test('unreadable content, IDs and font mapping are explicit reasons for review',()=>{
  const work={fingerprint,items:[{...item,qid:'99'}]}
  assert.equal(workReadIssue(work),'')
  assert.match(workReadIssue({...work,fontFound:true,decodeRatio:.3}),/字体/)
  assert.match(workReadIssue({...work,items:[{...item,qid:'99',imgs:1}]}),/媒体/)
  assert.match(workReadIssue({...work,items:[item]}),/题号/)
})
test('page blank count cannot cover an unreviewed old answer',()=>{
  const input={job:{autoSubmit:true,maxBlanks:1},filled:{expected:1,answered:1,verified:true,unverified:[]},blanks:{total:2,blanks:0},total:2}
  assert.equal(workReview(input),'unverified')
  input.blanks.blanks=1
  assert.equal(workReview(input),'ready')
  assert.equal(quizFillVerified({ok:true,missing:[],clicked:1}),false)
})
test('pending, editable, and failed receipts are never counted as accepted',()=>{
  for(const state of [{pending:true},{hasSubmit:true},{failed:true},{blocked:true}])
    assert.equal(quizReceipt({...state,ok:true,submitted:true},'提交成功'),false)
  assert.equal(quizReceipt({ok:true,total:1,answered:0},'已提交'),false)
})
test('stop checks each job and still aborts the queue after a rejection',async()=>{
  const calls=[]
  const deps={engine:{list:()=>['a','b','c'].map(id=>({id,state:'running'})),
    stop(id){calls.push(id);if(id==='a')throw Error();return Promise.resolve({ok:id==='c'})}},
    autopilot:{abort(){calls.push('queue');return {queueCleared:true}}}}
  await assert.rejects(stopWebTasks(deps,'fixture'),/未能确认/)
  assert.deepEqual(calls,['a','b','c','queue'])
})
test('a storage failure is visible to all stop callers',async()=>{
  const deps={engine:{list:()=>[]},autopilot:{abort:async()=>({persistError:true})}}
  await assert.rejects(stopWebTasks(deps,'fixture'),/未能保存/)
})
test('a changed video question or a conflicting selection gets no clicks',async()=>{
  const q={kind:'choice',stem:'A',opts:[{letter:'A',text:'one'},{letter:'B',text:'two'}],submit:{x:10,y:20}}
  for(const live of [{...q,stem:'B'},{...q,opts:[q.opts[0],{...q.opts[1],selected:true}]}]){
    let clicks=0
    const result=await answerVideoQuiz({evaluate:async()=>live,click:async()=>clicks++},0,q,{letters:['A']},{requirePlan:true})
    assert.equal(result.ok,false)
    assert.equal(clicks,0)
  }
})
test('verification dialogs include identity, slider and SMS requests without classifying course text',()=>{
  for (const label of ['本人验证','请先进行身份认证','滑块验证','手机短信验证码'])
    assert.equal(classifyHumanScan({dialogs:[label]}).hit,true)
  assert.equal(classifyHumanScan({body:'本课介绍身份认证和短信验证码的原理'}).hit,false)
})

test('mixed frames use video-relative ordinals and absolute document positions',async()=>{
  const {FRAMES,vidNeedExpr}=await import('../lib/extract.mjs')
  const frames=['banner','pdf','video','work','video'].map((name,i)=>({
    src:'https://example.invalid/modules/'+name, contentWindow:{isUnFinishJob:()=>i===4}
  }))
  const run=expr=>Function('document','return '+expr)({querySelectorAll:()=>frames})
  const {vid,pdf,work}=run(FRAMES)
  assert.deepEqual(vid,[0,1])
  assert.deepEqual(pdf,[1])
  assert.deepEqual(work,[3])
  assert.deepEqual(vid.map(i=>run(vidNeedExpr(i))),['done','need'])
})

test('a chapter quiz without workid is revisited on its original card, even after empty cards',async()=>{
  const {Engine}=await import('../lib/engine.mjs')
  const {CARD_ARGS,FRAMES,CAPTCHA_STATE}=await import('../lib/extract.mjs')
  let num=0, calls=[],closed=0
  const page={
    async goto(url){num=Number(new URL(url).searchParams.get('num'))},
    async evaluate(s){
      if (s===CARD_ARGS) return {count:1,list:num===0?[{type:'intro'}]:[]}
      if (s===FRAMES) return {total:1,vid:[],work:[0],pdf:[]}
      if (s===CAPTCHA_STATE) return {inCaptcha:false}
      if (s.startsWith('Array.from(document.querySelectorAll')) return num===1?['https://example.invalid/modules/work?workid=8']:[]
      if (s.includes('modules/work'))return 1
      return {}
    },
    async close(){closed++}
  }
  const store={get:(k,d)=>d}
  const engine=new Engine({store,hub:{store,openTaskPage:async()=>({page})}})
  engine.logLine=()=>{}
  engine.solveQuizNode=async(job,ctx,page,node,p,opts)=>{calls.push([num,opts.cardNum,opts.frameIdx]);return {k:'quiz',ok:true}}
  const job={course:{courseid:'1',clazzid:'2',cpi:'3'},kinds:['quiz'],quizPolicy:'auto',account:'mock',
    progress:{nodesDone:0,quizzesPlanned:0},current:[],nodes:{},quizzesHandled:new Set(),quizRetryKids:new Set()}
  await engine.runNode(job,engine.ctxFor(job),{kid:'7',quiz:true,name:'章节测验',points:0})
  assert.deepEqual(calls,[[1,1,0]])
  assert.equal(closed,1)
  assert.equal(job.progress.nodesDone,1)
})

test('job stop requires a positive acknowledgement even if the queue stopped',async()=>{
  for (const reply of [null,undefined,{},false]) {
    const deps={engine:{list:()=>[{id:'a',state:'running'}],stop:()=>reply},autopilot:{abort:()=>({queueCleared:true})}}
    await assert.rejects(stopWebTasks(deps,'fixture'),/未能确认/)
  }
})
test('a missing current font score cannot authorize cached submission',()=>{
  const cached={answers:[{i:0,letters:['A']}],fingerprint,gateMin:.92,decodeRatio:.95,fontMd5:'old'}
  assert.equal(answerCacheUsable(cached,{fingerprint,md5:'old',fontFound:true},.7).ok,false)
})
test('class-specific list parameters never leak across two classes of the same course',async()=>{
  const {WORK_ENC}=await import('../lib/extract.mjs')
  let href='',wrong=false
  const urls=[],ctx={}
  const page={goto:async u=>{href=u;if(u.includes('work/list'))urls.push(new URL(u))},evaluate:async s=>{
    if(s===WORK_ENC)return {enc:urls.length?'bbbbbbbb':'aaaaaaaa',href}
    if(s===WORK_LIST)return {href:wrong?url+'&classId=99':href,items:[{url:url+'&clazzid=1'},{url:url+'&classId=2'}]}
    if(s==='location.href')return href
    return {}
  }}
  const get=clazzid=>listWorks(page,{courseid:'123',clazzid,cpi:'3'},ctx,{polls:1})
  assert.deepEqual((await get('1')).items.map(i=>i.canDo),[true,false])
  assert.deepEqual((await get('2')).items.map(i=>i.canDo),[false,true])
  assert.deepEqual(urls.map(u=>u.searchParams.get('enc')),['aaaaaaaa','bbbbbbbb'])
  wrong=true
  assert.equal((await get('2')).reason,'wrong-course')
})
test('video and document receipts must cover the requested attachment identities',async()=>{
  const {attachmentsConfirmed}=await import('../lib/engine.mjs')
  const current=[{jobid:'1',name:'same',passed:1},{jobid:'2',name:'same',passed:0}]
  assert.equal(attachmentsConfirmed([{jobid:'1'}],current),true)
  assert.equal(attachmentsConfirmed([{jobid:'2'}],current),false)
  assert.equal(attachmentsConfirmed([{name:'same'}],current),false)
  assert.equal(attachmentsConfirmed([{jobid:'3'}],current.slice(0,1)),false)
  assert.equal(attachmentsConfirmed([{jobid:'1'},{jobid:'2'}],current.slice(0,1)),false)
  assert.equal(attachmentsConfirmed([{}],current),false)
  assert.equal(attachmentsConfirmed([{}],current.slice(0,1)),true)
})
test('mixed cards wait for the requested frame kinds and can be cancelled during load',async()=>{
  const {waitFrames}=await import('../lib/actions.mjs')
  let n=0
  const page={evaluate:async()=>({total:3,vid:[0],pdf:++n>1?[2]:[],work:[]})}
  const result=await waitFrames(page,{required:['vid','pdf'],timeoutMs:3000})
  assert.deepEqual(result.pdf,[2])
  assert.equal(n,2)
  assert.equal(await waitFrames(page,{required:['work'],shouldStop:()=>n>2}),null)
  assert.equal(n,3)
})

test('explicit and redirected homework links are checked against the selected class before further actions',async()=>{
  const {openWork}=await import('../lib/work.mjs')
  const course={courseid:'1',clazzid:'10'}
  let opened=0
  const page={goto:async()=>{opened++},evaluate:async()=>url+'&clazzId=11'}
  const direct=await openWork(page,{course,url:url+'&classId=11'})
  assert.equal(direct.reason,'wrong-course')
  assert.equal(opened,0)
  const redirected=await openWork(page,{course,url:url+'&classId=10'})
  assert.equal(redirected.reason,'unverified-location')
  assert.equal(opened,1)
})
