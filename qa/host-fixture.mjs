// Only the disposable web integration suite imports this fixture.
import {pathToFileURL} from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import {deflateSync,crc32} from 'node:zlib'
import assert from 'node:assert/strict'
const app=process.env.DSH_DESKTOP_NODE_EXECUTABLE
const profile=process.env.DSH_HOME,base=process.env.CHAOXING_DATA_DIR
assert.ok(path.isAbsolute(profile)&&!profile.toLowerCase().split(path.sep).includes('.dsh'))
assert.ok(fs.existsSync(path.join(profile,'.chaoxing-qa-web')))
assert.match(path.relative(profile,base),/^qa-case-[a-zA-Z0-9_-]+[\\/]\.dsh-chaoxing$/)
assert.equal(fs.realpathSync.native(profile),profile)
assert.equal(fs.realpathSync.native(base),base)
assert.equal(fs.readdirSync(base).length,0)
assert.equal(process.env.DSH_QA_PROFILE,'web')
assert.equal(process.env.CHAOXING_PYDEPS_AUTO,'0')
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
export {load,Context,base,service,image,createVisionFiles,LlmClient,visionSession,assert}
