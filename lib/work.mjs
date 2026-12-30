import {readWorkMedia,verifiedWorkMedia} from './work-media.mjs'
import {workFrames,workScopes} from './work-editor.mjs';
import {paperFingerprint,inspectPaper,checkedExpr,mayWrite,stopResult,distinctWorks,workKey} from './submission.mjs';
import { taskPaths } from './task-cache.mjs';
// 作业：列表 → 打开 → 抓题（含字体解码）→ 回填 → 提交。
// 真实页面（2026-11 实测）要点：
//   * 列表地址的 enc 不能用课程 enc，必须先进课程页读 #workEnc（见 resolveWorkEnc）；
//   * 列表项是 li[onclick=goTask(this)]，URL 在裸 data 属性里；
//   * 题目容器是 div.questionLi（不是 .TiMu 外壳），选项是 div.answerBg；
//   * 提交按钮是 #submitFocus a.completeBtn，提交后可能弹图片验证码 #workVerifyImg。
import fs from 'node:fs';
import path from 'node:path';
import { sleepUnless, truncate, chaoxingUrl } from './util.mjs';
import { ocrCaptcha } from './python.mjs';
import {
  workListUrl, matchesCoursePage,
  resolveWorkEnc,
  pageIsCaptcha,
  solveCaptcha,
  resolveFontMap,
  decodeWith,
} from './chaoxing.mjs';
import {
  WORK_LIST,
  WORK_EXTRACT,
  WORK_STATE,
  WORK_SUBMIT,
  WORK_CAPTCHA_IMAGE,
  WORK_POP,
  FONT_HARVEST,
  workFillExpr,
  workCheckExpr,
  workOptionPointExpr,
  workItemStateExpr,
  workVerifyFillExpr,
  workPopConfirmExpr,
} from './extract.mjs';

const CLOSED_STATUS = /已交|已完成|已提交|已批改|已批阅|待批阅|待批改|已过期|已截止|已结束|未开始|已到期|已关闭|不可提交|禁止提交|未开放|已逾期|已过截止/;
export function workAvailable(item) {
  if (!item || item.canDo === false || item.statusConflict ||
      item.status && !/^(未交|未完成|未提交|待完成)$/.test(String(item.status).trim()) ||
      item.statusText!=null&&!item.status) return false;
  return !CLOSED_STATUS.test([item.status,item.statusText??item.text].join(' '));
}
// Emit structure only. Do not put any question text, URL, answer or ID in logs.
export function workReadProblems(items){
  return (items||[]).flatMap((q,i)=>{
    const bad=(q.opts||[]).flatMap((o,j)=>String(o.text||'').trim()?[]:[j+1])
    if(!q.sharedUnsafe && !q.initializing && q.type!=='unknown' && !bad.length && !q.choiceInvalid)return []
    return [{number:i+1,code:q.sharedUnsafe?'shared-media':q.choiceInvalid?'choice-map':q.initializing?'initializing':q.type==='unknown'?'unknown-type':'empty-option',
      options:q.opts?.length??0,empty:bad,inputs:q.inputs??0,editors:q.editors??0,...(q.structure?{structure:q.structure}:{})}]
  })
}
export function workReadIssue(work) {
  if(work?.incomplete||work?.paged||work?.expectedCount&&work.expectedCount!==work.items?.length)
    return '试卷仍在加载、存在未读取分段或题量不一致，未回填或提交'
  if (!work?.fingerprint || !work.items?.length || work.items.some(it=>!it.qid || !String(it.stem || '').trim()) ||
      new Set(work.items.map(q=>String(q.qid))).size!==work.items.length)
    return '题号或题干缺失，或出现重复题号';
  if (work.fontFound && (!Number.isFinite(work.decodeRatio) || work.decodeRatio < 0.6))
    return '作业字体无法可靠解码';
  if (work.items.some(it=>it.view)) return '作业包含只读题目，未回填或提交';
  if (work.items.some(it=>it.sharedUnsafe))return '公共材料含未核实媒体或内容缺失，未回填或提交';
  if (work.items.some(it=>it.initializing)) return '编辑器未完成初始化，未回填或提交';
  if (work.items.some(it=>it.imgs>0&&!verifiedWorkMedia(it))) return '题目含未核实的图片或其他媒体，请在原网页查看';
  const problems=workReadProblems(work.items)
  if(problems.length)return '题型或选项无法可靠读取。'+problems.slice(0,4).map(x=>
    '第 '+x.number+' 题'+(x.code==='choice-map'?'选项编码存在冲突':x.code==='unknown-type'?'未识别作答控件':'选项 '+x.empty.join('、')+' 缺少内容')).join('，');
  return '';
}

// Follow explicit next links only, never arbitrary onclick handlers. Require
// exactly one increasing page parameter on the same origin, route and class.
export function nextWorkPage(base,next,course){
  try{
    const from=new URL(base),to=new URL(next,from)
    if(!chaoxingUrl(to.href)||from.origin!==to.origin||to.protocol!=='https:'||
       !/\/work\/list\/?$/i.test(to.pathname)||to.pathname!==from.pathname||
       !matchesCoursePage(from.href,course)||!matchesCoursePage(to.href,course)||to.hash)return ''
    const entries=[...to.searchParams]
    const paging=entries.filter(([k])=>/^(page|pageNum|pageNo|pageIndex|currentPage)$/i.test(k))
    if(paging.length!==1||!/^\d{1,6}$/.test(paging[0][1]))return ''
    const [name,n]=paging[0]
    if(Number(n)!==Number(from.searchParams.get(name)??1)+1)return ''
    for(const [re,value] of [[/^courseid$/i,course.courseid],[/^cla(ss|zz)id$/i,course.clazzid],[/^cpi$/i,course.cpi]]){
      const matches=entries.filter(([k])=>re.test(k))
      if(!value||matches.length!==1||matches[0][1]!==String(value))return ''
    }
    from.searchParams.delete(name)
    const copy=new URL(to.href)
    copy.searchParams.delete(name)
    for(const link of [from,copy]){
      if(/^\d{10,16}$/.test(link.searchParams.get('t')||''))link.searchParams.delete('t')
      link.searchParams.sort()
    }
    if(from.search!==copy.search)return ''
    return to.href
  }catch{return ''}
}

// enc is a transient entry token. Never identify a paper by display title.
export function assignmentKey(url, course){
  try {
    const entry = new URL(url)
    if (!chaoxingUrl(url) || !matchesCoursePage(url,course)) return ''
    const keys = [...entry.searchParams]
    const get = field=>keys.filter(([name])=>name.toLowerCase()===field).map(([,v])=>v)
    const ids=get('workid')
    if (!ids.length) return workKey(url)
    const fields=[['courseid',course.courseid],['classid',course.clazzid],['cpi',course.cpi]]
    if (ids.length!==1 || !/^\d+$/.test(ids[0]) || ids[0]==='0' ||
        fields.some(([field,value])=>!value || get(field).length!==1 || get(field)[0]!==String(value))) return workKey(url)
    return JSON.stringify([entry.origin,entry.pathname,...fields.map(([,value])=>String(value)),ids[0]])
  } catch { return '' }
}

const loginPage=url=>/passport\d*\.chaoxing\.com\/|\/login(?:[\/?#]|$)/i.test(String(url||''))
// Used by discovery, the engine and post-submit list-only readback. Never
// follow a button handler, re-open a form or infer success from a missing row.
export async function collectWorkPages(page,course,ctx,raw,{polls=3,pollMs=800,waitMs=8000}={}){
  const seen=new Set(),observations=[]
  let pages=0,partial=false
  for(;;){
    if(ctx.shouldStop?.())return stopResult()
    if(loginPage(raw?.href))return {ok:false,reason:'login',items:[]}
    if(!Array.isArray(raw?.items))return {ok:false,reason:'no-list',items:[]}
    if(!matchesCoursePage(raw.href,course))return {ok:false,reason:'wrong-course',items:[]}
    if(raw.href){
      const href=/^about:/.test(raw.href)?await page.evaluate('location.href').catch(()=>''):raw.href
      if(!chaoxingUrl(href)||!matchesCoursePage(href,course)||
        !/\/work\/list\/?$/i.test(new URL(href).pathname))return {ok:false,reason:'wrong-course',items:[]}
    }
    pages++
    const stamp=JSON.stringify(raw.items.map(i=>assignmentKey(i.url,course)||workKey(i.url)).sort())
    if(seen.has(stamp)){partial=true;break}
    seen.add(stamp)
    for(const it of raw.items){
      const allowed=!!assignmentKey(it.url,course)
      if(!allowed||it.statusConflict||it.status==='待核实'||!it.status)partial=true
      observations.push({
        title:it.title||'(未命名作业)',status:it.status||'',text:truncate(it.text||'',200),
        ...(it.statusText==null?{}:{statusText:it.statusText,statusConflict:!!it.statusConflict}),
        url:it.url||'',canDo:allowed&&workAvailable(it)
      })
    }
    if(raw.incomplete)partial=true
    if(!raw.next)break
    const target=nextWorkPage(raw.href,raw.next,course)
    if(!target||pages>=20){partial=true;break}
    if(ctx.shouldStop?.())return stopResult()
    try{
      const ready=await page.goto(target,{waitMs})
      if(!(await mayWrite(page,ctx)))return stopResult()
      if(ready===false){partial=true;break}
      if(await pageIsCaptcha(page))return {ok:false,reason:'captcha',items:[]}
      let more=null
      for(let k=0;k<polls;k++){
        if(ctx.shouldStop?.())return stopResult()
        const v=await page.evaluate(WORK_LIST)
        if(loginPage(v?.href))return {ok:false,reason:'login',items:[]}
        if(v?.href&&!matchesCoursePage(v.href,course))return {ok:false,reason:'wrong-course',items:[]}
        if(v?.items?.length&&workKey(v.href)===workKey(target)){more=v;break}
        if(k+1<polls)await sleepUnless(pollMs,ctx.shouldStop)
      }
      if(!more){partial=true;break}
      raw=more
    }catch(e){if(e?.cxStop)throw e;partial=true;break}
  }
  return {ok:true,pages,partial,observations}
}

/** 打开课程作业列表（自动取 #workEnc） */
export async function listWorks(page, course, ctx = {}, opts = {}) {
  const log = ctx.log || (() => {});
  const attempts = Math.max(1, Number(opts.attempts) || 3);
  const waitMs = Number(opts.waitMs) || 12000;
  const polls = Math.max(1, Number(opts.polls) || 6);
  const pollMs = Number(opts.pollMs) || 2200;
  const out = [];
  let partial=false,pages=0
  let probe = null;
  let enc = '';
  let url = '';
  for (let attempt = 0; attempt < attempts; attempt++) {
    if(ctx.shouldStop?.())return stopResult();
    // 同一门课可能有多个班级，不能沿用另一个班级的列表入口。
    const cache = (ctx._workEnc ||= {});
    const key = course.clazzid ? [course.courseid,course.clazzid,course.cpi||''].join(':') : course.courseid;
    enc = cache[key] || await resolveWorkEnc(page, course, ctx, opts) || '';
    if (ctx.shouldStop?.()) return stopResult();
    if (enc) cache[key] = enc;
    if (!enc) {
      log({ ev: 'work-enc-missing', courseid: course.courseid });
      enc = String(course.enc || '');
    }
    url = workListUrl(course, enc);
    const loaded=await page.goto(attempt ? url + '&t=' + Date.now() : url, { waitMs });
    if(loaded===false){delete cache[key];continue}
    if (!(await mayWrite(page, ctx))) return stopResult();
    if (await pageIsCaptcha(page)) {
      const solved = await solveCaptcha(page, ctx);
      if (!solved.ok) return { ok: false, reason: 'captcha', items: [], imagePath: solved.imagePath };
    }
    let raw = null;
    for (let w = 0; w < polls; w++) {
      if(ctx.shouldStop?.())return stopResult();
      raw = await page.evaluate(WORK_LIST).catch(() => null);
      if (ctx.shouldStop?.()) return stopResult();
      if(loginPage(raw?.href))return {ok:false,reason:'login',items:[]}
      if (raw && Array.isArray(raw.items) && (raw.items.length || /暂无作业|没有作业|暂无数据/.test(raw.text || ''))) break;
      raw = null;
      if(w+1<polls)await sleepUnless(pollMs,ctx.shouldStop);
    }
    if (ctx.shouldStop?.()) return stopResult();
    probe = raw;
    if (!raw) {
      delete cache[key];
      log({ ev: 'work-list-retry', attempt });
      continue;
    }
    const collected=await collectWorkPages(page,course,ctx,raw,{polls,pollMs,waitMs})
    if(!collected.ok)return collected
    pages=collected.pages
    partial=collected.partial
    out.push(...collected.observations)
    break;
  }
  if (ctx.shouldStop?.()) return stopResult();
  const href = await page.evaluate('location.href').catch(() => url);
  if (!probe) {
    return {
      ok: false,
      reason: 'no-list',
      href,
      sample: probe ? truncate(probe.text || '', 600) : '',
      hint: '作业列表没解析出来：可能这门课没有作业，或页面结构与预期不同（需要看页面样本定位选择器）',
    };
  }
  const key=it=>assignmentKey(it.url,course)||workKey(it.url)
  const closed=new Set(out.filter(it=>!it.canDo).map(key))
  const seen=new Set()
  const items=[]
  for(const it of distinctWorks(out)){
    const id=key(it)
    if(seen.has(id))continue
    seen.add(id)
    items.push(closed.has(id)?{...it,canDo:false}:it)
  }
  if(out.some(it=>it.canDo&&closed.has(key(it))))partial=true
  return { ok: true, href, enc, items, pages,partial, observations:out, sample: truncate(probe.text || '', 800) };
}

/** 打开某次作业 */
export async function openWork(page, { url, ctx = {}, course = {} } = {}) {
  const log = ctx.log || (() => {});
  if (ctx.shouldStop?.()) return stopResult();
  if (!url) throw new Error('作业地址为空，无法打开');
  // 作业 URL 来自页面 data 属性（可被页面内容影响）：只允许学习通域名，避免把自动化带去外域点「提交」。
  const target = chaoxingUrl(url);
  if (!target) return { ok: false, reason: 'unsafe-url', href: truncate(String(url), 120) };
  if (!matchesCoursePage(target,course)) return {ok:false,reason:'wrong-course'};
  const ready=await page.goto(target, { waitMs: 14000, timeoutMs: 20000 });
  if(ready===false)throw Error('Page.navigate timeout');
  if (ctx.shouldStop?.()) return stopResult();
  let href = await page.evaluate('location.href').catch(() => '');
  const valid = () => {
    if(!/^https?:\/\//i.test(href)||!chaoxingUrl(href)||!matchesCoursePage(href,course))return false;
    const entries=u=>[...new URL(u).searchParams].filter(([k])=>/^workId$/i.test(k)).map(([,v])=>v);
    const expected=entries(target),actual=entries(href);
    return expected.length<=1 && actual.length<=1 && (!actual.length||!expected.length||actual[0]===expected[0]);
  };
  if (!valid()) return { ok: false, reason: 'unverified-location' };
  if (!(await mayWrite(page, ctx))) return stopResult();
  if (await pageIsCaptcha(page)) {
    const solved = await solveCaptcha(page, ctx);
    if (!solved.ok) return { ok: false, reason: 'captcha', imagePath: solved.imagePath };
    if (ctx.shouldStop?.()) return stopResult();
    href = await page.evaluate('location.href').catch(() => '');
    if (!valid()) return { ok: false, reason: 'unverified-location' };
  }
  if (ctx.shouldStop?.()) return stopResult();
  log({ ev: 'work-open' });
  return { ok: true };
}

/** 抓作业题目（字体反爬一起解） */
export async function fetchWork(page, ctx = {}) {
  const log = ctx.log || (() => {});
  let raw = null;
  for (let w = 0; w < 8; w++) {
    if(ctx.shouldStop?.())return stopResult();
    raw = await page.evaluate(WORK_EXTRACT).catch(() => null);
    if (raw && raw.ok && raw.items && raw.items.length) {
      // Let an existing UE mount settle before capturing inputs/editors
      // in the signature. A later structural change always invalidates it.
      const initial=workReadProblems(raw.items)
      if(initial.length)log({ev:'work-read-pending',issues:initial.slice(0,24)})
      // Only accept append-only segments when the page explicitly declares
      // that it is incomplete. A changed question, URL or declared count
      // invalidates the whole read. Never poll a read-only or paged paper.
      let budget=12,shape=JSON.stringify(initial),pending=initial
      const view=raw.items.every(q=>q.view)
      const expected=raw.expectedCount
      for(let pass=0;!view&&!raw.paged&&pass<budget&&(pending.length||raw.incomplete);pass++){
        await sleepUnless(pass<12?250:400,ctx.shouldStop);
        if(!(await mayWrite(page,ctx)))return stopResult();
        const next=await page.evaluate(WORK_EXTRACT).catch(()=>null)
        if(ctx.shouldStop?.())return stopResult()
        if(!next?.ok||!Array.isArray(next.items)||raw.url!==next.url ||
           (expected&&next.expectedCount!==expected) || (raw.expectedCount&&next.expectedCount!==raw.expectedCount) ||
           (!raw.incomplete&&next.items.length!==raw.items.length) ||
           raw.items.some((q,i)=>!next.items[i]||q.qid!==next.items[i].qid||q.stem!==next.items[i].stem))
          return {ok:false,reason:'paper-changed'}
        pending=workReadProblems(next.items)
        const current=JSON.stringify(pending)
        if(current!==shape||next.loading||next.items.length>raw.items.length||pending.some(r=>r.code==='initializing'))
          budget=Math.min(26,Math.max(budget,pass+8))
        raw=next;shape=current
      }
      break;
    }
    await sleepUnless(2500,ctx.shouldStop);
  }
  if (ctx.shouldStop?.()) return stopResult();
  if (!raw || !raw.ok || !raw.items?.length) {
    const probe = await page.evaluate(WORK_STATE).catch(() => null);
    return {
      ok: false,
      reason: 'no-questions',
      href: raw ? raw.url : '',
      sample: probe ? truncate(probe.text || '', 800) : '',
    };
  }
  let map = {};
  let md5 = '', fontFound=false, decodeRatio=0;
  if (!(await mayWrite(page,ctx))) return stopResult();
  try {
    const f = await page.evaluate(FONT_HARVEST).catch(() => null);
    if (!f) fontFound=true; // Unavailable font probe is not proof of readable text.
    if (f?.font) {
      fontFound=true;
      const r = await resolveFontMap(f.font, f.chars, ctx);
      map = r.map;
      md5 = r.md5;
      decodeRatio = Math.min(1, Object.keys(map).length / Math.max(1,Number(r.need)||String(f.chars||'').length));
    }
  } catch (e) {
    log({ ev: 'work-font-fail', err: truncate(e.message, 160) });
  }
  const decode = (s) => decodeWith(map, s);
  const items = (raw.items || []).map((it) => ({
    ...it,
    stem: decode(it.stem),
    opts: (it.opts || []).map((o) => ({ ...o, text: decode(o.text) })),
  }));
  if(ctx.vision&&items.some(q=>q.imgs>0)&&(!fontFound||decodeRatio>=.6)&&paperFingerprint(raw)){
    try{await readWorkMedia(items,page,ctx)}catch(e){
      if(e?.cxStop)throw e
      log({ev:'work-image-unavailable'})
    }
    if(ctx.shouldStop?.())return stopResult()
  }
  const issues=workReadProblems(items)
  if(issues.length){
    const missingControls=issues.filter(r=>!r.options&&!r.inputs&&!r.editors&&!r.structure?.submit).length
    log({ev:'work-read-blocked',total:items.length,affected:issues.length,missingControls,
      reason:items.every(q=>q.view)?'read-only':missingControls===items.length?'no-controls':items.some(q=>q.initializing)?'loading':'partial',
      issues:issues.slice(0,24)})
  }
  // Retain only the exact pre-upgrade cache key as a migration hint.
  // Never use it for an approval, editor action, confirmation or submission.
  const legacyChoiceFingerprint=items.some(q=>/^(?:map|truth)-v1:/.test(q.itemKey||''))?
    paperFingerprint({...raw,items:raw.items.map(q=>/^(?:map|truth)-v1:/.test(q.itemKey||'')?{...q,itemKey:undefined}:q)}):''
  return {
    ok: true,
    url: raw.url,
    fingerprint: paperFingerprint(raw),legacyChoiceFingerprint,
    incomplete:!!raw.incomplete,paged:!!raw.paged,expectedCount:raw.expectedCount||0,
    fontFound, decodeRatio,
    items,
    md5,
    mapped: Object.keys(map).length,
    viewMode: !!(raw.items && raw.items[0] && raw.items[0].view),
    text: decode(raw.bodyText || '').slice(0, 400),
  };
}

export async function fillWork(page, plan, ctx = {}, fingerprint) {
  if (ctx.shouldStop?.()) return stopResult();
  const paper = fingerprint === undefined ? null : await inspectPaper(page, WORK_EXTRACT, fingerprint);
  if (fingerprint !== undefined && !paper) {
    return {ok:false, verified:false, reason:'paper-changed', unverified:plan.map(q=>q.i)};
  }
  if(ctx.shouldStop?.())return stopResult();
  const log = ctx.log || (() => {});
  const p = (Array.isArray(plan) ? plan : []).map((a, idx) => {
    const q = { i: Number(a.i ?? idx) };
    // qid 必须留着：页面重排/草稿恢复后下标会漂，按 data="qid" 定位才是稳的（v1.6.7 的老修法）
    if (a.qid !== undefined && a.qid !== null && String(a.qid) !== '') q.qid = String(a.qid);
    const letters = a.letters || a.answer;
    if (Array.isArray(letters)) q.letters = letters.map((x) => String(x).trim().toUpperCase()).filter(Boolean);
    else if (typeof letters === 'string') q.letters = letters.replace(/[^A-Za-z]/g, '').toUpperCase().split('').filter(Boolean);
    if (Array.isArray(a.texts)&&a.text!==undefined)q.texts=a.texts.slice();
    if (a.text !== undefined && String(a.text).trim()) q.text = String(a.text);
    return q;
  });
  if (!p.length || !(await mayWrite(page, ctx))) return stopResult();
  // A failed preflight has not clicked or written anything. Only wait for
  // initialization, never retry a partially executed or ambiguous write.
  const started=Date.now();
  const trace=(phase,result,pass)=>{
    if(!result?.editors?.length)return;
    log({ev:'work-editor',phase,pass,elapsedMs:Date.now()-started,editors:result.editors});
  };
  const read=async(prior)=>page.evaluate(checkedExpr(workCheckExpr(p,false,prior),paper)).catch(()=>null);
  const write=checkedExpr(workFillExpr(p),paper);
  let r=await page.evaluate(write).catch(()=>null);
  trace('preflight',r,0);
  for(let pass=1;pass<=14 && Date.now()-started<4000;pass++){
    if(r?.reason!=='answer-conflict'||r.clicked!==0||r.filled!==0||!r.issues?.length ||
       !r.issues.some(x=>x.code==='editor-pending'||x.code==='editor-unavailable') ||
       !r.issues.every(x=>['missing','editor-pending','editor-unavailable'].includes(x.code)))break;
    await sleepUnless(250,ctx.shouldStop);
    if(!(await mayWrite(page,ctx)))return stopResult();
    r=await page.evaluate(checkedExpr(workFillExpr(p,r.evidence),paper)).catch(()=>null);
    if(r?.ok||pass===14)trace('ready',r,pass);
  }
  if (!r?.ok) {
    if(r?.choiceIssues?.length)log({ev:'work-choice-check',phase:'before',issues:r.choiceIssues.slice(0,24)})
    trace('blocked',r,0);
    return {ok:false,verified:false,expected:p.length,answered:r?.answered||0,mismatch:r?.mismatch||[],
      reason:r?.reason || 'fill-unavailable',issues:r?.issues||[],unverified:p.map(q=>q.i)};
  }
  const writtenAt=Date.now();
  await sleepUnless(700, ctx.shouldStop);
  if (ctx.shouldStop?.()) return stopResult();
  let chk=await read(r.evidence);
  const rich=new Set(r.editors?.filter(e=>e.frames===1).map(e=>e.number));
  if(rich.size){
    trace('readback',chk,0);
    // Read only. Never schedule another write, including after a timeout.
    // Reject any non-empty disagreement immediately. A paper change,
    // cancellation or human-verification challenge also ends this loop.
    let pass=0;
    while(pass<14 && Date.now()-writtenAt<4200 && chk?.issues?.length &&
      chk.issues.every(x=>['missing','empty-editor','empty-field','empty-api','editor-pending','editor-unavailable'].includes(x.code)) &&
      chk.issues.some(x=>rich.has(x.number))){
      await sleepUnless(250,ctx.shouldStop);
      if(!(await mayWrite(page,ctx)))return stopResult();
      chk=await read(r.evidence);
      pass++;
    }
    if(chk?.verified){
      await sleepUnless(160,ctx.shouldStop);
      if(!(await mayWrite(page,ctx)))return stopResult();
      chk=await read(chk.evidence);
    }
    trace(chk?.verified?'stable':'blocked',chk,pass);
  }
  if(ctx.shouldStop?.())return stopResult();
  log({
    ev: 'work-fill',
    shuffled:Object.values(r.evidence||{}).filter(e=>e.key?.startsWith('map-v1:')).length,
    ...(chk?.choiceIssues?.length?{choiceIssues:chk.choiceIssues.slice(0,24)}:{}),
    clicked: r && r.clicked,
    filled: r && r.filled,
    skipped: r && r.skipped,
    noscope: (r && r.missing) || [],
    expected: p.length,
    answered: chk && chk.answered,
    missingAfterFill: (chk && chk.missing) ? chk.missing.length : -1,
    mismatched:chk?.mismatch?.length??-1,
    error: !!r?.err || !chk,
  });
  // 合成 click 偶发落在被重渲染替换掉的节点上：对没写进去的题用真实鼠标补点（最多 2 轮）
  let retried = 0;
  let fixed = 0;
  for (let pass = 0; pass < 2; pass++) {
    const todo = (chk && Array.isArray(chk.missing)) ? chk.missing.filter(i=>p.some(q=>q.i===i&&q.letters?.length)) : [];
    if (!todo.length || !chk?.ok || chk.mismatch?.length) break;
    let got = 0;
    let pts = 0;
    for (const i of todo.slice(0, 80)) {
      if(ctx.shouldStop?.())return stopResult();
      const item = p.find((x) => Number(x.i) === Number(i));
      if (!item) continue;
      if (!(await mayWrite(page,ctx))) return stopResult();
      const pt = await page.evaluate(checkedExpr(workOptionPointExpr(item),paper)).catch(() => null);
      if (!pt?.ok || !pt.inView) continue;
      if (ctx.shouldStop?.()) return stopResult();
      pts++;
      await page.click(pt.x, pt.y).catch(() => {});
      await sleepUnless(150, ctx.shouldStop);
      if (ctx.shouldStop?.()) return stopResult();
      const st = await page.evaluate(workItemStateExpr(item)).catch(() => null);
      if (st && st.answered) got++;
    }
    fixed += got;
    retried += 1;
    if (ctx.shouldStop?.()) return stopResult();
    chk=await read(chk.evidence);
    log({ ev: 'work-fill-retry', pass: retried, points: pts, fixed: got, missing: (chk && chk.missing) ? chk.missing.length : -1 });
    if (!got) break;
  }
  const verified = r?.ok === true && chk?.ok === true && chk.verified===true && chk.total === p.length &&
    Array.isArray(chk.missing) && Number.isInteger(chk.answered) && chk.answered >= 0 &&
    chk.answered + chk.missing.length + (chk.mismatch?.length || 0) === p.length;
  if (!verified) log({ ev: 'work-fill-check-failed', expected: p.length });
  return {
    ...(r || {}),
    ok: r?.ok === true,
    verified,
    expected: (chk && chk.total) || p.length,
    answered: (chk && chk.answered) || 0,
    ...(chk?.reason ? {reason:chk.reason} : {}),
    // The gate blocks the full plan. Report the exact problem rows separately.
    affected:chk?.total===p.length && Array.isArray(chk?.missing) && Array.isArray(chk?.mismatch) &&
      chk.answered+chk.missing.length+chk.mismatch.length===p.length ?
      [...new Set([...chk.missing,...chk.mismatch])] : null,
    unverified: verified ? [...chk.missing, ...(chk.mismatch || [])] : p.map((x) => x.i),
    mismatch: chk?.mismatch || [],
    issues: chk?.issues || [],
    retried,
    retriedFixed: fixed,
  };
}
/** 提交后弹图片验证码 → 取图 OCR → 填码提交 */
export async function solveWorkCaptcha(page, ctx = {}) {
  const log = ctx.log || (() => {});
  if (ctx.shouldStop?.()) return stopResult();
  const img = await page.evaluate(WORK_CAPTCHA_IMAGE).catch((e) => ({ ok: false, err: String(e.message || e) }));
  if (!img || !img.ok) return { ok: false, reason: (img && img.reason) || 'no-image' };
  const b64 = String(img.data || '').split(',')[1] || '';
  const dir = taskPaths().captchas;
  const file = path.join(dir, `work_${Date.now()}.png`);
  try {
    fs.writeFileSync(file, Buffer.from(b64, 'base64'));
  } catch {
    /* ignore */
  }
  let text = '';
  try {
    const out = await ocrCaptcha(file, { python: ctx.python, log });
    text = out.text;
  } catch (e) {
    log({ ev: 'work-captcha-ocr-fail', err: truncate(e.message, 140) });
  }
  if (!/^[A-Za-z0-9]{3,6}$/.test(text)) return { ok: false, reason: 'bad-text', text, imagePath: file };
  if (!(await mayWrite(page, ctx))) return stopResult();
  const filled = await page.evaluate(workVerifyFillExpr(text)).catch((e) => ({ ok: false, err: String(e.message || e) }));
  log({ ev: 'work-captcha', filled: filled && filled.ok, submitted: filled && filled.submitted, imagePath: file });
  return { ok: !!(filled && filled.ok), text, imagePath: file, filled };
}

/**
 * 提交作业。真实流程（2026-11 抓 JS 确认）：
 *   点 #submitFocus a.completeBtn → submitValidate() → GET /work/validate
 *   → ready2Submit() 逐题校验 → workPop("确认提交？/您还有未做完的…", "提交", "取消", cb)
 *   → 点 #popok（文字是「提交」，不是「确定」！）→ submitCheckTimes()
 *   → 若 addTimes 超限弹图片验证码（#workVerifyImg），否则 500ms 后 submitWork() 发 ajax
 *   → 成功后：submitStep=1 跳 /work/prompt，否则 window.close() 关掉本页
 * 点击只是发起操作。关闭、断线或只有跳转地址都缺少有效回执。
 */
export async function submitWork(page, ctx = {}, fingerprint, plan) {
  if (ctx.shouldStop?.()) return stopResult();
  const paper = fingerprint === undefined ? null : await inspectPaper(page, WORK_EXTRACT, fingerprint);
  if (fingerprint !== undefined && !paper) {
    return {ok:false, stage:'paper-changed', reason:'题目或页面已发生变化，请核对。'};
  }
  if(ctx.shouldStop?.())return stopResult();
  const log = ctx.log || (() => {});
  if (!(await mayWrite(page,ctx))) return stopResult();
  let sub;
  if (paper && !plan?.length) return {ok:false,stage:'answer-changed'};
  const review = plan ? workCheckExpr(plan) : '';
  try { sub = await page.evaluate(checkedExpr(WORK_SUBMIT,paper,review,false,true)); }
  catch { return { ok:false, stage:'interrupted', unconfirmed:true }; }
  const issuesOf=r=>Array.isArray(r?.issues)?r.issues.filter(x=>
    Number.isSafeInteger(x?.number)&&x.number>0&&/^[a-z-]{1,24}$/.test(x?.code)).slice(0,24):[];
  if (!sub?.ok) {
    const issues=issuesOf(sub);
    log({ev:'work-submit-blocked',phase:'initial',reason:sub?.reason||'submit',issues});
    return {ok:false,stage:sub?.reason||'submit',unconfirmed:!sub||sub.reason==='pre-existing-status',issues};
  }
  const confirmReview = plan ? workCheckExpr(plan,false,sub.evidence) : '';
  log({ev:'work-submit-click',sub:{ok:true,text:'提交',unsubmitted:!!sub.unsubmitted}});
  const started=Date.now();
  let lastSignal = '';
  const observe = st => {
    if (!st) return;
    const signal = st.failure || (st.verify ? 'verification' : st.pop?.visible ? 'dialog' :
      st.success ? 'receipt' : st.pending ? 'pending' : st.unsubmitted ?
      (sub.unsubmitted ? 'unchanged-unsubmitted' : 'unsubmitted') : 'waiting');
    if (signal !== lastSignal) {
      lastSignal = signal;
      log({ev:'work-receipt',signal,elapsedMs:Date.now()-started,hasSubmit:!!st.hasSubmit});
    }
  };
  let verifyTried = 0;
  let pops = 0;
  while (Date.now() - started < 90000) {
    if(ctx.shouldStop?.())return stopResult(true);
    let st = null;
    try {
      st = await page.evaluate(WORK_STATE);
    } catch (e) {
      // evaluate 失败可能只是 CDP 超时/执行上下文抖动。必须用一次轻量探针确认页面真的关了，
      // 否则会把「验证超时」误记成提交成功，上层会直接跳过这份作业。
      if (ctx.shouldStop?.()) return stopResult(true);
      const alive = await page.evaluate('1').then(() => true).catch(() => false);
      if (!alive) return { ok:false,stage:'closed',unconfirmed:true,verifyTried,pops };
      st = null;
    }
    if(ctx.shouldStop?.())return stopResult(true);
    if (st && !(await mayWrite(page,ctx))) return stopResult(true);
    observe(st);
    // 单独的「未提交」不能证明请求被拒绝。等待弹窗、回执或明确失败。
    if (st?.failure || (st?.failed && !st.unsubmitted && !st.pop?.visible && !st.verify))
      return {ok:false,stage:'rejected',failure:st.failure || ''};
    if (st?.unsubmitted && !st.pop?.visible && !st.verify && !st.pending &&
        Date.now()-started >= 15000) return {ok:false,stage:'no-receipt',unconfirmed:true};
    if (st?.success && !st.verify && !st.pop?.visible && !st.failed) return { ok: true, stage: 'done', state: st, verifyTried, pops };
    if(st?.verify){
      ctx.protected=true
      throw Object.assign(Error('交卷后出现验证，请本人在原网页核对。'),{cxStop:'HUMAN_VERIFICATION',unconfirmed:true})
    }
    if (st && st.pop && st.pop.visible) {
      const popView = await page.evaluate(WORK_POP).catch(() => null);
      if(ctx.shouldStop?.())return stopResult(true);
      if(pops>0)return {ok:false,stage:'repeated-confirm',unconfirmed:true,pops};
      if (!popView?.visible || !popView.okVisible || !/提交|交卷/.test(popView.text) || /认证|验证|识别/.test(popView.text)) return {ok:false,stage:'unknown-dialog',unconfirmed:true};
      // Retry only a *blocked* read when a previously present editor is
      // temporarily empty. A changed answer, ambiguous execution, or a
      // successful click always ends this loop. The guard runs each time.
      for(let attempt=0;attempt<3;attempt++){
        if(attempt) {
          await sleepUnless(200*attempt,ctx.shouldStop);
          if(ctx.shouldStop?.())return stopResult(true);
          const now=await page.evaluate(WORK_STATE).catch(()=>null);
          if(!now?.pop?.visible||now.verify||now.failure)
            return {ok:false,stage:'confirm-interrupted',unconfirmed:true};
        }
        if (!(await mayWrite(page,ctx))) return stopResult(true);
        const r=await page.evaluate(checkedExpr(workPopConfirmExpr(),paper,confirmReview)).catch(()=>null);
        if(r?.ok)break;
        const issues=issuesOf(r);
        const retry=attempt<2 && r?.reason==='answer-changed' && issues.length>0 &&
          issues.length===r.issues.length &&
          issues.every(x=>['empty-editor','empty-field','editor-unavailable','missing'].includes(x.code));
        log({ev:'work-confirm-check',attempt:attempt+1,reason:r?.reason||'confirm-interrupted',retry,issues});
        if(!retry)return {ok:false,stage:r?.reason||'confirm-interrupted',phase:'confirm',unconfirmed:true,issues};
      }
      pops++;
      log({ ev: 'work-pop-confirm', n: pops, clicked: true });
      await sleepUnless(2500,ctx.shouldStop);
      continue;
    }
    await sleepUnless(Date.now()-started<2000?250:900,ctx.shouldStop);
  }
  const st = await page.evaluate(WORK_STATE).catch(() => null);
  if (ctx.shouldStop?.()) return stopResult(true);
  if (st && !(await mayWrite(page,ctx))) return stopResult(true);
  observe(st);
  const ok=!!(st?.success&&!st.verify&&!st.failed&&!st.pop?.visible);
  return {ok,unconfirmed:!ok,stage:ok?'done':'timeout',state:st,verifyTried,pops};
}

/** 只保存不提交（「暂时保存」saveWork），用于没把握时留草稿 */
export async function saveWorkDraft(page, ctx = {}, fingerprint) {
  if (ctx.shouldStop?.()) return stopResult();
  if (fingerprint !== undefined && !await inspectPaper(page,WORK_EXTRACT,fingerprint)) return {ok:false,reason:'paper-changed'};
  if (!(await mayWrite(page, ctx))) return stopResult();
  const log = ctx.log || (() => {});
  const r = await page
    .evaluate(
      `(function () {
        function vis(el) { return !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length)); }
        var all = document.querySelectorAll('#submitFocus a, a, button');
        for (var i = 0; i < all.length; i++) {
          var t = String(all[i].innerText || '').replace(/\\s+/g, '');
          if (/^暂时保存$/.test(t) && vis(all[i])) { all[i].click(); return { ok: true, text: t }; }
        }
        return { ok: false, reason: 'no-save' };
      })()`,
    )
    .catch((e) => ({ ok: false, err: String(e.message || e) }));
  await sleepUnless(3500, ctx.shouldStop);
  log({ ev: 'work-draft-save', ok: r && r.ok, reason: (r && r.reason) || (r && r.err) || '' });
  return r;
}

/** 统计仍未作答的题数（提交前判断能不能交；以隐藏域 #answer<qid> 为准，判断题也一样） */
export async function countBlanks(page) {
  const r = await page
    .evaluate(
      `(function () {
        var out = 0, byType = {}, ids = [];
        var qs = (${workScopes})(document);
        for (var i = 0; i < qs.length; i++) {
          var q = qs[i];
          var type = String(q.getAttribute('typename') || '?');
          var hid = null;
          var inputs = q.querySelectorAll('input[type=hidden]');
          for (var k = 0; k < inputs.length; k++) {
            if (/^answer\\d+$/.test(String(inputs[k].id || ''))) { hid = inputs[k]; break; }
          }
          var val = hid ? String(hid.value || '').trim() : '';
          var ta = q.querySelector('textarea[id^=answer]') || (/填空/.test(type) ? q.querySelector('textarea,input[type=text]') : null);
          var taVal = ta ? String(ta.value || '').trim() : '';
          var edOk = false;
          try {
            var frames = (${workFrames})(q);
            for (var f = 0; f < frames.length; f++) {
              var body = frames[f].contentDocument && frames[f].contentDocument.body;
              if (body && !(frames[f].contentDocument.body.getAttribute('aria-hidden') === 'true') && (body.innerText || '').trim().length > 0) { edOk = true; break; }
            }
          } catch (e) {}
          var blank = frames.length ? (frames.length!==1 || !edOk || (hid && !val) || (ta && !taVal)) :
            val === '' && taVal === '';
          if (/填空|简答|论述|案例分析|综合题|材料题|阅读理解|计算题|程序设计|编程/.test(type)) {
            var fields = Array.from(q.querySelectorAll('textarea,input[type=text]'));
            if (frames.length>1 || fields.length>1) {
              var nonempty = function(v){return !!String(v||'').replace(/[\\s\\u200b-\\u200d\\ufeff]/gu,'')};
              blank = fields.length<2 || (frames.length && fields.length!==frames.length) ||
                fields.some(function(el){return !nonempty(el.value)}) ||
                Array.from(frames).some(function(f){
                  var b=f.contentDocument && f.contentDocument.body;
                  return !b || b.getAttribute('aria-hidden')==='true' || !nonempty(b.innerText)
                }) || (hid && !nonempty(val));
            }
          }
          if (blank) { out++; byType[type] = (byType[type] || 0) + 1; if (ids.length < 10) ids.push((q.getAttribute('data') || q.id) + ':' + type); }
        }
        return { total: qs.length, blanks: out, byType: byType, ids: ids };
      })()`,
    )
    .catch((e) => ({ ok: false, err: String(e.message || e) }));
  // 注意：失败时不要返回 blanks:0（那等于「没有空题」），调用方必须把 ok:false / 非数字看成「数不清」。
  return r || { ok: false, err: 'no-result' };
}
