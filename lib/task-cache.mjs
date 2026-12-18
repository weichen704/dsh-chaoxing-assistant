import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createCache, directoryKey, isLocalDirectory, pruneTaskDirectory } from './cache.mjs'
import { paths } from './paths.mjs'

// Only the disposable paths change inside a web job. Store, profiles, fonts,
// logs, and browser settings continue to use the original paths module.
const scope=new AsyncLocalStorage()
const subdirs=['shots','captchas','tmp','stemimg']
export function taskPaths(){
  const context=scope.getStore()
  if(!context)return paths()
  if(!context.open)throw Error('任务临时目录已关闭')
  return context.locations
}
function createArea(base){
  if(!isLocalDirectory(base))throw Error('unsafe data directory')
  const parent=path.join(base,'task-cache')
  if(!fs.existsSync(parent))fs.mkdirSync(parent,{mode:0o700})
  if(!isLocalDirectory(parent))throw Error('unsafe task directory')
  const dir=path.join(parent,'run-'+process.pid+'-'+randomUUID())
  fs.mkdirSync(dir,{mode:0o700})
  const locations={},children={},key=directoryKey(dir)
  if(!key)throw Error('unsafe task directory')
  try{
    for(const part of subdirs){
      locations[part]=path.join(dir,part)
      fs.mkdirSync(locations[part],{mode:0o700})
      children[part]=directoryKey(locations[part])
      if(!children[part])throw Error('unsafe temporary directory')
    }
    return {dir,key,children,locations:Object.freeze(locations),open:true}
  }catch(err){
    pruneTaskDirectory(dir,key,children)
    throw err
  }
}
export function removeEmpty(dir){
  return pruneTaskDirectory(dir,directoryKey(dir))
}
const safeError=(code,message)=>Object.assign(new Error(message),{code,safe:true})
export function createTaskCache({base,config={},busy=()=>false,report=()=>{}}){
  let pending=0,closed=false,last=null
  const allowed=config.cleanup!==false&&config.cleanup?.enabled!==false
  const pref=path.join(base,'task-cleanup.json')
  let enabled=allowed&&config.cleanup?.afterTask!==false
  try{
    if(fs.existsSync(pref)){
      const s=fs.lstatSync(pref)
      if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>128||!isLocalDirectory(base))throw Error()
      enabled=allowed&&JSON.parse(fs.readFileSync(pref,'utf8')).enabled===true
    }
  }catch{enabled=false}
  const status=()=>({enabled,allowed,running:pending>0||!!busy(),last})
  function change(value){
    if(closed||!allowed)throw safeError(403,'宿主已关闭任务清理。')
    if(typeof value!=='boolean')throw safeError(400,'请选择有效的清理偏好。')
    if(pending||busy())throw safeError(409,'请等待任务结束后再修改。')
    const tmp=pref+'.'+randomUUID()+'.tmp'
    let created=false
    try{
      if(!isLocalDirectory(base))throw Error()
      if(fs.existsSync(pref)){
        const s=fs.lstatSync(pref)
        if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw Error()
      }
      fs.writeFileSync(tmp,JSON.stringify({enabled:value}),{flag:'wx',mode:0o600})
      created=true
      fs.renameSync(tmp,pref)
      enabled=value
    }catch{
      if(created)try{fs.unlinkSync(tmp)}catch{}
      throw safeError(500,'无法保存清理偏好，原设置未变更。')
    }
    return status()
  }
  function announce(summary){
    last={at:Date.now(),...summary}
    try{report(last)}catch{}
  }
  async function settle(area){
    area.open=false
    const result={deleted:0,bytes:0,skipped:0}
    try{
      if(!isLocalDirectory(base)||directoryKey(area.dir)!==area.key)throw Error()
      const cleaner=createCache({taskDir:area.dir,taskKey:area.key,children:area.children})
      try{
        // Each batch is still bounded by the shared allowlist and identity checks.
        // Continue only while a large, private run is making progress.
        for(let pass=0;pass<4;pass++){
          const plan=await cleaner.prepare(0)
          const removed=await cleaner.remove(plan.ticket)
          result.deleted+=removed.deleted
          result.bytes+=removed.bytes
          result.skipped+=removed.skipped+plan.skipped
          if(plan.busyFiles||removed.busyFiles)result.busyFiles=(result.busyFiles||0)+(plan.busyFiles||0)+(removed.busyFiles||0)
          if(!plan.limited)break
          if(!removed.deleted||removed.skipped||plan.skipped||pass===3){result.limited=true;break}
        }
      }finally{cleaner.close()}
      if(!pruneTaskDirectory(area.dir,area.key,area.children)){
        // A typed, finished directory is safe for a future manual preview.
        const dest=path.join(path.dirname(area.dir),'done-'+randomUUID())
        if(directoryKey(area.dir)===area.key&&subdirs.every(part=>
          !fs.existsSync(area.locations[part])||directoryKey(area.locations[part])===area.children[part]
        ))fs.renameSync(area.dir,dest)
        result.retained=true
      }
    }catch{result.retained=true}
    announce(result)
  }
  async function run(action){
    if(closed)throw Error('插件已关闭')
    let area=null
    pending++
    try{
      if(enabled){
        try{area=createArea(base)}
        catch{announce({deleted:0,bytes:0,skipped:0,retained:true,unavailable:true})}
      }
      return await (area?scope.run(area,action):action())
    }finally{
      try{if(area)await settle(area)}finally{pending--}
    }
  }
  return {run,status,change,busy:()=>pending>0,close(){closed=true}}
}

