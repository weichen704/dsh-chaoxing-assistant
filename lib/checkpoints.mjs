import {createHash} from 'node:crypto'
import {courseId} from './course-scope.mjs'

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const scope=(account,c)=>hash([String(account||'default'),courseId(c)])
const idPattern=/^[a-f0-9]{64}$/
const safeId=id=>typeof id==='string'&&!!id&&id.length<=200&&!Object.hasOwn(Object.prototype,id)&&id!=='prototype'

// A checkpoint limits a plan. Its checksum detects accidental corruption.
// Never use the checksum, a saved answer or a historical flag as permission.
export function validCheckpoint(cp,account,course){
  if(cp==null)return true
  if(![1,2].includes(cp.version)||!Array.isArray(cp.plan)||!cp.plan.every(safeId)||
    new Set(cp.plan).size!==cp.plan.length||!Array.isArray(cp.nodes)||
    cp.nodes.some(x=>!Array.isArray(x)||!safeId(x[0])||typeof x[1]!=='string'))return false
  if(cp.version===1)return true
  const {checksum,...value}=cp
  return value.scope===scope(account,course)&&typeof value.planned==='boolean'&&
    Array.isArray(value.evidence)&&value.evidence.length<=2048&&value.evidence.every(x=>idPattern.test(x))&&
    checksum===hash(value)
}

export function captureCheckpoint(job){
  const old=job.checkpoint
  const plan=job.ordinals?[...job.ordinals.keys()]:old?.plan||[]
  const nodes=Object.values(job.nodes||{}).map(n=>[String(n.kid),n.state,n.attempts||0])
  const evidence=[...(job.provenAttachments||[])].slice(-2048)
  const value={version:2,scope:scope(job.account,job.course),planned:!!job.ordinals||!!old?.planned||!!old?.plan?.length,
    plan,nodes:nodes.length?nodes:old?.nodes||[],evidence,worksChecked:!!job.progress.worksChecked}
  return {...value,checksum:hash(value)}
}
function key(job,kid,card,att){
  if(!att||att.conflict||att.duplicate||att.implicit||!att.type||!(att.mid||att.jobid||att.objectid))return ''
  return hash([scope(job.account,job.course),String(kid),Number(card),att.type,
    ...['jobid','mid','objectid'].map(k=>String(att[k]||''))])
}

// Called only after a positive, identity-bound attachment read. A completed
// player, bottom-of-page event, draft or catalog total is never sufficient.
export function rememberAttachment(job,kid,card,att){
  const k=key(job,kid,card,att)
  if(!k||job.stopRequested)return false
  const set=job.provenAttachments??=new Set()
  if(set.has(k))return false
  set.add(k)
  if(set.size>2048)set.delete(set.values().next().value)
  return true
}
export function inspectAttachments(job,kid,cards){
  let changed=false
  for(const {num,list} of cards){
    for(const att of list){
      const k=key(job,kid,num,att)
      if(!k)continue
      const passed=[1,true,'1','true'].includes(att.passed)
      if(job.priorAttachments?.delete(k)){
        const field=passed?'attachmentsRechecked':'attachmentsChanged'
        job.progress[field]=(job.progress[field]||0)+1
        if(!passed){
          // Contradictory or absent current evidence cannot authorize a
          // replay. Only an explicit fresh pending flag can do that.
          job.provenAttachments.delete(k)
          if(att.pass?.value!==false)att.conflict=true
          changed=true
        }
      }
      if(passed&&rememberAttachment(job,kid,num,att))changed=true
    }
  }
  return changed
}
