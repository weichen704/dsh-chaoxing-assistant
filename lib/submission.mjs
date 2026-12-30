import {createHash} from 'node:crypto'
import {chaoxingUrl} from './util.mjs'

// Submission decisions are deliberately independent of page controls.
export function workKey(url){
  try{
    const item=new URL(url)
    item.hash=''
    item.searchParams.sort()
    return item.href
  }catch{return String(url||'').trim()}
}
// Also runs inside the page for the final synchronous check immediately before a click.
function paperRows(raw) {
  if (!raw?.ok || raw.incomplete || raw.loading || raw.paged || !Array.isArray(raw.items) || !raw.items.length ||
      raw.expectedCount && raw.expectedCount!==raw.items.length) return null
  const images = list => Array.isArray(list) ? list.map(im => String(im?.src ?? im ?? '')) : Number(list) || 0
  const rows = raw.items.map((q,i) => [String(q.qid || '@'+i),q.itemKey,q.type,q.typename,q.stem,
    (q.opts || []).map(o=>[o.letter,o.text,images(o.imgs)]),!!q.view,
    images(q.imgs),images(q.imageRefs),q.inputs,q.editors,q.blanks])
  if (new Set(rows.map(row=>row[0])).size !== rows.length) return null
  // Homework has stable IDs. Quiz rows are addressed by position, so order matters.
  if (raw.items.every(q=>q.qid)) rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)
  return rows
}
export function paperFingerprint(raw) {
  const rows = paperRows(raw)
  if (!rows) return ''
  if ([raw.url,raw.targetUrl].some(url=>url && !/^about:(blank|srcdoc)(?:#.*)?$/.test(url) && (!/^https?:\/\//i.test(url) || !chaoxingUrl(url)))) return ''
  return createHash('sha256').update(JSON.stringify([workKey(raw.url),workKey(raw.targetUrl),rows]))
    .update(String(raw.font || '')).digest('hex')
}
// Anchor the short browser-side recheck to the most recent verified extraction.
// This prevents a pending guard or page redraw from opening a gap before a write.
export async function inspectPaper(page, expr, expected) {
  if (!expected) return null
  try {
    const raw = await page.evaluate(expr)
    if (paperFingerprint(raw) !== expected) return null
    return {expr, url:raw.url, targetUrl:raw.targetUrl, rows:paperRows(raw)}
  } catch { return null }
}
export function checkedExpr(action, paper, review = '', optional = false, rememberControls = false) {
  if (!paper && !review) return action
  const identity = !paper ? '' : `
    const raw = ${paper.expr};
    if (!raw?.ok && ${!!optional}) return {ok:false,pending:true};
    const rows = (${paperRows})(raw);
    if (!rows || raw.url !== ${JSON.stringify(paper.url)} || raw.targetUrl !== ${JSON.stringify(paper.targetUrl)} ||
        JSON.stringify(rows) !== ${JSON.stringify(JSON.stringify(paper.rows))})
      return {ok:false,reason:'paper-changed'};`
  const answers = !review ? '' : `
    const check = ${review};
    if (!check?.ok || check.verified !== true || check.answered !== check.total ||
        check.missing?.length || check.mismatch?.length)
      return {ok:false,reason:'answer-changed',...(check?.issues?{issues:check.issues}:{})};`
  // Return only presence flags from the same synchronous read as the first
  // click. The confirmation must not silently lose a source of answer text.
  const run=rememberControls && review ?
    `const result=${action};return result?.ok?{...result,evidence:check.evidence}:result;` :
    `return ${action};`
  return `(()=>{${identity}${answers}${run}})()`
}
export async function samePaper(page, expr, expected) {
  if (!expected) return false
  try { return paperFingerprint(await page.evaluate(expr)) === expected }
  catch { return false }
}
export function distinctWorks(items){
  const seen=new Set()
  return items.filter(item=>{
    const key=workKey(item?.url)
    if(!key||seen.has(key))return false
    seen.add(key)
    return true
  })
}
// A stale positive label in a question or a URL alone is not a receipt.
export function quizReceipt(state, text = "") {
  if (state?.hasSubmit || state?.failed || state?.pending || state?.blocked) return false
  const body = String(text || state?.text || "")
  if (/提交失败|未提交|无法提交|提交超时|未能提交|请重试|提交不成功|提交异常/.test(body)) return false
  if (state?.ok && (state.submitted || (Number.isInteger(state.total) && state.total>0 && state.answered===state.total))) return true
  if (state?.ok && state.total>0) return false // Ignore words in editable questions.
  return /(?:^|[\n\r。！!])\s*(?:恭喜[，, ]*)?(?:您[的]?)?(?:作业|测验|试卷|答案)?(?:提交成功|已成功提交|已经提交|已提交|提交完成|等待(?:老师|教师)批阅|待批阅|已批阅|本次得分|您的成绩)(?:[，,。！!：:\s]|$)/.test(body)
}
export function quizFillVerified(fill) {
  return fill?.ok === true && fill.verified === true && fill.total > 0 && fill.answered === fill.total &&
    Array.isArray(fill.missing) && fill.missing.length === 0 && !fill.mismatch?.length
}
export function validBlankCount(count, total) {
  return count && count.ok !== false && Number.isInteger(total) && total > 0 && count.total === total &&
    Number.isInteger(count.blanks) && count.blanks >= 0 && count.blanks <= total
}
export function workReview({job,filled,blanks,total}){
  if(job.stopRequested)return 'stopped'
  if(job.dryRun||!job.autoSubmit)return 'preview'
  if(filled?.expected!=null && (!Number.isInteger(filled.expected)||filled.expected<1||filled.expected>total||filled.answered!==filled.expected))return 'unverified'
  if(!filled?.verified||filled.ok===false||!Array.isArray(filled.unverified)||filled.unverified.length)return 'unverified'
  if(!validBlankCount(blanks,total))return 'unknown'
  // A partial plan must not silently authorize submitting an unrelated draft.
  if(filled.expected!=null && filled.expected+blanks.blanks!==total)return 'unverified'
  if(blanks.blanks>Math.max(0,Number(job.maxBlanks)||0))return 'blank'
  return 'ready'
}
// Recheck after an asynchronous page probe. Stop may arrive while the probe is in flight.
export async function mayWrite(page, ctx) {
  if (ctx.shouldStop?.()) return false
  if (ctx.checkHuman) await ctx.checkHuman(page)
  return !ctx.shouldStop?.()
}
export function stopResult(sent=false){
  return {ok:false,stage:'stopped',stopped:true,unconfirmed:sent}
}
// Never repeat an ambiguous request in a retry of the same card. Clear
// state with the job. The next job loads the platform state from scratch.
export async function submitOnce(job,key,send){
  if(job.stopRequested)return stopResult()
  if(job.dryRun||!job.autoSubmit)return {ok:false,stage:'preview'}
  const attempts=job.submissionAttempts??=new Set()
  if(attempts.has(key))return {ok:false,stage:'duplicate',duplicate:true}
  attempts.add(key)
  try{
    const result=await send()
    if(result?.ok===true)return result
    if(result?.unconfirmed||!result)return {...result,ok:false,unconfirmed:true}
    return result
  }catch(e){return {ok:false,stage:e?.cxStop || 'interrupted',unconfirmed:true}}
}
// Count one affected assignment regardless of how many checks failed. The
// number of unverified questions is a separate unit, never added to works.
export function countWorkReview(progress,total,indices=[]){
  const affected=new Set(indices.filter(i=>Number.isSafeInteger(i)&&i>=0&&i<total))
  progress.worksUnverified=(progress.worksUnverified||0)+1
  progress.workQuestionsUnverified=(progress.workQuestionsUnverified||0)+affected.size
}
export const reviewFields=['nodesDeferred','catalogUnavailable','modelUnavailable','workListPartial','workListFailed','workListRechecked','checkpointLoaded','attachmentsRechecked','attachmentsChanged','workReused','workRequested','workGenerated','visionCalls','visionRecognized','visionPending','visionReused','worksHeld','nodesEmpty','nodesNoArgs','nodesUnbound','nodesInaccessible','nodesLoadUnknown','nodesUnsupported','nodesClearedUnseen','docsMissingSignal','quizPreviews','nodesPlanned','nodesEntered','nodesUnseen','nodesActive','nodesWaiting','nodesRemaining','nodesRetry','nodesInterrupted','nodesReview','nodesSkipped','documentsConfirmed','documentsPending','catalogDocReleased','catalogCompleted','videosByAttachment','videosByPlayer','videosAlreadyDone','requiredAttachments','completedAttachments','materialAttachments','unknownAttachments','worksChecked','quizLowQuestions','videosConfirmed','quizzesPreviouslySubmitted','quizImageBlocked','nodesCardUnverified','workQuestionsUnverified','worksPlanned','worksDrafted','worksSkipped','worksUnreadable','quizzesUnverified','worksFailed','worksUnconfirmed','worksUnverified','nodesDocUnconfirmed','videosUnconfirmed','quizzesUnconfirmed']
export function reviewStats(progress){
  return Object.fromEntries(reviewFields.map(k=>{
    const value=k==='workQuestionsUnverified' ? progress?.workQuestionsUnverified??progress?.workUnverified : progress?.[k]
    return [k,Number.isSafeInteger(value)&&value>0?value:0]
  }))
}

