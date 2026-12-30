const fs=require('fs'),path=require('path'),assert=require('assert/strict')
const {chromium}=require('playwright-core')
const es=require('esbuild')
const wd=path.resolve(__dirname,'..')
const dir=path.resolve(process.argv[2]||path.join(__dirname,'..'))
const {version}=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'))
const js=fs.readFileSync(path.join(dir,'client.js'),'utf8')
const pack=es.buildSync({nodePaths:[path.dirname(path.dirname(require.resolve('react/package.json')))],stdin:{resolveDir:wd,contents:`
const React=require('react'),dom=require('react-dom/client')
window.__ModuleLoader__={load(d){
 if(d.id!=='dsh-chaoxing-assistant')throw Error('ID mismatch')
 const api=d.factory(k=>k==='react'?React:null)
 const root=dom.createRoot(document.querySelector('#view'))
 const app={slots:{inject:(name,f)=>f(),register(s,V){window.slot=s;root.render(React.createElement(V));return ()=>root.unmount()}},get(k){if(k==='sidebarRightTabs')return {register(s){window.tab={title:s.title(),kind:s.kind}}}}}
 window.off=api.apply(app)
}}`},bundle:true,define:{'process.env.NODE_ENV':'"production"'},write:false})
const save=path.resolve(process.env.CHAOXING_QA_PROOF||fs.mkdtempSync(path.join(require('os').tmpdir(),'cx-browser-')));fs.mkdirSync(save,{recursive:true})
;(async()=>{
 const b=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 try{
  const p=await b.newPage({viewport:{width:390,height:850},locale:'zh-CN',acceptDownloads:true})
  const errors=[],posts=[],external=[]
  let lag=0,ttl=120000,actionsLag=0,policy=true,scanLag=0,count=3,serviceBusy=false
  let stateOverride={},nextSnapshot,malformedStop=false,partialScan=false
  let reviewFixture
  p.setDefaultTimeout(4000)
  p.on('pageerror',e=>errors.push(e.message))
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,130))})
  await p.route('**/*',async r=>{
    const url=new URL(r.request().url())
    if(url.origin!=='http://127.0.0.1:7744'){external.push(url.origin);return r.abort()}
    if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>html,body,#view{margin:0;height:100%;}</style></head><body><div id="view"></div></body></html>'})
    const msg=r.request().postDataJSON()||{}
    const op=url.pathname.split('/').at(-1)
    posts.push({op,msg})
    let data={}
    if(op==='status')data={version,allowed:true,providers:[{id:'deepseek-official',name:'DeepSeek API'}]}
    if(op==='snapshot')data={state:{phase:'working',running:true,current:{title:'高等数学 · 上册'},elapsedSec:1158,stats:{coursesDone:1,courses:4,nodesDone:12,worksSolved:2,worksPlanned:3,worksUnconfirmed:1,videosUnconfirmed:1,quizzesSolved:4},submissionMode:'自动提交已开启',jobs:[],pydeps:{state:'ready'}},text:'▸ 网页版 · 任务进行中\n▸ 高等数学 · 上册\n  · 正在学习 第三章 微分中值定理\n  · 12 个节点已处理，4 份测验已确认。\n▸ 作业提交待核对 1 份'}
    if(op==='snapshot'){
      Object.assign(data.state,stateOverride)
      if(reviewFixture)data.text=reviewFixture.message
      const hold=nextSnapshot
      nextSnapshot=null
      if(hold)await hold.wait
    }
    if(op==='action'){
      assert.equal(msg.mode,'web')
      if(malformedStop&&msg.action==='stop')return r.fulfill({status:200,contentType:'text/html',body:'<p>empty</p>'})
      if(msg.action==='login'&&actionsLag)await new Promise(r=>setTimeout(r,actionsLag))
      data=msg.action==='work-draft'?{items:[{number:1,score:0.96,stem:'模拟题一',answer:'甲'},{number:2,score:0.62,stem:'模拟题二',answer:'草稿内容'.repeat(60),review:true}]}:{text:msg.action==='stop'?'停止已受理':msg.action==='refresh'?'刚刚刷新的进度':'已执行 '+msg.action}
      if(reviewFixture&&msg.action.startsWith('work-'))data=await reviewFixture.respond(msg)
    }
    if(op==='cache-policy'){
      if('enabled' in msg&&msg.confirmed===true)policy=msg.enabled
      data={enabled:policy,allowed:true,running:serviceBusy,last:{at:Date.now(),deleted:6,bytes:282481,skipped:0}}
    }
    if(op==='cache-preview'){
      if(scanLag)await new Promise(r=>setTimeout(r,scanLag))
      data={hours:msg.hours,ticket:'test-preview',validForMs:ttl,recent:2,skipped:1,count,bytes:count?5125722:0,groups:[132982,4620912,371828].map((n,i)=>({label:String(i),count:count?1:0,bytes:count?n:0}))}
      if(partialScan)Object.assign(data,{limited:true,busyFiles:1,legacyCount:1})
    }
    if(op==='cache-clean')data={deleted:2,skipped:1,bytes:4753894,busyFiles:1}
    if(op==='cache-cancel')data={cancelled:true}
    if(op==='cache-sweep')data={deleted:0,skipped:1,bytes:0,deferred:true}
    if(op==='models')data={models:['deepseek-v4-flash']}
    if(op==='draft'){if(lag)await new Promise(r=>setTimeout(r,lag));data={text:'示例参考结果，仅供离线核对。'}}
    if(['stop','state'].includes(op))data={running:false}
    await r.fulfill({json:{ok:true,...data}}).catch(()=>{})
  })
  const button=name=>p.getByRole('button',{name,exact:true})
  const click=async name=>button(name).click()
  const input=async(label,val)=>p.getByLabel(label,{exact:true}).fill(val)
  async function fits(){
    const bad=await p.evaluate(()=>{
      const selector='.xc3,.xc-body,.xc-box,.xc-hero,.xc-course,.xc-row,nav,.xc-pills,.cx-root,.cx-head,.cx-actions,.cx-controls,.cx-tools,.cx-overview,.cx-course,.cx-row,.cx-console,.care-widget,.care-hero,.care-card,.care-row,.care-actions,.care-controls,.xc-work-options,.xc-work-option,.xc-work-change,.cx-work-mode,.cx-work-list,.cx-work-row,.cx-work-draft,.cx-work-question,.cx-work-answers,.cx-work-confirm,.cx-work-approve'
      const failures=[...document.querySelectorAll(selector)].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1).map(el=>el.className)
      // A wide host can compress implicit grid rows vertically even with no horizontal overflow.
      for(const el of document.querySelectorAll('.cx-head,.cx-controls,.cx-tools,.cx-course,nav')){
        if(el.clientHeight&&el.scrollHeight>el.clientHeight+1)failures.push('height '+el.className)
      }
      for(const el of document.querySelectorAll('.cx-controls .cx-btn')){
        if(!el.clientHeight)continue
        const rect=el.getBoundingClientRect(),frame=el.closest('.cx-controls').getBoundingClientRect()
        if(rect.top<frame.top||rect.bottom>frame.bottom||rect.height<28)failures.push('clipped '+el.innerText)
      }
      return failures
    })
    assert.deepEqual(bad,[])
  }
  async function mount(){
    await p.goto('http://127.0.0.1:7744/');await p.addScriptTag({content:pack.outputFiles[0].text});await p.addScriptTag({content:js})
    await button('已连接').waitFor()
    await p.locator('.cx-foot').getByText('DSH 认证通道',{exact:true}).waitFor()
    assert.equal((await p.evaluate(()=>window.tab)).title,'学习通')
    assert.equal(await p.locator('style[data-chaoxing]').getAttribute('data-chaoxing'),version)
  }
  const shot=async name=>p.screenshot({path:path.join(save,name+'.png')})
  // Only synthetic host responses. No login, external network, model or real submission.
  async function reviewFlow(){
    const start=posts.length
    const sent=action=>posts.slice(start).filter(x=>x.msg.action===action).map(x=>x.msg)
    const policy=mode=>({mode,effective:mode==='inherit'?'preview':mode,busy:false})
    const full={id:'review-1',title:'花材搭配练习',course:'插花艺术 · 模拟课程',at:'2026-12-18T01:05:00Z',
      status:'draft',platform:'未交',count:2,low:[2],reason:'全部题目已有答案，等待你审核后提交。',canSubmit:true}
    const partial={...full,id:'review-2',title:'构图练习',status:'draft',count:1,low:[1],canSubmit:false,
      reason:'部分题目缺少有效答案，已保留本地草稿，未提交。',blockReason:'草稿有缺失或无法核实的答案，请先在原网页核对'}
    const attempts=[]
    const fixture={
      message:'模拟作业 · 两份草稿，尚未提交。',
      async respond(msg){
        if(msg.action==='work-policy'){
          assert.equal(msg.confirmed,true)
          assert.ok(['review','auto','inherit'].includes(msg.policy))
          stateOverride.workPolicy=policy(msg.policy)
          return {workPolicy:stateOverride.workPolicy,text:'作业提交方式已更新。'}
        }
        if(msg.action==='work-draft'){
          if(msg.id===partial.id)return {canSubmit:false,blockReason:partial.blockReason,items:[
            {number:1,score:0,review:true,stem:'简述构图时如何平衡花材。',answer:''}]}
          assert.equal(msg.id,full.id)
          assert.equal(msg.at,full.at)
          return {canSubmit:true,reviewToken:'local-fixture-token',items:[
            {number:1,score:0.95,stem:'哪种色彩搭配属于邻近色？',options:[{letter:'A',text:'红与橙'},{letter:'B',text:'黄与紫'}],answer:'A'},
            {number:2,score:0.62,stem:'简述主花与配花的关系。',answer:'以主花为视觉中心，配花在色彩和体量上衬托主花。',review:true}]}
        }
        assert.equal(msg.action,'work-approve')
        attempts.push(msg)
        await new Promise(done=>setTimeout(done,120))
        // Request accepted is deliberately separate from a later platform receipt.
        return {id:'synthetic-job',text:'正在核对所选作业，请稍候。'}
      }
    }
    reviewFixture=fixture
    stateOverride={phase:'done',running:false,current:null,jobs:[],taskKind:'works',workPolicy:policy('inherit'),
      stats:{worksPlanned:2,worksDrafted:2,worksSkipped:2},submissionMode:'演练模式',nextSubmissionMode:'演练模式',
      workReports:[full,partial]}
    const settings=p.locator('.xc-work-policy')
    const onMode=mode=>settings.locator('[aria-pressed="true"]').filter({hasText:mode}).waitFor()
    const history=p.locator('.cx-work-history')
    const ready=history.locator('.cx-work-row').filter({hasText:full.title})
    const missing=history.locator('.cx-work-row').filter({hasText:partial.title})
    const byName=(box,name)=>box.getByRole('button',{name,exact:true})
    const sizes=async target=>{
      for(const width of [280,345,420,750]){
        await p.setViewportSize({width,height:width===280?510:860})
        await fits()
        await target.click({trial:true})
      }
      await p.setViewportSize({width:420,height:890})
      await target.scrollIntoViewIfNeeded()
    }
    await p.setViewportSize({width:420,height:890})
    await p.emulateMedia({colorScheme:'light',reducedMotion:'reduce'})
    await mount()
    await click('设置作业提交方式')
    await onMode('沿用宿主')
    await click('全部答完后自动提交')
    await settings.getByText(/低置信度答案/).waitFor()
    await sizes(button('确认开启自动提交'))
    await settings.screenshot({path:path.join(save,'work-policy-confirm.png')})
    await byName(settings,'取消').click()
    await onMode('沿用宿主')
    assert.equal(sent('work-policy').length,0)
    await click('全部答完后自动提交')
    await button('确认开启自动提交').evaluate(el=>{el.click();el.click()})
    await onMode('全部答完后自动提交')
    assert.equal(sent('work-policy').length,1)
    assert.equal(sent('work-approve').length,0)
    await mount()
    await p.locator('.cx-work-mode').getByText('全答完自动提交',{exact:true}).waitFor()
    await click('设置')
    await onMode('全部答完后自动提交')
    await p.getByText('已开启 · 仅清理本轮临时文件').waitFor()
    await shot('work-policy-auto')
    await settings.screenshot({path:path.join(save,'work-policy-selected.png')})
    await click('审核后提交')
    await byName(settings,'确认切换').click()
    await onMode('审核后提交')
    assert.deepEqual(sent('work-policy').map(x=>x.policy),['auto','review'])
    assert.equal(sent('work-approve').length,0)
    if(await p.locator('.xc-toast').count())await p.locator('.xc-toast').click()
    await click('草稿')
    assert.equal(await button('审核通过并提交').count(),0)
    await click('去任务页审核网页作业')
    await p.locator('.cx-work-mode').getByText('审核后提交',{exact:true}).waitFor()
    if(await button('关闭提示').count())await click('关闭提示')
    await byName(missing,'查看本地草稿 · 1 题').click()
    await missing.getByText('未取得答案',{exact:true}).waitFor()
    await missing.getByText(partial.blockReason,{exact:true}).waitFor()
    assert.equal(await byName(missing,'审核通过并提交').count(),0)
    await byName(missing,'收起草稿').click()
    await byName(ready,'查看本地草稿 · 2 题').click()
    await ready.getByText(/第 2 题.*待核对.*62%/).waitFor()
    assert.equal(await ready.getByText(/邻近色/).count(),0)
    await byName(ready,'查看全部题目').click()
    await ready.getByText(/红与橙/).waitFor()
    await sizes(button('审核通过并提交'))
    await click('只看待核对')
    await history.evaluate(el=>{el.querySelector('.cx-work-list').scrollTop=0;el.scrollIntoView({block:'center'})})
    await shot('work-draft-review')
    await ready.screenshot({path:path.join(save,'work-review-card.png')})
    await click('审核通过并提交')
    const confirm=ready.locator('.cx-work-confirm')
    await confirm.getByText(full.course+' · '+full.title,{exact:true}).waitFor()
    await confirm.getByText(/全部 2 题.*1 道存疑题/).waitFor()
    await confirm.getByText(/本次确认也会真实交卷/).waitFor()
    await sizes(button('确认提交这份作业'))
    await confirm.evaluate(el=>el.scrollIntoView({block:'center'}))
    await shot('work-draft-confirm')
    await p.setViewportSize({width:420,height:1400})
    await ready.screenshot({path:path.join(save,'work-confirm-card.png')})
    await p.setViewportSize({width:420,height:890})
    await byName(confirm,'取消').click()
    assert.equal(sent('work-approve').length,0)
    await click('审核通过并提交')
    // When a job begins during the confirmation step, the previous consent
    // must be discarded and starting another submission must be disabled.
    stateOverride.workPolicy={...policy('review'),busy:true}
    await click('立即重新连接')
    await ready.getByText('请等任务结束后再提交。',{exact:true}).waitFor()
    assert.equal(await button('确认提交这份作业').count(),0)
    assert.ok(await button('审核通过并提交').isDisabled())
    stateOverride.workPolicy=policy('review')
    await click('立即重新连接')
    await ready.getByText(/下一步会请你确认/).waitFor()
    assert.equal(sent('work-approve').length,0)
    await click('审核通过并提交')
    await button('确认提交这份作业').evaluate(el=>{el.click();el.click()})
    await ready.getByText(/已发起提交/).waitFor()
    assert.equal(sent('work-approve').length,1)
    assert.deepEqual(attempts,[{action:'work-approve',mode:'web',id:full.id,at:full.at,reviewToken:'local-fixture-token',confirmed:true}])
    assert.equal(await ready.getByText('平台待批阅',{exact:true}).count(),0)
    await byName(ready,'收起草稿').click()
    await byName(ready,'查看本地草稿 · 2 题').click()
    await ready.getByText(/第 2 题.*待核对/).waitFor()
    assert.equal(await byName(ready,'审核通过并提交').count(),0)
    stateOverride.workReports=[{...full,status:'confirmed',platform:'待批阅',reason:'列表已确认提交',canSubmit:false,at:'2026-12-18T01:09:00Z'},partial]
    stateOverride.stats={worksPlanned:1,worksSolved:1}
    fixture.message='模拟回执 · 所选作业已提交。'
    await click('立即重新连接')
    await ready.getByText('平台待批阅',{exact:true}).waitFor()
    await ready.getByText('列表已确认提交',{exact:true}).waitFor()
    assert.equal(sent('work-approve').length,1)
    assert.equal(await byName(ready,'审核通过并提交').count(),0)
    await fits()
    assert(!posts.slice(start).some(x=>x.op==='draft'||['focus','start','works','run','scan'].includes(x.msg.action)))
    console.log('PASS: workflow settings cancel, auto, review, blocking incomplete drafts, one reviewed submission, separate receipt, four widths')
    reviewFixture=null
    stateOverride={}
  }
  try{
   await mount();await fits()
   await p.getByText('作业提交待核对 1',{exact:true}).waitFor()
   assert.equal(await p.getByText('桌面版',{exact:false}).count(),0)
   await p.evaluate(()=>localStorage.setItem('chaoxing.mode','desktop'))
   await mount()
   assert.equal(await p.evaluate(()=>localStorage.getItem('chaoxing.mode')),'web')
   await input('目标课程','高等数学 · 上册')
   await p.getByLabel('目标课程').blur()
   await p.waitForTimeout(230)
   await shot('web-task')
   assert.equal(await p.getByRole('progressbar',{name:'课程完成进度'}).getAttribute('aria-valuenow'),'25')
   const reconnect=()=>click('立即重新连接')
   const expectHeading=async text=>p.locator('.cx-head').getByText(text,{exact:true}).waitFor()
   const oldRead=async()=>{
     let release
     const started=p.waitForRequest(r=>r.url().includes('/tasks/snapshot'))
     nextSnapshot={wait:new Promise(resolve=>release=resolve)}
     await reconnect()
     await started
     return async()=>{
       const received=p.waitForResponse(r=>r.url().includes('/tasks/snapshot'))
       release()
       await received
       await p.waitForTimeout(90)
     }
   }
   stateOverride={stats:{coursesDone:1,courses:4,nodesPlanned:129,nodesEntered:86,nodesUnseen:43,nodesActive:2,nodesWaiting:1,nodesRemaining:46,nodesReview:36,nodesRetry:1,nodesDone:6,nodesSkipped:41,pointsFrom:137,pointsTo:132,documentsPending:2,docsMissingSignal:1,materialAttachments:9,requiredAttachments:35,cardReviews:[
      {ordinal:1,section:'5.6',issue:'unpaired',catalog:false,missing:[{card:0,role:'unknown',reason:'missing-pass-flag'}]},
      {ordinal:2,section:'5.8',issue:'',catalog:true,missing:[{card:1,role:'required',reason:'pending'}]},
      {ordinal:3,section:'5.9',issue:'noargs',catalog:false,missing:[]}],quizReview:[
      {ordinal:1,section:'5.6',card:0,frame:0,kind:'image',issues:[{number:2,code:'line-diagram'}]},
      {ordinal:2,section:'5.9',card:1,frame:0,kind:'low',threshold:75,issues:[{number:4,score:40,code:'low'}]}]}}
   await reconnect()
   const summary=p.locator('.cx-head .cx-plan summary')
   await summary.click({timeout:5000})
   assert.match(await p.locator('.cx-head .cx-plan').innerText(),/剩余处理量 46/)
   await p.locator('.cx-evidence > summary').click()
   const ledger=p.locator('.cx-evidence-list')
   assert.equal(await ledger.locator('li').count(),3)
   await p.getByRole('button',{name:'文档 2',exact:true}).click()
   assert.equal(await ledger.locator('li').count(),2)
   assert.match(await ledger.innerText(),/未给出通过标志/)
   await p.getByRole('button',{name:'目录已完 1',exact:true}).click()
   assert.equal(await ledger.locator('li').count(),1)
   await p.getByRole('button',{name:'全部 3',exact:true}).click()
   await fits()
   await p.locator('.cx-evidence').screenshot({path:path.join(save,'card-review.png')})
   await p.locator('.cx-evidence > summary').click()
   await p.locator('.cx-review > summary').click()
   for(const row of await p.locator('.cx-review .cx-plan summary').all())await row.click()
   assert.match(await p.locator('.cx-review').innerText(),/线路或结构图/)
   assert.match(await p.locator('.cx-review').innerText(),/40% \/ 门槛 75%/)
   await fits()
   await shot('review-rc12')
   console.log('PASS rc12 node ledger, remaining and per-question diagram + confidence details')
   stateOverride={}
   await reconnect()
   await p.locator('.cx-review').waitFor({state:'detached'})
   const releaseOld=await oldRead()
   await click('刷新')
   await p.getByText('刚刚刷新的进度',{exact:true}).waitFor()
   await releaseOld()
   assert.equal(await p.locator('.cx-out').innerText(),'刚刚刷新的进度')
   actionsLag=480
   const releaseRunning=await oldRead()
   await click('登录')
   assert(await button('停止').isEnabled())
   assert(await button('确定').isDisabled())
   stateOverride={stopping:true}
   await button('停止').evaluate(el=>{el.click();el.click()})
   await p.getByText('停止已受理',{exact:true}).waitFor()
   await expectHeading('正在停止')
   assert(await button('开始').isDisabled())
   stateOverride={phase:'stopped',running:false,manualRestartRequired:true}
   await reconnect()
   await expectHeading('已停止')
   await releaseRunning()
   await p.waitForTimeout(650)
   assert.equal(await p.locator('.cx-n-text').innerText(),'停止已受理')
   assert.equal(await p.locator('.cx-phase b').innerText(),'已停止')
   assert.equal(posts.filter(x=>x.msg.action==='stop').length,1)
   await p.getByText('不会自动重启',{exact:true}).waitFor()
   malformedStop=true
   await click('停止')
   await p.getByText(/停止」结果未确认/).waitFor()
   malformedStop=false
   await click('关闭提示')
   stateOverride={ok:false};await reconnect()
   await expectHeading('等待重连')
   assert(await button('开始').isDisabled())
   assert(await button('停止').isEnabled())
   stateOverride={phase:'error',running:false,stopReason:'HUMAN_VERIFICATION'}
   await reconnect();await expectHeading('等待人工验证')
   await p.getByText(/请在原网页完成验证/).waitFor()
   stateOverride={phase:'done',running:false,stats:{worksUnreadable:1,quizzesUnverified:2,worksUnverified:1,workQuestionsUnverified:2}}
   await reconnect();await expectHeading('结束 · 待核对')
   await p.getByText('作业内容待核对 1',{exact:true}).waitFor()
   await p.getByText('作业回填待核对 1 份',{exact:true}).waitFor()
   await p.getByText('未核实 2 题',{exact:true}).waitFor()
   await p.getByText('测验回填待核对 2',{exact:true}).waitFor()
   await fits()
   stateOverride={phase:'done',running:false,stats:{discoveryUnverified:2}}
   await reconnect();await expectHeading('结束 · 待核对')
   await p.getByText('课程扫描待核对 2',{exact:true}).waitFor()
   await p.getByText(/目录或作业列表未读全/).waitFor()
   assert.equal(await p.locator('.cx-pill').innerText(),'请核对')
   await fits()
   stateOverride={phase:'done',running:false,jobs:[],submissionMode:'演练模式',nextSubmissionMode:'自动提交已开启',stats:{worksSkipped:1,worksDrafted:1,worksPlanned:1,worksSolved:0},workReports:[
     {id:'test',title:'作业示例',course:'模拟课程',at:'2026-12-17T11:00:00Z',reason:'1 题需复核，已保留本地草稿，未回填或提交',status:'draft',count:2,low:[2],reused:1},
     {id:'testOK',title:'作业示例二',course:'模拟课程',at:'2026-12-17T10:58:00Z',reason:'未收到交卷回执',platform:'待批阅',observedAt:'2026-12-17T11:03:00Z',status:'unknown',low:[]}]}
   await reconnect();await expectHeading('结束 · 待核对')
   for(const tag of ['上轮 · 演练模式','下次 · 自动提交已开启','本地草稿 1'])await p.getByText(tag,{exact:true}).waitFor()
   await p.locator('.cx-work-history summary').click()
   await p.getByText('平台待批阅',{exact:true}).waitFor()
   await p.getByText('此前任务 · 未收到交卷回执',{exact:true}).waitFor()
   await click('查看本地草稿 · 2 题')
   await p.getByText('模拟题二',{exact:true}).waitFor()
   assert.equal(await p.getByText('模拟题一',{exact:true}).count(),0)
   await click('查看全部题目')
   await p.getByText('模拟题一',{exact:true}).waitFor()
   for(const w of [280,420,750]){
     await p.setViewportSize({width:w,height:740});await fits()
     assert.equal(await p.locator('.cx-work-list').evaluate(e=>e.scrollWidth>e.clientWidth+1),false)
   }
   await click('只看待核对');await click('收起草稿')
   stateOverride={jobs:[{state:'need_captcha'}]};await reconnect()
   await p.getByText(/请在学习通原网页/).waitFor()
   assert(await button('确定').isDisabled())
   assert(await button('作业').isDisabled())
   assert(await button('停止').isEnabled())
   stateOverride={phase:'done',running:false};await reconnect()
   await expectHeading('结束 · 待核对')
   stateOverride={taskKind:'works',resumed:true,submissionMode:'演练模式'}
   await reconnect();await expectHeading('处理作业')
   await p.getByText('已恢复队列',{exact:true}).waitFor()
   await p.getByText('演练模式',{exact:true}).waitFor()
   stateOverride={taskKind:'scan',submissionMode:'仅扫描',nextSubmissionMode:'自动提交已开启'}
   await reconnect();await expectHeading('扫描课程')
   assert.equal(await p.locator('.cx-scope b').innerText(),'自动提交已开启')
   await p.getByText('本轮 · 仅扫描',{exact:true}).waitFor()
   assert(!posts.some(x=>['focus','start','works','run','scan'].includes(x.msg.action)))
   stateOverride={};await reconnect();await expectHeading('自动刷课')
   await click('缓存清理 ›')
   const policyToggle=p.getByRole('switch',{name:'任务结束后清理缓存'})
   await p.getByText('已开启 · 仅清理本轮临时文件').waitFor()
   await policyToggle.click();await click('取消')
   assert.equal(policy,true)
   await policyToggle.click();await click('确认关闭')
   await p.getByText('已关闭 · 沿用原有缓存目录').waitFor()
   assert.equal(policy,false)
   await click('任务');await click('设置')
   await p.getByText('已关闭 · 沿用原有缓存目录').waitFor()
   await policyToggle.click();await click('确认开启')
   await p.getByText('已开启 · 仅清理本轮临时文件').waitFor()
   assert.equal(policy,true)
   const agree=p.getByText('已关闭相关任务',{exact:false})
   const action=button('确认清理 3 个文件')
   scanLag=150;partialScan=true
   await button('扫描缓存').evaluate(el=>{el.click();el.click()})
   await action.waitFor()
   await p.getByText(/1 项被占用或权限不足/).waitFor()
   await p.getByText(/1 个文件来自另外配置的旧临时目录/).waitFor()
   await p.getByText(/已达上限/).waitFor()
   partialScan=false
   assert.equal(posts.filter(x=>x.op==='cache-preview').length,1)
   assert(await action.isDisabled())
   await agree.click()
   await p.getByLabel('缓存保留时间').selectOption('168')
   assert.equal(await action.count(),0)
   assert.equal(posts.filter(x=>x.op==='cache-clean').length,0)
   await click('扫描缓存');await action.waitFor()
   assert(await action.isDisabled())
   await click('取消');await p.getByText('已取消预览',{exact:false}).waitFor()
   ttl=1000;scanLag=0
   await click('扫描缓存');await p.getByText(/预览已过期/).waitFor()
   assert.equal(await action.count(),0)
   assert.equal(posts.filter(x=>x.op==='cache-clean').length,0)
   ttl=120000
   await click('扫描缓存');await agree.click()
   await action.evaluate(el=>{el.click();el.click()})
   await p.getByText(/已清理 2 个文件.*跳过 1 个/).waitFor()
   await p.getByText(/1 个文件被占用或无删除权限/).waitFor()
   assert.equal(posts.filter(x=>x.op==='cache-clean').length,1)
   assert.ok(posts.filter(x=>x.op==='cache-cancel').length>=3)
   count=0
   await click('扫描缓存');await p.getByText(/未找到可清理/).waitFor()
   assert.equal(await action.count(),0)
   count=3;serviceBusy=true
   await click('任务');await click('设置')
   await p.getByText(/任务正在运行，退出后/).waitFor()
   assert(await button('扫描缓存').isDisabled())
   serviceBusy=false
   await click('任务');await click('设置')
   await p.getByText('旧缓存维护',{exact:true}).click()
   const legacySwitch=p.getByRole('switch',{name:'学习计时或草稿完成后清旧缓存'})
   await legacySwitch.click();await click('取消')
   assert.equal(await legacySwitch.getAttribute('aria-checked'),'false')
   await legacySwitch.click();await click('确认开启')
   assert.equal(await legacySwitch.getAttribute('aria-checked'),'true')
   await click('课程');await shot('empty')
   await click('添加第一门课程');await input('课程名称','高等数学 · 上册');await input('目标时长（分钟）','120')
   await input('课程链接（可选）','https://www.chaoxing.com/?courseid=456&ref=private')
   await click('保存课程')
   assert(!(await p.locator('.xc-hero a').getAttribute('href')).includes('private'))
   await click('开始计时');await click('暂停');await click('继续')
   await input('学习备注','函数与极限')
   await click('设置');assert(await button('扫描缓存').isDisabled());await click('课程');assert.equal(await p.getByLabel('学习备注').inputValue(),'函数与极限')
   await click('结束并保存');await click('记录')
   await p.getByText('函数与极限',{exact:true}).waitFor()
   assert.equal(await p.locator('.xc-q').count(),1)
   await click('课程');await click('添加课程');await input('课程名称','大学英语');await click('保存课程')
   await click('高等数学 · 上册')
   await mount();await click('课程')
   await click('高等数学 · 上册')
   await click('开始计时');await click('暂停')
   await fits();await shot('focus')
   await click('草稿')
   await input('题目文本','人脸识别')
   assert.equal(await p.getByLabel('题目文本',{exact:true}).inputValue(),'人脸识别')
   await click('拆分并保存')
   await p.getByText(/检测到人工验证提示。请先在原页面处理/).waitFor()
   assert.equal(await button('添加题目').count(),0)
   if(await p.locator('.xc-toast').count())await p.locator('.xc-toast').click()
   await p.getByLabel('题目文本',{exact:true}).press('End')
   await p.keyboard.insertText('技术的基本原理是什么？')
   assert.equal(await p.getByLabel('题目文本',{exact:true}).inputValue(),'人脸识别技术的基本原理是什么？')
   await input('题目文本','1. 这是一道关于人脸识别技术的普通选择题\n2. 请解释活体检测在身份认证中的作用')
   assert.equal(await p.getByText('检测到验证提示，已暂停').count(),0)
   assert.equal(await button('拆分并保存').isEnabled(),true)
   await input('题目文本','请先完成安全验证')
   await p.getByText('检测到验证提示，已暂停').waitFor()
   assert.equal(posts.filter(x=>x.op==='draft').length,0)
   await click('已处理，返回练习')
   await input('题目文本','1. (12+3)×2\n2. 写出极限的定义\n3. 40÷2')
   await click('拆分并保存');await click('离线计算')
   assert.match(await p.getByLabel('参考答案与解析').inputValue(),/30$/)
   await click('标记已复核')
   await click('宿主模型起草')
   await p.getByLabel('宿主服务').selectOption('deepseek-official')
   await p.getByLabel('DeepSeek 模型').selectOption('deepseek-v4-flash')
   assert(await button('生成 1 份草稿').isDisabled())
   await p.getByText('我已检查题目内容',{exact:false}).click()
   await click('生成 1 份草稿')
   await p.getByText(/已生成 1 份草稿/).waitFor()
   assert.equal(posts.filter(x=>x.op==='draft').length,1)
   assert.equal(posts.find(x=>x.op==='draft').msg.question,'2. 写出极限的定义')
   await click('添加题目');await input('题目文本','求导的基本方法有哪些？')
   await click('拆分并保存');await click('宿主模型起草')
   await p.getByText('我已检查题目内容',{exact:false}).click()
   lag=550
   await click('生成 1 份草稿');await click('停止生成')
   await p.getByText(/已确认本批结束/).waitFor()
   await p.waitForTimeout(600)
   assert.equal(await p.getByLabel('参考答案与解析').inputValue(),'')
   await input('参考答案与解析','手动写入的练习笔记')
   await click('任务');await click('草稿')
   assert.equal(await p.getByLabel('参考答案与解析').inputValue(),'手动写入的练习笔记')
   await click('保存修改')
   await click('添加题目');await input('题目文本','尚未保存的题目')
   await click('任务');await click('草稿')
   assert.equal(await p.getByLabel('题目文本').inputValue(),'尚未保存的题目')
   await click('取消')
   await click('标记已复核')
   await click('课程');await click('结束并保存')
   await click('设置')
   assert.ok(posts.some(x=>x.op==='cache-sweep'))
   await p.getByText('旧缓存维护',{exact:true}).click()
   await legacySwitch.click()
   assert.equal(await legacySwitch.getAttribute('aria-checked'),'false')
   const [file]=await Promise.all([p.waitForEvent('download'),click('导出备份')])
   const saved=JSON.parse(fs.readFileSync(await file.path(),'utf8'))
   assert.equal(saved.sessions.length,2);assert.equal(saved.work.length,4)
   assert(saved.work.some(x=>x.answer==='手动写入的练习笔记'&&x.reviewed))
   await click('清空本地数据');await click('确认清空')
   await p.locator('input[type=file]').setInputFiles({name:'study.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(saved))})
   await click('确认恢复')
   await click('草稿');await p.getByText('求导的基本方法有哪些？',{exact:true}).waitFor()
   await click('记录')
   const [hist]=await Promise.all([p.waitForEvent('download'),click('导出 CSV')])
   assert(fs.readFileSync(await hist.path(),'utf8').includes('函数与极限'))
   if(await p.locator('.xc-toast').count())await p.locator('.xc-toast').click()
   for(const scheme of ['light','dark']){
    await p.emulateMedia({colorScheme:scheme,reducedMotion:'reduce'})
    for(const w of [280,345,420,750]){
     await p.setViewportSize({width:w,height:780})
     for(const name of ['草稿','记录','设置','课程','任务']){
       await click(name)
       if(name==='设置'){
         await click('扫描缓存');await action.waitFor()
         if(w===420)await shot('cache-'+scheme)
       }
       if(name==='任务')await shot('task-'+scheme+'-'+w)
       if(w===420&&['课程','草稿','记录'].includes(name))await shot(({课程:'courses',草稿:'drafts',记录:'history'})[name]+'-'+scheme)
       await fits()
     }
    }
   }
   stateOverride={jobs:[{state:'need_captcha'}],current:{title:'很长的课程标题'.repeat(24)},elapsedSec:36001}
   await reconnect();await expectHeading('等待人工验证')
   for(const w of [280,569,570,750]){
     await p.setViewportSize({width:w,height:435})
     await fits()
     for(const name of ['停止','登录','检查','刷新'])await button(name).click({trial:true})
   }
   await reviewFlow()
   await p.setViewportSize({width:380,height:830});await p.emulateMedia({colorScheme:'dark'})
   await mount();await shot('dark')
   await click('草稿');await shot('tasks')
   await p.evaluate(()=>window.off());assert.equal(await p.locator('style[data-chaoxing]').count(),0)
   assert.deepEqual(errors,[]);assert.deepEqual(external,[])
   console.log('PASS: one web-only plugin '+version+', policy, preview, cancel, expiry, repeat-click, busy/limited/partial/empty cleanup, late snapshots and actions, invalid stop response, manual verification, 40 layouts + 4 short-height views, courses, timer, local math, simulated drafts + late stop, CSV + restore, zero external requests')
  }catch(e){await shot('failure'); console.error('Browser errors',errors,'last text',(await p.locator('body').innerText()).slice(0,540));throw e}
 }finally{await b.close()}
})().catch(e=>{console.error(e.message.slice(0,520));console.error(e.stack?.split('\n').filter(l=>l.includes('browser.cjs')).at(-1));process.exitCode=1})
