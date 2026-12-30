// Browser-backed runNode with in-memory card pages. All requests either
// match an exact test path and are fulfilled here, or are aborted.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const course={courseid:'101',clazzid:'202',cpi:'303',title:'模拟课程'}
const kp={kid:'404',name:'4.2 独立样本',points:1}
const scenarios=['mixed','after-slot','changed-slot','human','material','review','dry','ambiguous']
const fields=({jobid,type='document',job=true,isPassed=false})=>({jobid,type,job,isPassed,property:{mid:'m-'+jobid,objectid:'o-'+jobid}})
const card=(items,children)=>'<html><body><script>window.mArg={attachments:'+JSON.stringify(items)+'}</script>'+children+'</body></html>'
const frame=(id,kind='pdf')=>'<iframe data-job-id="'+id+'" src="/modules/'+kind+'/'+id+'"></iframe>'
async function run(){
 const {Engine}=await import('../lib/engine.mjs')
 const {cardsUrl}=await import('../lib/chaoxing.mjs')
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 try{
  for(const name of scenarios){
    const ctx=await browser.newContext({offline:true,serviceWorkers:'block'})
    const net=[],errors=[],events=[],opened=[],actions=[]
    let processing=false,reads=0,solves=0,waits=0
    const page=await ctx.newPage()
    await page.exposeFunction('testRecord',action=>actions.push(action))
    page.on('pageerror',e=>errors.push(e.message))
    const scenario=()=>{
      const material=fields({jobid:'ref',type:'file',job:false}),finished=fields({jobid:'past',isPassed:true})
      if(name==='material')return card([material,finished],frame('past')+frame('ref'))
      if(name==='after-slot'||name==='changed-slot')return card([fields({jobid:'v',type:'video'})],frame('v','video'))
      if(name==='human')return card([fields({jobid:'a'})],frame('a')+'<div role="dialog">请完成人脸识别</div>')
      if(name==='dry')return card([fields({jobid:'quiz',type:'workid'})],frame('quiz','work'))
      if(name==='ambiguous')return card([fields({jobid:'a'})],frame('a')+frame('a'))
      const active=fields({jobid:'a',type:'file'})
      if(name==='review')delete active.isPassed
      return card([material,active,finished],frame('past')+frame('a')+frame('ref'))
    }
    await ctx.route('**/*',r=>{
      const url=new URL(r.request().url())
      const num=Number(url.searchParams.get('num'))
      let body=null
      if(url.hostname==='mooc1.chaoxing.com'){
        if(url.pathname==='/mooc-ans/knowledge/cards'&&url.href.split('&t=')[0]===cardsUrl(course,'404',num)){
          opened.push(num)
          const where=name==='mixed'?2:0
          if(num===where){reads++;body=scenario()}else body=card([],num===0?'intro':'')
        }else if(url.pathname==='/modules/video/v'){
          body='<video controls></video><script>window.isUnFinishJob=()=>true;document.onclick=()=>top.testRecord("video")</script>'
        }else if(url.pathname==='/modules/work/quiz'){
          body='<div class="TiMu">sample</div>'
        }else if(url.pathname.startsWith('/modules/pdf/')){
          const id=url.pathname.split('/').pop()
          // Local teaching fixture. A page change is independent of the
          // attachment flag. Only "mixed" receives a synthetic receipt.
          body='<span class="page-num">1 / 2</span><button class="next-page">下一页</button><script>'+
           'document.querySelector("button").onclick=()=>{top.testRecord("'+id+'");document.querySelector("span").textContent="2 / 2";'+
           (name==='mixed'&&id==='a'?'top.mArg.attachments[1].isPassed=true;':'')+'}</script>'
        }
      }
      if(body==null){net.push(url.pathname);return r.abort()}
      return r.fulfill({contentType:'text/html; charset=utf-8',body})
    })
    const proxy={
      async goto(url){await page.goto(url);if(name==='human'&&url.includes('num=0'))assert.match(await page.locator('[role=dialog]').innerText(),/请完成人脸识别/);return true},
      async evaluate(expr){return page.evaluate(expr)},
      async wheel(){actions.push('wheel')},async click(){actions.push('click')},
      async close(){processing=true}
    }
    const store={get:(key,d)=>d}
    const engine=new Engine({hub:{store,openTaskPage:async()=>({page:proxy})},store})
    engine.logLine=(_,x)=>events.push(x)
    engine.solveQuizNode=async()=>{solves++;return {k:'quiz-dry'}}
    engine.acquireVideoSlot=async()=>{
      waits++
      if(name==='after-slot')await page.evaluate(()=>{window.mArg.attachments[0].isPassed=true})
      if(name==='changed-slot')await page.evaluate(()=>{window.mArg.attachments[0].property.objectid='changed'})
      return ()=>{waits--}
    }
    const job={account:'anon',course,kinds:['video','document','quiz'],quizPolicy:'auto',dryRun:true,autoSubmit:false,
      controller:new AbortController(),nodes:{},current:[],quizRetryKids:new Set(),quizzesHandled:new Set(),humanGuard:true,
      progress:{nodesPlanned:1,nodesFailed:0,nodesDone:0,nodesSkipped:0,quizzesSkipped:0,quizzesPlanned:0,videosUnconfirmed:0}}
    const checkpoints=[]
    job.ordinals=new Map([[kp.kid,1]])
    job.onCheckpoint=cp=>{checkpoints.push(structuredClone(cp));return true}
    await engine.runNode(job,engine.ctxFor(job),kp)
    engine.checkpoint(job)
    assert.equal(checkpoints[0].nodes[0][1],'running')
    if(name==='mixed'){
      const {validCheckpoint}=await import('../lib/checkpoints.mjs')
      const cp=checkpoints.at(-1)
      assert.ok(validCheckpoint(cp,job.account,course))
      assert.equal(cp.evidence.length,2)
      assert.equal(cp.nodes[0][1],'done')
      assert.equal(JSON.stringify(cp).includes('o-past'),false)
    }
    const state=job.nodes['404'].state,p=job.progress
    const trace=JSON.stringify([name,state,events.map(e=>[e.ev,e.reason||e.err])])
    assert.equal(waits,0)
    assert.equal(p.nodesFailed,0,trace)
    assert.equal(p.nodesEntered,1);assert.equal(p.nodesActive,0)
    assert.deepEqual(net,[]);assert.deepEqual(errors,[])
    if(name==='mixed'){
      assert.equal(state,'done',trace);assert.equal(p.documentsConfirmed,1)
      assert.equal(p.materialAttachments,1);assert.equal(p.completedAttachments,1)
      assert.deepEqual(actions,['a']);assert.deepEqual(opened,[0,1,2,3,4,2])
    }else if(name==='human'){
      assert.equal(job.stopReason,'HUMAN_VERIFICATION',trace);assert.equal(state,'stopped')
      assert.equal(processing,false);assert.deepEqual(actions,[])
    }else if(name==='material'){
      assert.equal(state,'skipped',trace);assert.equal(reads,1);assert.deepEqual(actions,[])
      assert.equal(p.completedAttachments,1);assert.equal(p.materialAttachments,1)
    }else if(name==='dry'){
      assert.equal(state,'skipped',trace);assert.equal(solves,1);assert.equal(p.nodesDone,0)
      assert.equal(p.quizPreviews,1);assert.deepEqual(actions,[])
    }else if(name==='review'){
      assert.equal(state,'review',trace);assert.equal(p.documentsPending,1)
      assert.equal(p.docsMissingSignal,1);assert.equal(p.nodesDocUnconfirmed,1)
      assert.deepEqual(actions,['a']);assert.equal(reads,3)
    }else if(name==='ambiguous'){
      assert.equal(state,'review',trace);assert.equal(p.documentsPending,1)
      assert.deepEqual(actions,[]);assert.equal(p.nodesUnbound,1)
    }else{
      assert.equal(state,name==='after-slot'?'done':'review',trace)
      assert.equal(p.videosUnconfirmed,name==='after-slot'?0:1)
      assert.equal(events.some(e=>e.ev==='video-activate'),false)
      assert.deepEqual(actions,[])
    }
    console.log('PASS',name,'node',state,'reader turns',actions.length,'external requests',net.length)
    await ctx.close()
  }
 }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
