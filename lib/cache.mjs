import fs from 'node:fs'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

// Accept only recognized disposable artefacts in fixed, plugin-owned folders.
// No recursive walks, user paths in requests, or reads of file contents.
const SHOTS=/^(?:screen-|shot-)\d{8,20}\.png$|^work_[a-zA-Z0-9_-]{6,160}\.png$/i
const TEMP=/^(?:stemimg-[a-z0-9_-]{5,150}\.json|act-[a-z0-9_-]{6,160}(?:\.out)?\.json|(?:shot|screen)-\d{8,20}\.png)$/i
const CATEGORIES=['截图和验证临时图','题目图片与识别缓存','临时操作文件']
const MAX=10000
const HOUR=3600000
const TICKET=2*60000
const busyError=err=>['EBUSY','EPERM','EACCES'].includes(err?.code)
const same=(a,b)=>path.relative(a,b)===''
function candidateDir(s,basename){
  if(typeof s!=='string'||!path.isAbsolute(s)||s.startsWith('\\\\')||s.startsWith('//'))return null
  const dir=path.resolve(s)
  return path.basename(dir)===basename?dir:null
}
function rules(base,work){
  const result=[
    [base,'shots',SHOTS,0],
    [base,'captchas',/^(?:cap_[\w-]+_[\w-]+|work_\d{8,20})\.png$/i,0],
    [base,'stemimg',/^(?:v\d+_[a-f0-9]{64}\.json|stemocr_[\w-]{6,64}\.png)$/i,1],
    [base,'stemimg/img',/^[a-f0-9]{64}\.(?:png|jpe?g|gif|webp|bmp)$/i,1],
    [base,'tmp',TEMP,2]
  ]
  for(const p of work)result.push([p,'',TEMP,2])
  return result.filter(r=>r[0])
}
async function regularDir(dir) {
  const s=await lstat(dir)
  return s.isDirectory()&&!s.isSymbolicLink()&&same(dir,await realpath(dir))
}
async function allowedPath(root,relative){
  if(!await regularDir(root))return null
  let dir=root
  for(const segment of relative.split('/').filter(Boolean)){
    dir=path.join(dir,segment)
    if(!await regularDir(dir))return null
  }
  return dir
}
async function record(dir,name){
  const full=path.join(dir,name)
  if(path.basename(full)!==name||!same(dir,path.dirname(full)))return null
  const s=await lstat(full,{bigint:true})
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.size>2147483648n||!same(full,await realpath(full)))return null
  return {full,mtime:Number(s.mtimeMs),size:Number(s.size),key:[s.dev,s.ino,s.mtimeNs,s.ctimeNs,s.size].join('-')}
}
const fault=(code,message)=>Object.assign(new Error(message),{safe:true,code})
export function directoryKey(dir){
  try{
    if(!path.isAbsolute(dir)||dir.startsWith('\\')||dir.startsWith('//'))return ''
    const stat=fs.lstatSync(dir,{bigint:true})
    if(!stat.isDirectory()||stat.isSymbolicLink()||!same(dir,fs.realpathSync.native(dir)))return ''
    return [stat.dev,stat.ino].join('-')
  }catch{return ''}
}
export const isLocalDirectory=dir=>!!directoryKey(dir)
const uuid='[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}'
const runPattern=new RegExp('^run-([0-9]{1,10})-'+uuid+'$')
const donePattern=new RegExp('^done-'+uuid+'$')
function finished(name){
  if(donePattern.test(name))return true
  const match=runPattern.exec(name)
  if(!match)return false
  // Signal zero only tests PID existence. A permission error is treated as active.
  const pid=Number(match[1])
  if(!Number.isSafeInteger(pid)||pid<1||pid>2147483647)return false
  try{process.kill(pid,0);return false}catch(e){return e.code==='ESRCH'}
}
// Remove only known, empty folders. Never recursively remove a leftover area.
export function pruneTaskDirectory(dir,key,children){
  const name=path.basename(dir)
  if(!key||path.basename(path.dirname(dir))!=='task-cache'||(!runPattern.test(name)&&!donePattern.test(name)))return false
  if(directoryKey(dir)!==key)return false
  for(const part of ['stemimg/img','shots','captchas','tmp','stemimg','']){
    const target=path.join(dir,part)
    if(children&&part){
      const top=part.split('/')[0]
      if(directoryKey(path.join(dir,top))!==children[top])continue
    }
    try{if(isLocalDirectory(target))fs.rmdirSync(target)}catch{}
  }
  return !fs.existsSync(dir)
}
// Root selection is a caller responsibility. Never infer a cleanup target
// from the process working directory, user profile or inherited environment.
// The host resolves its own settings in panel.mjs before creating this cache.
export function createCache({taskDir,taskKey,children,home,dataDir,workDir,
  now=Date.now,running=()=>false,scanLimit=MAX}={}){
  let base=null
  if(taskDir!==undefined){
    if(typeof taskDir==='string' && runPattern.test(path.basename(taskDir)) &&
       path.basename(path.dirname(taskDir))==='task-cache' && isLocalDirectory(taskDir))base=taskDir
  }else if(dataDir!==undefined)base=candidateDir(dataDir,'.dsh-chaoxing')
  else if(typeof home==='string'&&path.isAbsolute(home))base=candidateDir(path.join(home,'.dsh-chaoxing'),'.dsh-chaoxing')
  const legacy=taskDir?null:candidateDir(workDir,'.dsh-chaoxing-tmp')
  const extra=legacy&&base&&!legacy.split(path.sep).some(part=>part.toLowerCase()==='.dsh-chaoxing') &&
    !path.resolve(base).toLowerCase().startsWith(legacy.toLowerCase()+path.sep)?[legacy]:[]
  const folders=rules(base,extra)
  const limit=Number.isSafeInteger(scanLimit)?Math.max(2,Math.min(MAX,scanLimit)):MAX
  let plan=null,closed=false,resume=null
  let locked=false
  const active=()=>closed||running()
  function ensureIdle(){
    if(closed)throw fault(503,'插件已关闭')
    if(!base)throw fault(400,'缓存目录配置无效，未扫描其他位置。')
    if(active()||locked)throw fault(409,'任务或清理正在进行，请在结束后再试。')
  }
  async function prepare(hours=24,maintenance=false){
    ensureIdle()
    if(!(taskDir?[0]:[1,24,168,720]).includes(hours))throw fault(400,'请选择有效的保留时间')
    locked=true
    plan=null
    try{
      const entries=[],groups=CATEGORIES.map(label=>({label,count:0,bytes:0}))
      const cutoff=now()-hours*HOUR
      let recent=0,skipped=0,bytes=0,inspected=0,limited=false,busyFiles=0
      const skipError=err=>{skipped++;if(busyError(err))busyFiles++}
      // A directory full of recent or unknown files must not permanently hide
      // later folders. Keep only numeric offsets, never open handles or names.
      // A cursor gives no deletion rights. Every page needs its own approval.
      const start=!maintenance&&resume?.hours===hours?resume:{area:-1,rule:0,offset:0}
      let next=null
      function pause(area,rule,offset){
        limited=true
        next={hours,area,rule,offset}
      }
      async function inspect(targets,area,ownerKey){
        const resumed=area===start.area
        for(let i=resumed?start.rule:0;i<targets.length;i++){
          const [root,sub,pattern,index]=targets[i]
          try{
            const dir=await allowedPath(root,sub)
            if(!dir){skipped++;continue}
            const top=sub.split('/')[0]
            if(children&&directoryKey(path.join(root,top))!==children[top]){skipped++;continue}
            const handle=await opendir(dir)
            const skip=resumed&&i===start.rule?start.offset:0
            let offset=0
            for await(const ent of handle){
              if(offset++<skip)continue
              if(++inspected>limit)return pause(area,i,offset-1)
              if(!pattern.test(ent.name))continue
              if(!ent.isFile()||ent.isSymbolicLink()){skipped++;continue}
              try{
                const info=await record(dir,ent.name)
                if(!info){skipped++;continue}
                if(info.mtime>cutoff&&!taskDir){recent++;continue}
                entries.push({root,sub,name:ent.name,key:info.key,size:info.size,ownerKey})
                bytes+=info.size;groups[index].count++;groups[index].bytes+=info.size
              }catch(err){skipError(err)}
            }
          }catch(e){if(e.code!=='ENOENT')skipError(e)}
        }
      }
      if(start.area===-1)await inspect(folders,-1,taskKey)
      if(!taskDir&&!limited){
        try{
          const depot=await allowedPath(base,'task-cache')
          if(!depot)skipped++
          else{
            let area=-1,visited=0
            for await(const ent of await opendir(depot)){
              if(++area<start.area)continue
              if(++inspected>limit||visited>=500){pause(area,0,0);break}
              if(!finished(ent.name))continue
              if(ent.isSymbolicLink()||!ent.isDirectory()){skipped++;continue}
              const root=path.join(depot,ent.name),key=directoryKey(root)
              if(!key){skipped++;continue}
              visited++
              await inspect(rules(root,[]),area,key)
              if(limited)break
            }
          }
        }catch(e){if(e.code!=='ENOENT')skipError(e)}
      }
      if(active())throw fault(409,'任务状态已变化，请稍后重新扫描。')
      if(!maintenance)resume=next
      const ticket=randomUUID()
      plan={ticket,entries,cutoff,expires:now()+TICKET}
      const legacyCount=extra.length?entries.filter(e=>e.root===legacy).length:0
      return {ticket,validForMs:TICKET,hours,count:entries.length,bytes,groups,recent,skipped,limited,...(legacyCount?{legacyCount}:{}),...(busyFiles?{busyFiles}:{})}
    }finally{locked=false}
  }
  async function remove(ticket){
    ensureIdle()
    if(typeof ticket!=='string'||!plan||plan.ticket!==ticket||now()>=plan.expires)
      throw fault(409,'清单已过期或被更新，请重新扫描')
    const batch=plan
    plan=null;locked=true
    let deleted=0,bytes=0,skipped=0,busyFiles=0
    const touched=new Map()
    try{
      for(const e of batch.entries){
        if(active()){skipped=batch.entries.length-deleted;break}
        try{
          const dir=await allowedPath(e.root,e.sub)
          const fresh=dir&&await record(dir,e.name)
          if(!fresh||fresh.key!==e.key||(!taskDir&&fresh.mtime>batch.cutoff)||active()){skipped++;continue}
          if(e.ownerKey&&directoryKey(e.root)!==e.ownerKey){skipped++;continue}
          if(children && directoryKey(path.join(e.root,e.sub.split('/')[0]))!==children[e.sub.split('/')[0]]){skipped++;continue}
          if(e.ownerKey&&!taskDir&&!finished(path.basename(e.root))){skipped++;continue}
          await fs.promises.unlink(fresh.full)
          deleted++;bytes+=e.size
          if(e.ownerKey&&!taskDir)touched.set(e.root,e.ownerKey)
        }catch(err){
          if(busyError(err))busyFiles++
          skipped++
        }
      }
      for(const [root,key] of touched){
        if(active())break
        if(finished(path.basename(root)))pruneTaskDirectory(root,key)
      }
      // File and area indices may have shifted after a successful deletion.
      if(deleted)resume=null
      return {deleted,bytes,skipped,...(busyFiles?{busyFiles}:{})}
    }finally{locked=false}
  }
  function cancel(ticket){
    if(typeof ticket!=='string'||!plan||ticket!==plan.ticket)return {cancelled:false}
    plan=null
    return {cancelled:true}
  }
  async function sweep(){
    ensureIdle()
    if(plan&&plan.entries.length&&now()<plan.expires)return {deleted:0,bytes:0,skipped:0,deferred:true}
    const scan=await prepare(24,true)
    // Another recent writer may be using these directories. Skip the whole automatic run.
    if(scan.recent||scan.limited||scan.skipped){cancel(scan.ticket);return {deleted:0,bytes:0,skipped:scan.count+scan.skipped,deferred:true}}
    if(!scan.count){cancel(scan.ticket);return {deleted:0,bytes:0,skipped:0}}
    return remove(scan.ticket)
  }
  return {prepare,remove,sweep,cancel,close(){closed=true;plan=null}}
}
