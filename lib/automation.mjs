import {createHash} from 'node:crypto'
const owner=a=>createHash('sha256').update(String(a||'default')).digest('hex')
export function readOrder(store,account,otherwise){
  return taskOrder(store?.get?.('runOrder',{})?.[owner(account)]??otherwise)
}
export function saveOrder(store,account,value){
  if(!orders.includes(value)||!account||store?.canRun?.(true)===false)return {ok:false,text:'无法核对账号或运行顺序。'}
  const old=store.get('runOrder',{})
  try{
    store.set('runOrder',{...old,[owner(account)]:value})
    if(store.flush?.()===false)throw Error()
    return {ok:true,text:'已保存，下次新任务生效。'}
  }catch{try{store.set('runOrder',old)}catch{};return {ok:false,text:'未能保存执行顺序。'}}
}
// Scheduling primitives. The media slot, browser ownership, receipts and
// the final synchronous paper checks still live in the execution engine.
export const orders=['auto','works-first','chapters-first']
export function taskOrder(value) {return orders.includes(value)?value:'auto'}
export function homeworkFirst(job){
  return job.solveWorks===true && job.kinds.length>0 &&
    (job.order==='works-first'||job.order==='auto'&&job.worksPending!==0)
}
// In explicit multi-course homework-first mode finish all web work before
// entering the chapter phase. Keep a single persisted course row per scope.
export function courseStages(queue,config){
  const rows=queue.filter(q=>q.state==='pending')
  if(config.order!=='works-first'||!config.solveWorks||config.worksOnly||rows.length<2)
    return rows.map(item=>({item}))
  const first=[],chapters=[]
  for(const item of rows){
    if(item.worksOnly){first.push({item});continue}
    if(!item.workStage&&!item.chaptersOnly)first.push({item,preflightWork:true})
    chapters.push({item})
  }
  return first.concat(chapters)
}
export function retryScope(p={}){
  p??={}
  if(p.worksHeld||p.worksUnconfirmed||p.quizzesUnconfirmed)return ''
  const work=!!(p.workListFailed||p.workListPartial||p.worksFailed)
  const chapter=!!(p.nodesFailed||p.nodesRetry||p.catalogUnavailable)
  return work&&chapter?'combined':work?'works':chapter?'chapters':''
}
export function classifyProgress(p={},error=''){
  p??={}
  if(p.worksUnconfirmed||p.quizzesUnconfirmed||p.worksHeld)return 'pending_receipt'
  if(p.worksUnreadable||p.worksUnverified||p.quizzesUnverified||p.quizImageBlocked||p.modelUnavailable||p.workListPartial)return 'blocked'
  if(p.worksFailed||p.nodesFailed||p.nodesRetry||p.workListFailed||p.catalogUnavailable)return 'retryable'
  if(error||p.nodesReview||p.nodesDocUnconfirmed||p.documentsPending||p.nodesQuizUnconfirmed||p.videosUnconfirmed||
    p.nodesCardUnverified||p.nodesRemaining||p.nodesDeferred||p.worksSkipped||p.worksDrafted||p.quizPreviews||
    p.worksPlanned>p.worksSolved||p.quizzesSkipped||p.quizzesPlanned>p.quizzesSolved+(p.quizzesPreviouslySubmitted||0))return 'partial'
  return 'done'
}
export function limitValue(n){return Number.isSafeInteger(Number(n))&&Number(n)>0?Number(n):0}
export function constrainLimit(a,b){
  a=limitValue(a);b=limitValue(b)
  return a&&b?Math.min(a,b):a||b
}
export function uniqueRows(list){
  const ids=new Set()
  for(const row of list){
    const id=String(row?.kid??'')
    if(!id||ids.has(id)||Object.hasOwn(Object.prototype,id)||id==='prototype')throw Error('目录含重复或缺失的节点标识，未执行')
    ids.add(id)
  }
  return list
}
// Backpressure is bounded by the number of plugin-owned task pages. Refill
// a released slot without waiting for a slower member of the previous batch.
// Only one reader touches the control page between launches.
export async function dispatchNodes({queue,width,want,stopped,run,checkpoint,settled,period=300000,every=10}){
  let next=0,last=Date.now(),count=0,failure
  const busy=new Set()
  width=Math.min(4,Math.max(1,Math.floor(width)||1))
  const launch=node=>{
    let task
    task=Promise.resolve().then(()=>{if(!stopped())return run(node)})
      .then(()=>{count++;return settled?.(node)})
      .catch(error=>{failure??=error}).finally(()=>busy.delete(task))
    busy.add(task)
  }
  try{
    while((next<queue.length||busy.size)&&!failure&&!stopped()){
      if(next<queue.length&&(count>=every||Date.now()-last>=period)&&checkpoint){
        count=0
        await checkpoint()
        last=Date.now()
      }
      while(next<queue.length&&busy.size<width&&!failure&&!stopped()){
        const item=queue[next++]
        if(want(item))launch(item)
      }
      if(busy.size)await Promise.race(busy)
    }
  }finally{
    await Promise.allSettled([...busy])
  }
  if(failure)throw failure
}
// Only race read-only operations. Mutation, click and receipt paths must
// settle under their own cancellation guards before a new job may start.
export async function abortableRead(signal, read) {
  if(!signal)return read()
  signal.throwIfAborted()
  let abort
  const cancelled=new Promise((_,reject)=>{
    abort=()=>reject(signal.reason)
    signal.addEventListener('abort',abort,{once:true})
  })
  try {
    const result=await Promise.race([read(),cancelled])
    signal.throwIfAborted()
    return result
  } finally { signal.removeEventListener('abort',abort) }
}

// Guard subsequent CDP calls from a stale continuation, including a second
// navigation from inside Page.goto. Never close or reset a borrowed tab.
export function scopedReader(page,signal){
  if(!signal||!page)return page
  const commands=new Set(['goto','evaluate','evaluateInFrame','frameList','send','activate','screenshot'])
  return new Proxy(page,{
    get(target,key,receiver){
      const value=Reflect.get(target,key,receiver)
      if(!commands.has(key)||typeof value!=='function')return value
      return (...args)=>abortableRead(signal,()=>Reflect.apply(value,receiver,args))
    }
  })
}

export function retryableRead(err){
  return !err?.cxStop && err?.code!=='LOGIN' && !err?.code?.startsWith?.('COURSE_') &&
   (err?.timeout===true ||
   /timeout|timed[ _]out|命令超时|network|econnreset|ERR_(?:ABORTED|CONNECTION|NETWORK)|target closed|session with given id not found|websocket is not open|页面加载超时|卡片加载未确认/i.test(String(err?.message??err)))
}
export function mediaFailure(r){
  if(!r)return 'no-result'
  if(r.k==='stuck')return r.reason==='clock-stalled'?'clock-stalled':'no-progress'
  if(r.k==='timeout')return 'budget'
  if(['nogeo','nof','novframe'].includes(r.k))return 'unavailable-frame'
  if(['human','unverified','stopped'].includes(r.k))return 'protected'
  return r.k==='fin'||r.k==='already'?'':'unconfirmed'
}

// A checkpoint can restrict a resumed plan, never expand it or prove credit.
// Revalidate against a fresh, same-class catalog before opening a node.
export function conditionPlan(job,queue){
  uniqueRows(queue)
  const cp=job.checkpoint
  const n=limitValue(job.scanLimit)
  const all=queue.length
  if((cp?.version===1&&cp.plan?.length)||(cp?.version===2&&cp.planned)){
    const original=new Set(cp.plan.map(String))
    const first=new Set((cp.nodes||[]).filter(x=>['running','stopped','retry','failed'].includes(x[1])).map(x=>String(x[0])))
    const visited=new Set((cp.nodes||[]).map(x=>String(x[0])))
    const priority=id=>first.has(id)?0:!visited.has(id)?1:2
    queue=queue.filter(r=>original.has(String(r.kid))).sort((a,b)=>priority(String(a.kid))-priority(String(b.kid)))
    job.progress.checkpointLoaded=1
  }
  if(n)queue=queue.slice(0,n)
  job.progress.nodesDeferred=all-queue.length
  return queue
}
