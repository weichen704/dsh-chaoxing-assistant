// Offline Chrome integration. "goto" only swaps local markup on about:blank.
// No course, Edge profile, external service, OCR call or actual submission.
const fs = require('node:fs')
const path = require('node:path')
const {tmpdir} = require('node:os')
const assert = require('node:assert/strict')
const {chromium} = require('playwright-core')
const {pathToFileURL} = require('node:url')
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'))
const load = name => import(pathToFileURL(path.join(root, 'lib', name+'.mjs')).href)
const lab = fs.mkdtempSync(path.join(tmpdir(),'cx-offline-dom-'))
process.env.CHAOXING_DATA_DIR = path.join(lab,'.dsh-chaoxing')
process.env.CHAOXING_WORKDIR = path.join(lab,'.dsh-chaoxing-tmp')
process.env.CHAOXING_PYDEPS_AUTO = '0'
const assignments = [
  '<ul class="work-list">',
  '<li onclick="goTask(this)" data="/work/mock?id=7" aria-label="样题;未交">样题 未交</li>',
  '<li onclick="goTask(this)" data="/work/mock?id=7#detail" aria-label="样题;未交">样题 未交</li>',
  '<li onclick="goTask(this)" data="/work/closed?id=4" aria-label="已到期;已截止">已到期 已截止</li>',
  '<li onclick="goTask(this)" data="/work/old?id=2" aria-label="旧题;已提交">旧题 已提交</li>',
  '</ul>'
].join('')
const form = [
  '<div class="questionLi" data="101" id="question101" typename="单选题">',
  '<h3 class="mark_name">1 + 1 = ?</h3>',
  '<div class="answerBg" onclick="choose(this)"><span class="num_option">A</span><p>2</p></div>',
  '<div class="answerBg" onclick="choose(this)"><span class="num_option">B</span><p>3</p></div>',
  '<input type="hidden" id="answer101" value=""></div>',
  '<div id="submitFocus"><a class="completeBtn" href="#" onclick="return sendWork(event)">提交</a></div>',
  '<div id="workpop" style="display:none"><p id="popcontent">确认提交？</p><button id="popok" onclick="accept()">提交</button><button>取消</button></div>',
  '<script>',
  'window.actions = [];',
  'function choose(el){actions.push("fill");answer101.value=el.querySelector("span").innerText}',
  'function sendWork(event){actions.push("submit");workpop.style.display="block";event.preventDefault();return false}',
  'function accept(){actions.push("confirm");document.body.textContent="作业已提交！"}',
  '</script>'
].join('')
const quiz = [
  '<div class="TiMu"><h3 class="Zy_TItle">3 + 4 = ?</h3>',
  '<ul class="Zy_ulTop"><li><i>A</i><input type="radio" name="pick">7</li><li><i>B</i><input type="radio" name="pick">8</li></ul>',
  '<div class="Py_answer"></div></div>',
  '<button onclick="window.attempts++;document.querySelector(&quot;#confirmSubWin&quot;).hidden=false">提交</button>',
  '<div role="dialog"><p>订阅课程消息</p><button onclick="window.unrelated++">确定</button></div>',
  '<div id="confirmSubWin" hidden><p>确认交卷？</p><button onclick="window.accepted++;document.body.textContent=&quot;提交成功&quot;">确定</button></div>',
  '<script>window.attempts=window.accepted=window.unrelated=0</script>'
].join('')

async function main() {
  const {Store,paths,flushLogsSync}=await load('paths')
  const {Engine}=await load('engine')
  const {createTaskCache,taskPaths}=await load('task-cache')
  const {WORK_STATE,WORK_LIST,QUIZ_CONFIRM,QUIZ_EXTRACT,QUIZ_STATE,quizFillExpr,quizCheckExpr,workCheckExpr}=await load('extract')
  const {fetchQuizHere,fillQuiz,submitQuiz,countQuizBlanks,answerCacheUsable,fillQuizReedit,attachRawTexts}=await load('quiz')
  const {requireInteractivePage}=await load('guard')
  const {quizFillVerified}=await load('submission')
  const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
  const requests=[], errors=[]
  const ctx=await browser.newContext({offline:true, serviceWorkers:'block'})
  await ctx.route('**/*',r=>{requests.push(r.request().resourceType());return r.abort()})
  const tab=await ctx.newPage()
  tab.on('pageerror',e=>errors.push(e.message))
  const course={courseid:'101',clazzid:'2',cpi:'3',title:'模拟课程',enc:'1'.repeat(32)}
  const store=new Store(paths().stateFile)
  const cache=createTaskCache({base:paths().base})
  const before=fs.readFileSync(path.join(root,'package.json'),'utf8')
  let scenario='', opened=0, llmCalls=0, current='', engine
  const page={
    async goto(url){
      current=url
      if(url.includes('/work/mock?')){
        opened++
        fs.writeFileSync(path.join(taskPaths().captchas,'work_1700000000000.png'),'fake')
        await tab.setContent(form)
        await tab.evaluate(name=>{
          const addHuman=()=>document.body.insertAdjacentHTML('beforeend','<div role="dialog" style="position:fixed;top:0">请完成人脸识别后继续</div>')
          if(name==='media')document.querySelector('h3').insertAdjacentHTML('beforeend','<svg width="42" height="30"><text y="20">图</text></svg>')
          if(name==='no-stem')document.querySelector('h3').remove()
          if(name==='old-conflict')answer101.value='B'
          if(name==='initial-empty-pair'){
            const template=document.querySelector('.questionLi')
            template.remove()
            for(const id of [101,102]){
              submitFocus.insertAdjacentHTML('beforebegin','<div class="questionLi" data="'+id+'" id="question'+id+'" typename="简答题"><h3 class="mark_name">模拟简答'+id+'</h3><input type="hidden" id="answer'+id+'"><iframe></iframe></div>')
              document.getElementById('answer'+id).value='<p>模拟文本</p>'
              const body=document.getElementById('question'+id).querySelector('iframe').contentDocument.body
              body.contentEditable='true'
              body.innerHTML='<p><br></p>'
            }
          }
          if(name==='old-match')answer101.value='A'
          if(name==='reset-after-fill')window.choose=()=>{actions.push('fill');answer101.value='A';setTimeout(()=>{answer101.value='B'},50)}
          if(name==='warning')popcontent.innerText='您还有未做完的题，确认提交吗？'
          if(name==='changed-at-confirm'||name==='redrawn-at-confirm'||name==='human-at-confirm'){
            const send=window.sendWork
            window.sendWork=e=>{
              send(e)
              if(name==='changed-at-confirm') answer101.value='B'
              if(name==='redrawn-at-confirm') document.querySelector('h3').innerText='另一份试卷'
              if(name==='human-at-confirm') addHuman()
              return false
            }
          }
          if(name==='human-after-confirm')window.accept=()=>{actions.push('confirm');document.body.textContent='提交成功';addHuman()}
          if(name==='slow-dialog'||name==='stale-and-rejected'){
            document.body.insertAdjacentHTML('afterbegin','<p id="oldStatus">作业状态：未提交</p>')
            window.sendWork=e=>{
              e.preventDefault()
              actions.push('submit')
              setTimeout(()=>{
                if(name==='slow-dialog')workpop.style.display='block'
                else oldStatus.innerText='提交失败，请重试'
              },480)
              return false
            }
          }
          if(name==='rejected')window.accept=()=>{actions.push('confirm');document.body.textContent='已提交\n提交失败，请重试'}
        },scenario)
      }else if(url.includes('/work/list?'))await tab.setContent(assignments)
      else if(url.includes('stucoursemiddle'))await tab.setContent('<input id="workEnc" value="0102030405060708">')
      else if(url.includes('i.chaoxing.com/base'))await tab.setContent('欢迎你，练习者')
      else throw Error('unexpected synthetic navigation')
    },
    async evaluate(s){
      if(s==='location.href')return current
      if(s===WORK_STATE&&scenario==='disconnected')throw Error('disconnected')
      if(s==='1'&&scenario==='disconnected')throw Error('disconnected')
      const r=await tab.evaluate(s)
      if(scenario==='changed-before-submit' && r && Number.isInteger(r.blanks) && r.byType)await tab.evaluate(()=>{answer101.value='B'})
      if(s===WORK_STATE&&scenario==='stop-at-confirm'&&r?.pop?.visible)engine.stop(engine.latest().id)
      return r
    },
    async click(x,y){await tab.mouse.click(x,y)}
  }
  const hub={store,async ensurePage(){return {page}},async status(){return {port:9422}}}
  const llm={ready:true,async text({signal}){
    llmCalls++
    assert.ok(!signal.aborted)
    if(scenario==='initial-empty-pair')return {text:JSON.stringify({answers:[0,1].map(i=>({i,text:'模拟文本',confidence:0.98}))})}
    if(scenario==='changed')await tab.locator('h3').evaluate(el=>{el.textContent='题目已变化'})
    if(scenario==='stopped')engine.stop(engine.latest().id)
    if(scenario==='human')await tab.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<div role="dialog" style="position:fixed;top:0">请完成人脸识别</div>'))
    return {text:JSON.stringify({answers:[{i:0,letters:['A'],confidence:scenario==='low'?0.2:0.97}]})}
  }}
  engine=new Engine({store,hub,llm})
  engine.taskCache=cache
  try {
    const scenarios=['confirmed','dry','off','low','changed','stopped','human','stop-at-confirm','disconnected',
      'old-conflict','old-match','initial-empty-pair','reset-after-fill','media','no-stem','changed-before-submit',
      'warning','changed-at-confirm','redrawn-at-confirm','human-at-confirm','human-after-confirm','rejected','slow-dialog','stale-and-rejected']
    for(const name of scenarios){
      store.set('workReports',{}) // Independent synthetic papers share a URL.
      scenario=name;opened=0;llmCalls=0
      const job=engine.start({course,account:'default',kinds:[],solveWorks:true,quizPolicy:'skip',assumeLogin:true,dryRun:name==='dry',autoSubmit:name!=='off'})
      await job.promise
      const actions=await tab.evaluate(()=>window.actions)
      const p=job.progress
      const confirmed=['confirmed','old-match','slow-dialog'].includes(name)
      const sent=['disconnected','stop-at-confirm','warning','changed-at-confirm','redrawn-at-confirm','human-at-confirm'].includes(name)
      const allClicks=['confirmed','rejected','human-after-confirm','slow-dialog'].includes(name)
      const afterFill=['reset-after-fill','changed-before-submit'].includes(name)
      const unreadable=['media','no-stem'].includes(name)
      const expectClicks=allClicks?['fill','submit','confirm']:sent||name==='stale-and-rejected'?['fill','submit']:afterFill?['fill']:name==='old-match'?['submit','confirm']:[]
      const status=name.startsWith('human')?'error':['stopped','stop-at-confirm'].includes(name)?'stopped':'done'
      const trace=job.logs.map(x=>x.ev).join('/')
      assert.equal(job.state,status,name+' '+trace)
      assert.equal(opened,1,name+' '+trace)
      assert.equal(llmCalls>=1,!unreadable,name+' '+trace)
      assert.equal(p.worksPlanned,1,name)
      assert.equal(p.worksSolved,Number(confirmed),name+' '+trace)
      assert.deepEqual(actions,expectClicks,name+' '+trace)
      assert.equal(p.worksFailed,Number(['rejected','stale-and-rejected'].includes(name)),name+' '+trace)
      if(name==='slow-dialog'||name==='stale-and-rejected'){
        const events=job.logs.filter(x=>x.ev==='work-receipt').map(x=>x.signal)
        assert.deepEqual(events,name==='slow-dialog'?['unchanged-unsubmitted','dialog','receipt']:['unchanged-unsubmitted','提交失败'])
        assert.equal(job.logs.filter(x=>x.ev==='work-submit-click').length,1)
        assert.equal(job.logs.filter(x=>x.ev==='work-pop-confirm').length,Number(name==='slow-dialog'))
        assert.equal(job.logs.some(x=>x.ev==='work-submit'&&x.filled?.details),false)
      }
      if(name==='low'){
        assert.equal(job.workRecent[0].status,'draft')
        assert.deepEqual(job.workRecent[0].low,[1])
      }
      assert.equal(p.worksUnconfirmed,Number(sent||name==='human-after-confirm'),name)
      assert.equal(p.worksUnverified,Number(['changed','old-conflict','initial-empty-pair'].includes(name)||afterFill),name)
      if(name==='initial-empty-pair'){
        assert.equal(p.workQuestionsUnverified,2)
        assert.equal(p.worksSkipped,1)
        const end=job.logs.find(e=>e.ev==='end')
        assert.equal(end.workQuestionsUnverified,2)
        assert.equal(end.worksUnverified,1)
        assert.ok(job.workRecent[0].reason.includes('编辑器为空'))
        assert.equal(job.logs.some(e=>e.ev==='work-submit-click'||e.ev==='work-draft-save'),false)
        assert.equal(JSON.stringify(job.logs).includes('模拟文本'),false)
      }
      assert.equal(p.worksUnreadable,Number(unreadable),name)
      if(name==='old-conflict')assert.equal(await tab.inputValue('#answer101'),'B')
      assert.equal(p.skippedLowConfidence,Number(name==='low'),name)
      assert.equal(cache.status().last.deleted,1,name)
      assert.deepEqual(fs.readdirSync(path.join(paths().base,'task-cache')),[],name)
      if(name.startsWith('human'))assert.equal(job.stopReason,'HUMAN_VERIFICATION')
      console.log('work',name,'state',job.state,'actions',actions.length,'confirmed',p.worksSolved,'temp removed',cache.status().last.deleted)
    }
    // Production uses owned tabs for forms and readback. Exercise that branch
    // with the same question count as a long assignment, entirely offline.
    const originalText=llm.text
    for(const variant of ['long-confirmed','list-conflict','closed-confirmed']){
      store.set('workReports',{})
      scenario=variant
      const many=variant==='long-confirmed'
      const count=many?83:1
      let navigations=0,readbacks=0,actions=[],calls=0
      const owned=[]
      llm.text=async({user})=>{
        const slice=JSON.parse(user.split('\n').find(s=>s.startsWith('[{')))
        calls+=slice.length
        return {text:JSON.stringify({answers:slice.map(({i})=>({i,letters:['A'],confidence:0.98}))})}
      }
      hub.openTaskPage=async()=>{
        const t=await ctx.newPage()
        owned.push(t)
        t.on('pageerror',e=>errors.push(e.message))
        let currentUrl=''
        return {page:{
          async goto(u){
            currentUrl=u
            if(u.includes('/work/list?')){
              readbacks++
              await t.setContent(variant==='list-conflict'?assignments:assignments.replaceAll('未交','待批阅').replace(/<li onclick="goTask\(this\)" data="\/work\/mock\?id=7#detail".*?<\/li>/,''))
            }else{
              navigations++
              if(many&&navigations===1)throw Error('CDP 命令超时(14000ms): Page.navigate')
              await t.setContent(form)
              await t.evaluate(count=>{
                const template=document.querySelector('.questionLi')
                for(let i=1;i<count;i++){
                  const q=template.cloneNode(true)
                  q.id='question'+(101+i)
                  q.setAttribute('data',String(101+i))
                  q.querySelector('input').id='answer'+(101+i)
                  q.querySelector('h3').innerText='模拟题目 '+(i+1)
                  document.querySelector('#submitFocus').before(q)
                }
                window.choose=el=>{actions.push('fill');el.closest('.questionLi').querySelector('input').value=el.querySelector('span').innerText}
                document.body.insertAdjacentHTML('afterbegin','<p>状态：未提交</p>')
                window.sendWork=e=>{e.preventDefault();actions.push('submit');setTimeout(()=>workpop.style.display='block',340);return false}
              },count)
            }
          },
          async evaluate(s){
            if(s==='location.href')return currentUrl
            if(variant==='closed-confirmed'&&actions.includes('confirm')&&(s===WORK_STATE||s==='1'))throw Error('closed')
            const r=await t.evaluate(s)
            if(s.includes('popok')&&s.includes('ok.click()'))actions=await t.evaluate(()=>window.actions)
            if(s===WORK_LIST)r.href=currentUrl
            return r
          },
          async close(){await t.close()}
        }}
      }
      const job=engine.start({course,account:'default',kinds:[],solveWorks:true,quizPolicy:'skip',assumeLogin:true,autoSubmit:true})
      await job.promise
      const trace=job.logs.map(x=>[x.ev,x.stage,x.verdict,x.reason]).slice(-20)
      assert.equal(job.state,'done',JSON.stringify(trace))
      assert.equal(calls,count,JSON.stringify(trace))
      assert.equal(navigations,many?2:1)
      assert.equal(readbacks,variant==='list-conflict'?2:1,JSON.stringify(trace))
      assert.deepEqual(actions,[...Array(count).fill('fill'),'submit','confirm'])
      assert.equal(job.progress.worksSolved,Number(variant!=='list-conflict'),JSON.stringify(trace))
      assert.equal(job.progress.worksUnconfirmed,Number(variant==='list-conflict'))
      assert.equal(job.workRecent[0].status,variant==='list-conflict'?'unknown':'confirmed')
      assert.equal(owned.filter(t=>!t.isClosed()).length,Number(variant==='list-conflict'))
      for(const t of owned)if(!t.isClosed())await t.close()
      if(variant==='list-conflict'){
        store.flush()
        // A restart has one writer. Use the byte-identical snapshot in a
        // second sandbox, so its timers cannot overlap the next fixture.
        const restoreFile=path.join(lab,'restart-case.json')
        fs.copyFileSync(paths().stateFile,restoreFile,fs.constants.COPYFILE_EXCL)
        const reloaded=new Store(restoreFile)
        const resumed=new Engine({store:reloaded,hub:{...hub,store:reloaded},llm})
        for(const mode of ['auto','review','inherit']){
          const retry=resumed.start({course,account:'default',kinds:[],solveWorks:true,quizPolicy:'skip',
            assumeLogin:true,workMode:mode,autoSubmit:true})
          await retry.promise
          assert.ok(retry.logs.some(x=>x.ev==='work-held'),mode)
          assert.equal(navigations,1)
          assert.equal(retry.progress.worksSolved,0)
          assert.equal(Object.values(reloaded.get('workReports',{})).flat()[0].status,'unknown')
        }
        assert.equal(reloaded.flush(),true)
        reloaded.dispose()
        assert.equal(store.canRun(true),true)
        console.log('PASS repeated unresolved listing on restart, 3 modes, zero additional opens')
      }
      console.log('separate tabs',variant,'questions',count,'attempts',navigations,'list reads',readbacks,'confirmed',job.progress.worksSolved)
    }
    delete hub.openTaskPage
    llm.text=originalText
    scenario='quiz'
    await tab.setContent(quiz)
    const qctx={checkHuman:requireInteractivePage}
    const q=await fetchQuizHere(page,qctx)
    assert.equal(q.alreadySubmitted,false)
    assert.equal(q.items.length,1)
    assert.equal((await countQuizBlanks(page)).blanks,1)
    assert.equal((await tab.evaluate(QUIZ_CONFIRM)).pending,true)
    const fill=await fillQuiz(page,[{i:0,letters:['A']}],qctx,q.fingerprint)
    assert.equal(fill.ok,true)
    assert.ok(quizFillVerified(fill))
    assert.equal((await countQuizBlanks(page)).blanks,0)
    const submit=await submitQuiz(page,qctx,q.fingerprint,[{i:0,letters:['A']}])
    assert.equal(submit.ok,true,submit.stage)
    assert.deepEqual(await tab.evaluate(()=>[window.attempts,window.accepted,window.unrelated]),[1,1,0])
    const qa=[{i:0,letters:['A']}]
    const old=quiz.replaceAll('type="radio"','type="checkbox"')
    // Use DOM properties to model an existing draft, including delayed resets.
    await tab.setContent(old)
    await tab.locator('input').nth(1).check()
    const previous=await fetchQuizHere(page,qctx)
    const conflict=await fillQuiz(page,qa,qctx,previous.fingerprint)
    assert.equal(conflict.verified,false)
    assert.deepEqual(conflict.mismatch,[0])
    assert.deepEqual(await tab.locator('input').evaluateAll(list=>list.map(el=>el.checked)),[false,true])
    const multi=await fillQuiz(page,[{i:0,letters:['A','B']}],qctx,previous.fingerprint)
    assert.ok(quizFillVerified(multi))
    assert.equal(multi.clicked,1)
    const matched=await fillQuiz(page,[{i:0,letters:['A','B']}],qctx,previous.fingerprint)
    assert.equal(matched.clicked,0)
    assert.ok(quizFillVerified(matched))
    console.log('quiz old draft protected, multiple choice verified, matching answers not toggled')
    await tab.setContent(quiz)
    await tab.locator('input').first().evaluate(el=>el.addEventListener('click',()=>setTimeout(()=>{el.checked=false},80)))
    const reset=await fillQuiz(page,qa,qctx,q.fingerprint)
    assert.equal(reset.verified,false)
    assert.deepEqual(reset.missing,[0])
    assert.equal((await tab.evaluate(quizFillExpr([...qa,...qa]))).ok,false)
    assert.equal(await tab.locator('input:checked').count(),0)
    const fresh=await fetchQuizHere(page,qctx)
    assert.equal(fresh.fingerprint,q.fingerprint)
    await tab.locator('h3').evaluate(el=>el.textContent='已提交后如何查看记录？')
    assert.equal((await tab.evaluate(QUIZ_EXTRACT)).submitted,false)
    assert.equal((await tab.evaluate(QUIZ_STATE)).submitted,false)
    const switched=await fetchQuizHere(page,qctx)
    assert.equal(answerCacheUsable({answers:qa,fingerprint:q.fingerprint,gateMin:.93},switched,.75).ok,false)
    assert.equal((await fillQuiz(page,qa,qctx,q.fingerprint)).reason,'paper-changed')
    await tab.setContent(quiz)
    const rawPlan=attachRawTexts(qa,q.items)
    const refill=await fillQuiz(page,rawPlan,qctx,q.fingerprint)
    assert.ok(quizFillVerified(refill))
    await tab.locator('input').last().check()
    const changed=await submitQuiz(page,qctx,q.fingerprint,rawPlan)
    assert.equal(changed.stage,'answer-changed')
    assert.equal(await tab.evaluate(()=>window.attempts),0)
    console.log('quiz redraw, paper switch, duplicate indices, stale receipt and changed answers blocked')
    await tab.setContent(quiz)
    await tab.locator('input').first().check()
    await tab.locator('button').first().evaluate(el=>el.addEventListener('click',()=>{document.querySelectorAll('input')[1].checked=true}))
    const late=await submitQuiz(page,qctx,q.fingerprint,qa)
    assert.equal(late.stage,'answer-changed')
    assert.equal(late.unconfirmed,true)
    assert.deepEqual(await tab.evaluate(()=>[window.attempts,window.accepted,window.unrelated]),[1,0,0])
    for(const text of ['您有未答题，确认交卷吗？','提交失败，请重试','确认取消提交吗？','确定提交？请完成身份验证']){
      await tab.locator('#confirmSubWin p').evaluate((el,t)=>el.innerText=t,text)
      assert.equal((await tab.evaluate(QUIZ_CONFIRM)).ok,false,text)
    }
    assert.equal(await tab.evaluate(()=>window.accepted),0)
    await tab.setContent(quiz)
    await tab.locator('input').first().check()
    await tab.locator('#confirmSubWin button').evaluate(el=>el.addEventListener('click',()=>document.body.insertAdjacentHTML('beforeend','<div role="dialog">请完成本人验证</div>')))
    await assert.rejects(submitQuiz(page,qctx,q.fingerprint,qa),e=>e.cxStop==='HUMAN_VERIFICATION')
    console.log('quiz confirmation-time changes, unsafe dialogs and post-confirm human verification protected')
    const blanks='<div class="TiMu" data="77"><h3 class="Zy_TItle">【填空题】____和____</h3><input type=text><input type=text></div>'
    await tab.setContent(blanks)
    const textQ=await fetchQuizHere(page,qctx)
    assert.equal((await tab.evaluate(quizFillExpr([{i:0,text:'一项'}]))).ok,false)
    const textPlan=[{i:0,text:'甲；乙'}]
    assert.ok(quizFillVerified(await fillQuizReedit(page,textPlan,qctx,textQ.fingerprint)))
    assert.deepEqual(await tab.locator('input').evaluateAll(els=>els.map(e=>e.value)),['甲','乙'])
    await tab.locator('input').last().fill('旧草稿')
    assert.equal((await tab.evaluate(quizCheckExpr(textPlan,true))).verified,false)
    assert.equal((await tab.evaluate(quizFillExpr(textPlan))).ok,false)
    assert.equal(await tab.locator('input').last().inputValue(),'旧草稿')
    await tab.setContent('<div class="questionLi" data="1"><div class="answerBg"><span data="true">A</span></div><div class="answerBg"><span data="false">B</span></div><input id="answer1" type="hidden" value="false"></div>')
    assert.equal((await tab.evaluate(workCheckExpr(qa))).answered,0)
    assert.equal((await tab.evaluate(workCheckExpr([{i:0,letters:['B']}]))).answered,1)
    await tab.setContent('<button>提交作业</button><p>已提交</p>')
    assert.equal((await tab.evaluate(WORK_STATE)).success,false)
    await tab.setContent('<div class="questionLi" data="1"><h3>已提交</h3></div>')
    assert.equal((await tab.evaluate(WORK_STATE)).success,false)
    await tab.setContent('<div>未<span>提交成功</span></div>')
    assert.equal((await tab.evaluate(WORK_STATE)).success,false)
    await tab.setContent('<div><span>提交</span><strong>成功</strong></div>')
    assert.equal((await tab.evaluate(WORK_STATE)).success,true)
    await tab.setContent(quiz.replace('<div class="Py_answer"></div>','<div class="Py_answer">我的答案：A</div>'))
    assert.equal((await fetchQuizHere(page,qctx)).alreadySubmitted,false)
    await tab.locator('.Py_answer').evaluate(el=>el.hidden=true)
    assert.equal((await tab.evaluate(QUIZ_STATE)).answered,0)
    console.log('multi-blank redo, text draft, hidden true/false values and editable work receipts verified')
    for (const receipt of ['提交成功','提交失败','removed']) {
      await tab.setContent('<p>提交成功</p><div role="dialog">确认交卷？<button onclick="window.foreign++">确定</button></div><iframe></iframe><iframe></iframe>')
      await tab.evaluate(({html,receipt})=>{
        window.foreign=window.local=0
        const [other,frame]=document.querySelectorAll('iframe')
        other.contentDocument.body.innerHTML='<div class="TiMu">其他测验</div><button>提交</button><p>提交失败</p>'
        const d=window.__cxRoot=frame.contentDocument
        d.body.innerHTML=html
        d.querySelector('input').checked=true
        d.querySelector('#confirmSubWin button').onclick=()=>{
          window.local++
          if (receipt==='removed') frame.remove()
          else d.body.textContent=receipt
        }
      },{html:quiz,receipt})
      const paper=await fetchQuizHere(page,qctx)
      const result=await submitQuiz(page,qctx,paper.fingerprint,qa)
      assert.deepEqual(await tab.evaluate(()=>[window.foreign,window.local]),[0,1])
      assert.equal(result.ok,receipt==='提交成功',result.stage)
      if (receipt==='提交失败') assert.equal(result.stage,'rejected')
      if (receipt==='removed') assert.equal(result.unconfirmed,true)
      await tab.evaluate(()=>{delete window.__cxRoot;delete window.__cxSubmitFrame})
    }
    console.log('quiz frame confirmation isolated from parent and siblings, rejected and detached receipts protected')
    for (const kind of ['questionLi','TiMu']) {
      await tab.setContent('<div class="'+kind+'" data="1"><textarea>甲</textarea></div><div class="'+kind+'" data="2"><iframe></iframe></div>')
      await tab.evaluate(()=>{document.querySelector('iframe').contentDocument.body.innerHTML='<div contenteditable=true>旧草稿</div>'})
      const plan=[{i:0,text:'甲'}]
      const result=await tab.evaluate(kind==='TiMu'?quizFillExpr(plan):workCheckExpr(plan,true))
      assert.equal(result.ok,false)
      assert.deepEqual(result.mismatch,[1])
    }
    console.log('partial plans cannot include unrelated rich text drafts')
    let rendered=quiz
    const quizPage={...page,async goto(){await tab.setContent(rendered)}}
    const demo={id:'fixture',course,autoSubmit:false,dryRun:true,minConfidence:.75,quizPolicy:'auto',logs:[],
      logPath:path.join(paths().logs,'fixture.jsonl'),controller:new AbortController(),progress:{quizzesSkipped:0}}
    const dry=()=>engine.solveQuizNode(demo,engine.ctxFor(demo),quizPage,{kid:'22',name:'章节测验'},{idx:0})
    llmCalls=0
    assert.equal((await dry()).k,'quiz-dry')
    assert.equal(llmCalls,1)
    assert.equal(store.get('answers')['101:22:0'].fingerprint,q.fingerprint)
    assert.equal((await dry()).k,'quiz-dry')
    assert.equal(llmCalls,1,'a matching fresh paper can reuse the verified cache')
    rendered=quiz.replace('3 + 4','5 + 2')
    assert.equal((await dry()).k,'quiz-dry')
    assert.equal(llmCalls,2,'a different paper must be analyzed again')
    assert.equal(await tab.evaluate(()=>window.attempts),0)
    console.log('engine dry-run cache round trip: hit on unchanged paper, invalidated on same-size switch')
    await tab.setContent('<iframe id="a"></iframe>')
    await tab.evaluate(()=>{const a=document.querySelector('#a').contentDocument;a.body.innerHTML='<iframe></iframe>';a.querySelector('iframe').contentDocument.body.innerHTML='<div role="dialog" style="position:fixed">请正对摄像头完成验证</div>'})
    await assert.rejects(requireInteractivePage(page),e=>e.cxStop==='HUMAN_VERIFICATION')
    await tab.setContent('<p>'+ '正文'.repeat(800)+'请输入手机短信验证码</p>')
    await assert.rejects(requireInteractivePage(page),e=>e.cxStop==='HUMAN_VERIFICATION')
    await tab.setContent('<div role="dialog">'+ '说明'.repeat(320)+'请拖动滑块完成验证</div>')
    await assert.rejects(requireInteractivePage(page),e=>e.cxStop==='HUMAN_VERIFICATION')
    console.log('late SMS and slider prompts detected in long pages and dialogs')
    assert.deepEqual(errors,[])
    assert.deepEqual(requests,[])
    assert.equal(fs.readFileSync(path.join(root,'package.json'),'utf8'),before)
    console.log('PASS:',scenarios.length+3,'work scenarios, chapter quiz, re-edit and nested verification checks, zero network requests or page errors')
  } finally {
    cache.close();store.dispose();flushLogsSync()
    await ctx.close()
    await browser.close()
  }
}
main().catch(e=>{console.error(e.stack);process.exitCode=1}).finally(()=>fs.rmSync(lab,{recursive:true,force:true}))
