import {blankParts,blankCount} from './work-blanks.mjs'
import {solveWork,gateAnswers} from './solver.mjs'
import {assignmentKey,digest} from './work-flow.mjs'
import {workAvailable,workReadIssue} from './work.mjs'

function history(store,account) {
  const rows=store.get('workReports',{})?.[digest(account||'default')]
  return Array.isArray(rows) ? rows : []
}

export function reports(store,account){
  const lookup=courseLookup(store,account)
  return history(store,account).map(row=>{
    const {id,title,course,status,at,reason,low,count,reused,platform,observedAt,previousAttempt}=row
    const blockReason=unavailable(row,lookup(row))
    return {id,title,course,status,at,reason,low,count,reused,platform,observedAt,previousAttempt,
      canSubmit:!blockReason,blockReason}
  })
}

// Keep platform observations independent from attempts. A later list can
// show "awaiting marking" after manual action. It cannot establish who
// submitted the work, and must not increment the engine's success count.
export function reportId(owner,course,work){
  return digest([owner,course.courseid,course.clazzid,course.cpi,assignmentKey(work.url,course)])
}
export function observeWorkList(store,account,course,items){
  if(!store?.get||!store?.set||!Array.isArray(items)||!account||!course?.courseid||!course.clazzid)return 0
  const rows=history(store,account)
  if(!rows.length)return 0
  const owner=digest(account)
  const statuses=new Map()
  for(const work of items){
    if(!assignmentKey(work.url,course))continue
    const key=reportId(owner,course,work)
    const state=String(work.status||'').trim()
    const confirmed=/^(已交|已提交|已批阅|已批改|待批阅|待批改)$/.test(state)
    const pending=/^(未交|未提交|未完成)$/.test(state)
    const conflict=confirmed && /未交|未提交|未完成|提交失败|重做|退回/.test(work.text||'')
    const valid=!!(confirmed||pending)&&!conflict
    statuses.set(key,valid && (!statuses.has(key)||statuses.get(key)===state)?state:'')
  }
  let changed=0
  const observedAt=new Date().toISOString()
  const next=rows.map(row=>{
    if(!statuses.has(row.id))return row
    changed++
    return {...row,platform:statuses.get(row.id)||'待核实',observedAt}
  })
  if(changed)store.set('workReports',{...store.get('workReports',{}),[owner]:next})
  return changed
}

const hash=value=>typeof value==='string' && /^[0-9a-f]{64}$/.test(value)
const pending=value=>/^(未交|未提交|未完成)$/.test(value)
const text=value=>typeof value==='string' && !!value.replace(/[\s\u200b-\u200d\ufeff]/gu,'')
const image=value=>Array.isArray(value)?value.length>0:!!Number(value)

// Do not persist entry URLs or course tokens. The browser must acquire a
// fresh authorized entry from the course list before any submission.
function courseFields(course){
  if(!course || ![course.courseid,course.clazzid,course.cpi].every(v=>/^\d+$/.test(String(v??''))))return null
  return {courseid:course.courseid,clazzid:course.clazzid,cpi:course.cpi,title:String(course.title||'')}
}

// A legacy title is only a hint for locating a course to read. Submission
// additionally requires the exact original report ID and rc.7 signature.
function courseLookup(store,account){
  let legacy
  return row=>{
    if(row.binding!=null)return courseFields(row.binding.course)
    if(row.status!=='draft'||!row.course||!hash(row.signature))return null
    if(!legacy){
      legacy=new Map()
      for(const [key,c] of Object.entries(store.get('courses',{})||{})){
        if(!c || key!==(account||'default')+':'+c.courseid)continue
        const course=courseFields(c)
        if(!course)continue
        const name=course.title.slice(0,100)
        legacy.set(name,legacy.has(name)?null:course)
      }
    }
    return legacy.get(row.course)||null
  }
}

function unavailable(row,course){
  if(row.status==='confirmed'||/^(已交|已提交|已完成|已批阅|已批改|待批阅|待批改)$/.test(row.platform))
    return '已有交卷记录，不能重复提交'
  if(row.status==='unknown'||row.platform==='待核实')return '提交状态待核实，请先查看学习通作业列表'
  if(row.status!=='draft')return '当前记录不是可提交的草稿'
  if(!pending(row.platform))return '尚未确认平台处于可交状态，请重新读取作业列表'
  if(!course || !hash(row.id) || !hash(row.signature) || !text(row.at))
    return '无法唯一匹配草稿所属课程，请重新生成草稿'
  if(!Array.isArray(row.draft)||!row.count||row.count!==row.draft.length||
      (row.binding!=null?!row.binding.complete:row.draft.some(d=>!d?.answer)))
    return '草稿有缺失或无法核实的答案，请先在原网页核对'
  return ''
}

// The same selector protects automatic and user-approved submission. Score
// alone cannot prove completeness. Only project the fields accepted by fill.
export function completePlan(draft,items){
  if(!Array.isArray(draft)||!Array.isArray(items)||!items.length||items.length!==draft.length)return []
  const seen=new Set(),plan=[]
  for(let i=0;i<items.length;i++){
    const q=items[i],d=draft[i],a=d?.answer,qid=String(q?.qid??'')
    if(!q||q.i!==i||d?.i!==i||a?.i!==i||a.qid!==qid||!text(qid)||seen.has(qid)||
       a.invalid||d.invalid||!text(q.stem)||q.view||image(q.imgs)||image(q.imageRefs))return []
    seen.add(qid)
    const opts=q.opts??[]
    if(!Array.isArray(opts))return []
    if(q.type==='single'||q.type==='multi'){
      const letters=a.letters
      if(!Array.isArray(letters)||!letters.length||a.text!=null||
          (q.type==='single'&&letters.length!==1)||new Set(letters).size!==letters.length)return []
      const names=new Set()
      for(const o of opts){
        if(typeof o?.letter!=='string'||!/^[A-Z]$/.test(o.letter)||!text(o.text)||
           names.has(o.letter)||image(o.imgs)||image(o.imageRefs))return []
        names.add(o.letter)
      }
      if(!letters.every(l=>names.has(l)))return []
      plan.push({i,qid,letters:[...letters]})
    }else if(q.type==='text'||q.type==='fill'){
      const parts=blankParts(q,a)
      if(opts.length||a.letters!=null||!parts||(q.inputs===0&&q.editors===0))return []
      plan.push(parts.length>1?{i,qid,text:parts.join('；'),texts:parts}:{i,qid,text:a.text})
    }else return []
  }
  return plan
}

// Keep this byte-for-byte compatible with the old cache key. The legacy
// store did not retain metadata to safely loosen that exact comparison.
function cacheSignature(id,f,work,course,llm,threshold){
  const route=llm?.route||{}
  return digest([id,f.fingerprint,f.items.map(q=>[q.qid,q.i,q.type,q.stem,q.opts]),
    work.title,course.title,route.provider,route.model||llm?.model||'',threshold])
}

function paperKey(id,f,work,course){
  // The report ID already binds the course, class, account and assignment.
  // Do not hash f.fingerprint here: it includes the transient landing URL.
  return digest([id,work.title,course.title,f.md5,
    f.items.map(q=>[q.i,String(q.qid),q.itemKey,q.type,q.typename,q.stem,
      (q.opts||[]).map(o=>[o.letter,o.text,o.imgs,o.imageRefs]),q.view,
      q.imgs,q.imageRefs,q.inputs,q.editors,q.blanks])])
}
function bindingDigest(row,owner){
  return digest([owner,row.id,row.title,row.course,row.binding.course,row.binding.paper,row.draft])
}

function draftItems(row){
  return row.draft.map(({i,stem,answer,score,review,options})=>({
    number:i+1,stem,answer:(Array.isArray(answer?.letters)?answer.letters.join('、'):'')||answer?.text||'',score,review,
    ...(options?.length?{options:options.map(({letter,text})=>({letter,text}))}:{})
  }))
}

export function draftView(store,account,id,at){
  const row=history(store,account).find(r=>r.id===id && r.at===at)
  if(!Array.isArray(row?.draft)||!row.draft.length)return null
  return draftItems(row)
}

export function reviewDraft(store,account,id,at){
  const rows=history(store,account).filter(r=>r.id===id)
  if(rows.length!==1||rows[0].at!==at||!Array.isArray(rows[0].draft)||!rows[0].draft.length)
    return {ok:false,canSubmit:false,blockReason:'记录已更新，请重新打开草稿'}
  const row=rows[0],course=courseLookup(store,account)(row),owner=digest(account||'default')
  let blockReason=unavailable(row,course)
  if(!blockReason && row.binding!=null &&
      (row.binding.version!==1||!hash(row.binding.paper)||row.binding.digest!==bindingDigest(row,owner)))
    blockReason='草稿内容或归属已变化，请重新生成'
  if(!blockReason && row.draft.some((d,i)=>d?.i!==i||d.answer?.i!==i||!text(d.answer.qid)||
      (!text(d.answer.text)&&!d.answer.letters?.length)||d.answer.invalid))
    blockReason='草稿包含无法核对的答案，请重新生成'
  const reviewToken=blockReason?'':digest([owner,id,at,course,row.signature,row.binding,row.draft,
    row.course,row.title,row.count,row.status,row.platform,row.low,row.previousAttempt])
  return {ok:true,canSubmit:!blockReason,blockReason,items:draftItems(row),reviewToken,course,row}
}

export function matchApprovedDraft({row,account,course,work,f,llm,threshold}){
  const reject=reason=>({ok:false,plan:[],reason})
  const owner=digest(account||'default')
  if(!row||!courseFields(course)||!work||!assignmentKey(work.url,course)||
     row.id!==reportId(owner,course,work)||row.course!==String(course.title||'').slice(0,100)||
     row.title!==String(work.title||'未命名作业').slice(0,100))
    return reject('账号、课程、班级或作业已变化，未提交')
  const reason=unavailable(row,course)
  if(reason)return reject(reason)
  if(!pending(work.status)||!workAvailable(work))return reject('平台不再显示该作业可交，未提交')
  if(!f||f.ok===false||f.viewMode||!Array.isArray(f.items)||workReadIssue(f))
    return reject('当前作业只读或题目无法可靠读取，未提交')
  if(row.binding!=null){
    if(row.binding.version!==1 || row.binding.digest!==bindingDigest(row,owner) ||
       row.binding.paper!==paperKey(row.id,f,work,course))
      return reject('草稿内容或试卷已变化，请重新生成并核对')
  }else if(row.signature!==cacheSignature(row.id,f,work,course,llm,threshold) ||
           row.draft.some((d,i)=>d?.stem!==String(f.items[i]?.stem||'').slice(0,160))){
    return reject('旧版草稿与当前试卷或配置不匹配，请重新生成并核对')
  }
  const plan=completePlan(row.draft,f.items)
  return plan.length?{ok:true,plan,reason:''}:reject('草稿与当前题号或选项不一致，未提交')
}

export function startReport(store,job,work){
  const {course,account}=job
  const owner=digest(account||'default')
  const id=reportId(owner,course,work)
  const previous=history(store,account).find(r=>r.id===id)
  const row={id,title:String(work.title||'未命名作业').slice(0,100),course:String(course.title||'').slice(0,100),
    status:'skipped',reason:'任务中断，未取得结果',count:0,low:[],reused:0}
  if(/^(未交|未提交|未完成)$/.test(work.status)){
    row.platform=work.status
    row.observedAt=new Date().toISOString()
  }
  if(previous?.status==='unknown')row.previousAttempt={at:previous.at,reason:previous.reason}
  else if(previous?.previousAttempt)row.previousAttempt=previous.previousAttempt
  return {row,previous,save(){
    row.at=new Date().toISOString()
    const rows=history(store,account).filter(r=>r.id!==id)
    // A failed navigation must not discard a draft the operator may need.
    if(!row.draft && previous?.draft && !row.changed){
      Object.assign(row,{draft:previous.draft,count:previous.count,low:previous.low,
        signature:previous.signature,savedAt:previous.savedAt,binding:previous.binding})
      row.reason+='。附上次草稿，请先核对题目'
    }
    store.set('workReports',{...store.get('workReports',{}),[owner]:[row,...rows].slice(0,100)})
  }}
}

// Store suggestions separately from the plan eligible for submission.
// Bind reuse to the account, assignment, full decoded paper and model.
export async function solveWithDraft({report,job,work,f,llm,log}){
  const {row,previous}=report
  const route=llm?.route||{}
  const model=route.model||llm?.model||''
  const threshold=job.minConfidence
  const signature=cacheSignature(row.id,f,work,job.course,llm,threshold)
  const age=Date.now()-Number(previous?.savedAt)
  const intact=!previous?.binding || (previous.binding.version===1 &&
    previous.binding.digest===bindingDigest(previous,digest(job.account||'default')))
  const legacy=previous?.binding?.complete===true && ['draft','skipped'].includes(previous.status) && !previous.previousAttempt &&
    f.legacyChoiceFingerprint && previous.signature===cacheSignature(row.id,{...f,fingerprint:f.legacyChoiceFingerprint},work,job.course,llm,threshold)
  const canReuse=intact && model && route.provider && f.fingerprint && (previous?.signature===signature||legacy) &&
    previous.status!=='confirmed' && !/^(已交|已提交|已批阅|已批改|待批阅|待批改)$/.test(previous.platform||'') && age>=0 && age<24*60*60*1000
  const saved=new Map()
  if(canReuse && Array.isArray(previous.draft))for(const d of previous.draft){
    if(!d)continue
    const q=f.items[d.i]
    if(!q||d.review||!d.answer||d.answer.invalid||d.answer.qid!==String(q.qid)||d.answer.i!==q.i||
        !Number.isFinite(d.score)||d.score<threshold||d.score>1)continue
    if(blankCount(q)!==1 && !blankParts(q,d.answer))continue
    saved.set(q.i,d)
  }
  const pending=f.items.filter(q=>!saved.has(q.i))
  row.reused=saved.size
  if(saved.size)log({ev:'work-cache',reused:saved.size,remaining:pending.length})
  const solved=pending.length ? await solveWork({llm,signal:job.controller?.signal,log,course:job.course,
    items:pending.map((q,i)=>({...q,i})),extra:{title:work.title||''},minConfidence:threshold}) : {}
  if(job.stopRequested)return null
  const scores=new Map((solved.draftScores||[]).map(a=>[a.i,a.confidence]))
  const byIndex=new Map((solved.draftPlan||[]).map(a=>[a.i,a]))
  for(let k=0;k<pending.length;k++){
    const q=pending[k],p=byIndex.get(k)
    const answer=p&&p.qid===String(q.qid)?{...p,i:q.i}:null
    const score=answer&&Number.isFinite(scores.get(k))?scores.get(k):0
    saved.set(q.i,{i:q.i,stem:String(q.stem||'').slice(0,160),answer,score,review:!answer||score<threshold})
  }
  const draft=f.items.map(q=>({
    ...saved.get(q.i),stem:String(q.stem||''),
    options:(q.opts||[]).map(({letter,text})=>({letter,text}))
  }))
  const low=draft.filter(d=>d.review).map(d=>d.i+1)
  const plan=draft.filter(d=>d.answer&&!d.review).map(d=>d.answer)
  const gate=gateAnswers(draft.map(d=>({i:d.i,confidence:d.score})),threshold)
  row.changed=true
  const answered=draft.filter(d=>d.answer).length
  if(answered){
    Object.assign(row,{draft,low,count:draft.length,signature,
      savedAt:row.reused?previous.savedAt:Date.now()})
    row.binding={version:1,course:courseFields(job.course),paper:paperKey(row.id,f,work,job.course),
      complete:completePlan(draft,f.items).length===draft.length}
    row.binding.digest=bindingDigest(row,digest(job.account||'default'))
    row.status='draft'
    row.reason='已生成本地草稿，尚未确认提交'
    report.save()
  }else if(previous?.signature===signature){
    row.changed=false
  }
  return {ok:answered>0,plan,gate,low,answered}
}
