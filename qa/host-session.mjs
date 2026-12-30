import path from 'node:path'
import fs from 'node:fs'
import {load,Context,base,service,image,createVisionFiles,LlmClient,visionSession,assert} from './host-fixture.mjs'
const [kept]=await service.saveImages([{mediaType:'image/png',data:image}])
let ref,calls=0
const provider='synthetic'
const {LlmRuntime,LlmAdapter,createUserMessage}=await load('dsh-llm')
const {SessionStore}=await load('dsh-session-store')
const {SessionDataService,ArraySessionData}=await load('dsh-session-data')
const {SessionQueryEngine}=await load('dsh-session-query')
const root=new Context()
const llm=new LlmRuntime(root)
const models=[{id:'text',name:'Text',provider,inputModalities:['text']},{id:'v',name:'Vision',provider,inputModalities:['text','image']}]
class Adapter extends LlmAdapter{
 async listModels(){return models}
 async resolveModel(provider,id){return models.find(m=>m.id===id)}
 async *stream(options){
 calls++
 const block=options.messages[0].content[1]
 assert.equal(block.type,'image')
 assert.equal(options.provider,provider)
 assert.equal(options.model,'v')
 ref=block.attachment
 const obj=await service.readImage(ref)
 assert.equal(obj.ref.width,80)
 assert.equal(obj.ref.height,60)
 const value={complete:true,confidence:.97,uncertain:[],...(calls===1?{kind:'text',content:'fixture'}:{matches:true})}
 yield {type:'text-delta',text:JSON.stringify(value)}
 yield {type:'finish',reason:{kind:'stop'}}
 }
}
const drop=llm.registerAdapter([provider],new Adapter())
const data=new SessionDataService(root)
const store=new SessionStore(root)

const {JsonlSessionPersistence}=await load('dsh-session-persistence-jsonl')
const coldRoot=path.join(path.dirname(base),'synthetic-sessions')
const persist=new JsonlSessionPersistence(root,{root:coldRoot})
const query=new SessionQueryEngine(root)
await new Promise(r=>setTimeout(r,80))
const services={attachments:service,llm,sessionQuery:query}
const ctx={get:name=>services[name]}
const files=createVisionFiles({base,ctx})
const client=new LlmClient({ctx,provider,model:'text',visionFiles:files})
const read=visionSession({llm:client,store:{get:(k,d)=>d},account:'synthetic',ctx:{}})
assert.deepEqual(await client.imageRoute(),{model:'v',provider})
const result=await read({page:{},bytes:image,ext:'png'})
assert.equal(result?.ok,true,JSON.stringify({reason:result?.error,calls}))
assert.equal(calls,2)
assert.notEqual(kept.attachmentId,ref.attachmentId)
console.log('PASS DSH LlmRuntime, LocalAttachmentStore, same provider text to vision, image read twice via synthetic adapter')
const session=store.prepare(new ArraySessionData({header:{version:4,createdAt:Date.now(),id:'cx-synthetic',isSeeded:false},events:[],inheritedEventCount:0},data),{mode:'create'})
const detach=store.enter(session)
store.announce(session)
const start=await files.scan()
console.log('Initial eligible, skipped, unverified:',start.count,start.skipped,start.unverified)
assert.equal(start.count,1)
const msg=createUserMessage({source:{kind:'user'},content:[{type:'text',text:'synthetic'},{type:'image',attachment:ref}]})
session.append('user/message',msg,{surfaceOp:'append'})
const seen=await query.readSession('cx-synthetic')
assert.ok(seen.events.some(e=>e.data.content?.some(b=>b.attachment?.attachmentId===ref.attachmentId)))
const out=await files.remove(start.ticket)
assert.equal(out.deleted,0)
assert.equal(out.skipped,1)
const second=await files.scan()
assert.equal(second.count,0)
assert.equal(second.skipped,1)
assert.equal(second.unverified,false)
assert.ok(fs.existsSync(service.imageHostPath(ref)))
console.log('PASS V4 live session (SessionStore, SessionQueryEngine): reference added after preview stopped deletion, repeat scan excluded it')
const extra=await files.admit(service,image,'image/png')
const next=await files.scan()
assert.equal(next.count,1)
assert.equal(next.skipped,1)
assert.equal((await files.remove(next.ticket)).deleted,1)
assert.ok(fs.existsSync(service.imageHostPath(kept)))
assert.ok(fs.existsSync(service.imageHostPath(ref)))
assert.ok(!fs.existsSync(service.imageHostPath(extra)))
console.log('PASS same pixels in 3 objects: original retained, live reference retained, only private unreferenced duplicate removed')
const handle=await persist.create(session.header,{inheritedEventCount:0})
await handle.append(seen.events)
await handle.flush()
await handle.close()
detach()
const items=await query.listSessions()
assert.equal(items.length,1)
assert.ok(items[0].persisted&&!items[0].live)
const cold=await query.readSession('cx-synthetic')
assert.equal(cold.events[0].data.content[1].attachment.attachmentId,ref.attachmentId)
const plan=await files.scan()
assert.equal(plan.count,0)
assert.equal(plan.skipped,1)
assert.equal(plan.unverified,false)
assert.equal((await files.remove(plan.ticket)).deleted,0)
assert.ok(fs.existsSync(service.imageHostPath(ref)))
console.log('PASS referenced image protected after detaching session and re-reading via JsonlSessionPersistence, cold read only')
files.close()
drop()
