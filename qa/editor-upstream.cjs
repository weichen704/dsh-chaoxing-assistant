// Optional integration. Point UE_SOURCE at an unpacked fex-team/ueditor source tree.
// Only load local JavaScript in a new offline browser, with no course page or server.
const {chromium}=require('playwright-core')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url')
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'))
const load=n=>import(pathToFileURL(path.join(root,'lib',n+'.mjs')).href)
async function main(){
 const {WORK_EXTRACT,workCheckExpr}=await load('extract'),{paperFingerprint}=await load('submission'),{fillWork,countBlanks,workReadIssue}=await load('work')
 const dir=process.env.UE_SOURCE
 assert.ok(dir && path.isAbsolute(dir),'Set UE_SOURCE to the local UEditor source directory')
 const file=p=>fs.readFileSync(path.join(dir,p),'utf8')
 const sources=Array.from(file('_examples/editor_api.js').matchAll(/'([a-zA-Z0-9_.\/]+\.js)'/g),m=>m[1])
 assert.ok(sources.length>100)
 const script='(function(){\n'+sources.map(p=>file('_src/'+p)).join('\n')+'\n})();\n'+file('lang/zh-cn/zh-cn.js')
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'}),errors=[],blocked=[]
  await ctx.route('**/*',r=>{
    const u=new URL(r.request().url())
    if(u.href==='https://ue.invalid/')return r.fulfill({contentType:'text/html',body:'<p>offline</p>'})
    if(u.hostname==='ue.invalid' && r.request().resourceType()==='stylesheet')return r.fulfill({contentType:'text/css',body:''})
    blocked.push(r.request().resourceType())
    return r.abort()
  })
  const owner=await ctx.newPage()
  await owner.goto('https://ue.invalid/')
  const popup=owner.waitForEvent('popup',{timeout:4000})
  await owner.evaluate(()=>{window.open('about:blank')})
  const page=await popup
  page.on('console',m=>{if(m.type()==='error')console.log('UE error',m.text().slice(0,150))})
  page.on('pageerror',e=>errors.push(e.message))
  // Three real editor instances. Two textarea hosts and a div host with
  // the site's own blur listener and a UE-generated form transport.
  await page.setContent('<form>'+[901,902,903].map((id,i)=>
    '<div class="questionLi" data="'+id+'" typename="简答题"><h3>离线样本'+i+'</h3>'+
    (i===2?'<div id="area903"></div><input type="hidden" id="answer903">':
      '<textarea name="answer'+id+'" id="'+(i?'answer902':'answerEditor901_1')+'"></textarea>')+'</div>').join('')+'</form>')
  await page.addScriptTag({content:script})
  const version=await page.evaluate(async()=>{
    window.editors=[]
    for(const [i,id] of ['answerEditor901_1','answer902','area903'].entries()){
     const ed=UE.getEditor(id,{
      UEDITOR_HOME_URL:'https://ue.invalid/',toolbars:[],iframeCssUrl:'',enableAutoSave:false,serverUrl:'',
      initialFrameWidth:520,initialFrameHeight:100,autoHeightEnabled:false,textarea:'answer'+(901+i)})
     editors.push(ed)
    await Promise.race([new Promise(resolve=>ed.ready(()=>resolve(true))),
      new Promise((_,reject)=>setTimeout(()=>reject(Error('UE init timeout')),3000))])
    }
    editors[2].addListener('blur',()=>{document.getElementById('answer903').value=editors[2].getContent()})
    return UE.version
  })
  const p=['第一行\n第二行','甲 < 乙 & 丙','独立实例三'].map((text,i)=>({i,qid:String(901+i),text}))
  const raw=await page.evaluate(WORK_EXTRACT)
  const fingerprint=paperFingerprint(raw)
  assert.equal(workReadIssue({...raw,fingerprint}),'')
  assert.ok(fingerprint)
  const events=[]
  const result=await fillWork(page,p,{log:e=>events.push(e)},fingerprint)
  console.log('UE',version,'matched',result.answered,'issues',JSON.stringify(result.issues),result.reason||'')
  if(!result.verified)console.log(JSON.stringify(events.slice(-2)),errors)
  assert.equal(result.verified,true)
  assert.equal(result.answered,3)
  assert.equal((await countBlanks(page)).blanks,0)
  assert.equal((await page.evaluate(workCheckExpr(p))).verified,true)
  assert.deepEqual(await page.evaluate(()=>editors.map(e=>e.body.innerText.trim())),p.map(x=>x.text))
  assert.equal(await page.evaluate(()=>Object.keys(UE.instants).length),3)
  assert.ok(await page.evaluate(()=>editors.every(e=>e.textarea.value===e.getContent())))
  assert.equal((await fillWork(page,p,{},fingerprint)).skipped,3)
  await page.evaluate(async()=>{
    const q=document.createElement('div')
    q.className='questionLi'
    q.setAttribute('data','904')
    q.setAttribute('typename','填空题')
    q.innerHTML='<h3>双空示例</h3>'
    document.querySelector('form').append(q)
    for(const i of [1,2]){
      const field=document.createElement('textarea')
      field.id='answerEditor904_'+i
      field.name='answer904_'+i
      q.append(field)
      const ed=UE.getEditor(field.id,{UEDITOR_HOME_URL:'https://ue.invalid/',toolbars:[],iframeCssUrl:'',
        enableAutoSave:false,serverUrl:'',initialFrameWidth:520,initialFrameHeight:100})
      editors.push(ed)
      await Promise.race([new Promise(resolve=>ed.ready(()=>resolve(true))),
        new Promise((_,reject)=>setTimeout(()=>reject(Error('second UE init timeout')),3000))])
    }
  })
  const multi=p.concat({i:3,qid:'904',text:'f(x)；a[0]',texts:['f(x)','a[0]']})
  const first=await page.evaluate(WORK_EXTRACT),current=paperFingerprint(first)
  const more=await fillWork(page,multi,{},current)
  // Only the upstream editor's own empty notification background is auxiliary.
  await page.evaluate(()=>{editors[0].fireEvent('showmessage',{content:'offline',type:'info',keepshow:true})})
  assert.equal(paperFingerprint(await page.evaluate(WORK_EXTRACT)),current)
  await page.evaluate(()=>{
    const layer=document.querySelector('.questionLi .edui-message-body > iframe')
    if(!layer)throw Error('Expected notification layer')
    layer.contentDocument.body.textContent='unexpected'
  })
  assert.notEqual(paperFingerprint(await page.evaluate(WORK_EXTRACT)),current)
  await page.evaluate(()=>{document.querySelector('.questionLi .edui-message-body > iframe').contentDocument.body.textContent=''})
  console.log('PASS UE notification frame recognized, unexpected content blocks')
  assert.equal(more.verified,true,JSON.stringify(more.issues))
  assert.equal(more.answered,4)
  assert.equal(more.skipped,3)
  assert.deepEqual(await page.evaluate(()=>editors.slice(3).map(e=>e.body.innerText.trim())),multi[3].texts)
  assert.ok(await page.evaluate(()=>editors.every(e=>e.textarea.value===e.getContent())))
  await page.evaluate(()=>{editors[4].body.innerHTML='<p><br></p>'})
  const invalid=await page.evaluate(workCheckExpr(multi))
  assert.equal(invalid.verified,false)
  assert.ok(invalid.issues.some(x=>x.number===4&&x.blank===2&&x.code==='empty-editor'))
  assert.equal((await countBlanks(page)).blanks,1)
  console.log('PASS upstream double blank, two synchronized instances, second body wiped and blocked')
  await page.evaluate(()=>{editors[1].body.innerHTML='<p><br></p>'})
  const wipe=await page.evaluate(workCheckExpr(multi))
  assert.equal(wipe.verified,false)
  assert.ok(wipe.issues.some(x=>x.number===2&&x.code==='empty-editor'))
  assert.deepEqual(errors,[])
  assert.deepEqual(blocked,[])
  console.log('PASS upstream UE',version,'three hosts, API/body/form, no duplicate write, empty body blocked, no external requests')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
