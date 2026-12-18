// Exercise the engine and injected DOM expressions without a live course.
// Virtual addresses identify fixtures only. Chrome stays on about:blank.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const {pathToFileURL} = require('node:url')
const {chromium} = require('playwright-core')
const {mount25,plan25}=require('./blanks-fixture.cjs')
const {mount,planFor}=require('./editor-fixture.cjs')

const root=path.resolve(process.argv[2]||path.join(__dirname,'..'))
const load=name=>import(pathToFileURL(path.join(root,'lib',name+'.mjs')).href)
const lab=fs.mkdtempSync(path.join(os.tmpdir(),'cx-approval-'))
process.env.CHAOXING_DATA_DIR=path.join(lab,'.dsh-chaoxing')
process.env.CHAOXING_WORKDIR=path.join(lab,'.dsh-chaoxing-tmp')
process.env.CHAOXING_PYDEPS_AUTO='0'
const account='default'
const course={courseid:'101',clazzid:'102',cpi:'103',title:'离线模拟课',enc:'1'.repeat(32)}
const title='同名模拟作业'
const url=(id,nonce)=>'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?courseId=101&classId=102&cpi=103&workId='+id+'&answerId=0&enc='+nonce
const row=(id,state,nonce)=>'<li onclick="goTask(this)" data="'+url(id,nonce)+'" aria-label="'+title+';'+state+'">'+title+' '+state+'</li>'
const form=`
 <div class="questionLi" data="201" id="question201" typename="单选题">
  <h3 class="mark_name">哪一项等于一加一？</h3>
  <div class="answerBg" onclick="choose(this)"><span class="num_option">A</span><p>二</p></div>
  <div class="answerBg" onclick="choose(this)"><span class="num_option">B</span><p>三</p></div>
  <input type="hidden" id="answer201" value="">
 </div>
 <div class="questionLi" data="202" id="question202" typename="简答题">
  <h3 class="mark_name">请写一句简短的观察。</h3>
  <textarea id="answer202" oninput="events.push('text')"></textarea>
 </div>
 <div id="submitFocus"><a class="completeBtn" href="#" onclick="return submitMock()">提交</a></div>
 <div id="workpop" style="display:none">
  <p id="popcontent">确认提交？</p><button id="popok" onclick="confirmMock()">提交</button><button>取消</button>
 </div>
 <script>
  window.events=[]
  window.values=[]
  function choose(el){events.push('choice');answer201.value=el.querySelector('span').textContent}
  function submitMock(){events.push('submit');workpop.style.display='block';return false}
  function confirmMock(){
    events.push('confirm')
    values.push(answer201.value,answer202.value)
    document.body.textContent='作业已提交！'
  }
 </script>`

async function main(){
 const {Store,paths,flushLogsSync}=await load('paths')
 const {Engine}=await load('engine')
 const {reports,reviewDraft}=await load('work-drafts')
 const {WORK_STATE}=await load('extract')
 const {startUiBridge}=await load('uibridge')
 const {taskRoutes}=await load('task-channel')
 const {readWorkPolicy}=await load('work-policy')
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 const network=[],errors=[]
 const editorCases=['auto','approve'].flatMap(mode=>[1,83].flatMap(n=>
   ['misdirected','delayed','empty'].map(test=>mode+'-'+test+'-'+n)))
 const blanks=process.argv.includes('--blanks')
 if(blanks)editorCases.splice(0,editorCases.length,...['auto','approve'].flatMap(m=>['legacy','array','empty','shuffle'].map(test=>m+'-'+test+'-25')))
 const cases=blanks?editorCases:process.argv.includes('--editors')?editorCases:[
   'via-panel','policy-full','policy-dry','invalid-choice','preview','disabled','review','auto-low','missing','blank-after-fill','stop','human',
   'approve','approve-review','approve-legacy','stale-legacy','changed-paper','already-submitted','approve-stop','approve-human'
 ]
 async function run(name){
   const special=editorCases.includes(name)
   const [,variant,count]=name.split('-')
   const plan=blanks?plan25():special?planFor(Number(count)):[]
   const expectedAnswers=special?plan.map(q=>q.text||'A'):['A','窗外有风。']
   const expectedClicks=special?[...plan.filter(q=>q.letters).map(()=>'choice'),'submit','confirm']:['choice','text','submit','confirm']
   const context=await browser.newContext({offline:true,serviceWorkers:'block'})
   await context.route('**/*',route=>{network.push(route.request().resourceType());return route.abort()})
   const store=new Store(path.join(paths().base,name+'.json'))
   store.set('accounts',{[account]:{name:account,profileDir:path.join(lab,name),port:1}})
   store.set('courses',{[account+':'+course.courseid]:course})
   const actions=[],opened=[],answers=[],unexpected=[]
   let engine,policy='auto',phase='generate',state='未交',lists=0,requests=0
   let control
   async function mockTab(){
     const tab=await context.newPage()
     tab.on('pageerror',e=>errors.push(e.message))
     let href='about:blank',paper=false,seen=0
     return {
       async goto(address){
         href=address
         const target=new URL(address)
         const id=target.searchParams.get('workId')
         paper=false
         if(target.hostname==='i.chaoxing.com'&&target.pathname==='/base'){
           await tab.setContent('<div>欢迎你，离线练习者</div>')
         }else if(target.pathname.includes('stucoursemiddle')){
           href='https://mooc1.chaoxing.com/mooc2/studentcourse?courseId=101&classId=102&cpi=103&enc='+course.enc
           await tab.setContent('<input id="workEnc" value="0102030405060708">')
         }else if(target.pathname.endsWith('/work/list')){
           lists++
           // The newly pending first assignment has the same display title.
           // Only the second assignment is approved. The link token rotates.
           const other=phase==='approve'?row('400','未交','initial'):''
           const nonce=phase==='approve'&&name!=='approve-legacy'?'rotated':'initial'
           await tab.setContent('<ul class="work-list">'+other+row('401',state,nonce)+'</ul>')
         }else if(target.pathname.endsWith('/work/task')&&id){
           opened.push(id);paper=true;seen=0
           if(special)await tab.evaluate(blanks?mount25:mount,{n:plan.length,mode:variant})
           else await tab.setContent(form)
           await tab.evaluate(({name,phase})=>{
             if(name==='changed-paper'&&phase==='approve'){
               document.querySelector('#question201 h3').textContent='换卷后的另一道题'
             }
             if(name==='blank-after-fill'){
               answer202.addEventListener('input',()=>{answer202.value=''})
             }
           },{name,phase})
         }else{
           unexpected.push(target.pathname)
           throw Error('unexpected fixture address')
         }
         return true
       },
       async evaluate(expr){
         // Only the synthetic location changes. The lookup and verification
         // functions execute against a real Chrome DOM, including the checks
         // embedded inside the final synchronous click.
         const r=await tab.evaluate('((location)=>('+expr+'))({href:'+JSON.stringify(href)+'})')
         if(paper){
           const delta=await tab.evaluate(start=>({events:events.slice(start),values}),seen)
           for(const event of delta.events){
             actions.push(event)
             if(event==='confirm'){
               answers.push(...delta.values)
               state='待批阅'
             }
             if(event==='submit'&&(name==='human'||name==='approve-human')){
               await tab.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<div role="dialog">请完成人脸识别后继续</div>'))
             }
           }
           seen+=delta.events.length
           if(expr===WORK_STATE&&r?.pop?.visible&&(name==='stop'||name==='approve-stop')){
             engine.stop(engine.latest().id)
           }
         }
         return r
       },
       async click(x,y){await tab.mouse.click(x,y)},
       async close(){await tab.close()}
     }
   }
   const hub={
     store,
     async ensurePage(){control??=await mockTab();return {page:control}},
     async openTaskPage(){return {page:await mockTab()}},
     async status(){return {port:1}}
   }
   const llm={
     ready:true,route:{provider:'offline',model:'synthetic'},
     async text({user}){
       requests++
       if(phase!=='generate')throw Error('approval must use the reviewed content')
       const rows=JSON.parse(user.split('\n').find(s=>s.startsWith('[{')))
       const confidence=['auto-low','approve'].includes(name)?0.52:0.95
       const available=rows.filter(q=>!(name==='missing'&&q.qid==='202'))
       if(special)return {text:JSON.stringify({answers:available.map(({i,qid})=>{
         const a=plan.find(q=>q.qid===qid)
         return {i,confidence,...(a.text?{text:variant==='array'&&a.texts?a.texts:a.text}:{letters:['A']})}
       })})}
       return {text:JSON.stringify({answers:available.map(({i,qid})=>
         qid==='201'?{i,letters:name==='invalid-choice'?[]:['A'],confidence}:{i,text:'窗外有风。',confidence})})}
     }
   }
   engine=new Engine({hub,store,llm})
   const panelTest=['via-panel','policy-full','policy-dry'].includes(name)
   if(!panelTest)engine.workPolicyFor=()=>policy
   const auto={account,dryRun:true,autoSubmit:false,minConfidence:0.75}
   const bridge=startUiBridge({deps:{engine,store,hub,autopilot:{running:false,snapshot:()=>({phase:'idle',running:false})}},config:{auto,legacyBridge:false}})
   const [,action]=taskRoutes(bridge)
   const post=async(body)=>await (await action.fetch(new Request('http://localhost'+action.path,{
     method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mode:'web',...body})
   }))).json()
   const approval=(special && name.startsWith('approve-')) || ['via-panel','approve','approve-review','approve-legacy','stale-legacy','changed-paper','already-submitted','approve-stop','approve-human'].includes(name)
   const review=['review','approve-review'].includes(name)
   policy=review?'review':'auto'
   const start={account,course,kinds:[],quizPolicy:'skip',solveWorks:true,workMode:policy,
     dryRun:name==='preview'||(approval&&!review),autoSubmit:name!=='disabled',minConfidence:0.75,maxBlanks:2}
   const trace=job=>JSON.stringify(job?.logs?.slice(-16).map(({ev,reason,err,stage,verdict})=>[ev,reason,err,stage,verdict]))
   const label=job=>name+' '+trace(job)
   const untouched=()=>assert.deepEqual(actions,[],name)
   const success=job=>{
     assert.equal(job.progress.worksSolved,1,label(job))
     assert.deepEqual(actions,expectedClicks,name)
     assert.deepEqual(answers,expectedAnswers,name)
     assert.equal(state,'待批阅')
     assert.ok(job.logs.some(x=>x.ev==='work-submit'&&x.ok&&x.verdict==='confirmed'),label(job))
     assert.equal(reports(store,account)[0].status,'confirmed')
   }
   try {
     let job
     if(panelTest){
       const next=name==='via-panel'?'review':'auto'
       const saved=await post({action:'work-policy',policy:next,confirmed:true})
       assert.equal(saved.ok,true)
       assert.equal(readWorkPolicy(store,account),next)
       assert.equal(engine.jobs.size,0)
       job=engine.start({...start,workMode:undefined,dryRun:true,autoSubmit:false,useWorkPreference:name!=='policy-dry'})
     }else job=engine.start(start)
     await job.promise
     assert.equal(job.progress.worksPlanned,1,label(job))
     assert.deepEqual(opened,['401'],name)
     assert.ok(requests>0,label(job))
     if(approval){
       untouched()
       assert.equal(job.progress.worksSolved,0,label(job))
       assert.equal(job.progress.worksDrafted,1,label(job))
       assert.equal(typeof reviewDraft,'function','reviewDraft not installed')
       if(name.endsWith('legacy')){
         const legacy=Object.values(store.get('workReports'))[0][0]
         delete legacy.binding
         for(const item of legacy.draft){delete item.options;item.stem=item.stem.slice(0,160)}
       }
       const report=reports(store,account)[0]
       const draft=reviewDraft(store,account,report.id,report.at)
       assert.equal(draft.canSubmit,true,name+' '+draft.blockReason)
       assert.ok(draft.reviewToken)
       assert.deepEqual(draft.items.map(r=>r.answer),expectedAnswers)
       if(name==='approve')assert.ok(draft.items.some(r=>r.review))
       const request={account,id:report.id,at:report.at,reviewToken:draft.reviewToken}
       const initialRequests=requests,beforeLists=lists
       phase='approve'
       if(name==='already-submitted')state='待批阅'
       if(name==='approve'){
         const wrong=await engine.approveWork({...request,reviewToken:'wrong'})
         assert.equal(wrong.ok,false)
         assert.equal(lists,beforeLists)
       }
       let result
       if(name==='via-panel'){
         const other=await post({action:'work-draft',id:report.id,at:report.at})
         const ready=await post({action:'work-draft',id:report.id,at:report.at})
         assert.equal(ready.canSubmit,true)
         assert.ok(ready.reviewToken&&ready.reviewToken!==other.reviewToken)
         const msg={action:'work-approve',id:report.id,at:report.at,reviewToken:ready.reviewToken}
         assert.equal((await post({...msg,confirmed:false})).ok,false)
         result=await post({...msg,confirmed:true})
         assert.equal((await post({...msg,confirmed:true})).ok,false)
         await engine.get(result.id).promise
         assert.equal((await post({...msg,reviewToken:other.reviewToken,confirmed:true})).ok,false)
       }else result=await engine.approveWork(request)
       assert.equal(result.ok,true,name+' '+result.text)
       job=engine.get(result.id)
       assert.ok(job?.promise,'background job must be tracked')
       if(name==='approve'){
         const duplicate=await engine.approveWork(request)
         assert.equal(duplicate.ok,false,'cannot start a second submission while busy')
       }
       await job.promise
       assert.equal(requests,initialRequests,'approval may not call the model again')
       assert.ok(lists>beforeLists,label(job))
       assert.deepEqual(opened,name==='already-submitted'?['401']:['401','401'],label(job))
       if(name==='approve'||name==='approve-review'||name==='via-panel'||name==='approve-legacy'){
         success(job)
         const replay=await engine.approveWork(request)
         assert.equal(replay.ok,false,'cannot replay an approved revision')
         assert.deepEqual(actions,['choice','text','submit','confirm'])
       }else if(name==='changed-paper'||name==='already-submitted'||name==='stale-legacy'){
         untouched()
         assert.equal(job.progress.worksSolved,0,label(job))
       }
     } else if(special){
       assert.equal(job.progress.worksDrafted,0,label(job))
     } else if(name==='auto-low'||name==='policy-full'){
       success(job)
     } else if(name==='blank-after-fill'){
       assert.equal(job.progress.worksSolved,0,label(job))
       assert.deepEqual(actions,['choice','text'],name)
     } else if(!['stop','human'].includes(name)){
       untouched()
       assert.equal(job.progress.worksSolved,0,label(job))
       assert.equal(job.progress.worksDrafted,1,label(job))
       if(['missing','invalid-choice'].includes(name)&&reviewDraft){
         const report=reports(store,account)[0]
         assert.equal(reviewDraft(store,account,report.id,report.at).canSubmit,false)
       }
     }
     if(special){
       const richNumbers=blanks?[15]:plan.length===1?[1]:[81,82,83]
       const checks=job.logs.filter(x=>x.ev==='work-editor')
       assert.ok(checks.some(x=>x.phase==='preflight'),label(job))
       assert.doesNotMatch(JSON.stringify(checks),/本地合成答案|离线练习题/)
       if(variant==='empty'){
         const fail=job.logs.find(x=>x.ev==='work-fill-unverified')
         assert.deepEqual(fail?.affected,richNumbers,label(job))
         assert.equal(fail.blockedQuestions,plan.length)
         assert.equal(fail.answered,plan.length-richNumbers.length)
         assert.equal(job.progress.workQuestionsUnverified,richNumbers.length)
         assert.equal(job.progress.worksSkipped,1)
         assert.equal(job.progress.worksSolved,0)
         assert.equal(reports(store,account)[0].status,'skipped')
         assert.ok(!actions.includes('submit')&&!actions.includes('confirm'))
         assert.ok(!job.logs.some(x=>x.ev==='work-submit-click'))
       }else{
         success(job)
         assert.ok(checks.some(x=>x.phase==='stable' && x.editors.every(e=>e.ready&&e.live&&(e.value||e.other))),label(job))
       }
     }
     if(name.endsWith('stop')||name.endsWith('human')){
       assert.equal(job.progress.worksSolved,0,label(job))
       assert.deepEqual(actions,['choice','text','submit'],label(job))
       if(name.endsWith('stop'))assert.equal(job.state,'stopped')
       else assert.equal(job.stopReason,'HUMAN_VERIFICATION')
     }
     assert.deepEqual(unexpected,[],name)
     console.log('PASS',name,'opened',opened.length,'clicks',actions.filter(a=>a!=='choice'||!special).join('/')||'none','solved',job.progress.worksSolved)
   }finally{
     await bridge.close()
     await context.close()
     store.dispose()
     flushLogsSync()
   }
 }
 try {
   for(const name of cases)await run(name)
   assert.deepEqual(network,[])
   assert.deepEqual(errors,[])
   console.log('PASS:',cases.length,'assignment review and automatic submission scenarios, zero network requests or page errors')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1}).finally(()=>{
  // The lab contains only synthetic state and logs. Never touch other paths.
  const actual=fs.realpathSync.native(lab)
  if(path.dirname(actual)===fs.realpathSync.native(os.tmpdir())&&/^cx-approval-[a-zA-Z0-9_-]+$/.test(path.basename(actual))){
    fs.rmSync(actual,{recursive:true,force:true})
  }
})
