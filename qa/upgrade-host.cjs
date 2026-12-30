const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),net=require('node:net'),{chromium}=require('playwright-core'),assert=require('node:assert/strict')
const save=path.resolve(process.env.CHAOXING_QA_PROOF||fs.mkdtempSync(path.join(require('os').tmpdir(),'cx-dsh-')))
const app=process.env.DSH_QA_APP
const profile=process.env.DSH_HOME
const pkg=path.resolve(path.join(__dirname,'..'))
const manifest=JSON.parse(fs.readFileSync(path.join(pkg,'package.json'),'utf8'))
assert.ok(app&&path.isAbsolute(app)&&profile&&path.isAbsolute(profile),'Use an explicit DSH_QA_APP and isolated DSH_HOME')
assert.ok(!profile.split(path.sep).some(s=>s.toLowerCase()==='.dsh'),'Refusing daily DSH profile')
assert.equal(fs.realpathSync.native(profile),profile)
assert.match(profile,/[\\/]qa-up13-[a-z0-9-]+[\\/]host$/)
const fixture=JSON.parse(fs.readFileSync(path.join(profile,'.upgrade-qa.json'),'utf8'))
assert.equal(fixture.type,'synthetic-only')
assert.ok(['3.0.0-rc.11','3.0.0-rc.12.1'].includes(fixture.from))
assert.equal(manifest.version,'3.0.0-rc.13')
const qaProfile='web'
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const base=profile
const env=Object.fromEntries(Object.entries(process.env).filter(([k,v])=>['WINDIR','SYSTEMROOT','COMSPEC','PATHEXT','PATH','TMP','TEMP','OS','SYSTEMDRIVE','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'].includes(k.toUpperCase())))
Object.assign(env,{USERPROFILE:profile,HOME:profile,LOCALAPPDATA:path.join(profile,'local'),APPDATA:path.join(profile,'roaming'),ELECTRON_RUN_AS_NODE:'1',DSH_HOME:profile,CI:'1',NO_PROXY:'localhost,127.0.0.1',NO_COLOR:'1',DSH_DESKTOP_NODE_EXECUTABLE:app+'/DeepSeek Harness.exe'})
env.CHAOXING_PYDEPS_AUTO='0';env.PNPM_HOME=path.join(path.dirname(profile),'home','local','pnpm');env.npm_config_offline='true';env.npm_config_ignore_scripts='true';env.npm_config_registry='http://127.0.0.1:1/'
const server=net.createServer()
;(async()=>{
 assert.equal(profile,path.join(path.dirname(profile),'host'))
 const legacy=process.env.CHAOXING_DATA_DIR
 assert.equal(path.resolve(legacy),path.join(path.dirname(profile),'.dsh-chaoxing'))
 const seed=path.join(legacy,'state.json'),before=fs.readFileSync(seed)
 const original=JSON.parse(before)
 assert.equal(Object.keys(original.accounts).length,0)
 assert.equal(Object.values(original.workReports)[0][0].status,'unknown')
 assert.equal(original.fixture,'rc13-qa')
 assert.equal(original.auto.phase,'stopped')
 assert.ok(!('manualRestartRequired' in original.auto))
 env.CHAOXING_DATA_DIR=legacy
 env.CHAOXING_WORKDIR=process.env.CHAOXING_WORKDIR
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 const port=server.address().port
 await new Promise(r=>server.close(r))
 const host='http://127.0.0.1:'+port
 const cp=spawn(env.DSH_DESKTOP_NODE_EXECUTABLE,['--expose-internals',app+'/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js','--profile',qaProfile,'--port',String(port),'--no-open','--host','127.0.0.1'],{env,windowsHide:true,stdio:['ignore','pipe','pipe'],cwd:base})
 let output='',browser
 cp.stdout.on('data',d=>output+=d);cp.stderr.on('data',d=>output+=d)
 const errors=[]
 try{
  let launch
  for(let i=0;i<50;i++){
    if(cp.exitCode!==null)break
    const ready=output.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/\?token=[A-Za-z0-9._~%=-]+/)
    if(ready&&new URL(ready[0]).origin===host){launch=ready[0];break}
    await delay(400)
  }
  if(!launch)console.log(output.split('\n').filter(l=>!/token|auth|https?:/i.test(l)).slice(-20).join('\n').slice(-1200)); if(!launch)throw Error('Isolated DSH web host did not finish launching')
  browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
  const p=await browser.newPage({viewport:{width:1410,height:950},locale:'zh-CN'})
  p.setDefaultTimeout(6000)
  let outside=0,courseRequests=0
  await p.route('**/*',r=>{
    const u=new URL(r.request().url())
    if(u.origin===host)return r.continue()
    outside++
    if(/(^|\.)chaoxing\.com$/i.test(u.hostname))courseRequests++
    return r.abort()
  })
  p.on('pageerror',e=>errors.push(e.message.slice(0,150)))
  p.on('console',e=>{if(e.type()==='error'&&/chaoxing|学习通|module.*load/i.test(e.text()))errors.push(e.text().slice(0,150))})
  const responses=[]
  p.on('response',res=>{
    const u=new URL(res.url())
    if(u.origin===host&&u.pathname.startsWith('/api/chaoxing/v3/'))responses.push([u.pathname,res.status()])
  })
  await p.addInitScript(()=>{
    const adding=window.addEventListener.bind(window),removing=window.removeEventListener.bind(window)
    const owned=new Set()
    window.__qaStorageCount=()=>owned.size
    window.addEventListener=function(type,f,...rest){
      if(type==='storage'&&(f?.name==='onStorage'||String(f).includes('e.key')&&String(f).includes('notify')))owned.add(f)
      return adding(type,f,...rest)
    }
    window.removeEventListener=function(type,f,...rest){if(type==='storage')owned.delete(f);return removing(type,f,...rest)}
  })
  await p.goto(launch,{waitUntil:'domcontentloaded',timeout:20000}).catch(()=>{throw Error('Web host navigation failed')})
  launch=null
  const lab=path.dirname(profile)
  const status=()=>p.evaluate(async()=>{
   const data=await fetch('/api/chaoxing/v3/status',{method:'POST',headers:{'content-type':'application/json','x-chaoxing-panel':'3'},body:'{}'})
   const task=await fetch('/api/chaoxing/v3/tasks/snapshot?mode=web',{cache:'no-store'})
   const t=task.ok?(await task.json()).state:null
   return {api:data.ok?(await data.json()).version:data.status,manual:t?.manualRestartRequired,queue:t?.queue?.length,running:t?.running,styles:[...document.querySelectorAll('style[data-chaoxing]')].map(e=>e.dataset.chaoxing),listeners:window.__qaStorageCount(),panel:document.querySelectorAll('.xc3').length}
  })
  const match=txt=>p.getByRole('button',{name:txt,exact:true}).first()
  async function open(){
    if(await match('继续').isVisible())await match('继续').click()
    await delay(650)
    if(!await p.locator('.xc3:visible').count()&&await match('关闭').isVisible())await match('关闭').click()
    await delay(450)
    if(await match('打开右侧边栏').isVisible())await match('打开右侧边栏').click()
    await delay(500)
    if(!await p.getByText('学习通',{exact:true}).first().isVisible()&&await match('新标签页').isVisible())await match('新标签页').click()
    await delay(550)
    if(!await p.locator('.xc3:visible').count())await p.getByText('学习通',{exact:true}).first().click()
    await delay(700)
    const panel=p.locator('.xc3:visible').first()
    await panel.getByRole('navigation',{name:'学习通助手栏目'}).getByText('设置',{exact:true}).click()
    await delay(300)
    const version=await panel.locator('.xc-row small').first().innerText()
    console.log('mounted settings',version)
  }
  const events=()=>fs.existsSync(path.join(lab,'probe.jsonl'))?fs.readFileSync(path.join(lab,'probe.jsonl'),'utf8').trim().split('\n').map(x=>JSON.parse(x)):[]
  const trigger=async(action)=>{
    fs.writeFileSync(path.join(lab,action+'.flag'),'go',{flag:'wx'})
    for(let i=0;i<180;i++){
      await delay(250)
      const rows=events()
      if(rows.some(e=>e.error))throw Error('qa probe failed')
      if(rows.some(e=>e.done===action))return
    }
    throw Error('no response to '+action)
  }
  await delay(3500)
  if(!events().some(e=>e.started)){
    console.log('probe failed to load',output.split('\n').filter(l=>!/token|auth|https?:/i.test(l)&&/probe|failed|error/i.test(l)).slice(-5).map(l=>l.slice(0,170)))
    throw Error('no probe')
  }
  await open()
  const beforeUi=await status()
  console.log('before',JSON.stringify(beforeUi))
  assert.equal(beforeUi.api,fixture.from);assert.equal(beforeUi.manual,fixture.from!=='3.0.0-rc.11')
  assert.deepEqual(beforeUi.styles,[fixture.from])
  assert.equal(beforeUi.running,false)
  assert.equal(beforeUi.listeners,1)
  await trigger('update')
  await delay(3500)
  console.log('after install',JSON.stringify(await status()))
  await open()
  const mid=await status()
  assert.deepEqual(mid.styles,[manifest.version])
  assert.ok(mid.manual&&!mid.running)
  assert.equal(mid.panel,1)
  assert.equal(mid.api,manifest.version)
  if(fixture.from==='3.0.0-rc.12.1')assert.equal(mid.listeners,1)
  const panel=p.locator('.xc3:visible').first()
  const nav=panel.getByRole('navigation',{name:'学习通助手栏目'})
  assert.equal(await nav.getByRole('button').count(),5)
  for(const title of ['任务','课程','草稿','记录','设置']){
    const tab=nav.getByRole('button',{name:title,exact:true})
    await tab.click()
    await delay(250)
    assert.equal(await tab.getAttribute('aria-pressed'),'true')
  }
  await panel.getByText('v'+manifest.version,{exact:true}).waitFor()
  await panel.screenshot({path:path.join(save,'after-upgrade.png')})
  console.log('PASS all five pages after upgrade')
  await p.reload({waitUntil:'domcontentloaded'})
  await delay(3600)
  console.log('fresh document markers',JSON.stringify(await status()))
  const final=await status()
  console.log('after web page reload',JSON.stringify(final))
  assert.equal(final.api,manifest.version);assert.equal(final.manual,true)
  assert.deepEqual(final.styles,[manifest.version])
  assert.equal(final.running,false)
  assert.equal(final.listeners,1)
  for(const action of ['gate','gate2']){
  await trigger(action)
  await delay(2800)
  const settled=await status()
  console.log('after patched plugin off/on',JSON.stringify(settled))
  assert.equal(settled.listeners,1)
  assert.deepEqual(settled.styles,[manifest.version])
  assert.equal(settled.api,manifest.version)
  assert.equal(settled.manual,true)
  assert.equal(settled.running,false)
  }
  console.log('client errors',errors.length,'blocked outside',outside,'course requests',courseRequests)
  assert.equal(courseRequests,0)
  assert.equal(errors.length,0)
  assert.ok(!output.includes('forbidden legacy fixture'))
  assert.deepEqual(fs.readFileSync(seed),before)
  assert.equal(responses.filter(([url])=>url.includes('/tasks/action')).length,0)
  console.log('PASS zero task actions, unchanged synthetic state, client errors',errors.length)
 }catch(e){
  console.log('problem',e.message.replace(/https?:\/\/\S+/g,'[host]').slice(0,800));console.log(e.stack?.split('\n').find(l=>l.includes('dsh-live.cjs:'))?.split('dsh-live.cjs:').at(-1))
  process.exitCode=1
 }finally{
  await browser?.close()
  if(cp.exitCode===null)cp.kill()
  for(let i=0;i<40 && cp.exitCode===null && cp.signalCode===null;i++) await delay(100)
  const exited=cp.exitCode!==null||cp.signalCode!==null
  console.log('isolated server closed',exited)
  if(!exited)process.exitCode=1
  const failed=output.split(/\r?\n/).filter(l=>/chaoxing/i.test(l)&&/error|exception/i.test(l)).length
  console.log('plugin startup errors',failed)
  if(failed)process.exitCode=1
 }
})().catch(e=>{console.error(e.message.slice(0,140));process.exitCode=1})











