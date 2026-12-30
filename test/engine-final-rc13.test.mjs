import {after,test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as turn} from 'node:timers/promises'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {Engine} from '../lib/engine.mjs'
import {readCatalog,catUrl,cardsUrl} from '../lib/chaoxing.mjs'
import {PAGE_PROBE,CATALOG,CLICK_CHAPTER_TAB} from '../lib/extract.mjs'
import {HUMAN_SCAN_EXPR} from '../lib/guard.mjs'
import {retryScope,retryableRead} from '../lib/automation.mjs'
import {trackDocuments} from '../lib/course-check.mjs'
import {validCheckpoint} from '../lib/checkpoints.mjs'

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cx-engine-final-'))
process.env.CHAOXING_DATA_DIR=path.join(dir,'.dsh-chaoxing')
process.env.CHAOXING_WORKDIR=path.join(dir,'.dsh-chaoxing-tmp')
process.env.CHAOXING_PYDEPS_AUTO='0'
after(()=>fs.rmSync(dir,{recursive:true,force:true}))

const course={courseid:'12001',clazzid:'21001',cpi:'31001',enc:'abcdef1234567890'}
const other={...course,clazzid:'21002'}
const options={account:'synthetic',course,assumeLogin:true,kinds:['document'],dryRun:true,autoSubmit:false,
  solveWorks:true,order:'chapters-first',concurrency:1,maxMinutes:2}
const login='https://passport2.chaoxing.com/login?mock=1'
const pending=(count=1)=>Array.from({length:count},(_,i)=>[String(i+1),1,'synthetic',0,0])
const finished=[['1',0,'synthetic',1,0]]

// Exercise the real login probe, readCatalog (including its legacy fallback),
// Engine.start and scheduler. URLs are strings in memory. There is no CDP,
// browser, model call, or submission. The queue supplies a response per read.
function setup(sequence){
  const data={scans:{},courses:{}},events=[],guards=[],trace=[]
  const store={get:(k,f)=>data[k]??f,set:(k,v)=>{data[k]=structuredClone(v)},touch(){},flush:()=>true}
  let href='about:blank',scenario,read=0
  const page={
    async goto(url){
      href=url
      if(url.includes('/visit/stucoursemiddle')){
        scenario=sequence[read++]??'unexpected'
        trace.push('catalog')
        href=catUrl(course)
        if(scenario==='wrong')href=catUrl(other)
        if(scenario==='login')href=login
        if(scenario==='legacy-login'||scenario==='legacy-wrong')href=url
      }else if(url.includes('/mycourse/studentcourse')){
        trace.push('fallback')
        if(scenario==='legacy-login')href=login
        if(scenario==='legacy-wrong')href=catUrl(other)
      }else if(url.includes('/visit/interaction')){
        trace.push('index')
        return true
      }else return true
      if(scenario instanceof Error)throw scenario
      if(scenario==='timeout')return false
      return true
    },
    async evaluate(expr){
      if(expr==='location.href')return href
      if(expr===PAGE_PROBE)return {href}
      if(expr===HUMAN_SCAN_EXPR)return {url:href,dialogs:scenario==='human'?['请完成人脸识别']:[]}
      if(expr===CLICK_CHAPTER_TAB)return 1
      if(expr===CATALOG)return Array.isArray(scenario)?scenario:finished
      if(href.includes('/visit/interaction'))return [[course.courseid,course.clazzid,course.cpi,'synthetic']]
      return null
    }
  }
  const hub={store,ensurePage:async()=>({page}),status:async()=>({port:0}),
    openTaskPage:async()=>{trace.push('open');throw Error('offline fixture')}}
  const engine=new Engine({store,hub,llm:{ready:true}})
  engine.logLine=(_,e)=>events.push(e)
  engine.onProtect=reason=>guards.push(reason)
  engine.runWorks=async j=>{trace.push('works');j.progress.worksChecked=1}
  const realNode=engine.runNode.bind(engine)
  engine.runNode=async(j,ctx,{kid})=>{
    trace.push('node-'+kid)
    j.nodes[kid]={kid,state:'done',counted:true,ordinal:j.ordinals.get(kid)}
  }
  const run=async opts=>{
    const j=engine.start({...options,...opts})
    assert.ok(j.id,j.text)
    await j.promise
    return j
  }
  return {data,engine,realNode,run,events,guards,trace,page}
}

for(const failure of [Object.assign(Error('CDP 命令超时(9000ms): Page.navigate'),{timeout:true}),
  Error('页面跳转失败(net::ERR_TIMED_OUT)'), 'timeout']){
  test('rc13 chapter refresh recovers once from '+(failure.message||'ready=false')+' before homework',async()=>{
    const x=setup([pending(),failure,finished])
    const j=await x.run()
    assert.equal(j.state,'done',j.error)
    assert.equal(j.outcome,'done')
    assert.equal(j.progress.catalogChecks,1)
    assert.equal(j.progress.pointsNow,0)
    assert.deepEqual(x.trace,['catalog','node-1','catalog','fallback','catalog','works'])
    assert.equal(x.events.filter(e=>e.ev==='catalog-refresh-fail').length,1)
    assert.equal(j.progress.catalogUnavailable,undefined)
  })
}

test('rc13 consecutive refresh transport failures keep chapter debt and run homework exactly once',async()=>{
  const x=setup([pending(),Error('network timeout'),Error('ECONNRESET')])
  const j=await x.run()
  assert.equal(j.state,'done')
  assert.equal(j.outcome,'retryable')
  assert.equal(j.progress.catalogUnavailable,1)
  assert.equal(j.progress.pointsNow,1)
  assert.equal(retryScope(j.progress),'chapters')
  assert.deepEqual(x.trace,['catalog','node-1','catalog','fallback','catalog','fallback','works'])
  assert.deepEqual(x.events.filter(e=>e.ev==='catalog-refresh-fail').map(e=>e.attempt),[1,2])
})

test('rc13 initial catalog transport failure retains homework failure and releases account',async()=>{
  const x=setup([Error('network timeout')])
  x.engine.runWorks=async()=>{x.trace.push('works');throw Error('fixture homework unavailable')}
  const j=await x.run()
  assert.deepEqual(x.trace,['catalog','fallback','works'])
  assert.equal(j.progress.catalogUnavailable,1)
  assert.equal(j.progress.worksFailed,1)
  assert.equal(retryScope(j.progress),'combined')
  assert.equal(j.outcome,'retryable')
  assert.ok(j.endedAt)
  assert.equal(x.engine._busyJobFor(j.account),null)
})

for(const [scenario,guard] of [['wrong','COURSE_SCOPE'],['legacy-wrong','COURSE_SCOPE'],
  ['login','LOGIN_REQUIRED'],['legacy-login','LOGIN_REQUIRED'],['human','HUMAN_VERIFICATION'],
  ['frame','COURSE_SCOPE']]){
  test('rc13 '+scenario+' during refresh stops execution before homework and retry',async()=>{
    const x=setup([pending(),scenario==='frame'?[[...finished[0],catUrl(other)]]:scenario])
    const j=await x.run()
    assert.equal(j.state,'error')
    assert.deepEqual(x.guards,[guard])
    assert.equal(j.stopReason,guard)
    assert.equal(j.controller.signal.aborted,true)
    assert.deepEqual(x.trace,['catalog','node-1','catalog',...(scenario.startsWith('legacy')?['fallback']:[])])
    assert.equal(j.progress.pointsNow,1)
    assert.equal(j.progress.catalogUnavailable,undefined)
  })
}

test('rc13 bounded read retry excludes protection signals even if the message mentions a timeout',async()=>{
  for(const flags of [{code:'COURSE_SCOPE'},{code:'LOGIN'},{cxStop:'PAGE_UNVERIFIED'}])
    assert.equal(retryableRead(Object.assign(Error('network timeout'),flags)),false)
  const x=setup(['wrong'])
  await assert.rejects(readCatalog(x.page,course,{}, {requireScope:true}),{code:'COURSE_SCOPE'})
  assert.deepEqual(x.trace,['catalog'])
})

test('rc13 periodic checkpoint aborts the next node on an identity change',async()=>{
  const x=setup([pending(11),'wrong'])
  const j=await x.run()
  assert.deepEqual(x.guards,['COURSE_SCOPE'])
  assert.equal(j.state,'error')
  assert.deepEqual(x.trace,['catalog',...pending(10).map(r=>'node-'+r[0]),'catalog'])
})

for(const [scenario,reason] of [['wrong','COURSE_SCOPE'],['login','LOGIN_REQUIRED']]){
  test('rc13 '+scenario+' at a periodic checkpoint cancels a busy sibling before waiting for its cleanup',async()=>{
    const x=setup([pending(12),scenario])
    const finish=x.engine.runNode
    let sibling
    x.engine.runNode=async(j,ctx,node)=>{
      if(node.kid!=='1')return finish(j,ctx,node)
      // Node two through eleven finish and trigger a read while this
      // node still owns a slot. Do not block the test on a missing abort.
      await turn()
      sibling={stopped:ctx.shouldStop(),aborted:j.controller.signal.aborted,guards:[...x.guards]}
      if(!sibling.stopped)await finish(j,ctx,node)
    }
    const j=await x.run({concurrency:2})
    assert.deepEqual(sibling,{stopped:true,aborted:true,guards:[reason]})
    assert.deepEqual(x.guards,[reason])
    assert.equal(j.state,'error')
    assert.deepEqual(x.trace,['catalog',...pending(10).map((_,i)=>'node-'+(i+2)),'catalog'])
  })
}

for(const stage of ['initial failure','final reconciliation']){
  test('rc13 '+stage+' never exposes a stale verdict if the last checkpoint fails',async()=>{
    const x=setup(stage==='initial failure'?[Error('network timeout')]:[pending(),finished])
    x.engine.runNode=async j=>{
      j.nodes[1]={kid:'1',state:'review',docOnly:true,ordinal:1}
      j.reviewHolds.add('1')
      trackDocuments(j,'1',0,false,1)
    }
    let failed=false
    const j=await x.run({solveWorks:false,onCheckpoint:cp=>{
      failed=!cp.planned||cp.nodes.some(([,state])=>state==='done')
      return !failed
    }})
    assert.equal(failed,true)
    assert.deepEqual(x.guards,['CHECKPOINT_FAILED'])
    assert.equal(j.state,'error')
    assert.equal(x.engine.snapshot(j).outcome,'error')
    assert.ok(!x.events.some(e=>e.ev==='round-verdict'))
  })
}

test('rc13 a login bounce on the 30s stale check cannot cause a second node visit',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:100000})
  const x=setup([pending(),pending(),'login'])
  x.engine.runNode=async j=>{x.trace.push('retry');j.nodes[1]={kid:'1',state:'retry'}}
  const result=x.run()
  for(let i=0;i<121;i++){await turn();t.mock.timers.tick(250)}
  const j=await result
  assert.equal(j.state,'error')
  assert.equal(j.stopReason,'LOGIN_REQUIRED')
  assert.deepEqual(x.trace,['catalog','retry','catalog','catalog'])
})

test('rc13 work-first transport interruption retains the completed stage, no repeat invocation',async()=>{
  const x=setup([pending(),Error('network'),Error('network')])
  x.engine.runWorks=async j=>{x.trace.push('works');j.progress.worksChecked=j.progress.worksSolved=j.progress.worksPlanned=1}
  const j=await x.run({order:'works-first'})
  assert.equal(j.progress.worksSolved,1)
  assert.equal(j.outcome,'retryable')
  assert.equal(retryScope(j.progress),'chapters')
  assert.deepEqual(x.trace,['works','catalog','node-1','catalog','fallback','catalog','fallback'])
})

for(const fail of ['return false','throw']){
  test('rc13 node-start checkpoint '+fail+' releases in-flight state and resumes from the trusted plan only',async()=>{
    const x=setup([pending(2)])
    x.engine.runNode=x.realNode
    let saved
    const j=await x.run({scanLimit:1,onCheckpoint:cp=>{
      if(!cp.nodes.length){saved=structuredClone(cp);return true}
      if(fail==='throw')throw Error('fixture disk error')
      return false
    }})
    assert.deepEqual(x.trace,['catalog'])
    assert.deepEqual(x.guards,['CHECKPOINT_FAILED'])
    assert.equal(j.state,'error')
    assert.deepEqual(j.current,[])
    assert.equal(j.progress.nodesActive,0)
    assert.equal(j.progress.nodesInterrupted,1)
    assert.equal(j.nodes[1].state,'stopped')
    assert.ok(j.nodes[1].finishedAt)
    assert.ok(validCheckpoint(saved,j.account,course))
    const y=setup([pending(3).reverse(),pending(3)])
    const resumed=await y.run({checkpoint:saved})
    assert.deepEqual(y.trace,['catalog','node-1','catalog','works'])
    assert.equal(resumed.progress.checkpointLoaded,1)
    assert.equal(resumed.progress.nodesDeferred,2)
    assert.equal(resumed.outcome,'partial')
  })
}

test('rc13 late document read retries only after homework, and resolves before the final verdict',async t=>{
  t.mock.timers.enable({apis:['Date'],now:100000})
  const x=setup([pending(),pending()])
  const att={jobid:'synthetic',objectid:'sample',type:'document',role:'required',passed:0}
  const href=cardsUrl(course,'1',0)
  const goto=x.page.goto,evaluate=x.page.evaluate
  let checks=0
  x.page.goto=async url=>{
    if(!url.startsWith(href))return goto(url)
    x.trace.push('late')
    return ++checks===2
  }
  x.page.evaluate=async expr=>checks===2?{href,args:{list:[{...att,passed:1}]}}:evaluate(expr)
  x.engine.runNode=async j=>{
    j.nodes[1]={kid:'1',state:'review',docOnly:true,ordinal:1}
    j.reviewHolds.add('1')
    j.lateDocs=new Map([['d',{kid:'1',num:0,at:Date.now()-20000,expected:[att]}]])
    trackDocuments(j,'1',0,false,1)
  }
  x.engine.runWorks=async()=>{x.trace.push('works');t.mock.timers.tick(5500)}
  const j=await x.run()
  assert.deepEqual(x.trace,['catalog','catalog','late','works','late'])
  assert.equal(j.progress.nodesDone,1)
  assert.equal(j.progress.documentsConfirmed,1)
  assert.equal(j.progress.nodesDocUnconfirmed,0)
  assert.equal(j.outcome,'done')
})

test('rc13 scan with a limited plan and failed tab remains partial, not a completed course',async()=>{
  const x=setup([pending(3)])
  const j=x.engine.startScan({account:'synthetic',course,limit:1,concurrency:8})
  await j.promise
  const snap=x.engine.snapshot(j)
  assert.deepEqual(x.trace,['catalog','open'])
  assert.equal(snap.state,'done')
  assert.equal(snap.outcome,'partial')
  assert.equal(snap.concurrency,3)
  assert.equal(snap.scanSummary.truncated,true)
  assert.equal(snap.scanSummary.partial,true)
  assert.equal(Object.values(x.data.scans)[0].nodes[0].scanError,'offline fixture')
})
