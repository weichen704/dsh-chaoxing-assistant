// Actual reader, solver, checkpoint and page guards against synthetic HTML.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const course={courseid:'11',clazzid:'12',cpi:'13',title:'合成课程'}
const workUrl='https://mooc1.chaoxing.com/mooc2/work/task?courseId=11&classId=12&cpi=13&workId=14&enc=test'
const work={url:workUrl,status:'未交',title:'练习',canDo:true}
const choice=n=>'<div class="questionLi" data="'+n+'" typename="单选题"><h3>问题 '+n+'</h3><div class="answerBg"><span class="num_option">A</span><p>选项甲</p></div><div class="answerBg"><span class="num_option">B</span><p>选项乙</p></div></div>'
const section=(from,n)=>Array.from({length:n},(_,i)=>choice(from+i)).join('')
async function main(){
  const {fetchWork,workReadIssue,fillWork,listWorks}=await import('../lib/work.mjs')
  const {requireInteractivePage}=await import('../lib/guard.mjs')
  const {WORK_EXTRACT}=await import('../lib/extract.mjs')
  const {startReport,partialItems,reviewDraft,solveWithDraft}=await import('../lib/work-drafts.mjs')
  const {workListUrl}=await import('../lib/chaoxing.mjs')
  const {Engine}=await import('../lib/engine.mjs')
  const channel=process.env.DSH_QA_EDGE==='1'?'msedge':'chrome'
  const browser=await chromium.launch({headless:true,channel})
  const errors=[],net=[],events=[],records=[]
  try{
    const context=await browser.newContext({offline:true,serviceWorkers:'block'})
    await context.route('**/*',route=>{net.push(route.request().resourceType());return route.abort()})
    const tab=await context.newPage()
    tab.on('pageerror',error=>errors.push(error.message))
    let href=workUrl
    const page={evaluate:expr=>tab.evaluate('((location)=>('+expr+'))({href:'+JSON.stringify(href)+'})')}
    const opts={checkHuman:requireInteractivePage,shouldStop:()=>false,log:e=>events.push(e)}
    const read=()=>fetchWork(page,opts)
    const body=async html=>{
      await tab.setContent(html)
      await tab.evaluate(()=>{window.clicks=0;document.onclick=()=>clicks++})
    }
    const pass=(name,data={})=>{records.push({name,...data});console.log('PASS',name,JSON.stringify(data))}
    await body('<main data-question-count="102" data-paper-loading="true">'+section(1,12)+'</main>')
    await tab.evaluate(html=>setTimeout(()=>{
      const main=document.querySelector('main')
      main.insertAdjacentHTML('beforeend',html)
      main.removeAttribute('data-paper-loading')
    },450),section(13,90))
    const large=await read()
    assert.equal(large.items.length,102)
    assert.equal(workReadIssue(large),'')
    await tab.evaluate(()=>document.querySelector('main').setAttribute('data-question-count','103'))
    const blocked=await fillWork(page,[{i:0,qid:'1',letters:['A']}],opts,large.fingerprint)
    assert.equal(blocked.reason,'paper-changed')
    assert.equal(await tab.evaluate(()=>clicks),0)
    pass('long segmented paper, declared-count change before writing',{questions:102,clicks:0})
    await body('<div class="questionLi" data="201" typename="简答题"><h3>延迟编辑器</h3><div id="answerEditor201"></div><textarea id="answer201" hidden></textarea></div>')
    await tab.evaluate(()=>setTimeout(()=>{
      const frame=document.createElement('iframe')
      answerEditor201.append(frame)
      const b=frame.contentDocument.body
      b.contentEditable='true'
      const ed={body:b,iframe:frame,textarea:answer201,isReady:true,key:'answerEditor201',getContent(){return b.innerHTML},
        setContent(v){b.innerHTML=v},sync(){answer201.value=b.innerHTML}}
      window.UE={instants:{answerEditor201:ed}}
      frame.contentWindow.editor=ed
    },3400))
    const late=await read()
    assert.equal(workReadIssue(late),'')
    assert.equal(late.items[0].editors,1)
    const fill=await fillWork(page,[{i:0,qid:'201',text:'合成答案'}],opts,late.fingerprint)
    assert.equal(fill.verified,true,JSON.stringify(fill.issues))
    pass('late editor through extraction and final readback',{mountMs:3400,answered:fill.answered})
    await body('<main data-question-count="3">'+choice(301)+'</main>')
    await tab.evaluate(()=>setTimeout(()=>document.querySelector('.questionLi').setAttribute('data','302'),100))
    assert.equal((await read()).reason,'paper-changed')
    pass('changed question ID cancels read')
    await body('<main data-more-questions="true">'+choice(401)+'</main>')
    const paged=await read()
    assert.equal(paged.fingerprint,'')
    assert.deepEqual(partialItems(paged),[])
    assert.match(workReadIssue(paged),/分段/)
    pass('incomplete paged question form cannot be submitted')
    await body('<div class="mark_item" data="501"><h3>只读卷</h3></div>')
    const view=await read()
    assert.equal(view.viewMode,true)
    assert.equal(partialItems(view).length,0)
    pass('read-only form not solved')
    const db={},store={get:(k,d)=>db[k]??d,set:(k,v)=>{db[k]=structuredClone(v)},flush:()=>true}
    const sent=[]
    const llm={ready:true,route:{provider:'offline',model:'synthetic'},async text({user}){
      const rows=JSON.parse(user.split('\n').find(s=>s.startsWith('[{')))
      sent.push(rows.map(q=>q.qid))
      return {text:JSON.stringify({answers:rows.map(q=>({i:q.i,letters:['A'],confidence:.99}))})}
    }}
    const job={account:'demo',course,minConfidence:.75,controller:new AbortController(),progress:{}}
    const solve=async()=>{
      const f=await read()
      const report=startReport(store,job,work)
      const result=await solveWithDraft({report,job,work,f,llm,log(){}})
      return {f,report,result}
    }
    await body('<div class="question-group"><p class="common-stem">甲组公共材料</p>'+section(601,2)+'</div>'+section(603,2))
    const first=await solve()
    assert.equal(first.result.answered,4)
    await tab.evaluate(()=>document.querySelector('.common-stem').innerText='修改过的公共材料')
    sent.length=0
    const next=await solve()
    assert.deepEqual(sent,[['601','602']])
    assert.equal(next.report.row.reused,2)
    assert.equal((await fillWork(page,first.result.plan,opts,first.f.fingerprint)).reason,'paper-changed')
    assert.equal(await tab.evaluate(()=>clicks),0)
    pass('only affected children regenerated after shared material changed',{reused:2,requested:2})
    await body('<div class="question-group"><div class="shared-material"><canvas></canvas></div>'+choice(701)+'</div>'+choice(702))
    const unsafe=await read()
    assert.match(workReadIssue(unsafe),/公共材料/)
    assert.deepEqual(partialItems(unsafe).map(q=>q.qid),['702'])
    pass('unverified shared image is isolated')
    const base=workListUrl(course,'token')
    const makeRow=(n,status,title='练习')=>'<li onclick="goTask(this)" data="'+workUrl.replace('workId=14','workId='+n)+'" aria-label="'+title+'；'+status+'">'+title+' <span class="work-status">'+status+'</span></li>'
    let broken=false
    const pages=[]
    const readList={...page,async goto(url){
      href=url;pages.push(url)
      assert.ok(url.startsWith(base))
      const more=url.includes('page=2')
      await body(more?makeRow(15,'待批阅')+'<nav class="pager"><button disabled>下一页</button></nav>':
        makeRow(14,'未交','判断已完成状态')+'<nav class="pagination"><a rel="next" href="'+
        (broken?base.replace('classId=12','classId=90'):base)+'&page=2">下一页</a></nav>')
      return true
    }}
    const ctl={...opts,_workEnc:{'11:12:13':'token'}}
    const listed=await listWorks(readList,course,ctl,{polls:1})
    assert.ok(listed.ok&&!listed.partial)
    assert.deepEqual(listed.items.map(r=>r.canDo),[true,false])
    assert.equal(pages.length,2)
    broken=true
    const bad=await listWorks(readList,course,ctl,{polls:1})
    assert.equal(bad.partial,true)
    assert.equal(pages.length,3)
    pass('real list DOM respects next link, disabled last page and wrong class',{pages:2,wrongClassVisits:0})
    const engine=new Engine({store,hub:{store},llm})
    engine.logLine=(_,e)=>events.push(e)
    let opened=0
    const testJob=()=>({...job,progress:{worksPlanned:0,worksSkipped:0,worksDrafted:0,worksUnreadable:0,worksFailed:0,worksSolved:0},
      workMode:'auto',autoSubmit:true,dryRun:false,logs:[]})
    const ctrl={...page,async goto(u){
      if(u.startsWith(base)){return readList.goto(u)}
      assert.equal(u,workUrl)
      href=u;opened++
      await body(section(801,2)+(broken?'':'<div class="questionLi" data="803" typename="单选题"><h3>缺少控件</h3></div>'))
      return true
    }}
    const p=testJob()
    await engine.runWorks(p,ctl,ctrl,null)
    assert.equal(p.progress.worksSolved,0)
    assert.equal(p.progress.workListPartial,1)
    assert.equal(await tab.evaluate(()=>clicks),0)
    const pending=startReport(store,p,work).previous
    assert.ok(pending)
    assert.equal(reviewDraft(store,job.account,pending.id,pending.at).canSubmit,false)
    pass('partial list gates engine fill, review and send',{clicks:0})
    broken=false
    const q=testJob()
    await engine.runWorks(q,ctl,ctrl,null)
    const partial=startReport(store,q,work).previous
    assert.equal(q.progress.worksUnreadable,1)
    assert.equal(q.progress.worksSolved,0)
    assert.equal(partial.draft.filter(d=>d.answer).length,2)
    assert.equal(partial.binding.complete,false)
    assert.equal(reviewDraft(store,job.account,partial.id,partial.at).canSubmit,false)
    assert.equal(await tab.evaluate(()=>clicks),0)
    assert.equal(opened,2)
    pass('engine isolates an unsupported question without page writes',{drafts:2,total:3})
    assert.equal(errors.length,0,JSON.stringify(errors))
    assert.deepEqual(net,[])
    assert.ok(await tab.evaluate(WORK_EXTRACT))
    console.log(JSON.stringify({channel,version:browser.version(),cases:records.length,external:net.length,errors:errors.length}))
    await context.close()
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
