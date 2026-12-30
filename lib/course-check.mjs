import {inferMedia,sameFrameIdentity} from './card-view.mjs'
import {syncNodes} from './course-progress.mjs'
import {CARD_ARGS,FRAMES} from './extract.mjs'
import {cardsUrl,sameCard} from './chaoxing.mjs'
import {sleepUnless} from './util.mjs'

// Every read is tied to the original course, class, node and card.
// A reader reaching its bottom cannot prove a platform acknowledgement.
export {sameCard}
export function attachmentsConfirmed(expected,current){
  if(!expected.length || current.length<expected.length)return false
  const passed=a=>[true,1,'1','true'].includes(a?.passed)
  const known=expected.filter(a=>a.jobid || a.objectid || a.mid || a.name)
  const remaining=current.slice()
  for(const att of known){
    const key=att.jobid?'jobid':att.objectid?'objectid':att.mid?'mid':'name'
    const hits=remaining.filter(a=>String(a[key])===String(att[key]))
    if(hits.length!==1 || !passed(hits[0]) || hits[0].conflict || att.conflict)return false
    if(att.mid&&hits[0].mid&&String(att.mid)!==String(hits[0].mid))return false
    if(att.objectid && hits[0].objectid && String(att.objectid)!==String(hits[0].objectid))return false
    remaining.splice(remaining.indexOf(hits[0]),1)
  }
  return known.length===expected.length || remaining.every(passed)
}
// Match all known identifiers consistently. A match must be unique in both
// directions so one current attachment cannot satisfy two original ones.
export function pairEvidence(expected,current){
  const fields=['jobid','objectid','mid']
  const matches=expected.map(a=>{
    if(a.conflict)return null
    const field=fields.find(k=>a[k])
    if(!field)return null
    const hits=current.filter(b=>String(b[field])===String(a[field]))
    if(hits.length!==1)return null
    const [item]=hits
    if(item.conflict||fields.some(k=>a[k]&&item[k]&&String(a[k])!==String(item[k])))return null
    return item
  })
  return matches.map(b=>b&&matches.indexOf(b)===matches.lastIndexOf(b)?b:null)
}
export function documentEvidence(expected,docs){
  const paired=pairEvidence(expected,docs)
  const accepted=[]
  const reasons=paired.map((current,i)=>{
    if(!current)return docs.length?'identity':'unavailable'
    if([1,true,'1','true'].includes(current.passed)){accepted.push(i);return 'attachment'}
    if(current.pass?.from==='conflict'||current.job?.from==='conflict')return 'conflicting-flags'
    if(current.role==='material')return 'not-required'
    if(current.pass?.from==='missing')return 'missing-pass-flag'
    if(current.pass?.value===null)return 'unknown-pass-flag'
    return 'pending'
  })
  const passed=expected.length>0&&accepted.length===expected.length
  const reason=passed?'attachment':reasons.find(r=>r!=='attachment')||'unavailable'
  return {n:docs.length,passed,accepted,reasons,reason}
}
export async function documentStatus(page,ctx,course,kid,num,expected,delays=[0,800,1500]){
  const url=cardsUrl(course,kid,num)
  let status={passed:false,n:0,reason:'unavailable'}
  for(const [attempt,delay] of delays.entries()){
    if(delay)await sleepUnless(delay,ctx.shouldStop)
    if(ctx.shouldStop?.())return {...status,stopped:true}
    await ctx.checkHuman?.(page)
    if(ctx.shouldStop?.())return {...status,stopped:true}
    const sample=await page.evaluate('(()=>({href:location.href,args:'+CARD_ARGS+',frames:'+FRAMES+'}))()',{timeoutMs:3500}).catch(()=>null)
    if(ctx.shouldStop?.())return {...status,stopped:true}
    if(sample && !sameCard(sample.href,url))return {passed:false,n:0,reason:'different-card'}
    const docs=inferMedia(sample?.args?.list||[],sample?.frames).filter(a=>a.type==='document')
    status={...documentEvidence(expected,docs),attempt:attempt+1}
    if(status.passed)break
  }
  return status
}

// Multiple passes and multiple documents on one node count once.
export function trackDocuments(job,kid,card,passed,n){
  const list=(job.unconfirmedDocs??=[])
  const index=list.findIndex(r=>String(r.kid)===String(kid)&&r.card===card)
  if(passed){if(index>=0)list.splice(index,1)}
  else if(index<0)list.push({kid,card,docs:n,at:new Date().toISOString()})
  job.progress.nodesDocUnconfirmed=new Set(list.map(r=>String(r.kid))).size
}
export function markNodeDone(job,node){
  if(node.counted)return
  node.counted=true
  job.progress.nodesDone=(job.progress.nodesDone||0)+1
}
// No credit from a missing row, a zero fallback, a reduced total alone,
// another class, or a catalog that has not yet finished loading.
export function reconcileCatalog(job,baseline,fresh){
  if(!Array.isArray(fresh)||!fresh.length||baseline.length!==fresh.length)return null
  const ids=new Set(baseline.map(r=>String(r.kid)))
  if(ids.size!==baseline.length||new Set(fresh.map(r=>String(r.kid))).size!==fresh.length ||
     fresh.some(r=>!r.kid||!ids.has(String(r.kid))||!Number.isSafeInteger(r.points)||r.points<0))return null
  let recovered=0
  const transitions=[]
  for(const row of fresh){
    if(row.done!==true||row.points!==0)continue
    const kid=String(row.kid),node=job.nodes?.[kid]
    if(node?.state==='running')continue
    if(!node&&job.ordinals?.has(kid)&&!job.catalogCleared?.has(kid)){
      ;(job.catalogCleared??=new Set()).add(kid)
      transitions.push({ordinal:job.ordinals.get(kid),before:'unseen',after:'catalog-complete',types:[],via:'catalog'})
    }
    if(node&&!node.catalogDone){
      node.catalogDone=true
      job.progress.catalogCompleted=(job.progress.catalogCompleted||0)+1
      transitions.push({ordinal:node.ordinal,before:node.state,after:node.state,types:node.types||[],via:'catalog'})
    }
    if(job.emptyCardKids?.delete(kid))job.progress.nodesCardUnverified=job.emptyCardKids.size
    const matches=(job.unconfirmedDocs||[]).filter(r=>String(r.kid)===kid)
    if(!matches.length)continue
    // Close the chapter hold, leave the document receipt ledger intact.
    job.unconfirmedDocs=job.unconfirmedDocs.filter(r=>String(r.kid)!==kid)
    job.progress.nodesDocUnconfirmed=new Set(job.unconfirmedDocs.map(r=>String(r.kid))).size
    job.progress.catalogDocReleased=(job.progress.catalogDocReleased||0)+1
    recovered++
    if(node?.state==='review' && node.docOnly){
      job.reviewHolds?.delete(kid)
      node.state='done'
      node.detail='目录已明确显示此节点完成，附件回执单独保留'
      const change=transitions.find(t=>t.ordinal===node.ordinal)
      if(change)change.after='done'
      markNodeDone(job,node)
    }
  }
  if(job.progress.nodesPlanned!=null)syncNodes(job)
  return {total:fresh.reduce((n,r)=>n+r.points,0),recovered,transitions}
}

export function priorQuiz(job,key){
  const prior=job.previousQuizKeys??=new Set()
  prior.add(key)
  job.progress.quizzesPreviouslySubmitted=prior.size
  return {k:'prior-quiz',submittedPreviously:true}
}

// Only question/option numbers and a short failure class reach diagnostics.
export function imageIssues(quiz){
  const states=new Map((quiz.images||[]).map(x=>[x.src,x]))
  const out=[]
  for(const [i,q] of (quiz.items||[]).entries()){
    for(const [j,part] of [q,...(q.opts||[])].entries()){
      for(const im of part.imgs||[]){
        const x=states.get(im?.src)
        if(x?.ok)continue
        out.push({number:i+1,option:j||null,code:x?.visionError||(['complex-image','unrecognized','line-diagram','ambiguous-stroke'].includes(x?.error)?x.error:'unavailable')})
      }
    }
  }
  return out
}

// Bind readable frame metadata to the requested attachments. On legacy
// cards without IDs, retain the old order only for an exact-sized list.
export function bindFrames(indices=[],ids=[],all=[],metadata=[]){
  const eligible=a=>!a.passed&&!a.conflict&&!a.duplicate&&a.role!=='material'
  const wanted=all.filter(eligible)
  const rows=[]
  const frames=metadata.length?metadata:ids.map(jobid=>({jobid}))
  if(frames.some(f=>f?.jobid||f?.mid||f?.objectid||f?.conflict)){
    for(const att of wanted){
      const candidates=frames.filter(f=>sameFrameIdentity(att,f))
      if(candidates.length!==1)continue
      const [frame]=candidates
      if(frame.jobid==='!conflict'||all.filter(a=>sameFrameIdentity(a,frame)).length!==1)continue
      const index=indices[frames.indexOf(frame)]
      if(Number.isSafeInteger(index))rows.push({index,att})
    }
  }else{
    const source=all.length===indices.length&&all.every(a=>!a.conflict&&!a.duplicate)?all:[]
    source.forEach((att,i)=>{if(eligible(att))rows.push({index:indices[i],att})})
  }
  return rows
}

export function bindView(view,key,all){
  const indices=key==='work'?(view?.work||[]).map((_,i)=>i):view?.[key]
  return bindFrames(indices,view?.ids?.[key],all,view?.meta?.[key])
}
