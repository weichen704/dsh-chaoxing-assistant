// Headless, offline playback of an in-memory silent test pattern. The test
// frame's URL is fulfilled locally and no request is sent to any service.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url')
const root=path.resolve(process.argv[2]||path.join(__dirname,'..'))
const load=n=>import(pathToFileURL(path.join(root,'lib',n+'.mjs')).href)
async function main(){
 const {setPlayerRate,rateExpr}=await load('video-rate')
 const {FRAMES}=await load('extract')
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'}),net=[],errors=[]
  await ctx.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.hostname!=='local.invalid'){net.push(1);return route.abort()}
    const body=url.pathname==='/'?'<iframe src="/banner"></iframe><iframe src="/modules/video/1" data=\'{"jobid":"vid-1"}\'></iframe>':
      '<video muted playsinline controls width="240" height="96"></video>'
    return route.fulfill({contentType:'text/html',body})
  })
  const page=await ctx.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto('https://local.invalid/')
  const f=await page.evaluate(FRAMES)
  assert.deepEqual(f.vid,[0]);assert.deepEqual(f.ids.vid,['vid-1'])
  await page.evaluate(async()=>{
    const frame=document.querySelectorAll('iframe')[1]
    const doc=frame.contentDocument
    window.v=doc.querySelector('video')
    const canvas=document.createElement('canvas')
    canvas.width=120;canvas.height=64
    const c=canvas.getContext('2d')
    const stream=canvas.captureStream(24)
    const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'})
    const data=[]
    recorder.ondataavailable=e=>data.push(e.data)
    const end=new Promise(resolve=>recorder.onstop=resolve)
    recorder.start()
    for(let i=0;i<48;i++){
      c.fillStyle='rgb('+i*5+',80,90)'
      c.fillRect(0,0,120,64)
      await new Promise(resolve=>setTimeout(resolve,45))
    }
    recorder.stop()
    await end
    for(const track of stream.getTracks())track.stop()
    v.src=URL.createObjectURL(new Blob(data,{type:'video/webm'}))
    v.loop=true;v.muted=true
    await v.play()
  })
  let r=await setPlayerRate(page,0,1.5)
  assert.equal(r.status,'applied',JSON.stringify(r))
  assert.equal(r.source,'native')
  const timing=await page.evaluate(async()=>{
    const now=performance.now(),before=v.currentTime
    await new Promise(resolve=>setTimeout(resolve,420))
    return {rate:v.playbackRate,ratio:(v.currentTime-before)*1000/(performance.now()-now)}
  })
  assert.equal(timing.rate,1.5);assert.ok(timing.ratio>1.2 && timing.ratio<1.8,JSON.stringify(timing))
  console.log('PASS native silent video 1.5x, measured media/wall time',timing.ratio.toFixed(2))
  await page.evaluate(()=>{const x=v.ownerDocument.createElement('div');x.className='toolTipBox1';x.textContent='未完成任务点前无法拖动或定位进度';v.after(x)})
  assert.equal((await setPlayerRate(page,0,16)).status,'restricted')
  await page.evaluate(()=>{v.ownerDocument.querySelector('.toolTipBox1').remove()})
  const fast=await setPlayerRate(page,0,16)
  assert.equal(fast.status,'applied')
  const sample=await page.evaluate(async()=>{
    let dt=0,wall=0,prev=v.currentTime,stamp=performance.now()
    for(let i=0;i<60;i++){
      await new Promise(resolve=>setTimeout(resolve,10))
      const t=v.currentTime,now=performance.now()
      if(t>prev&&now-stamp<40){dt+=t-prev;wall+=now-stamp}
      prev=t;stamp=now
    }
    return dt*1000/wall
  })
  assert.ok(sample>12&&sample<20,String(sample))
  console.log('PASS explicit 16x, restricted player refused, native clock ratio',sample.toFixed(2))
  await page.evaluate(()=>{
    const doc=v.ownerDocument
    window.changes=0
    v.controls=false;v.playbackRate=1
    const host=doc.createElement('div')
    host.className='video-js'
    doc.body.append(host);host.append(v)
    host.insertAdjacentHTML('beforeend','<div class="vjs-playback-rate"><div class="vjs-menu"><button class="vjs-menu-item" role="menuitemradio"><span class="vjs-menu-item-text">2x</span></button></div></div>')
    window.menu=doc.querySelector('.vjs-playback-rate')
    menu.querySelector('button').onclick=()=>{changes++;v.playbackRate=2}
    return v.play()
  })
  assert.equal((await setPlayerRate(page,0,1.75)).status,'unsupported')
  await page.evaluate(()=>menu.setAttribute('aria-disabled','true'))
  assert.equal((await setPlayerRate(page,0,2)).status,'restricted')
  await page.evaluate(()=>menu.removeAttribute('aria-disabled'))
  let stopped=false
  assert.equal((await setPlayerRate(page,0,2,{beforeAction:async()=>{stopped=true},shouldStop:()=>stopped})).status,'stopped')
  await assert.rejects(setPlayerRate(page,0,2,{beforeAction:async()=>{throw Error('human')}}),/human/)
  assert.equal(await page.evaluate(()=>changes),0)
  r=await setPlayerRate(page,0,2)
  assert.equal(r.status,'applied');assert.equal(r.source,'menu')
  assert.equal(await page.evaluate(()=>changes),1)
  assert.equal((await page.evaluate(rateExpr(0,2))).actual,2)
  await page.evaluate(()=>{v.playbackRate=1;menu.querySelector('button').onclick=()=>{changes++;v.playbackRate=2;setTimeout(()=>{v.playbackRate=1},45)}})
  r=await setPlayerRate(page,0,2)
  assert.equal(r.status,'not-applied')
  assert.equal(r.actual,1)
  assert.equal(await page.evaluate(()=>changes),2)
  assert.equal(await page.evaluate(()=>document.querySelector('iframe').contentDocument.querySelector('video').playbackRate),1)
  assert.deepEqual(net,[]);assert.deepEqual(errors,[])
  console.log('PASS Video.js-style 2x menu, unsupported, disabled, reset, stop, human verification and unrelated iframe preserved')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
