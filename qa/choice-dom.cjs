// Synthetic offline fixture. Never reads actual student data.
const path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url')
const {chromium}=require('playwright-core'),{mount25,plan25}=require('./blanks-fixture.cjs')
const root=path.resolve(process.argv[2]||path.join(__dirname,'..')),base=process.argv[3]&&path.resolve(process.argv[3])
const load=(n,dir=root)=>import(pathToFileURL(path.join(dir,'lib',n+'.mjs')).href)
async function main(){
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 const net=[],errors=[]
 try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'})
  await ctx.route('**/*',r=>{net.push(1);return r.abort()})
  const {WORK_EXTRACT,workCheckExpr,workFillExpr}=await load('extract')
  const {fetchWork,workReadIssue,fillWork,countBlanks,submitWork}=await load('work')
  const {paperFingerprint}=await load('submission')
  const fixture=async()=>{
    const page=await ctx.newPage()
    page.on('pageerror',e=>errors.push(e.message))
    await page.evaluate(mount25,{mode:'shuffle'})
    return page
  }
  const plan=plan25()
  if(base){
    const page=await fixture(),old=await load('work',base),v10=await load('work-drafts',base)
    const f=await old.fetchWork(page),r=await old.fillWork(page,plan,{},f.fingerprint)
    assert.equal(r.answered,18)
    assert.deepEqual(r.issues.map(x=>x.number),[2,3,5,6,7,9,10])
    console.log('PASS rc.10 reproduced 18/25 with all seven choice conflicts',r.issues.map(x=>x.number).join(','))
    const job={account:'test',course:{courseid:'101',clazzid:'102',cpi:'103',title:'sample'},minConfidence:.75}
    const work={title:'sample',status:'未交',canDo:true,url:'https://mooc1.chaoxing.com/mooc2/work/task?courseId=101&classId=102&cpi=103&workId=120&answerId=0'}
    const db={},store={get:(k,d)=>db[k]??d,set:(k,v)=>db[k]=v}
    let calls=0
    const llm={route:{provider:'offline',model:'stub'},text:async({user})=>{
      calls++
      const rows=JSON.parse(user.split('\n').find(s=>s.startsWith('[{')))
      return {text:JSON.stringify({answers:rows.map(({i,qid})=>({...plan.find(q=>q.qid===qid),i,confidence:.98}))})}
    }}
    const first=v10.startReport(store,job,work)
    await v10.solveWithDraft({report:first,job,work,f,llm,log(){}})
    first.row.status='skipped';first.save()
    const {startReport,solveWithDraft,reviewDraft}=await load('work-drafts')
    const current=await fetchWork(page)
    assert.equal(current.legacyChoiceFingerprint,f.fingerprint)
    assert.notEqual(current.fingerprint,f.fingerprint)
    assert.equal(reviewDraft(store,job.account,first.row.id,first.row.at).canSubmit,false)
    const report=startReport(store,job,work)
    calls=0
    await solveWithDraft({report,job,work,f:current,llm,log(){}})
    assert.equal(calls,0);assert.equal(report.row.reused,25)
    assert.notEqual(report.row.binding.paper,first.row.binding.paper)
    assert.equal((await fillWork(page,plan,{},current.fingerprint)).skipped,25)
    assert.equal(await page.evaluate(()=>events.length),18)
    console.log('PASS 25/25 cache reused with exact rc.10 signature, new paper binding, no repeat click')
    await page.close()
  }
  const ok=await fixture(),current=await fetchWork(ok)
  assert.equal(workReadIssue(current),'')
  const events=[]
  const fill=await fillWork(ok,plan,{log:e=>events.push(e)},current.fingerprint)
  assert.equal(fill.answered,25,JSON.stringify(fill.issues))
  assert.equal(fill.verified,true);assert.equal((await countBlanks(ok)).blanks,0)
  assert.equal(events.find(x=>x.ev==='work-fill').shuffled,10)
  assert.equal((await submitWork(ok,{},current.fingerprint,plan)).ok,true)
  assert.deepEqual(await ok.evaluate(()=>events.slice(-2)),['submit','confirm'])
  console.log('PASS rc.11 25/25, 10 per-question permutations, 8 boolean pairs, 9 fill positions, confirmed once locally')
  await ok.close()
  const p=await fixture()
  const raw=await p.evaluate(WORK_EXTRACT),fp=paperFingerprint(raw)
  await p.evaluate(workFillExpr(plan))
  const first=await p.evaluate(workCheckExpr(plan))
  assert.equal(first.verified,true)
  for(const mode of ['wrong-code','wrong-visible','empty-hidden','cleared-marker','duplicate-code','missing-code','changed-map','changed-aria']){
    await p.evaluate(mode=>{
      const row=questions.children[1],field=row.querySelector('input'),all=[...row.querySelectorAll('.num_option')]
      field.value='C'
      all.forEach((x,i)=>{
        x.setAttribute('data','CADB'[i]);x.classList.toggle('check_answer',i===0)
        x.parentElement.setAttribute('aria-checked',String(!i));x.parentElement.setAttribute('aria-pressed',String(!i))
      })
      if(mode==='wrong-code')field.value='A'
      if(mode==='empty-hidden')field.value=''
      if(mode==='wrong-visible'||mode==='cleared-marker')all.forEach((x,i)=>{
        const picked=mode==='wrong-visible'&&i===1
        x.classList.toggle('check_answer',picked)
        x.parentElement.setAttribute('aria-checked',String(picked));x.parentElement.setAttribute('aria-pressed',String(picked))
      })
      if(mode==='duplicate-code')all[2].setAttribute('data','A')
      if(mode==='missing-code')all[2].removeAttribute('data')
      if(mode==='changed-map'){all[2].setAttribute('data','B');all[3].setAttribute('data','D')}
      if(mode==='changed-aria')all[0].parentElement.setAttribute('aria-pressed','false')
    },mode)
    const fail=await p.evaluate(workCheckExpr(plan,false,first.evidence))
    assert.equal(fail.verified,false,mode)
    const blocked=await submitWork(p,{},fp,plan)
    assert.ok(['paper-changed','answer-changed'].includes(blocked.stage),mode)
    assert.equal(await p.evaluate(()=>events.includes('submit')),false)
    console.log('PASS blocked',mode)
  }
  await p.close()
  const m=await ctx.newPage()
  await m.setContent('<div class="questionLi" data="314"><h3>sample</h3><input id="answertype314" type="hidden" value="1"><input type="hidden" id="answer314"><div class="stem_answer"></div></div>')
  await m.evaluate(()=>{
    const row=document.querySelector('.stem_answer')
    window.addMultipleChoice=box=>{
      box.querySelector('span').classList.add('check_answer_dx')
      answer314.value=[...row.querySelectorAll('.check_answer_dx')].map(x=>x.getAttribute('data')).sort().reverse().join(',')
    }
    ;[...'CDAB'].forEach((v,i)=>row.insertAdjacentHTML('beforeend','<section onclick="addMultipleChoice(this)"><span class="num_option_dx" data="'+v+'">'+'ABCD'[i]+'</span><div class="answer_p">option-'+i+'</div></section>'))
  })
  const a=await m.evaluate(WORK_EXTRACT),multi=[{i:0,qid:'314',letters:['A','D']}]
  assert.equal(a.items[0].type,'multi')
  assert.equal((await fillWork(m,multi,{},paperFingerprint(a))).verified,true)
  assert.equal(await m.evaluate(()=>answer314.value),'C,B')
  console.log('PASS hidden type input + alternate markup + reversed multi-select storage')
  assert.deepEqual(errors,[]);assert.deepEqual(net,[])
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
