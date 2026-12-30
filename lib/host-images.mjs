// Manual-only cleanup of DSH LocalAttachmentStore images created by this
// plugin. Unknown layouts and deduplicated or normalized objects are protected.
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {directoryKey} from './cache.mjs'

const hash=b=>createHash('sha256').update(b).digest('hex')
const idPattern=/^[0-9a-f]{64}$/
const noncePattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const format=Buffer.from('89504e470d0a1a0a','hex')
const mark='dsh-chaoxing-vision/1/'
const fault=(code,message)=>Object.assign(Error(message),{safe:true,code})
function checkedFile(file,maxBytes){
  const s=fs.lstatSync(file,{bigint:true})
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.size<=0||s.size>maxBytes||
    path.relative(file,fs.realpathSync.native(file))!=='')throw Error('unverified file')
  return {key:[s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join('-'),bytes:Number(s.size)}
}
function chunk(nonce){
  const body=Buffer.from('cxAg'+mark+nonce,'ascii')
  const data=Buffer.alloc(body.length+8)
  data.writeUInt32BE(body.length-4,0)
  body.copy(data,4)
  let v=0xffffffff
  for(const byte of body){
    v^=byte
    for(let j=0;j<8;j++)v=(v>>>1)^((v&1)?0xedb88320:0)
  }
  data.writeUInt32BE((~v)>>>0,body.length+4)
  return data
}
// Ancillary private PNG chunk. It leaves all decoded pixels unchanged and
// prevents an ordinary user image from sharing this disposable object ID.
export function privatePng(bytes,nonce){
  if(!noncePattern.test(nonce)||bytes.length<45||bytes.length>4194200||!bytes.subarray(0,8).equals(format)||
     bytes.toString('ascii',12,16)!=='IHDR'||bytes.toString('ascii',bytes.length-8,bytes.length-4)!=='IEND')return null
  return Buffer.concat([bytes.subarray(0,-12),chunk(nonce),bytes.subarray(-12)])
}
function hostTarget(service,digest){
  if(!idPattern.test(digest)||!service?.imageHostPath)return null
  const ref={attachmentId:'sha256:'+digest}
  const file=service.imageHostPath(ref)
  if(!file||typeof file!=='string'||!path.isAbsolute(file)||file!==path.resolve(file))return null
  const dir=path.dirname(file),objects=path.dirname(dir),version=path.dirname(objects),base=path.dirname(version)
  if(path.basename(base)!=='attachments'||path.basename(version)!=='v1'||path.basename(objects)!=='objects'||
      path.basename(dir)!==digest.slice(0,2)||path.basename(file)!==digest)return null
  if(service.root&&path.relative(service.root,version)!=='')return null
  const chain=[base,version,objects,dir].map(directoryKey)
  return {file,chain}
}
function privateArea(base,create=false){
  const dir=path.join(base,'vision-receipts')
  if(!directoryKey(base))throw Error('unverified data folder')
  if(create&&!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700})
  if(!directoryKey(dir))throw Error('unverified ledger')
  return dir
}
function safeGet(ctx,key){
  try{return ctx.get(key)}catch{return null}
}
function check(service,entry){
  const {digest,nonce,chain,key}=entry
  const target=hostTarget(service,digest)
  if(!target||!noncePattern.test(nonce)||!target.chain.every(Boolean)||target.chain.join('/')!==chain)throw Error()
  const info=checkedFile(target.file,4194304)
  if(info.key!==key)throw Error()
  const content=fs.readFileSync(target.file)
  const stamp=chunk(nonce)
  if(hash(content)!==digest||!content.subarray(-12-stamp.length,-12).equals(stamp))throw Error()
  return {...info,file:target.file}
}

// Query only during an explicit host-image preview and confirmation.
// Check attachment IDs in memory. Never return or log session contents.
async function usedBySessions(ctx,candidates,active){
  const query=safeGet(ctx,'sessionQuery')
  if(!query?.listSessions||!query.readSession)return null
  try{
    const list=await query.listSessions()
    if(!Array.isArray(list))return null
    const found=new Set()
    const start=Date.now()
    for(const item of list){
      if(active()||Date.now()-start>=18000||!item?.header?.id)return null
      const snapshot=await query.readSession(item.header.id)
      if(!Array.isArray(snapshot?.events))return null
      const stack=[snapshot.events],seen=new WeakSet()
      while(stack.length){
        const obj=stack.pop()
        if(!obj||typeof obj!=='object'||seen.has(obj))continue
        seen.add(obj)
        if(obj.attachmentId&&candidates.has(obj.attachmentId))found.add(obj.attachmentId)
        for(const child of Object.values(obj))if(child&&typeof child==='object')stack.push(child)
      }
    }
    const again=await query.listSessions()
    if(!Array.isArray(again)||list.length!==again.length||again.some((x,i)=>x.header?.id!==list[i]?.header?.id))return null
    return found
  }catch{return null}
}

export function createVisionFiles({ctx,base,busy=()=>false,now=Date.now}){
  let plan=null,closed=false,locking=false,pending=0
  const active=()=>closed||pending>0||!!busy()
  const requireIdle=()=>{if(locking||active())throw fault(409,'请等待任务、识图或清理结束。')}
  async function admit(attachments,bytes,mediaType,signal){
    if(closed||locking)throw Error('vision busy')
    pending++
    try{
      signal?.throwIfAborted()
      const nonce=randomUUID()
      let prepared=null,target=null,dir=null
      if(mediaType==='image/png'&&attachments?.imageHostPath){
        try{
          const png=privatePng(bytes,nonce)
          if(png){
            target=hostTarget(attachments,hash(png))
            if(target){
              let absent=false
              try{fs.lstatSync(target.file)}catch(e){absent=e.code==='ENOENT'}
              if(absent){dir=privateArea(base,true);prepared=png}
            }
          }
        }catch{prepared=null}
      }
      const refs=await attachments.saveImages([{data:new Uint8Array(prepared||bytes),mediaType}])
      if(!Array.isArray(refs)||refs.length!==1||!refs[0]?.attachmentId)throw Error('vision upload unavailable')
      const ref=refs[0]
      if(prepared&&ref.attachmentId==='sha256:'+hash(prepared)){
        try{
          const digest=hash(prepared),fresh=hostTarget(attachments,digest)
          if(!fresh||fresh.file!==target.file||!fresh.chain.every(Boolean)||dir!==privateArea(base))throw Error()
          const info=checkedFile(fresh.file,4194304)
          const record={digest,nonce,chain:fresh.chain.join('/'),key:info.key,created:now()}
          check(attachments,record)
          fs.writeFileSync(path.join(dir,digest+'.json'),JSON.stringify(record),{flag:'wx',mode:0o600})
        }catch{/* No record means no permission to remove the shared object. */}
      }
      signal?.throwIfAborted()
      return ref
    }finally{pending--}
  }
  function verify(dir,name){
    if(!/^[a-f0-9]{64}\.json$/.test(name))throw Error()
    const file=path.join(dir,name)
    const ledger=checkedFile(file,2048)
    const record=JSON.parse(fs.readFileSync(file,'utf8'))
    if(record.digest+'.json'!==name||!Number.isSafeInteger(record.created))throw Error()
    const object=check(safeGet(ctx,'attachments'),record)
    return {name,record,ledger:ledger.key,object}
  }
  async function scan(){
    requireIdle()
    plan=null;locking=true
    try{
      let rows=[],skipped=0,limited=false
      if(fs.existsSync(path.join(base,'vision-receipts'))){
        const dir=privateArea(base)
        for(const name of fs.readdirSync(dir)){
          if(rows.length>=200){limited=true;break}
          try{rows.push(verify(dir,name))}catch{skipped++}
        }
      }
      const ids=new Set(rows.map(r=>'sha256:'+r.record.digest))
      const refs=rows.length?await usedBySessions(ctx,ids,active):new Set()
      if(active())throw fault(409,'任务状态变化，已取消。')
      const available=refs?rows.filter(r=>!refs.has('sha256:'+r.record.digest)):[]
      skipped+=rows.length-available.length
      const ticket=randomUUID(),bytes=available.reduce((n,r)=>n+r.object.bytes,0)
      plan={ticket,entries:available,expires:now()+120000}
      return {ticket,validForMs:120000,hours:0,count:available.length,bytes,skipped,recent:0,limited,
        visionOnly:true,unverified:!refs,groups:[{label:'宿主识图附件',count:available.length,bytes}]}
    }finally{locking=false}
  }
  async function remove(ticket){
    requireIdle()
    if(!plan||ticket!==plan.ticket||now()>=plan.expires)throw fault(409,'清单已失效，请重新扫描。')
    const batch=plan
    plan=null;locking=true
    let deleted=0,bytes=0
    try{
      const ids=new Set(batch.entries.map(r=>'sha256:'+r.record.digest))
      const used=batch.entries.length?await usedBySessions(ctx,ids,active):new Set()
      for(const r of batch.entries){
        if(!used||active()||now()>=batch.expires)break
        if(used.has('sha256:'+r.record.digest))continue
        try{
          const dir=privateArea(base)
          const current=verify(dir,r.name)
          if(current.ledger!==r.ledger||current.object.key!==r.object.key||current.object.file!==r.object.file||active())continue
          fs.unlinkSync(current.object.file)
          deleted++;bytes+=current.object.bytes
          const receipt=path.join(dir,r.name)
          if(checkedFile(receipt,2048).key===current.ledger)fs.unlinkSync(receipt)
        }catch{/* Skip locked, replaced, linked and otherwise uncertain files. */}
      }
      return {deleted,bytes,skipped:batch.entries.length-deleted}
    }finally{locking=false}
  }
  return {admit,scan,remove,owns:ticket=>!!plan&&plan.ticket===ticket,
    cancel:ticket=>{if(!plan||ticket!==plan.ticket)return {cancelled:false};plan=null;return {cancelled:true}},
    reset(){plan=null},close(){closed=true;plan=null}}
}

export function withVisionFiles(cache,files){
  if(!files)return cache
  let last
  return {
    async prepare(hours){
      if(last)cache.cancel(last)
      files.reset()
      const plan=await (hours===0?files.scan():cache.prepare(hours))
      last=plan.ticket
      return plan
    },
    cancel:ticket=>files.owns(ticket)?files.cancel(ticket):cache.cancel(ticket),
    remove:ticket=>files.owns(ticket)?files.remove(ticket):cache.remove(ticket),
    sweep:()=>cache.sweep(),
    close(){files.close();cache.close()}
  }
}
