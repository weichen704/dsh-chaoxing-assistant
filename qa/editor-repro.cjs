const {chromium}=require('playwright-core')
const path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url')
const {mount,planFor}=require('./editor-fixture.cjs')
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'))
const load=n=>import(pathToFileURL(path.join(root,'lib',n+'.mjs')).href)
async function main(){
 const {WORK_EXTRACT}=await load('extract'),{paperFingerprint}=await load('submission'),{fillWork}=await load('work')
 const baseline=require(path.join(root,'package.json')).version==='3.0.0-rc.8'
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'}),network=[],errors=[]
  await ctx.route('**/*',r=>{network.push(r.request().resourceType());return r.abort()})
  for(const mode of ['misdirected','delayed'])for(const n of [1,83]){
    const page=await ctx.newPage()
    page.on('pageerror',e=>errors.push(e.message))
    await page.evaluate(mount,{mode,n})
    const plan=planFor(n),fingerprint=paperFingerprint(await page.evaluate(WORK_EXTRACT)),events=[]
    const r=await fillWork(page,plan,{log:e=>events.push(e)},fingerprint)
    const stats=await page.evaluate(()=>({guesses,writes}))
    console.log({mode,n,clicked:r.clicked,filled:r.filled,matched:r.answered,issues:r.issues,...stats})
    assert.equal(r.clicked,n===1?0:65)
    assert.equal(r.filled,n===1?1:18)
    assert.equal(r.answered,baseline?(n===1?0:80):n)
    assert.deepEqual(r.issues,baseline?(n===1?[1]:[81,82,83]).map(number=>({number,code:'empty-editor'})):[])
    assert.equal(r.verified,!baseline)
    if(!baseline){
      assert.equal(stats.guesses,0)
      assert.deepEqual(stats.writes,n===1?[1]:[81,82,83])
      assert.doesNotMatch(JSON.stringify(events),/本地合成|离线练习题|customHost|<p>/)
    }
    await page.close()
  }
  assert.deepEqual(network,[]);assert.deepEqual(errors,[])
  console.log('PASS 4 offline A/B scenarios',baseline?'rc.8 reproduced':'fixed')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
