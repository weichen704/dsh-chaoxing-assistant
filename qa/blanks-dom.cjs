// Offline DOM, engine-independent fixtures for both reading and filling.
const path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url')
const {chromium}=require('playwright-core'),{mount25,plan25}=require('./blanks-fixture.cjs')
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'))
const load=(name,dir=root)=>import(pathToFileURL(path.join(dir,'lib',name+'.mjs')).href)
async function main(){
 const {WORK_EXTRACT,workCheckExpr}=await load('extract')
 const {fillWork,countBlanks,fetchWork,workReadIssue,submitWork}=await load('work')
 const {completePlan,startReport,solveWithDraft,reviewDraft,matchApprovedDraft}=await load('work-drafts')
 const {paperFingerprint}=await load('submission')
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 const errors=[],network=[]
 try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'})
  await ctx.route('**/*',r=>{network.push(r.request().resourceType());return r.abort()})
  async function fixture(mode){
   const page=await ctx.newPage()
   page.on('pageerror',e=>errors.push(e.message))
   await page.evaluate(mount25,{mode})
   return page
  }
  const old=process.argv[3]&&path.resolve(process.argv[3])
  if(old){
   const oldDraft=await load('work-drafts',old),oldExtract=await load('extract',old)
   const page=await fixture('legacy'),plan=plan25()
   const f=await page.evaluate(oldExtract.WORK_EXTRACT)
   f.fingerprint=paperFingerprint(f)
   const next=await page.evaluate(WORK_EXTRACT)
   next.fingerprint=paperFingerprint(next)
   assert.equal(next.fingerprint,f.fingerprint)
   const routes={route:{provider:'offline',model:'synthetic'}}
   const store={data:{},get(k,d){return this.data[k]??d},set(k,v){this.data[k]=v}}
   const job={account:'sample',course:{title:'离线',courseid:'101',clazzid:'102',cpi:'103'},minConfidence:.75}
   const work={title:'练习',status:'未交',canDo:true,url:'https://mooc1.chaoxing.com/mooc2/work/task?courseId=101&classId=102&cpi=103&workId=123&answerId=0'}
   const opts={job,work,log(){}}
   const report=oldDraft.startReport(store,job,work)
   const generated=await oldDraft.solveWithDraft({...opts,report,f,llm:{...routes,async text({user}){
    const rows=JSON.parse(user.split('\n').find(s=>s.startsWith('[{')))
    return {text:JSON.stringify({answers:rows.map(({i,qid})=>{const q=plan.find(a=>a.qid===qid)
      return {i,confidence:.98,...(q.letters?{letters:q.letters}:{text:q.text})}})})}
   }}})
   assert.equal(generated.answered,25)
   assert.equal(report.row.binding.complete,false)
   assert.deepEqual(oldDraft.completePlan(report.row.draft,f.items),[])
   assert.equal(completePlan(report.row.draft,next.items).length,25)
   store.data=JSON.parse(JSON.stringify(store.data))
   assert.equal(reviewDraft(store,job.account,report.row.id,report.row.at).canSubmit,false)
   const current=startReport(store,job,work)
   await solveWithDraft({...opts,report:current,f:next,llm:{...routes,async text(){throw Error('unexpected request')}}})
   assert.equal(current.row.reused,25);assert.equal(current.row.binding.complete,true)
   const check=reviewDraft(store,job.account,current.row.id,current.row.at)
   assert.equal(check.canSubmit,true)
   const match=matchApprovedDraft({...opts,account:job.account,course:job.course,row:current.row,f:next})
   assert.ok(match.ok)
   const result=await fillWork(page,match.plan,{},next.fingerprint)
   assert.equal(result.answered,25);assert.equal(result.verified,true)
   assert.equal(await page.evaluate(()=>writes.length),9)
   assert.equal(await page.evaluate(()=>events.includes('submit')),false)
   console.log('PASS rc.9 25 generated -> 0 eligible, '+require(path.join(root,'package.json')).version+' 25 reused -> 25 verified, 9 fill slots, no repeat calls or submission')
   await page.close()
  }
  const cases=['partial','plain','delay','empty','wrong','conflict','order','ambiguous','swapped','dialog']
  async function run(mode){
    const page=await fixture(mode)
    const fp=paperFingerprint(await page.evaluate(WORK_EXTRACT))
    const log=[],plan=plan25()
    const r=await fillWork(page,plan,{log:e=>log.push(e)},fp)
    const hits=await page.evaluate(()=>writes)
    if(['partial','plain','delay','dialog'].includes(mode)){
      assert.ok(r.verified,mode+' '+JSON.stringify(r.issues))
      assert.equal(r.answered,25)
      assert.equal(hits.length,mode==='partial'?8:9)
      assert.equal((await countBlanks(page)).blanks,0)
      if(mode==='dialog'){
        const res=await submitWork(page,{},fp,plan)
        assert.equal(res.phase,'confirm')
        assert.equal(res.issues[0].blank,2)
        assert.equal(res.issues[0].number,15)
        assert.deepEqual(await page.evaluate(()=>events.filter(x=>x!=='choice')),['submit'])
      }else{
        const read=await page.evaluate(workCheckExpr(plan))
        assert.equal(read.verified,true)
        assert.equal((await fillWork(page,plan,{},fp)).skipped,25)
        assert.equal(await page.evaluate(()=>writes.length),hits.length)
      }
    }else{
      assert.equal(r.verified,false,mode)
      if(['conflict','order','ambiguous','swapped'].includes(mode)){
        assert.deepEqual(hits,[])
        assert.deepEqual(await page.evaluate(()=>events),[])
      }else{
        assert.equal(r.answered,24)
        assert.ok(r.issues.some(x=>x.number===15&&x.blank===2))
        if(mode==='empty')assert.equal((await countBlanks(page)).blanks,1)
      }
    }
    assert.doesNotMatch(JSON.stringify(log),/item\[|人工改答|选项内容|其他内容/)
    await page.close();console.log('PASS blank layout',mode)
  }
  for(let i=0;i<cases.length;i+=4)await Promise.all(cases.slice(i,i+4).map(run))
  const readers=['label','code','judgement','late-option','late-type','empty','unknown','change']
  async function read(mode){
   const page=await ctx.newPage()
   page.on('pageerror',e=>errors.push(e.message))
   await page.setContent('<div class="questionLi" data="22" id="q"><h3>离线题干</h3></div>')
   await page.evaluate(mode=>{
     const label=mode==='label'?'label':'div'
     const build=v=>'<'+label+' class="answerBg"><span class="num_option">A</span><p>'+v+'</p></'+label+'><'+label+' class="answerBg"><span class="num_option">B</span><p>beta</p></'+label+'>'
     if(mode==='late-type')setTimeout(()=>q.insertAdjacentHTML('beforeend',build('alpha')),450)
     else if(mode==='judgement'){
       q.setAttribute('typename','判断题')
       q.insertAdjacentHTML('beforeend','<div class="answerBg"><span data="false">A</span></div><div class="answerBg"><span data="true">B</span></div>')
     }else if(mode!=='unknown'){
       q.insertAdjacentHTML('beforeend',build(mode==='label'?'alpha':''))
       if(mode==='code')q.querySelector('p').insertAdjacentHTML('afterend','<pre><code>print(123)</code></pre>')
       if(mode==='late-option')setTimeout(()=>q.querySelector('p').textContent='alpha',550)
       if(mode==='change')setTimeout(()=>q.querySelector('h3').textContent='新题',400)
     }
   },mode)
   const log=[]
   const f=await fetchWork(page,{log:e=>log.push(e)})
   if(mode==='change')assert.equal(f.reason,'paper-changed')
   else if(['unknown','empty'].includes(mode)){
     assert.match(workReadIssue(f),/第 1 题/)
     assert.ok(log.some(e=>e.ev==='work-read-blocked'&&e.issues[0].code===(mode==='empty'?'empty-option':'unknown-type')))
   }else{
     assert.equal(workReadIssue(f),'',mode)
     assert.deepEqual(f.items[0].opts.map(o=>o.text),mode==='judgement'?['错误','正确']:[mode==='code'?'print(123)':'alpha','beta'])
   }
   assert.doesNotMatch(JSON.stringify(log),/alpha|beta|离线题干|print\(/)
   await page.close()
   console.log('PASS read',mode)
  }
  for(let i=0;i<readers.length;i+=4)await Promise.all(readers.slice(i,i+4).map(read))
  assert.deepEqual(errors,[]);assert.deepEqual(network,[])
  console.log('PASS',cases.length,'blank and',readers.length,'reading scenarios, no external requests or page errors')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
