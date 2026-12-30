import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'

const sum=b=>createHash('sha256').update(b).digest('hex')
function directoryInfo(dir){
  const s=fs.lstatSync(dir,{bigint:true})
  if(!s.isDirectory()||s.isSymbolicLink()||path.relative(fs.realpathSync.native(dir),dir)!=='')throw Error('invalid state directory')
  return [s.dev,s.ino,s.birthtimeNs].join(':')
}
function fileInfo(file){
  let s
  try{s=fs.lstatSync(file,{bigint:true})}catch(e){if(e.code==='ENOENT')return null;throw e}
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||path.relative(fs.realpathSync.native(file),file)!=='')throw Error('state path is not a regular private file')
  return [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':')
}
function read(file){
  const key=fileInfo(file)
  if(!key)return {key:null,bytes:null,hash:null}
  const bytes=fs.readFileSync(file)
  if(fileInfo(file)!==key)throw Error('state changed during read')
  return {key,bytes,hash:sum(bytes)}
}
function validState(x){
  return x&&typeof x==='object'&&!Array.isArray(x)&&(x.version===undefined||x.version===1)&&
    ['accounts','courses','scans','answers','works','notes','workReports','workPolicies','videoRates','visionPolicy','runOrder','quizAttempts','auto'].every(k=>
      x[k]===undefined||!!x[k]&&typeof x[k]==='object'&&!Array.isArray(x[k])) &&
    Object.values(x.workReports||{}).every(rows=>Array.isArray(rows)&&rows.every(r=>r&&typeof r==='object'&&!Array.isArray(r))) &&
    (x.auto?.queue===undefined || Array.isArray(x.auto.queue)&&x.auto.queue.every(r=>r&&typeof r==='object'&&!Array.isArray(r)))
}
function decode(b){
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b))
  if(!validState(data))throw Error('invalid state')
  return data
}
function commit(file,bytes,check){
  const tmp=file+'.rc13-'+randomUUID()+'.tmp'
  let own=false
  try{
    const fd=fs.openSync(tmp,'wx',0o600)
    own=true
    try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
    if(!read(tmp).bytes.equals(bytes)||!check())throw Error('state revision conflict')
    fs.renameSync(tmp,file);own=false
  }finally{if(own)try{fs.unlinkSync(tmp)}catch{}}
}
const tag='dsh-chaoxing-writer-v1'
const decodeOwner=b=>{
  const row=JSON.parse(b.toString())
  if(row.kind!==tag||!Number.isSafeInteger(row.pid)||row.pid<=0||!/^[\da-f-]{36}$/.test(row.instance))throw Error('unknown writer')
  return row
}
function release(lock,token,identity){
  if(!token)return
  try{
    const current=read(lock)
    if(current.key===token&&current.bytes?.equals(identity))fs.unlinkSync(lock)
  }catch{}
}
function lease(lock,identity,depth=0){
  const known=read(lock)
  if(known.bytes){
    const owner=decodeOwner(known.bytes)
    let dead=false
    // Signal 0 tests process existence. It sends no termination signal.
    try{process.kill(owner.pid,0)}catch(e){dead=e.code==='ESRCH'}
    if(!dead)throw Error('existing writer')
    // Serialize reclamation by the specific dead instance. Two contenders
    // for the same stale writer cannot both check it and then unlink it.
    if(depth>=2)throw Error('interrupted writer recovery')
    const guard=lock+'.'+owner.instance+'.takeover'
    const token=lease(guard,identity,depth+1)
    try{
      const current=read(lock)
      if(current.key!==known.key||current.hash!==known.hash)throw Error('changed lease')
      fs.unlinkSync(lock)
    }finally{release(guard,token,identity)}
  }
  fs.writeFileSync(lock,identity,{flag:'wx',mode:0o600,flush:true})
  const actual=read(lock)
  if(!actual.bytes?.equals(identity))throw Error('lease replaced')
  return actual.key
}
export function openState(file,exclusive){
  const instance=randomUUID(),lock=file+'.rc13.writer',backup=file+'.rc13.previous'
  const identity=Buffer.from(JSON.stringify({kind:tag,pid:process.pid,instance}))
  let token,prior,closed=false,fault='',data,recovery=false,backupKey=null,parentKey
  const parent=path.dirname(file)
  const validParent=()=>!exclusive||directoryInfo(parent)===parentKey
  function owns(){return !exclusive||!!token&&fileInfo(lock)===token&&read(lock).bytes?.equals(identity)}
  function recoverable(){
    const old=read(backup)
    if(!old.bytes)return null
    const entry=JSON.parse(old.bytes.toString())
    if(entry.kind!=='dsh-chaoxing-previous-v1'||typeof entry.content!=='string'||sum(entry.content)!==entry.sha256)throw Error('unknown recovery file')
    decode(Buffer.from(entry.content))
    return old.key
  }
  try{
    if(exclusive){
      parentKey=directoryInfo(parent)
      token=lease(lock,identity)
    }
    prior=read(file)
    if(prior.bytes)data=decode(prior.bytes)
    if(exclusive){
      backupKey=recoverable()
      recovery=!!backupKey
      if(!prior.bytes&&recovery)fault='state-missing'
    }
  }catch{
    fault=exclusive&&!token?'other-writer':'state-unreadable'
    try{recovery=!!recoverable()}catch{}
    try{if(!data&&prior===undefined)data=decode(read(file).bytes)}catch{}
  }
  const ready=(full=false)=>{
    if(closed||fault||!prior)return false
    try{
      if(validParent()&&owns()&&fileInfo(file)===prior.key&&
         (!exclusive||fileInfo(backup)===backupKey)&&(!full||read(file).hash===prior.hash))return true
    }catch{}
    fault='state-conflict'
    return false
  }
  return {
    data,ready,instance,
    view(){return {instance:instance.slice(0,8),writable:ready(),fault:closed?'disposed':fault,recovery}},
    save(value){
      if(!ready(true))return false
      try{
        const bytes=Buffer.from(JSON.stringify(value))
        decode(bytes)
        if(prior.bytes?.equals(bytes))return true
        if(exclusive&&prior.bytes){
          const key=recoverable()
          const payload=Buffer.from(JSON.stringify({kind:'dsh-chaoxing-previous-v1',sha256:prior.hash,content:prior.bytes.toString('utf8')}))
          commit(backup,payload,()=>ready(true)&&key===fileInfo(backup))
          backupKey=recoverable()
          recovery=true
        }
        commit(file,bytes,()=>ready(true))
        prior=read(file)
        if(!prior.bytes?.equals(bytes))throw Error('changed after commit')
        return true
      }catch{fault||='save-failed';return false}
    },
    close(){
      if(closed)return
      closed=true
      if(exclusive&&token)try{if(validParent())release(lock,token,identity)}catch{}
    }
  }
}
