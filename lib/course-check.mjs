import {CARD_ARGS} from './extract.mjs'
import {cardsUrl} from './chaoxing.mjs'
import {sleepUnless} from './util.mjs'

// Every read is tied to the original course, class, node and card.
// A reader reaching its bottom cannot prove a platform acknowledgement.
export function sameCard(href,url){
  try{
    const actual=new URL(href), expected=new URL(url)
    return actual.origin===expected.origin && actual.pathname===expected.pathname &&
      ['courseid','clazzid','knowledgeid','num','cpi'].every(key=>{
        const values=[...actual.searchParams].filter(([k])=>k.toLowerCase()===key)
        return values.length===1 && !!expected.searchParams.get(key) && values[0][1]===expected.searchParams.get(key)
      })
  }catch{return false}
}
export function attachmentsConfirmed(expected,current){
  if(!expected.length || current.length<expected.length)return false
  const passed=a=>[true,1,'1','true'].includes(a?.passed)
  const known=expected.filter(a=>a.jobid || a.objectid || a.name)
  const remaining=current.slice()
  for(const att of known){
    const key=att.jobid?'jobid':att.objectid?'objectid':'name'
    const hits=remaining.filter(a=>String(a[key])===String(att[key]))
    if(hits.length!==1 || !passed(hits[0]))return false
    if(att.objectid && hits[0].objectid && String(att.objectid)!==String(hits[0].objectid))return false
    remaining.splice(remaining.indexOf(hits[0]),1)
  }
  return known.length===expected.length || remaining.every(passed)
}
export async function documentStatus(page,ctx,course,kid,num,expected,delays=[0,800,1500]){
  const url=cardsUrl(course,kid,num)
  let status={passed:false,n:0,reason:'unavailable'}
  for(const [attempt,delay] of delays.entries()){
    if(delay)await sleepUnless(delay,ctx.shouldStop)
    if(ctx.shouldStop?.())return {...status,stopped:true}
    await ctx.checkHuman?.(page)
    if(ctx.shouldStop?.())return {...status,stopped:true}
    const sample=await page.evaluate('(()=>({href:location.href,args:'+CARD_ARGS+'}))()',{timeoutMs:3500}).catch(()=>null)
    if(ctx.shouldStop?.())return {...status,stopped:true}
    if(sample && !sameCard(sample.href,url))return {passed:false,n:0,reason:'different-card'}
    const docs=(sample?.args?.list||[]).filter(a=>a.type==='document')
    const passed=attachmentsConfirmed(expected,docs)
    status={n:docs.length,passed,attempt:attempt+1,
      reason:passed?'attachment':!docs.length?'unavailable':docs.every(a=>a.passed)?'identity':'pending'}
    if(passed)break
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
  for(const row of fresh){
    if(row.done!==true||row.points!==0)continue
    const kid=String(row.kid),node=job.nodes?.[kid]
    if(job.emptyCardKids?.delete(kid))job.progress.nodesCardUnverified=job.emptyCardKids.size
    const matches=(job.unconfirmedDocs||[]).filter(r=>String(r.kid)===kid)
    if(!matches.length)continue
    for(const {card} of matches)trackDocuments(job,kid,card,true,0)
    recovered++
    if(node?.state==='review' && node.docOnly){
      job.reviewHolds?.delete(kid)
      node.state='done'
      node.detail='目录已明确显示此节点完成'
      markNodeDone(job,node)
    }
  }
  return {total:fresh.reduce((n,r)=>n+r.points,0),recovered}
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
        out.push({number:i+1,option:j||null,code:['complex-image','unrecognized'].includes(x?.error)?x.error:'unavailable'})
      }
    }
  }
  return out.slice(0,24)
}

// Bind readable frame metadata to the requested attachments. On legacy
// cards without IDs, retain the old order only for an exact-sized list.
export function bindFrames(indices=[],ids=[],all=[]){
  const wanted=all.filter(a=>!a.passed)
  const rows=[]
  if(ids.some(Boolean) && all.some(a=>a.jobid)){
    for(const att of wanted){
      const id=String(att.jobid||'')
      if(!id || ids.filter(v=>v===id).length!==1 ||
         all.filter(a=>String(a.jobid||'')===id).length!==1)continue
      const index=indices[ids.indexOf(id)]
      if(Number.isSafeInteger(index))rows.push({index,att})
    }
  }else{
    const source=all.length===indices.length?all:wanted.length===indices.length?wanted:[]
    source.forEach((att,i)=>{if(!att.passed)rows.push({index:indices[i],att})})
  }
  return rows
}
