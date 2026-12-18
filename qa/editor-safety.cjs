// Browser-only regression tests. No live assignment, model, account or submit calls.
const {chromium}=require('playwright-core'),assert=require('node:assert/strict')
const path=require('node:path'),{pathToFileURL}=require('node:url')
const {mount,planFor}=require('./editor-fixture.cjs')
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'))
const load=n=>import(pathToFileURL(path.join(root,'lib',n+'.mjs')).href)
async function main(){
 const {WORK_EXTRACT,workCheckExpr}=await load('extract')
 const {paperFingerprint}=await load('submission')
 const {fetchWork,fillWork,countBlanks,workReadIssue}=await load('work')
 const {requireInteractivePage}=await load('guard')
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 const cases={
   'not-ready':'ok','mount-late':'ok','late-field':'ok','direct':'ok','global':'ok','matching':'ok','blur':'ok',
   'never-ready':'editor-pending','unbound':'editor-pending','extra-frame':'controls','hidden-template':'controls',
   'two-instances':'editor-binding','cross-body':'editor-binding','cross-field':'editor-binding',
   'foreign-target':'editor-binding','wrong-field':'editor-binding','duplicate-field':'controls','hidden-only':'empty-editor','stale':'editor-text','api-stale':'editor-api',
   'write-throws':'editor-write','sync-throws':'editor-write','api-change':'editor-api','field-change':'answer-field',
   'unsynced':'empty-field','named-empty':'empty-field','wipe':'empty-editor','empty':'empty-editor',
   'stop-init':'stopped','stop-sync':'stopped','human-init':'HUMAN_VERIFICATION','human-sync':'HUMAN_VERIFICATION',
   'paper-init':'paper-changed','paper-sync':'paper-changed','user-init':'editor-text','user-sync':'editor-text'
 }
 try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'}),requests=[],errors=[]
  await ctx.route('**/*',r=>{requests.push(r.request().resourceType());return r.abort()})
  async function run(mode){
   const page=await ctx.newPage()
   page.on('pageerror',e=>errors.push(e.message))
   const plan=planFor(1),expected=cases[mode]
   const fixture=mode.endsWith('-init')?'never-ready':mode.endsWith('-sync')?'empty':mode
   await page.evaluate(mount,{n:1,mode:fixture})
   await page.evaluate(({mode,text})=>{
     const scope=questions.firstElementChild,ed=UE.instants['instance-901'],field=document.getElementById('answer901')
     const body=ed.body,frame=ed.iframe
     window.liveEditor=ed
     if(mode==='direct'||mode==='global'){
       UE.instants={}
       if(mode==='direct')frame.contentWindow.editor=ed
       else window.answerEditor901_1=ed
     }
     if(mode==='mount-late'){
       // The declared host exists before the UE iframe.
       frame.remove()
       ed.container.id='answerEditor901_1'
       setTimeout(()=>{
         ed.container.append(frame)
         ed.body=frame.contentDocument.body
         ed.body.contentEditable='true'
         ed.document=frame.contentDocument
         ed.setContent=v=>{writes.push(1);ed.body.innerHTML=v;ed.raw=v}
         ed.getContent=()=>ed.body.innerHTML
       },650)
     }
     if(mode==='unbound')UE.instants={}
     if(mode==='extra-frame')scope.insertAdjacentHTML('afterbegin','<iframe hidden></iframe>')
     if(mode==='hidden-template')scope.insertAdjacentHTML('afterbegin','<textarea hidden>旧内容</textarea>')
     if(mode==='two-instances')UE.instants.another={...ed}
     if(mode==='cross-body')ed.body=document.body
     if(mode==='cross-field'){
       const foreign=document.createElement('div')
       foreign.className='questionLi'
       foreign.innerHTML='<textarea></textarea>'
       ed.textarea=foreign.firstElementChild
     }
     if(mode==='foreign-target'){
       const other=document.createElement('textarea')
       document.body.appendChild(other)
       ed.textarea=other
     }
     if(mode==='wrong-field')field.name='answer902'
     if(mode==='duplicate-field')document.body.insertAdjacentHTML('beforeend','<input type=hidden id="answer901">')
     if(mode==='hidden-only'||mode==='matching')field.value=text
     if(mode==='matching')body.innerText=text
     if(mode==='stale')body.innerText='用户内容'
     if(mode==='api-stale')ed.getContent=()=>'<p>用户内容</p>'
     if(mode==='write-throws')ed.setContent=()=>{throw Error('write failure')}
     if(mode==='sync-throws')ed.sync=()=>{throw Error('sync failure')}
     if(mode==='api-change')ed.getContent=()=>ed.raw?'<p>用户内容</p>':''
     if(mode==='field-change')ed.sync=()=>{field.value='用户内容'}
     if(mode==='named-empty')scope.insertAdjacentHTML('beforeend','<input type=hidden name="answer901">')
     if(mode==='blur'){
       ed.sync=()=>{}
       ed.fireEvent=type=>{if(type==='blur')field.value=body.innerHTML}
     }
   },{mode,text:plan[0].text})
   let stopped=false,intervened=false
   const logs=[]
   const opts={shouldStop:()=>stopped,checkHuman:requireInteractivePage,log:e=>logs.push(e)}
   const wrapped={async evaluate(expr){
     const r=await page.evaluate(expr)
     if(!intervened && ((mode.endsWith('-init')&&r?.issues?.some(x=>x.code==='editor-pending'))||
        (mode.endsWith('-sync')&&r?.issues?.some(x=>x.code==='empty-editor'))||
        (mode==='wipe' && r?.verified===true))){
       intervened=true
       if(mode.startsWith('stop-'))stopped=true
       await page.evaluate(mode=>{
         if(mode.startsWith('human-'))document.body.insertAdjacentHTML('beforeend','<div role="dialog">请完成人脸识别后继续</div>')
         if(mode.startsWith('paper-'))questions.querySelector('h3').innerText='换卷'
         if(mode.startsWith('user-'))liveEditor.body.innerText='用户内容'
         if(mode==='wipe')liveEditor.body.innerHTML='<p><br></p>'
       },mode)
     }
     return r
   }}
   const paper=mode==='mount-late'?await fetchWork(wrapped,opts):null
   if(paper)assert.equal(workReadIssue(paper),'')
   const fingerprint=paper?.fingerprint||paperFingerprint(await page.evaluate(WORK_EXTRACT))
   assert.ok(fingerprint)
   const r=await fillWork(wrapped,plan,opts,fingerprint).catch(e=>{if(!e.cxStop)throw e;return {stage:e.cxStop}})
   const codes=r.issues?.map(x=>x.code)||[]
   if(expected==='ok'){
     assert.equal(r.verified,true,mode+' '+JSON.stringify(codes))
     assert.equal((await countBlanks(page)).blanks,0)
     assert.equal((await page.evaluate(workCheckExpr(plan))).verified,true)
     assert.equal(r.filled,mode==='matching'?0:1)
     assert.ok(logs.some(e=>e.phase==='stable'))
     if(mode==='not-ready')assert.ok(logs.some(e=>e.phase==='ready'))
     if(mode==='late-field')assert.ok(logs.some(e=>e.phase==='stable'&&e.pass>0))
   }else{
     assert.notEqual(r.verified,true,mode)
     assert.ok(codes.includes(expected)||r.stage===expected||r.reason===expected,mode+' '+JSON.stringify({codes,stage:r.stage,reason:r.reason}))
     if(['empty','hidden-only','wipe'].includes(mode))assert.equal((await countBlanks(page)).blanks,1)
   }
   const stats=await page.evaluate(()=>({events,guesses,writes,live:liveEditor.body.innerText,field:answer901.value}))
   assert.deepEqual(stats.events,[])
   assert.equal(stats.guesses,0,mode)
   const once=(expected==='ok'&&mode!=='matching')||mode.endsWith('-sync')||
     ['wipe','empty','unsynced','named-empty','api-change','field-change','sync-throws'].includes(mode)
   assert.deepEqual(stats.writes,once?[1]:[],mode)
   if(mode.startsWith('user-')||mode==='stale')assert.equal(stats.live,'用户内容')
   if(mode==='field-change')assert.equal(stats.field,'用户内容')
   if(mode.endsWith('-init')||mode.endsWith('-sync'))assert.ok(intervened)
   assert.doesNotMatch(JSON.stringify(logs),/用户内容|本地合成|离线练习题|answer901|instance-901|<p>/)
   console.log('PASS',mode,expected,'writes',stats.writes.length)
   await page.close()
  }
  const names=Object.keys(cases)
  for(let i=0;i<names.length;i+=5)await Promise.all(names.slice(i,i+5).map(run))
  assert.deepEqual(requests,[]);assert.deepEqual(errors,[])
  console.log('PASS',names.length,'synchronization and safety tests, no submit actions, external requests or page errors')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
