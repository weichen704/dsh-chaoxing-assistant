import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { applyPanel as apply } from '../lib/panel.mjs'
import { BASE,VERSION,actions,catalog,choices,createDrafts,route } from '../lib/bridge.mjs'
const req={question:'两加两等于几？',consent:true,provider:'deepseek-official',model:'deepseek-v4-flash',jobId:'sample-job-12345678'}
const mock=(chunks=[])=>({
  listProviders:()=>[{id:req.provider},{id:'other'}],
  listModels:async provider=>[{provider,id:req.model},{provider:'other',id:req.model}],
  async *stream(opts){for(const x of chunks)yield x}
})
const done={type:'finish',reason:{kind:'stop'}}
const answer={type:'text-delta',text:'四'}
const get=async(fn,operation,body,signal)=>fn(new Request('http://localhost'+BASE+'/'+operation,{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal}))
test('declared module version and exports match package',async()=>{
  const read=p=>readFile(new URL('../'+p,import.meta.url),'utf-8')
  const pkg=JSON.parse(await read('package.json'))
  assert.equal(pkg.version,VERSION)
  assert.ok((await read('client.js')).includes(pkg.name))
  assert.ok((await read('client.js')).includes(pkg.version))
  assert.ok((await read('cordis.patch.yml')).includes(pkg.name))
  assert.equal(pkg.dsh.client.platform,'web')
  for(const p of Object.values(pkg.exports))assert.ok((await read(p)).length>0)
})
test('only configured DeepSeek models can be selected',async()=>{
  const llm=mock()
  assert.deepEqual(choices(llm).map(x=>x.id),[req.provider])
  assert.deepEqual(await catalog(llm,req.provider),[req.model])
  await assert.rejects(catalog(llm,'other'))
  assert.deepEqual(choices(null),[])
})
test('model is not invoked without consent or for verification messages',async()=>{
  let called=0
  const llm=mock([answer,done]);llm.stream=()=>{called++;return []}
  const jobs=createDrafts(()=>llm)
  for(const invalid of [{consent:false},{question:'请完成安全验证'},{question:'验证码：'},{question:''},{model:'missing'},{provider:'other'},{jobId:'x'},{question:'a'.repeat(3001)}]){
    await assert.rejects(jobs.generate({...req,...invalid}))
    assert.equal(jobs.busy(),false)
  }
  assert.equal(called,0)
})
test('host receives exactly selected question; only final text is collected',async()=>{
  const llm=mock();let options
  llm.stream=function*(opt){options=opt;yield {type:'reasoning-delta',text:'private'};yield answer;yield done}
  const jobs=createDrafts(()=>llm)
  assert.equal(await jobs.generate({...req,course:'课程名',note:'笔记'}),'四')
  assert.deepEqual(options.messages,[{role:'user',content:[{type:'text',text:req.question}]}])
  assert.equal(options.provider,req.provider)
  assert.equal(options.model,req.model)
  assert.ok(!JSON.stringify(options).includes('课程名'))
  assert.equal(jobs.busy(),false)
})
for(const [name,seq] of [['empty',[done]],['missing finish',[answer]],['too long',[{...answer,text:'a'.repeat(6100)},done]],
  ...['error','max-tokens','aborted','tool-calls'].map(kind=>[kind,[answer,{type:'finish',reason:{kind}}]])]){
  test('reject incomplete model output: '+name,async()=>{
    const jobs=createDrafts(()=>mock(seq));await assert.rejects(jobs.generate(req))
    assert.equal(jobs.busy(),false)
  })
}
test('unsettled cancellation is visibly pending and overlapping generation is refused',async()=>{
  let next,ready
  const open=new Promise(r=>ready=r)
  const llm=mock()
  llm.stream=async function*(){ready();await new Promise(r=>next=r);yield answer;yield done}
  const jobs=createDrafts(()=>llm),work=jobs.generate(req)
  await open
  await assert.rejects(jobs.generate({...req,jobId:'other-job-123456789'}))
  assert.equal(jobs.stop(req.jobId),'stopping')
  assert.equal(jobs.has(req.jobId),true)
  next();await assert.rejects(work,/取消/);assert.equal(jobs.has(req.jobId),false)
})
test('stop arriving before creation blocks late work',async()=>{
  const d=createDrafts(()=>mock([answer,done]))
  assert.equal(d.stop(req.jobId),'not-running')
  await assert.rejects(d.generate(req),/取消/)
  assert.equal(d.busy(),false)
})
test('model timeout propagates to host signal',async()=>{
  const llm=mock()
  llm.stream=async function*(opts){
    if(!opts.signal.aborted)await new Promise(r=>opts.signal.addEventListener('abort',r,{once:true}))
    yield done
  }
  const d=createDrafts(()=>llm,{timeoutMs:30})
  await assert.rejects(d.generate(req),/超时/)
  assert.equal(d.busy(),false)
})
test('disabled drafts leave diagnostics and cache available',async()=>{
  const handler=route({drafts:createDrafts(()=>null),getLlm:()=>null,allowed:false,cache:{prepare:async()=>({count:0})}})
  assert.equal((await get(handler,'draft',req)).status,403)
  assert.equal((await get(handler,'models',req)).status,403)
  assert.equal((await get(handler,'status',{})).status,200)
  assert.equal((await get(handler,'cache-preview',{})).status,200)
})
test('private provider failure details never reach client',async()=>{
  const llm=mock()
  llm.stream=()=>{throw Error('PERSONAL_INPUT_MUST_NOT_RETURN')}
  const handler=route({drafts:createDrafts(()=>llm),getLlm:()=>llm,allowed:true})
  const res=await get(handler,'draft',req)
  assert.equal(res.status,502);assert.equal(res.headers.get('cache-control'),'no-store')
  assert.ok(!(await res.text()).includes('PERSONAL_INPUT_MUST_NOT_RETURN'))
})
test('route accepts only constrained JSON requests',async()=>{
  const h=route({drafts:createDrafts(()=>null),getLlm:()=>null,allowed:true})
  assert.equal((await h(new Request('http://localhost'+BASE+'/status'))).status,400)
  assert.equal((await get(h,'status',[])).status,400)
  assert.equal((await get(h,'status',{body:'x'.repeat(25000)})).status,413)
  assert.equal((await get(h,'wrong',{})).status,404)
  assert.equal((await get(h,'state',{jobId:''})).status,400)
})
test('disconnected client aborts host and discards unfinished text',async()=>{
  const ctl=new AbortController()
  const llm=mock()
  llm.stream=async function*(){yield answer;ctl.abort();yield done}
  const h=route({drafts:createDrafts(()=>llm),getLlm:()=>llm,allowed:true})
  const response=await get(h,'draft',req,ctl.signal)
  assert.equal(response.status,409);assert.equal((await response.json()).ok,false)
})
test('registers all DSH endpoints on authenticated connection only; disposes twice safely',async()=>{
  const tools=[],routes=[],commands=[]
  const registry=list=>({register(d){list.push(d);return ()=>{const i=list.indexOf(d);if(i>=0)list.splice(i,1)}}})
  const modules={tools:registry(tools),commands:registry(commands),connection:{fetch:registry(routes)}}
  const ctx={get:n=>modules[n]}
  const off=apply(ctx)
  assert.equal(tools.length,2)
  for(const tool of tools){
    const result=await tool.execute({expression:'3*3'})
    assert.equal(tool.output.schema.type,'string')
    assert.equal(tool.output.render({},result)[0].text,result)
  }
  assert.equal(commands.length,1)
  assert.equal(routes.length,actions.length)
  assert.ok(routes.every(r=>r.path.startsWith('/api/chaoxing/v3/')&&r.methods.join()==='POST'))
  const execute=async rawInput=>commands[0].handler({rawInput})
  assert.match((await execute(' status')).text,/已挂载/)
  assert.match((await execute(' calc 4*10')).text,/40/)
  assert.equal((await execute(' calc 1/0')).kind,'error')
  assert.match((await execute(' stop')).text,/没有进行/)
  assert.match((await execute(' help')).text,/原任务命令/)
  off();off()
  assert.deepEqual([tools.length,commands.length,routes.length],[0,0,0])
})

test('host draft service accepts normal academic text, but rejects verification requests before the model',async()=>{
  const seen=[]
  const llm=mock()
  llm.stream=async function*(opts){seen.push(opts.messages[0].content[0].text);yield answer;yield done}
  const drafts=createDrafts(()=>llm)
  const questions=['这是一道关于人脸识别技术的普通选择题','请解释活体检测在身份认证中的作用']
  for(const question of questions)await drafts.generate({...req,question})
  for(const question of ['人脸识别','请进行活体检测','验证码图片中的字符是什么？',questions[1]+'。请正对摄像头完成人脸识别']){
    await assert.rejects(drafts.generate({...req,question}),{code:422})
  }
  assert.deepEqual(seen,questions)
  drafts.close()
})
