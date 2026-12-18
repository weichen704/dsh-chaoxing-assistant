const {chromium}=require('playwright-core')
const {pathToFileURL}=require('node:url'),assert=require('node:assert/strict'),path=require('node:path')
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'))
const load=n=>import(pathToFileURL(path.join(root,'lib',n+'.mjs')).href)
async function main(){
 const {WORK_EXTRACT,workCheckExpr}=await load('extract')
 const {fillWork,submitWork,countBlanks,workReadIssue}=await load('work')
 const {completePlan}=await load('work-drafts')
 const {paperFingerprint}=await load('submission')
 const {solveWork}=await load('solver')
 const browser=await chromium.launch({headless:true,channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome'})
 try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'}),errors=[],net=[]
  await ctx.route('**/*',r=>{net.push(r.request().resourceType());return r.abort()})
  const sizes=[3,5,8,3,2,1,1,1,1,1,1,1]
  const types=['填空题','填空题','填空题','案例分析题','简答题','论述题','编程题','简答题','计算题','材料题','综合题','简答题']
  const expected=sizes.reduce((a,b)=>a+b)
  const data=sizes.map((n,i)=>Array.from({length:n},(_,k)=>i<3?'v['+i+']['+k+']':'分段示例 '+i+'-'+k+'；保留中文分号\n第二行内容'))
  async function build(){
    const page=await ctx.newPage()
    page.on('pageerror',e=>errors.push(e.message))
    await page.setContent('<form id="form1"><div id="common" class="questionLi" typename="材料题"><h3>共用材料</h3><section></section></div></form>'+
      '<div id="submitFocus"><a class="completeBtn" href="#">提交</a></div><div id="workpop" style="display:none"><p id="popcontent">确认提交？</p><button id="popok">提交</button></div>')
    await page.evaluate(({sizes,types})=>{
      window.writes=[];window.actions=[];window.UE={instants:{}}
      for(const [i,n] of sizes.entries()){
        const id=String(7000+i),q=document.createElement('div')
        q.setAttribute('data',id)
        q.setAttribute('typename',types[i])
        q.className='questionLi'
        q.innerHTML='<h3 class="mark_name">模拟小题 '+i+'</h3>'
        ;(i<5?common.querySelector('section'):form1).append(q)
        for(let k=1;k<=n;k++){
          const host=document.createElement('div'),field=document.createElement('textarea')
          host.id='answerEditor'+id+'_'+k
          field.id='answer'+id+(n===1?'':'_'+k)
          field.hidden=true
          q.append(host,field)
          const iframe=document.createElement('iframe')
          host.append(iframe)
          const body=iframe.contentDocument.body
          body.contentEditable='true'
          UE.instants[host.id]={body,iframe,textarea:field,isReady:true,key:host.id,
            setContent(v){writes.push([i,k]);body.innerHTML=v},getContent(){return body.innerHTML},sync(){field.value=body.innerHTML}}
        }
      }
      document.querySelector('.completeBtn').onclick=()=>{actions.push(1);workpop.style.display='block';return false}
      popok.onclick=()=>{actions.push(2);document.body.textContent='已提交！'}
    },{sizes,types})
    return page
  }
  const page=await build(),raw=await page.evaluate(WORK_EXTRACT)
  const fingerprint=paperFingerprint(raw)
  assert.equal(workReadIssue({...raw,fingerprint}),'')
  assert.equal(raw.count,sizes.length)
  assert.deepEqual(raw.items.map(x=>x.inputs),sizes)
  assert.ok(raw.items.slice(0,5).every(x=>x.stem.includes('共用材料')))
  const requests=[]
  const llm={async text({user}){
    const qs=JSON.parse(user.split('\n').find(s=>s.startsWith('[{')))
    requests.push(qs.map(q=>q.i))
    return {text:JSON.stringify({answers:qs.map(q=>{
      const ans=data[q.i]
      return {i:q.i,text:ans.length===1?ans[0]:q.i===2&&requests.filter(a=>a.includes(2)).length===1?ans.slice(1):ans,confidence:.98}
    })})}
  }}
  const solved=await solveWork({llm,items:raw.items,log(){}})
  assert.equal(solved.draftPlan.length,sizes.length)
  assert.deepEqual(requests.filter(a=>a.includes(2))[1],[2])
  const plan=completePlan(raw.items.map(q=>({i:q.i,answer:solved.draftPlan.find(a=>a.i===q.i)})),raw.items)
  assert.equal(plan.length,sizes.length)
  const r=await fillWork(page,plan,{},fingerprint)
  assert.equal(r.verified,true,JSON.stringify(r.issues))
  assert.equal(r.answered,sizes.length)
  assert.equal(await page.evaluate(()=>writes.length),expected)
  assert.deepEqual(await page.evaluate(()=>Object.values(UE.instants).map(ed=>ed.body.innerText.trim())),data.flat())
  assert.equal((await countBlanks(page)).blanks,0)
  assert.equal((await countBlanks(page)).total,sizes.length)
  console.log('PASS',sizes.length,'questions and',expected,'slots, one 8-part question retried alone, 3/5/8 blanks, shared stem, multiple essays, line breaks and literal punctuation')
  await page.evaluate(()=>{common.querySelector('h3').innerText='公共材料变更'})
  assert.equal((await submitWork(page,{},fingerprint,plan)).stage,'paper-changed')
  assert.deepEqual(await page.evaluate(()=>actions),[])
  console.log('PASS shared stem edit invalidates approval before first click')
  await page.evaluate(()=>{common.querySelector('h3').innerText='共用材料';UE.instants.answerEditor7002_8.body.innerHTML='<p><br></p>'})
  const mismatch=await page.evaluate(workCheckExpr(plan))
  assert.equal(mismatch.answered,sizes.length-1)
  assert.ok(mismatch.issues.some(x=>x.number===3&&x.blank===8&&x.code==='empty-editor'))
  assert.equal((await countBlanks(page)).blanks,1)
  assert.equal((await submitWork(page,{},fingerprint,plan)).stage,'answer-changed')
  assert.deepEqual(await page.evaluate(()=>actions),[])
  console.log('PASS question 3, slot 8 missing, entire paper blocked')
  await page.evaluate(()=>{common.insertAdjacentHTML('afterbegin','<textarea>其他作答</textarea>')})
  const conflict=await page.evaluate(WORK_EXTRACT)
  assert.ok(workReadIssue({...conflict,fingerprint:paperFingerprint(conflict)}))
  console.log('PASS parent with its own answer is not silently skipped')
  await page.close()
  const ok=await build()
  const filled=await fillWork(ok,plan,{},fingerprint)
  assert.equal(filled.verified,true)
  const sub=await submitWork(ok,{},fingerprint,plan)
  assert.equal(sub.ok,true,sub.stage)
  assert.deepEqual(await ok.evaluate(()=>actions),[1,2])
  console.log('PASS full mixed paper local confirmation once')
  assert.deepEqual(errors,[]);assert.deepEqual(net,[])
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
