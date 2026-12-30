import {releaseTaskPage} from './cdp.mjs'
import {createHash} from 'node:crypto'
import {openWork,assignmentKey,collectWorkPages} from './work.mjs'
import {isCaptchaHref,isLoginHref,matchesCoursePage,workListUrl} from './chaoxing.mjs'
import {WORK_LIST} from './extract.mjs'
import {chaoxingUrl,sleepUnless} from './util.mjs'

export const digest = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

export {assignmentKey}

export function listVerdict(rows, work, course){
  const key=assignmentKey(work.url,course)
  if(!key || !/^(未交|未提交|未完成)$/.test(work.status)) return 'unknown'
  const matches=rows.filter(row=>assignmentKey(row.url,course)===key)
  if (matches.length>1){
    // The same item may also be linked via a fragment. Never discard a
    // pending signal simply because the list contains duplicate links.
    const pending=matches.filter(row=>/^(未交|未提交|未完成)$/.test(String(row.status||'').trim())).length
    if(pending)return pending===matches.length?'pending':'conflict'
  }
  if (matches.length!==1) return 'unknown'
  const [row]=matches
  const status=String(row.status||'').trim()
  if(/^(未交|未提交|未完成)$/.test(status)) return 'pending'
  if(/未交|未提交|未完成|提交失败|已截止|已过期|重做|退回/.test(row.statusText??row.text??'')) return 'unknown'
  return /^(已交|已提交|已批阅|已批改|待批阅|待批改)$/.test(status) ? 'confirmed' : 'unknown'
}

export function navigationError(e){
  return /Page\.navigate.*(timeout|超时)|(timeout|超时).*Page\.navigate|Page 已关闭|Target closed|Session closed|WebSocket.*(closed|断开)|CDP.*(断开|关闭)|net::ERR_(TIMED_OUT|CONNECTION_RESET)/i.test(String(e?.message||e))
}

// Only the read-only navigation can be retried. Never reuse a stalled tab
// or re-send an operation that may already have reached the platform.
export async function openForWork({ctrl,create,ctx,course,url,owned}){
  for(let attempt=0;attempt<2;attempt++){
    if(ctx.shouldStop?.())return {ok:false,stopped:true}
    let page
    try {
      page=create ? await create() : ctrl
      if(!page || (attempt && (page===ctrl||owned.has(page)))) return {ok:false,reason:'no-fresh-page'}
      if(create)owned.add(page)
      if(ctx.shouldStop?.())return {ok:false,stopped:true}
      const opened=await openWork(page,{url,course,ctx})
      return {...opened,page}
    } catch(e) {
      if(e?.cxStop||ctx.shouldStop?.()||!navigationError(e))throw e
      if(!create||attempt)return {ok:false,reason:'navigation-timeout'}
      let healthy=false
      if(page){
        try{healthy=(await page.evaluate('1',{timeoutMs:1200}))===1}catch{}
        if(healthy && !ctx.shouldStop?.())await ctx.checkHuman?.(page)
      }
      if(ctx.shouldStop?.())return {ok:false,stopped:true}
      ctx.log?.({ev:'work-navigation-retry',attempt:2,healthy})
      await sleepUnless(450,ctx.shouldStop)
    }
  }
}

// Read back in a separate tab. Never reload the answer form, touch page
// controls, follow a link from a dialog or infer success from disappearance.
export async function readBack({create,course,ctx,work,enc}){
  if(!create||ctx.shouldStop?.())return 'unavailable'
  let tab
  try{
    tab=await create()
    for(let step=0;step<2;step++){
      if(step)await sleepUnless(1800,ctx.shouldStop)
      if(ctx.shouldStop?.())return 'unavailable'
      const ready=await tab.goto(workListUrl(course,enc)+'&t='+Date.now(),{waitMs:9000,timeoutMs:16000})
      if(ready===false)return 'unavailable'
      for(let poll=0;poll<3;poll++){
        if(ctx.shouldStop?.())return 'unavailable'
        await ctx.checkHuman?.(tab)
        if(ctx.shouldStop?.())return 'unavailable'
        const data=await tab.evaluate(WORK_LIST)
        if(ctx.shouldStop?.())return 'unavailable'
        const blocked=isLoginHref(data?.href)?'LOGIN_REQUIRED':isCaptchaHref(data?.href)?'HUMAN_VERIFICATION':
          data?.href&&!matchesCoursePage(data.href,course)?'COURSE_SCOPE':''
        if(blocked)throw Object.assign(Error('列表回执需要本人处理'),{cxStop:blocked})
        if(!data?.href||!chaoxingUrl(data.href)||
             !/\/work\/list\/?$/.test(new URL(data.href).pathname)) return 'unknown'
        if(Array.isArray(data.items)&&data.items.length){
          const read=await collectWorkPages(tab,course,ctx,data,{polls:3,pollMs:400})
          if(read.reason==='captcha'||read.reason==='login'||read.reason==='wrong-course'){
            ctx.protected=true
            throw Object.assign(Error('列表回执需要本人处理'),{cxStop:read.reason==='captcha'?'HUMAN_VERIFICATION':read.reason==='login'?'LOGIN_REQUIRED':'COURSE_SCOPE'})
          }
          if(!read.ok||read.partial||ctx.shouldStop?.())return 'unknown'
          const result=listVerdict(read.observations,work,course)
          if(result==='confirmed'||step===1)return result
          break
        }
        await sleepUnless(400,ctx.shouldStop)
      }
    }
    return 'unknown'
  }catch(e){if(e?.cxStop){ctx.protected=true;throw e}return 'unavailable'}
  finally{await releaseTaskPage(tab,ctx.protected||(ctx.preservePage?.()??ctx.shouldStop?.()),ctx.log)}
}

export function reconcile(sub,verdict){
  if(sub.stopped||sub.duplicate)return sub
  if(verdict==='confirmed' && (sub.ok || ['no-receipt','timeout','closed','interrupted'].includes(sub.stage)))
    return {ok:true,stage:'list-confirmed'}
  if(verdict==='conflict' || (sub.ok&&verdict==='pending') || (!sub.ok&&verdict==='confirmed'))
    return {ok:false,stage:'conflict',unconfirmed:true}
  return sub
}

export function outcome(sub,verdict){
  if(sub.ok)return sub.stage==='list-confirmed'?'列表已确认提交':'页面已回执，列表未能核实'
  if(sub.stage==='rejected')return '页面提示'+(sub.failure||'提交失败')+'，请在原网页核对'
  if(sub.stopped)return '已停止，请在网页检查提交记录'
  if(sub.stage==='answer-changed'){
    const labels={'answer-field':'答案字段内容不符','text-field':'文本框内容不符','editor-text':'编辑器正文不符',
      'empty-field':'答案字段为空','empty-editor':'编辑器为空','editor-unavailable':'无法读取编辑器',
      'editor-binding':'编辑器归属不明','editor-pending':'编辑器尚未就绪','editor-api':'编辑器读回不符',
      'answer-changed':'作答已变化','editor-write':'编辑器写入失败','empty-api':'编辑器读回为空','sync-field':'同步字段不符',
      media:'含未核实内容',choice:'选项不一致','choice-map':'选项编码或选中标志冲突',identity:'题号冲突',controls:'作答控件异常',
      missing:'缺少答案',unplanned:'已有其他作答',scope:'无法定位题目',unreadable:'无法确认已有内容'}
    const detail=(sub.issues||[]).slice(0,3).map(x=>'第 '+x.number+' 题'+(x.blank?'第 '+x.blank+' 空':'')+(labels[x.code]||'未通过复核')).join('、')
    return (sub.phase==='confirm'?'弹窗复核未通过，未点二次确认':'提交前复核未通过，未点击提交')+(detail?'。'+detail:'')
  }
  return ({
    conflict:'页面和列表状态不一致，请核对提交记录',
    'no-receipt':'页面仍显示未提交，未取得成功回执',
    'pre-existing-status':'点击前已有提交状态或异常提示，未继续操作',
    'paper-changed':'提交前题目发生变化，已停止提交',
    'unknown-dialog':'无法识别确认弹窗，请查看原网页',
    'unexpected-dialog':'确认内容异常或提示漏答，请查看原网页',
    'repeated-confirm':'确认框仍在显示，未重复确认',
    verify:'验证码未通过，请在原网页检查',
    closed:'页面已关闭，未能确认提交',
    timeout:'等待提交回执超时',
    duplicate:'本轮已尝试过这份作业，未重复提交',
    interrupted:'提交时连接中断，请核对提交记录',
    submit:'没有找到可用的提交按钮',
  })[sub.stage] || (verdict==='pending'?'列表仍显示未交，请在网页核对':'未取得有效提交回执')
}
