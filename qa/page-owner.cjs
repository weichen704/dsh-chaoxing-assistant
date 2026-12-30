// Exercise the actual CDP connection and Page implementation against
// one brand-new headless profile. The endpoint comes from that profile.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
async function main(){
  const {Cdp,Page,browserInfo,releaseTaskPage}=await import('../lib/cdp.mjs')
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'owner-qa-'))
  const channel=process.env.DSH_QA_EDGE==='1'?'msedge':'chrome'
  const context=await chromium.launchPersistentContext(profile,{channel,headless:true,serviceWorkers:'block',offline:true,
    args:['--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--disable-background-networking']})
  let cdp,external=0
  try{
    await context.route('**/*',r=>{external++;return r.abort()})
    const [port,endpoint]=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').trim().split(/\r?\n/)
    assert.match(port,/^\d+$/);assert.match(endpoint,/^\/devtools\/browser\/[\da-f-]+$/i)
    const info=await browserInfo(Number(port))
    assert.equal(new URL(info.webSocketDebuggerUrl).pathname,endpoint)
    cdp=await Cdp.connect(Number(port))
    const targets=async()=>new Set((await cdp.send('Target.getTargets')).targetInfos.filter(x=>x.type==='page').map(x=>x.targetId))
    const existing=await context.newPage()
    const session=await context.newCDPSession(existing)
    const id=(await session.send('Target.getTargetInfo')).targetInfo.targetId
    const bound=await Page.create(cdp,{targetId:id,url:''})
    assert.equal(await bound.close(),false)
    assert.ok((await targets()).has(id))
    await session.detach()
    const before=await targets()
    const baseline=cdp._events.size
    const created=new Set()
    for(let i=0;i<40;i++){
      const page=await Page.create(cdp,{newWindow:false})
      assert.ok(!before.has(page.targetId))
      created.add(page.targetId)
      if(i===0)await page.goto('data:text/html,<p>fixture</p>')
      assert.equal(await page.close(),true,'owned tab '+i)
      assert.equal(cdp._events.size,baseline)
    }
    assert.equal(created.size,40)
    const remaining=await targets()
    assert.ok([...created].every(id=>!remaining.has(id)))
    assert.deepEqual(remaining,before)
    const human=await Page.create(cdp,{newWindow:false})
    await human.goto('data:text/html;charset=utf-8,'+encodeURIComponent('<div role="dialog">请完成人脸识别</div>'))
    assert.equal(await human.evaluate('document.body.innerText'),'请完成人脸识别')
    const guard=await import('../lib/guard.mjs')
    assert.equal((await guard.scanHumanVerification(human)).hit,true)
    assert.equal(await human.close(),false)
    assert.ok((await targets()).has(human.targetId))
    const moved=await Page.create(cdp,{newWindow:false})
    await moved.goto('data:text/html,plugin')
    await moved.send('Page.navigate',{url:'data:text/html,other'})
    await new Promise(r=>setTimeout(r,250))
    assert.equal(await moved.close(),false)
    const held=await Page.create(cdp,{newWindow:false})
    await releaseTaskPage(held,true)
    const after=await targets()
    for(const t of [id,moved.targetId,human.targetId,held.targetId])assert.ok(after.has(t))
    assert.equal(cdp._events.size,baseline)
    assert.equal(cdp._pending.size,0)
    assert.equal(external,0)
    console.log(JSON.stringify({channel,version:info.Browser,ownedClosed:40,disappearanceVerified:created.size,borrowedProtected:true,humanProtected:true,
      changedLocationProtected:true,unknownRetained:true,remainingListeners:cdp._events.size-baseline,pending:cdp._pending.size,external}))
  }finally{cdp?.close();await context.close()}
}
main().catch(err=>{console.error(err);process.exitCode=1})
