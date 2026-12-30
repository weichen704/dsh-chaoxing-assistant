// Run by the isolated DSH harness test through its own Electron/Node runtime.
import {pathToFileURL} from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import {deflateSync,crc32} from 'node:zlib'
import assert from 'node:assert/strict'
const app=process.env.DSH_DESKTOP_NODE_EXECUTABLE
const profile=process.env.DSH_HOME,base=process.env.CHAOXING_DATA_DIR
assert.ok(path.isAbsolute(profile)&&!profile.split(path.sep).includes('.dsh'))
assert.ok(fs.existsSync(path.join(profile,'.chaoxing-qa-web')))
assert.match(path.relative(profile,base),/^qa-case-[a-zA-Z0-9_-]+[\\/]\.dsh-chaoxing$/)
const repo=path.join(path.dirname(app),'resources','app.asar','dsh','node_modules','@deepseek-ai')
const load=name=>import(pathToFileURL(path.join(repo,name,'lib','index.js')).href)
const {Context}=await load('cordis')
const {LocalAttachmentStore}=await load('dsh-attachment-local')
const pkg=path.join(profile,'profiles',process.env.DSH_QA_PROFILE||'web','node_modules','dsh-chaoxing-assistant','lib')
const {createVisionFiles}=await import(pathToFileURL(path.join(pkg,'host-images.mjs')).href)
const {LlmClient}=await import(pathToFileURL(path.join(pkg,'llm.mjs')).href)
const {visionSession}=await import(pathToFileURL(path.join(pkg,'vision.mjs')).href)
const service=new LocalAttachmentStore(new Context(),{dshHome:profile})
const number=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
function chunk(name,payload){
 const data=Buffer.concat([Buffer.from(name),payload])
 return Buffer.concat([number(payload.length),data,number(crc32(data))])
}
const image=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
 chunk('IHDR',Buffer.concat([number(80),number(60),Buffer.from([8,2,0,0,0])])),
 chunk('IDAT',deflateSync(Buffer.concat(Array.from({length:60},(_,i)=>Buffer.concat([Buffer.from([0]),Buffer.alloc(240,i*4)]))))),
 chunk('IEND',Buffer.alloc(0))])
const [kept]=await service.saveImages([{mediaType:'image/png',data:image}])
let ref,calls=0
const provider='synthetic'
const models=[{id:'v',provider,inputModalities:['text','image']}]
const llm={listModels:async()=>models,async *stream(options){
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
}}
const ctx={get:name=>({attachments:service,llm})[name]}
const files=createVisionFiles({base,ctx})
const client=new LlmClient({ctx,provider,model:'text',visionFiles:files})
const read=visionSession({llm:client,store:{get:(k,d)=>d},account:'synthetic',ctx:{}})
const result=await read({page:{},bytes:image,ext:'png'})
assert.equal(result?.ok,true,JSON.stringify({reason:result?.error,calls}))
assert.equal(calls,2)
assert.notEqual(kept.attachmentId,ref.attachmentId)
assert.equal(fs.readdirSync(path.join(base,'vision-receipts')).length,1)
fs.writeFileSync(path.join(path.dirname(base),'fixture-paths.json'),JSON.stringify({owned:service.imageHostPath(ref),kept:service.imageHostPath(kept)}))
console.log('PASS installed adapter, DSH LocalAttachmentStore, image round-trip, two synthetic responses, original survives')

