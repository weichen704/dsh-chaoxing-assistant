// Synthetic instructor-free fixtures on about:blank. No external page, account,
// model, OCR service, login, or user answer is needed.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict'),path=require('node:path')
const {pathToFileURL}=require('node:url')
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'))
const load=name=>import(pathToFileURL(path.join(root,'lib',name+'.mjs')).href)

async function main(){
 const {WORK_EXTRACT,workCheckExpr}=await load('extract')
 const {submitWork,fillWork,countBlanks}=await load('work')
 const {paperFingerprint}=await load('submission')
 const {requireInteractivePage}=await load('guard')
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'}),requests=[],errors=[]
  await ctx.route('**/*',r=>{requests.push(r.request().resourceType());return r.abort()})
  const modes=['initial-empty','initial-br','initial-textarea','initial-wiped','mixed','rich','escaped','encoded','readonly','temporary','empty','field-change','live-change',
    'media','word-gap','different-line','unknown-tag','encoded-change','warning-during-wait','cancel-during-wait','lost-confirm','human-during-wait']
  async function run(mode){
   const page=await ctx.newPage()
   page.on('pageerror',e=>errors.push(e.message))
   const text='正文样例'
   const plan=Array.from({length:mode==='mixed'?83:1},(_,i)=>{
     const qid=String(101+i)
     return mode==='mixed'&&i<65?{i,qid,letters:['A']}:{i,qid,text}
   })
   await page.setContent('<p>作业状态：未提交</p><div id="questions"></div>'+
     '<div id="submitFocus"><a class="completeBtn" href="#" onclick="return send()">提交</a></div>'+
     '<div id="workpop" style="display:none"><p id="popcontent">确认提交？</p>'+
     '<button id="popok" onclick="actions.push(2);document.body.textContent=\'提交成功\'">提交</button></div>')
   await page.evaluate(({plan,mode})=>{
     window.actions=[]
     const group=document.getElementById('questions')
     for(const {i,qid,letters} of plan){
       const type=letters?(i<45?'单选题':'判断题'):(plan.length>1&&i<80?'填空题':'简答题')
       const options=i<45?['A','B','C','D']:['A','B']
       const content=letters?options.map(letter=>'<div class="answerBg" onclick="choose(this)"><span class="num_option">'+letter+'</span><p>模拟选项'+letter+'</p></div>').join(''):
         '<textarea id="answerText'+qid+'"></textarea><iframe id="editor'+qid+'"></iframe>'
       group.insertAdjacentHTML('beforeend','<div class="questionLi" id="question'+qid+'" data="'+qid+'" typename="'+type+'"><h3 class="mark_name">模拟题目'+i+'</h3>'+content+'<input type="hidden" id="answer'+qid+'"></div>')
     }
     for(const f of group.querySelectorAll('iframe'))f.contentDocument.body.contentEditable='true'
     window.choose=el=>{el.closest('.questionLi').querySelector('input').value=el.querySelector('span').innerText}
     window.UE={getEditor:id=>{
       const qid=id.match(/^answerEditor(\d+)1$/)[1]
       const body=document.getElementById('editor'+qid).contentDocument.body
       return {setContent(v){body.innerHTML=v},sync(){
         document.getElementById('answerText'+qid).value=body.innerHTML
         document.getElementById('answer'+qid).value=body.innerHTML
       }}
     }}
     // Expose the existing UE instances and their frame identity. A getter
     // without an ownership link cannot prove it writes to this question.
     UE.instants={}
     for(const q of plan.filter(x=>x.text)){
       const iframe=document.getElementById('editor'+q.qid)
       const ed=UE.getEditor('answerEditor'+q.qid+'1')
       UE.instants[q.qid]={...ed,iframe,body:iframe.contentDocument.body,isReady:true}
     }
     window.send=()=>{
       actions.push(1)
       for(const q of plan.filter(x=>x.text)){
         const body=document.getElementById('editor'+q.qid).contentDocument.body
         const hidden=document.getElementById('answer'+q.qid)
         const html='<p>'+q.text+'</p>'
         const variant=mode==='mixed'?['rich','encoded','readonly','escaped'][q.i%4]:mode
         if(variant==='rich')hidden.value='<span style="color:black">'+q.text+'</span>'
         if(variant==='encoded')hidden.value=encodeURIComponent(html)
         if(variant==='escaped')hidden.value='&lt;p&gt;'+q.text+'&lt;/p&gt;'
         if(variant==='readonly')body.contentEditable='false'
         if(variant==='field-change')hidden.value='<p>正文发生改变</p>'
         if(variant==='live-change')body.innerText='用户重新作答'
         if(variant==='media')hidden.value='<p>'+q.text+'<img></p>'
         if(variant==='unknown-tag')hidden.value='<p><widget>'+q.text+'</widget></p>'
         if(variant==='encoded-change')hidden.value=encodeURIComponent('<p>另一份回答</p>')
         if(variant==='word-gap')hidden.value='<p>正文 样例</p>'
         if(variant==='different-line')hidden.value='<p>正文</p><p>样例</p>'
         if(variant==='empty'||variant==='temporary'||variant.endsWith('-during-wait'))hidden.value=''
       }
       if(mode==='mixed')setTimeout(()=>workpop.style.display='block',280)
       else workpop.style.display='block'
       return false
     }
   },{plan,mode})
   let stopped=false,checks=0
   const events=[]
   const wrapped={async evaluate(expr){
     const result=await page.evaluate(expr)
     if(expr.includes('ok.click()')&&result?.ok&&mode==='lost-confirm')throw Error('simulated transport loss')
     if(result?.reason==='answer-changed'){
       checks++
       if(mode==='cancel-during-wait')stopped=true
       if(['temporary','warning-during-wait','human-during-wait'].includes(mode))await page.evaluate(mode=>{
         answer101.value=answerText101.value
         if(mode==='warning-during-wait')popcontent.innerText='还有未完成的题目，确认提交？'
         if(mode==='human-during-wait')document.body.insertAdjacentHTML('beforeend','<div role="dialog">请完成人脸识别后继续</div>')
       },mode)
     }
     return result
   }}
   const opts={shouldStop:()=>stopped,checkHuman:requireInteractivePage,log:e=>events.push(e)}
   const fingerprint=paperFingerprint(await page.evaluate(WORK_EXTRACT))
   assert.ok(fingerprint,mode)
   if(mode.startsWith('initial-')){
     if(mode==='initial-wiped'){
       const ok=await fillWork(wrapped,plan,opts,fingerprint)
       assert.equal(ok.verified,true)
     }
     await page.evaluate(mode=>{
       const body=document.querySelector('iframe').contentDocument.body
       body.innerHTML=mode==='initial-br'?'<p><br></p>':''
       if(mode==='initial-textarea')document.getElementById('answerText101').value='正文样例'
       else document.getElementById('answer101').value='<p>正文样例</p>'
     },mode)
     for(const before of [true,false]){
       const probe=await page.evaluate(workCheckExpr(plan,before))
       assert.equal(probe.verified,false,mode)
       assert.ok(probe.issues.some(x=>x.code==='empty-editor'&&x.number===1))
     }
     const blocked=await fillWork(wrapped,plan,opts,fingerprint)
     assert.equal(blocked.verified,false)
     assert.equal(blocked.issues[0].code,'empty-editor')
     const sub=await submitWork(wrapped,opts,fingerprint,plan)
     assert.equal(sub.stage,'answer-changed')
     assert.equal(sub.issues[0].code,'empty-editor')
     assert.equal(await page.evaluate(()=>document.querySelector('iframe').contentDocument.body.innerText.trim()),'')
     assert.deepEqual(await page.evaluate(()=>actions),[])
     assert.equal(events.some(e=>e.ev==='work-submit-click'),false)
     assert.doesNotMatch(JSON.stringify(events),/正文样例/)
     console.log(mode,'empty-editor, zero submit or confirm clicks')
     await page.close()
     return
   }
   const written=await fillWork(wrapped,plan,opts,fingerprint)
   assert.equal(written.answered,plan.length,mode+': fill')
   assert.equal((await countBlanks(wrapped)).blanks,0)
   assert.equal((await page.evaluate(workCheckExpr(plan))).verified,true)
   const result=await submitWork(wrapped,opts,fingerprint,plan).catch(e=>({ok:false,stage:e.cxStop||'threw'}))
   const actions=await page.evaluate(()=>actions)
   const success=['mixed','rich','readonly','escaped','encoded','temporary'].includes(mode)
   assert.equal(result.ok,success,mode+' '+JSON.stringify(events.slice(-3)))
   assert.deepEqual(actions,success||mode==='lost-confirm'?[1,2]:[1],mode)
   assert.equal(events.filter(e=>e.ev==='work-pop-confirm').length,Number(success))
   assert.doesNotMatch(JSON.stringify(events),/正文样例|正文发生改变|另一份回答|用户重新作答|%3C|&lt;|模拟题目/)
   if(mode==='temporary')assert.equal(checks,1)
   if(mode==='empty')assert.equal(checks,3)
   if(['live-change','field-change','different-line','encoded-change','media','word-gap','unknown-tag'].includes(mode)){
     assert.equal(checks,1)
     assert.equal(result.phase,'confirm')
     assert.equal(result.issues[0].number,1)
   }
   if(mode==='lost-confirm')assert.equal(result.unconfirmed,true)
   if(mode==='human-during-wait')assert.equal(result.stage,'HUMAN_VERIFICATION')
   if(mode==='cancel-during-wait')assert.equal(result.stopped,true)
   if(mode==='warning-during-wait')assert.equal(result.stage,'unexpected-dialog')
   await page.close()
   console.log(mode,plan.length,result.stage,actions.join('/'),checks)
  }
  for(let i=0;i<modes.length;i+=4)await Promise.all(modes.slice(i,i+4).map(run))
  assert.deepEqual(requests,[]);assert.deepEqual(errors,[])
  console.log('PASS:',modes.length,'editor and dialog scenarios with no external requests or page errors')
 }finally{await browser.close()}
}
main().catch(err=>{console.error(err.stack);process.exitCode=1})

