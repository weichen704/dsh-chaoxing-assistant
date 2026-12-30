import {load,Context,base,service,image,createVisionFiles,LlmClient,visionSession,assert} from './host-fixture.mjs'
const provider='synthetic'
const {LlmRuntime}=await load('dsh-llm')
const root=new Context()
const llm=new LlmRuntime(root)
const {DeepSeekAdapter,resolveAdapterOptions}=await load('dsh-llm-deepseek')
const endpoint='https://sandbox.invalid/anthropic'
const options=resolveAdapterOptions({baseURL:endpoint})
assert.equal(options.baseURL,endpoint)
const messages=[],versions=[]
let mode='file',expectedResponses=0
const testFetch=async (url,init)=>{
  const u=new URL(url)
  assert.equal(u.hostname,'sandbox.invalid')
  assert.ok(u.pathname.endsWith('/messages'))
  assert.equal(init.method,'POST')
  const payload=JSON.parse(init.body)
  assert.equal(payload.model,'deepseek-flash')
  assert.equal(payload.messages.length,1)
  const parts=payload.messages[0].content
  assert.equal(parts.filter(p=>p.type==='image').length,1)
  const source=parts.find(p=>p.type==='image').source
  assert.equal(source.type,mode)
  if(mode==='file')assert.equal(source.file_id,'synthetic-reference')
  else assert.ok(Buffer.from(source.data,'base64').length>50)
  messages.push(source.type)
  const content=JSON.stringify({complete:true,confidence:.97,uncertain:[],...(messages.length%2?{kind:'text',content:'fixture'}:{matches:true})})
  const events=[
    {type:'message_start',message:{id:'offline',usage:{input_tokens:10,output_tokens:0}}},
    {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
    ...[content.slice(0,10),content.slice(10)].map(text=>({type:'content_block_delta',index:0,delta:{type:'text_delta',text}})),
    {type:'content_block_stop',index:0},
    {type:'message_delta',delta:{stop_reason:expectedResponses===5?'max_tokens':'end_turn'},usage:{output_tokens:30}},
    {type:'message_stop'}
  ]
  return new Response(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),{status:200,headers:{'Content-Type':'text/event-stream'}})
}
globalThis.fetch=testFetch
const fakeFiles={ensureUploaded:async(version)=>{
  assert.ok(version.data?.length)
  versions.push(version.data.length)
  if(mode==='base64')throw Error('synthetic file API unavailable')
  return {record:{fileId:'synthetic-reference'}}
}}
const adapter=new DeepSeekAdapter({
 prepareExtensions:async()=>({fields:{},accept:async()=>{}}),options:()=>options,resolveUserId:()=> 'synthetic-local',resolveAuth:async()=>({headers:{}}),
 resolveFiles:()=>fakeFiles,resolveAttachments:()=>service,
})
const drop=llm.registerAdapter([provider],adapter)
const ctx={get:name=>({attachments:service,llm})[name]}
const files=createVisionFiles({base,ctx})
const client=new LlmClient({ctx,provider,model:'deepseek-flash',visionFiles:files})
assert.equal((await client.imageRoute()).model,'deepseek-flash')
for(const m of ['file','base64','truncated']){
 mode=m==='base64'?'base64':'file'
 expectedResponses+=m==='truncated'?1:2
 const read=visionSession({llm:client,store:{get:(k,d)=>d},account:'synthetic',ctx:{}})
 const result=await read({page:{},bytes:image,ext:'png'})
 assert.equal(result?.ok,m!=='truncated',JSON.stringify({reason:result?.error,messages,versions}))
 assert.equal(messages.length,expectedResponses)
 console.log('PASS DeepSeekAdapter (simulated Files + in-memory SSE), path',m,'cumulative messages',messages.length,'vision accepted',result.ok)
}
assert.deepEqual(messages,['file','file','base64','base64','file'])
assert.equal(versions.length,5)
console.log('PASS real LlmRuntime + DeepSeekAdapter + real request image preparation + plugin dual validation, no network transport')
files.close()
drop()
