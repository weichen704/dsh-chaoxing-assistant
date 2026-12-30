// All counts are derived from stable per-run keys. Never add per-kind gaps to
// node totals; the same card may contain a quiz, a video and a document.
export function nodeStats(nodes,planned=0,current=[]){
  const rows=Object.values(nodes||{}),count=state=>rows.filter(n=>n.state===state).length
  const nodesEntered=rows.length,nodesUnseen=Math.max(0,planned-nodesEntered)
  const nodesReview=count('review'),nodesRetry=count('retry'),nodesActive=count('running')
  const nodesInterrupted=count('stopped')
  return {nodesEntered,nodesUnseen,nodesReview,nodesRetry,nodesActive,nodesInterrupted,
    nodesWaiting:current.filter(c=>c.phase==='video-wait').length,
    nodesRemaining:nodesUnseen+nodesActive+nodesRetry+nodesInterrupted,
    nodesDone:count('done'),nodesFailed:count('failed'),nodesSkipped:count('skipped')}
}
export function syncNodes(job){
  Object.assign(job.progress,nodeStats(job.nodes,job.progress.nodesPlanned,job.current))
  const cleared=job.catalogCleared?.size||0
  job.progress.nodesClearedUnseen=cleared
  job.progress.nodesRemaining=Math.max(0,job.progress.nodesRemaining-cleared)
  const seen=Object.values(job.nodes||{})
  job.progress.cardReviews=reviewRows(job)
  for(const [key,code] of [['nodesEmpty','empty'],['nodesNoArgs','noargs'],['nodesUnbound','unpaired'],
     ['nodesInaccessible','inaccessible'],['nodesLoadUnknown','loading'],['nodesUnsupported','unsupported']]){
    job.progress[key]=seen.filter(row=>row.cardIssue===code).length
  }
}
export function roleOf(a){
  return a.passed?'completed':a.conflict?'unknown':a.role||'unknown'
}
export function recordPlan(job,state,cards){
  const ledger=job.attachmentLedger??=new Map()
  const seen=new Map()
  for(const {num,list} of cards){
    for(const [i,a] of list.entries()){
      const stable=a.mid||a.jobid||''
      const key=JSON.stringify([state.ordinal,a.type,stable||[num,i]])
      if(stable&&seen.has(key)){
        const prev=seen.get(key)
        if(prev.jobid===a.jobid&&prev.objectid===a.objectid&&prev.role===a.role&&prev.mid===a.mid&&!a.conflict){
          a.duplicate=true
          continue
        }
        prev.conflict=a.conflict=true
      }
      seen.set(key,a)
      ledger.set(key,a)
    }
  }
  const values=[...ledger.values()]
  for(const role of ['required','material','completed','unknown']){
    job.progress[role+'Attachments']=values.filter(a=>roleOf(a)===role).length
  }
  return cards.flatMap(c=>c.list.map(a=>({card:c.num,type:/^(video|document|workid|live|audio|hyperlink)$/.test(a.type)?a.type:'other',
    inferred:!!a.inferred,file:a.type==='document'&&!!a.rawType&&a.rawType!=='document',role:roleOf(a),job:a.job,pass:a.pass,
    identified:!!(a.jobid||a.objectid||a.mid),conflict:!!a.conflict,duplicate:!!a.duplicate})))
}
export function recordDocuments(job,kid,num,expected,status){
  const ledger=job.docLedger??=new Map()
  const prefix=JSON.stringify([String(kid),num])+'/'
  // Re-read by stable identity, never by a previous array offset. Keep the
  // latest complete evidence set, including regressions and contradictions.
  if(status.stopped)return
  if(status.n>0||![...ledger.keys()].some(key=>key.startsWith(prefix))){
    for(const key of ledger.keys())if(key.startsWith(prefix))ledger.delete(key)
    for(const [i,att] of expected.entries()){
      const key=prefix+JSON.stringify([att.jobid||'',att.objectid||'',att.mid||''])
      const recordKey=ledger.has(key)?key+'#'+i:key
      ledger.set(recordKey,{kid:String(kid),card:num,passed:status.passed||status.accepted?.includes(i)===true,
        role:roleOf(att),reason:status.reasons?.[i]||status.reason})
    }
  }
  const docs=[...ledger.values()]
  job.progress.documentsConfirmed=docs.filter(a=>a.passed).length
  job.progress.documentsPending=docs.length-job.progress.documentsConfirmed
  job.progress.docsMissingSignal=docs.filter(a=>!a.passed&&a.reason==='missing-pass-flag').length
}
export function lowIssues(gate){
  return (gate?.low||[]).filter(x=>Number.isSafeInteger(x.i)&&x.i>=0)
    .map(x=>({number:x.i+1,code:'low',score:Number.isFinite(x.confidence)?Math.round(x.confidence*100):null}))
}
export function rememberQuiz(job,node,card,frame,result){
  const list=job.progress.quizReview??=[]
  const ordinal=job.nodes[node.kid].ordinal
  const index=list.findIndex(r=>r.ordinal===ordinal&&r.card===card&&r.frame===frame)
  if(index>=0)list.splice(index,1)
  if(!['quiz-stem-img-abort','quiz-low-confidence'].includes(result.k)){
    job.progress.quizLowQuestions=list.reduce((n,r)=>n+(r.kind==='low'?r.issues.length:0),0)
    return
  }
  const issues=(result.issues||[]).map(({number,option,code,score})=>({number,option,code,score}))
  const section=String(node.name||'').match(/^\s*(\d+(?:\.\d+){0,4})\b/)?.[1]||''
  list.push({ordinal,section,card,frame,kind:result.k==='quiz-low-confidence'?'low':'image',issues,threshold:Math.round(job.minConfidence*100)})
  job.progress.quizLowQuestions=list.reduce((n,r)=>n+(r.kind==='low'?r.issues.length:0),0)
}


export function cardIssue({cards,probes,gaps}){
  if(gaps.some(p=>p.reason==='inaccessible'))return 'inaccessible'
  if(gaps.some(p=>p.reason==='unpaired'))return 'unpaired'
  if(gaps.length)return 'loading'
  if(!cards.length)return probes[0]?.reason==='noarg-empty'?'noargs':'empty'
  if(cards.every(c=>c.list.every(a=>!['video','workid','document'].includes(a.type)&&!a.passed&&a.role!=='material')))return 'unsupported'
  return ''
}

// A small, exportable review list. Keep no title, object ID, URL, DOM or
// answer in the saved summary. The number matches the chapter plan.
export function reviewRows(job){
  const rows=[]
  const docs=new Map()
  for(const item of job.docLedger?.values()||[]){
    if(item.passed)continue
    if(!docs.has(item.kid))docs.set(item.kid,[])
    docs.get(item.kid).push({card:item.card,reason:item.reason||'pending',role:item.role})
  }
  for(const [id,n] of Object.entries(job.nodes||{})){
    const missing=docs.get(String(id))||[]
    if(!n.cardIssue&&!missing.length&&!n.videoPending&&!n.preview)continue
    const section=String(n.name||'').match(/^\s*(\d+(?:\.\d+){0,4})(?!\d)/)?.[1]||''
    rows.push({ordinal:n.ordinal,section,issue:n.cardIssue||'',catalog:!!n.catalogDone,
      missing,video:!!n.videoPending,preview:!!n.preview})
  }
  return rows.sort((a,b)=>a.ordinal-b.ordinal).slice(0,300)
}
