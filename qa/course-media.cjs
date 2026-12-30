const assert=require('node:assert/strict')
const {chromium}=require('playwright-core')
async function run(){
 const {CARD_ARGS,FRAMES,QUIZ_EXTRACT,vidNeedExpr,pdfGeoExpr,pdfMetricExpr,vidGeoExpr}=await import('../lib/extract.mjs')
 const {inferMedia}=await import('../lib/card-view.mjs')
 const {bindFrames,documentStatus}=await import('../lib/course-check.mjs')
 const {cardsUrl}=await import('../lib/chaoxing.mjs')
 const {rollDoc}=await import('../lib/actions.mjs')
 const {readerStateExpr}=await import('../lib/reader.mjs')
 const {scanHumanVerification}=await import('../lib/guard.mjs')
 const {paperFingerprint}=await import('../lib/submission.mjs')
 const c={courseid:'11',clazzid:'22',cpi:'33'}
 const url=cardsUrl(c,'4',0)
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'})
  const bad=[],errors=[]
  const html={
    '/mooc-ans/knowledge/cards':'<iframe data=\'{"jobid":"d"}\' src="/shell"></iframe><iframe src="/wrap"></iframe><iframe src="/modules/pdf/a" data=\'{"_jobid":"ref"}\'></iframe>',
    '/shell':'<iframe src="/screen/file"></iframe>',
    '/screen/file':'<div id="img" class="imglook" style="height:1400px">document</div>',
    '/modules/pdf/a':'<b>reference</b>',
    '/wrap':'<iframe data=\'{"jobid":"v"}\' src="/modules/video/1"></iframe>',
    '/modules/video/1':'<video controls></video><script>window.isUnFinishJob=()=>true</script>'
  }
  await ctx.route('**/*',route=>{
    const u=new URL(route.request().url())
    const body=html[u.pathname]
    if(u.hostname!=='mooc1.chaoxing.com'||!body){bad.push(u.pathname);return route.abort()}
    return route.fulfill({body,contentType:'text/html'})
  })
  const p=await ctx.newPage()
  p.on('pageerror',e=>errors.push(e.message))
  await p.goto(url)
  await p.evaluate(()=>{window.attachments=[
   {job:true,jobid:'d',isPassed:false},{type:'video',jobid:'v',job:true,isPassed:false},
   {type:'file',jobid:'ref',job:false,isPassed:false}]})
  const view=await p.evaluate(FRAMES)
  const list=inferMedia((await p.evaluate(CARD_ARGS)).list,view)
  assert.deepEqual(view.ids.pdf,['ref','d'])
  assert.deepEqual(view.ids.vid,['v'])
  assert.deepEqual(list.map(x=>x.type),['document','video','document'])
  const pairs=bindFrames(view.pdf,view.ids.pdf,list.filter(x=>x.type==='document'))
  assert.equal(pairs.length,1);assert.equal(pairs[0].index,3)
  assert.equal(await p.evaluate(vidNeedExpr(0)),'need')
  const a=await p.evaluate(vidGeoExpr(0)),b=await p.evaluate(pdfGeoExpr(3))
  assert.ok(a[0]>b[0]&&a[1]>0)
  assert.ok((await p.evaluate(pdfMetricExpr(3)))[1]>=1400)
  const page={evaluate:expr=>p.evaluate(expr)}
  const probe=()=>documentStatus(page,{},c,'4',0,[list[0]],[0])
  assert.equal((await probe()).passed,false)
  await p.evaluate(()=>{window.attachments[0].isPassed=true})
  assert.equal((await probe()).passed,true)
  console.log('PASS nested reader, file, player, aligned indices, reference exclusion, exact document receipt')
  const writeReader=html=>p.evaluate(body=>{
    const reader=document.querySelector('iframe').contentDocument.querySelector('iframe').contentDocument
    reader.body.innerHTML=body
  },html)
  let actions=0,wheels=0
  const run=()=>rollDoc({...page,wheel:async()=>{wheels++}},3,{beforeAction:async()=>{actions++},gapMs:0,jsGapMs:0,settleMs:0})
  await writeReader('<div class="swiper-container"><span class="page-num">1 / 3</span><button class="swiper-button-next" onclick="const n=this.previousElementSibling;n.textContent=(parseInt(n.textContent)+1)+\' / 3\'">下一页</button></div>')
  const paged=await run()
  assert.equal(paged.atEnd,true,JSON.stringify(paged))
  assert.equal(paged.turns,2);assert.equal(actions,2)
  assert.equal((await run()).turns,0)
  assert.equal(wheels,0)
  await writeReader('<span class="page-num">1 / 6</span><button class="next-page" disabled>下一页</button>')
  assert.equal((await run()).why,'disabled-or-ambiguous')
  assert.equal(actions,2)
  await writeReader('<span class="page-num">1 / 2</span><button class="next-page">提交并继续</button>')
  assert.equal((await run()).atEnd,false)
  assert.equal(actions,2)
  await writeReader('<div id="viewerContainer" style="height:96px;overflow-y:auto"><div style="height:5100px"></div></div>')
  assert.equal((await p.evaluate(readerStateExpr(3))).container,true)
  const scrolled=await run()
  assert.equal(scrolled.atBottom,true,JSON.stringify(scrolled))
  assert.ok(scrolled.jsScrolls>0)
  assert.equal((await run()).k,'already')
  await writeReader('<p>One page</p>')
  const single=await run()
  assert.equal(single.k,'single-page')
  assert.equal(single.wheels,0)
  console.log('PASS 3-page viewer turns twice with readback, disabled and unrelated controls untouched, 5100px scroll container, fit-to-page no wheel')
  await p.setContent('<div class="TiMu"><div class="Zy_TItle">R<sub>1</sub> + ω<sup>2</sup> <math><mfrac><mi>π</mi><msqrt><mi>Δ</mi></msqrt></mfrac></math> <svg width="130" height="80"><line x1="5" y1="40" x2="30" y2="40" stroke="black"/><rect x="30" y="30" width="60" height="20" fill="none" stroke="black"/><line x1="90" y1="40" x2="115" y2="40" stroke="black"/><text x="55" y="20">R1</text></svg></div></div>')
  const raw=await p.evaluate(QUIZ_EXTRACT)
  assert.match(raw.items[0].stem,/R_\(1\).*ω\^\(2\).*π.*√\(Δ\).*矢量图.*R1/)
  assert.equal(raw.items[0].imgs.length,0)
  const before=paperFingerprint(raw)
  await p.locator('line').first().evaluate(el=>el.setAttribute('x1','9'))
  assert.notEqual(paperFingerprint(await p.evaluate(QUIZ_EXTRACT)),before)
  await p.locator('rect').evaluate(el=>el.setAttribute('transform','rotate(10)'))
  await p.locator('.Zy_TItle').evaluate(el=>el.insertAdjacentHTML('beforeend','<canvas></canvas><img data-src="/offline.png"><img>'))
  const blocked=(await p.evaluate(QUIZ_EXTRACT)).items[0].imgs
  assert.equal(blocked.length,4);assert.ok(blocked[2].src.endsWith('/offline.png'))
  await p.setContent('<div></div>')
  await p.evaluate(()=>{
    let parent=document
    for(let i=0;i<8;i++){
      const el=parent.createElement('iframe');parent.body.appendChild(el);parent=el.contentDocument
    }
    for(let i=0;i<25;i++){
      const el=parent.createElement('div');el.setAttribute('role','dialog');el.innerText='课程说明';parent.body.appendChild(el)
    }
    const warning=parent.createElement('div')
    warning.setAttribute('role','alertdialog')
    warning.innerText='请完成身份核验'
    parent.body.appendChild(warning)
  })
  assert.equal((await scanHumanVerification(page)).hit,true)
  console.log('PASS verification dialog inside eight nested frames behind 25 unrelated dialogs')
  assert.deepEqual(bad,[]);assert.deepEqual(errors,[])
  console.log('PASS fraction, radical, subscripts, powers, SVG coordinates, changed wire, unsupported SVG, canvas, deferred IMG, empty source, zero external requests')
 }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
