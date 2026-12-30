const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const base=fs.mkdtempSync(path.join(os.tmpdir(),'cx-vision-dom-'))
process.env.CHAOXING_DATA_DIR=path.join(base,'.dsh-chaoxing')
process.env.CHAOXING_WORKDIR=path.join(base,'.dsh-chaoxing-tmp')
process.env.CHAOXING_PYDEPS_AUTO='0'
process.env.PYTHONDONTWRITEBYTECODE='1'
async function main(){
 const {fetchWork,workReadIssue}=await import('../lib/work.mjs')
 const {fetchQuizHere}=await import('../lib/quiz.mjs')
 const {verifiedWorkMedia}=await import('../lib/work-media.mjs')
 const {WORK_EXTRACT,QUIZ_EXTRACT}=await import('../lib/extract.mjs')
 const {paperFingerprint}=await import('../lib/submission.mjs')
 const {completePlan}=await import('../lib/work-drafts.mjs')
 const {requireInteractivePage}=await import('../lib/guard.mjs')
 const {LlmClient}=await import('../lib/llm.mjs')
 const {visionSession}=await import('../lib/vision.mjs')
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 try{
  const context=await browser.newContext({offline:true,serviceWorkers:'block'})
  const bad=[],errors=[],logs=[]
  await context.route('**/*',r=>{bad.push(1);return r.abort()})
  const tab=await context.newPage()
  tab.on('pageerror',e=>errors.push(e.message))
  const page={evaluate:e=>tab.evaluate(e)}
  const img=await tab.evaluate(()=>{
    const el=document.createElement('canvas')
    el.width=240;el.height=120
    const c=el.getContext('2d')
    c.fillStyle='white';c.fillRect(0,0,240,120)
    c.strokeRect(12,15,200,80)
    c.strokeRect(44,31,90,42)
    return el.toDataURL('image/png')
  })
  let calls=0,uploads=0,conflict=false
  const model={
    async resolveModelInfo(provider,id){return {provider,id,inputModalities:['image','text']}},
    async *stream(opts){
      calls++
      const [prompt,block]=opts.messages[0].content
      assert.equal(block.type,'image')
      assert.doesNotMatch(prompt.text,/private-question|https?:|data:image/i)
      const r={confidence:.99,complete:true,uncertain:[]}
      if(calls%2===1)Object.assign(r,{kind:'diagram',content:'合成矩形嵌套图，两个独立边框，内框未与外框相连'})
      else r.matches=!conflict
      yield {type:'text-delta',text:JSON.stringify(r)}
      yield {type:'finish',reason:{kind:'stop'}}
    }}
  const attachments={saveImages:async ([o])=>{
   uploads++;assert.ok(o.data.length>100);assert.equal(o.mediaType,'image/png')
   return [{attachmentId:'sha256:'+require('node:crypto').createHash('sha256').update(o.data).digest('hex')}]
  }}
  const ctx={checkHuman:requireInteractivePage,shouldStop:()=>false,log:x=>logs.push(x),python:process.env.CHAOXING_PYTHON}
  const llm=new LlmClient({ctx:{get:key=>({llm:model,attachments})[key]},provider:'offline',model:'synthetic'})
  const reset=()=>{ctx.vision=visionSession({ctx,llm,store:{get:(k,d)=>d},account:'synthetic'})}
  reset()
  const quiz='<div class="TiMu"><h3 class="Zy_TItle">private-question<img src="'+img+'"></h3><ul><li><i>A</i>1</li><li><i>B</i>2</li></ul></div>'
  await tab.setContent(quiz)
  const q=await fetchQuizHere(page,ctx,'1')
  assert.equal(q.imgResolved,1,JSON.stringify([calls,q.images?.[0]?.error,q.images?.[0]?.visionError,q.reason]))
  assert.equal(q.images[0].engine,'host-vision');assert.match(q.items[0].stem,/合成矩形/)
  assert.equal(q.fingerprint,paperFingerprint(await tab.evaluate(QUIZ_EXTRACT)))
  const markup='<div class="questionLi" typename="单选题" data="11" id="question11"><h3 class="mark_name">private-question<img src="'+img+'"></h3>'+
    '<div class="answerBg"><span class="num_option">A</span><p>first<img src="'+img+'"></p></div>'+
    '<div class="answerBg"><span class="num_option">B</span><p>second</p></div><input type="hidden" id="answer11"></div>'
  await tab.setContent(markup)
  const w=await fetchWork(page,ctx)
  assert.equal(workReadIssue(w),'')
  assert.ok(verifiedWorkMedia(w.items[0]))
  assert.equal(verifiedWorkMedia({...w.items[0]}),false)
  assert.match(w.items[0].stem,/合成矩形/)
  assert.match(w.items[0].opts[0].text,/合成矩形/)
  assert.doesNotMatch(w.items[0].opts[1].text,/合成矩形/)
  assert.equal(calls,2);assert.equal(uploads,1)
  const draft=[{i:0,answer:{i:0,qid:'11',letters:['A']}}]
  assert.equal(completePlan(draft,w.items).length,1)
  w.items[0].opts[0].text='changed'
  assert.equal(completePlan(draft,w.items).length,0)
  await tab.locator('h3 img').evaluate(el=>el.remove())
  assert.notEqual(w.fingerprint,paperFingerprint(await tab.evaluate(WORK_EXTRACT)))
  conflict=true;reset()
  const unverified=await fetchWork(page,ctx)
  assert.ok(workReadIssue(unverified))
  assert.equal(calls,4)
  assert.equal(completePlan(draft,unverified.items).length,0)
  assert.doesNotMatch(JSON.stringify(logs),/合成矩形|private-question|iVBOR/)
  assert.deepEqual(bad,[]);assert.deepEqual(errors,[])
  console.log('PASS quiz, work stem and option through vision fallback, 1 admission for 3 appearances, dual review, reject changed evidence and conflicts; zero network')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
