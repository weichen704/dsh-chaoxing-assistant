import {readerStateExpr} from './reader.mjs'
import {setPlayerRate,playbackSample} from './video-rate.mjs';
// 页面级动作：视频播放、文档滚动、框架探测。
import { sleepUnless, truncate } from './util.mjs';
import {
  FRAMES,
  vidNeedExpr,
  vidGeoExpr,
  vstateExpr,
  videoQuizExpr,
  videoQuizClickExpr,
  VIDEO_QUIZ_DISMISS,
  videoReloadExpr,
  videoReviveExpr,
  pdfGeoExpr,
  pdfMetricExpr,
  pdfScrollExpr,
  pptPageExpr,
  KILL,
} from './extract.mjs';

export async function frames(page) {
  try {
    return await page.evaluate(FRAMES);
  } catch {
    return { total: 0, vid: [], pdf: [], work: [] };
  }
}

/** 等页面里的子框架渲染出来（视频/文档 iframe 常常晚于导航完成） */
export async function waitFrames(page, { timeoutMs = 20000, minTotal = 1, required = [], matches, expectedCount=0, log = () => {}, shouldStop,checkHuman } = {}) {
  const t0 = Date.now();
  if (shouldStop?.()) return null;
  let f = await frames(page);
  // A banner or an early player does not imply the document and quiz are ready.
  const ready = view => view && view.total >= minTotal && required.every(key => view[key]?.length > 0)&&(!matches||matches(view))
  let last='',stable=0
  while (Date.now() - t0 < timeoutMs && !ready(f)) {
    // Keep the full budget for a loader or a changing set of frames.
    // A fully rendered stable shell gets more time for each expected item.
    const signature=f&&JSON.stringify([f.total,f.blocked,f.vid,f.pdf,f.work,f.ids,f.meta])
    stable=signature&&signature===last?stable+1:0
    last=signature
    const grace=Math.min(timeoutMs,Math.max(4500,3000+2000*expectedCount))
    if(f?.ready===true&&!f.loading&&stable>=3&&Date.now()-t0>=grace)break
    await sleepUnless(Math.min(800,timeoutMs-(Date.now()-t0)),shouldStop)
    if(shouldStop?.())return null
    if(checkHuman)await checkHuman(page)
    if(shouldStop?.())return null
    f=await frames(page)
  }
  log({ev:'frames',total:f?.total??-1,vid:f?.vid||[],pdf:f?.pdf||[],matched:!!ready(f),
    inaccessible:f?.blocked||0,ms:Date.now()-t0})
  return f;
}

export async function vidNeed(page, idx) {
  try {
    return await page.evaluate(vidNeedExpr(idx));
  } catch {
    return 'err';
  }
}

export async function vstate(page, idx) {
  try {
    return await page.evaluate(vstateExpr(idx));
  } catch {
    return 'err';
  }
}

async function vidGeo(page, idx) {
  try {
    return await page.evaluate(vidGeoExpr(idx));
  } catch {
    return null;
  }
}

/**
 * 播放第 idx 个视频框架。
 * 计点三要素：真实鼠标点击启动、使用可用速度、播到结束（ended 或 t>=d-2）。
 * 返回 {k:'fin'|'already'|'stuck'|'timeout'|'nogeo'|'nof', d, t, sec, clicks}
 */
/** 探测视频内弹题（没有就返回 null） */
export async function videoQuiz(page, idx) {
  try {
    return await page.evaluate(videoQuizExpr(idx));
  } catch {
    return null;
  }
}

/**
 * 回答并提交视频内弹题：真实鼠标点选项 → 点提交 → 确认弹窗消失。
 * plan 为空（模型没把握 / 没配模型）时退化成随便选一个，只为让视频继续，日志里会标 guessed。
 * 返回 { idx, kind, letters, guessed, ok, via, dismissed }
 */
export async function answerVideoQuiz(page, idx, quiz, plan, { log = () => {}, shouldStop, beforeAction, requirePlan = false } = {}) {
  const out = { idx, kind: quiz.kind, letters: [], guessed: false, ok: false, via: 'mouse', dismissed: 0 };
  if(shouldStop?.())return out;
  const allowed = async () => {
    if (shouldStop?.()) return false;
    await beforeAction?.();
    return !shouldStop?.();
  };
  const opts = Array.isArray(quiz.opts) ? quiz.opts : [];
  const wanted = (plan && Array.isArray(plan.letters) ? plan.letters : [])
    .map((l) => String(l || '').toUpperCase().trim())
    .filter((l) => opts.some((o) => o.letter === l));
  if (requirePlan && ((quiz.kind==='choice' && !wanted.length) || (quiz.kind==='fill' && !plan?.text))) return {...out,via:'review'};
  if (requirePlan && (quiz.kind!=='choice' || !quiz.stem || wanted.length!==plan?.letters?.length ||
      new Set(wanted).size!==wanted.length || !quiz.submit)) return {...out,via:'review'};
  const currentQuestion=async()=>{
    const live=await videoQuiz(page,idx)
    if (shouldStop?.() || !live || live.stem!==quiz.stem || live.kind!==quiz.kind || !live.submit ||
        live.opts?.length!==opts.length ||
        live.opts.some((o,i)=>o.letter!==opts[i].letter || o.text!==opts[i].text || (o.selected && !wanted.includes(o.letter)))) return null
    return live
  }
  out.letters = wanted.length ? wanted : opts[0] ? [opts[0].letter] : [];
  out.guessed = !wanted.length;

  if (quiz.kind === 'choice' && out.letters.length) {
    for (const l of out.letters) {
      let o = opts.find((x) => x.letter === l);
      if(shouldStop?.())return out;
      if (!o) continue;
      if (!(await allowed())) return out;
      if (requirePlan) {
        o = (await currentQuestion())?.opts.find(x=>x.letter===l);
        if (!o) return {...out,via:'review'};
        if (o.selected) continue;
      }
      try { await page.click(o.x,o.y); } catch { return {...out,via:'unconfirmed'}; }
      await sleepUnless(320, shouldStop);
    }
    await sleepUnless(250, shouldStop);
    if(shouldStop?.())return out;
    if (!(await allowed())) return out;
    const live = requirePlan ? await currentQuestion() : quiz;
    if (!live || (requirePlan && live.opts.some(o=>o.selected!==wanted.includes(o.letter)))) return {...out,via:'review'};
    if (live.submit && !shouldStop?.()) {
      try { await page.click(live.submit.x,live.submit.y); } catch { return {...out,via:'unconfirmed'}; }
    }
    await sleepUnless(1500, shouldStop);
    if (shouldStop?.()) return out;
    if (requirePlan && !(await allowed())) return out;
    if (!(await videoQuiz(page, idx))) {
      if (requirePlan) {
        const valid = await page.evaluate('1').catch(()=>0);
        if (valid!==1 || shouldStop?.()) return {...out,via:'unconfirmed'};
        out.via='popup-closed';
      }
      out.ok = true;
      return out;
    }
    if (requirePlan) return {...out,via:'unconfirmed'};
    // 鼠标点空了（被别的浮层挡住）：用 JS 直接点到选项和提交按钮上
    if(shouldStop?.())return out;
    const n = await page.evaluate(videoQuizClickExpr(out.letters)).catch(() => 0);
    log({ ev: 'video-quiz-jsclick', idx, n, letters: out.letters });
    await sleepUnless(1400, shouldStop);
    if (shouldStop?.()) return out;
    if (!(await videoQuiz(page, idx))) {
      out.ok = true;
      out.via = 'js';
      return out;
    }
  } else if (quiz.kind === 'fill' && Array.isArray(quiz.inputs) && quiz.inputs.length && plan && plan.text) {
    if (!(await allowed())) return out;
    const p = quiz.inputs[0];
    await page.click(p.x, p.y).catch(() => {});
    await sleepUnless(200, shouldStop);
    if(shouldStop?.())return out;
    if (!(await allowed())) return out;
    if (typeof page.typeText === 'function') await page.typeText(String(plan.text)).catch(() => {});
    await sleepUnless(300, shouldStop);
    if(shouldStop?.())return out;
    if (!(await allowed())) return out;
    if (quiz.submit) await page.click(quiz.submit.x, quiz.submit.y).catch(() => {});
    await sleepUnless(1500, shouldStop);
    if (shouldStop?.()) return out;
    if (!(await videoQuiz(page, idx))) {
      out.ok = true;
      return out;
    }
  }

  if (requirePlan) return {...out,via:'unconfirmed'};
  // 兜底：答不掉就把弹层摘掉——否则这个任务点一定判 stuck
  if(shouldStop?.())return out;
  out.dismissed = await page.evaluate(VIDEO_QUIZ_DISMISS).catch(() => 0);
  out.via = 'dismiss';
  await sleepUnless(600, shouldStop);
  out.ok = !(await videoQuiz(page, idx));
  log({ ev: 'video-quiz-dismiss', idx, n: out.dismissed, ok: out.ok, letters: out.letters });
  return out;
}

/**
 * 播放第 idx 个视频框架。
 * 计点三要素：真实鼠标点击启动、使用可用速度、播到结束（ended 或 t>=d-2）。
 * 两个已知长尾：
 *   1) 后台标签里的播放器根本不初始化（duration 一直 0）→ 开播前/卡住时把页面推到前台并重载播放器；
 *   2) 播放中途弹题（.ans-videoquiz）→ 不答完播放器不再走，狂点播放键无效 → 先答弹题。
 * 返回 { k, d, t, sec, clicks, quizzes, reloads }
 */
export async function playVideo(page, idx, budgetSec = 900, { videoRate=null, deadline=Infinity, log = () => {}, onTick, guard, onActivate, onQuiz, shouldStop, beforeAction, allowQuizSubmit = true, requirePlan = false } = {}) {
  if(shouldStop?.()||Date.now()>=deadline)return {k:'stopped'};
  let g = await vidGeo(page, idx);
  if (!g) {
    await sleepUnless(1500, shouldStop);
    if (shouldStop?.()) return {k:'stopped'};
    g = await vidGeo(page, idx);
    if (!g) return { k: 'nogeo' };
  }
  let st = await vstate(page, idx);
  if (Array.isArray(st) && st[3]) return { k: 'already', d: st[1] };

  const quizzes = [];
  let lastActivate = 0;
  const activate = async (why, force = false) => {
    if (shouldStop?.()||!onActivate) return null;
    const now = Date.now();
    if (!force && now - lastActivate < 8000) return null;
    lastActivate = now;
    try {
      const back = await onActivate(why);
      log({ ev: 'video-activate', idx, why: String(why || ''), back });
      return back;
    } catch {
      return null;
    }
  };

  // 先把任务页推到前台再开播：后台标签常见「视频元数据都不加载」
  if (onActivate) {
    await activate('start', true);
    await sleepUnless(1200, shouldStop);
    g = (await vidGeo(page, idx)) || g;
  }

  const t0 = Date.now();
  let clicks = 0;
  let stuck = 0;
  let zeroDur = 0;
  let reloads = 0;
  let revives = 0;
  let rateTried=false, applied=false,rateAttempts=0,sample=null,rateReported=null,unreadable=0;
  let until=Math.min(deadline,t0+budgetSec*1000)
  let answered = 0;
  let quizMuted = false;
  let lastStem = '';

  while (Date.now()<until) {
    if(shouldStop?.())return {k:'stopped'};
    // 每轮先看有没有人工验证（人脸/活体/实人认证）：命中立即收手，交给上层停机
    if (guard) {
      const hit = await guard().catch(() => null);
      if (!hit || hit.unavailable) return {k:'unverified', clicks, quizzes, reloads};
      if (hit && hit.hit) return { k: 'human', hit, d: 0, t: 0, clicks, quizzes, reloads };
    }

    // 1) 弹题优先：它盖在播放器前面时，任何「继续播放」的点击都落不到播放键上
    if(shouldStop?.())return {k:'stopped'};
    if (!quizMuted) {
      const q = await videoQuiz(page, idx);
      if (shouldStop?.()) return {k:'stopped'};
      if (q && (q.kind === 'choice' || q.kind === 'fill')) {
        if (!allowQuizSubmit || (requirePlan && q.stem && q.stem === lastStem)) return {k:'quiz-pending',clicks,quizzes,reloads};
        if (answered >= 30) {
          log({ ev: 'video-quiz-loop', idx, answered });
          return { k: 'quizloop', d: 0, t: 0, clicks, quizzes, reloads };
        }
        if (q.stem && q.stem === lastStem && answered > 0) {
          // 同一道题反复出现：说明怎么点都没交上去，停掉弹题轮询，专心把视频推起来
          quizMuted = true;
          log({ ev: 'video-quiz-mute', idx });
        } else {
          lastStem = q.stem || '';
          const plan = onQuiz ? await onQuiz(q).catch(() => null) : null;
          log({
            ev: 'video-quiz-probe',
            idx,
            kind: q.kind,
            options:q.opts?.length||0,confidence:plan?.confidence,
          });
          if(shouldStop?.())return {k:'stopped'};
          const ans = await answerVideoQuiz(page, idx, q, plan, { log,shouldStop,beforeAction,requirePlan });
          if (shouldStop?.()) return {k:'stopped'};
          answered++;
          const rec = {
            kind: q.kind,
            choices: ans.letters?.length||0,
            guessed: !!ans.guessed,
            ok: !!ans.ok,
            via: ans.via,
            dismissed: ans.dismissed || 0,
          };
          quizzes.push({...rec,letters:ans.letters});
          log({ ev: 'video-quiz', idx, ...rec });
          if (requirePlan && !ans.ok) return {k:'quiz-pending',clicks,quizzes,reloads};
          await sleepUnless(1500, shouldStop);
          await activate('after-quiz', true);
          g = (await vidGeo(page, idx)) || g;
          if (!shouldStop?.()) await beforeAction?.();
          if (g&&!shouldStop?.()) await page.click(g[0], g[1]).catch(() => {});
          continue;
        }
      }
    }

    st = await vstate(page, idx);
    if (typeof st === 'string') {
      if (st === 'nof'||++unreadable>=6) return { k: 'nof', quizzes, reloads };
      await sleepUnless(1500,shouldStop)
    } else if (Array.isArray(st)) {
      const [t, d, paused, ended] = st;
      unreadable=0
      if(videoRate && !rateTried && !paused && !ended && d>0 && t<d-2){
        rateAttempts++
        const result=await setPlayerRate(page,idx,videoRate,{beforeAction,shouldStop})
        if(shouldStop?.())return {k:'stopped'}
        rateTried=rateAttempts>=3||!['loading','hidden','unavailable'].includes(result.status)
        applied=result.status==='applied'
        if(Number.isFinite(result.actual))st[4]=result.actual
        log({ev:'video-rate',idx,requested:videoRate,...result})
      }else if(applied && Number.isFinite(st[4]) && st[4]!==videoRate){
        applied=false
        log({ev:'video-rate',idx,requested:videoRate,status:'changed',actual:st[4]})
      }
      if(d>0&&Number.isFinite(d)&&Number.isFinite(t)){
        sample=playbackSample(sample,{now:Date.now(),t,d,paused,rate:st[4],deadline})
        until=sample.end
        if(sample.stalled&&!ended&&t<d-2)return {k:'stuck',reason:'clock-stalled',t,d,quizzes,reloads}
        if(sample.observed!==null&&videoRate){
          const effective=Math.abs(sample.observed-videoRate)<=Math.max(0.12,videoRate*.1)&&st[4]===videoRate
          if(effective!==rateReported){
            rateReported=effective
            log({ev:'video-clock',idx,requested:videoRate,actual:st[4],observed:sample.observed,effective})
          }
        }
      }
      if (onTick) onTick({ t, d, paused, ended, rate:st[4],observed:sample?.observed,budgetLeft:sample?.budgetLeft, sec: Math.round((Date.now() - t0) / 1000) });
      if(shouldStop?.())return {k:'stopped'};
      if (ended || (d > 0 && t >= d - 0.15)) {
        return { k: 'fin', d, t, sec: Math.round((Date.now() - t0) / 1000), clicks, quizzes, reloads };
      }
      // 拿不到 duration（d=0）：多半是播放器在后台标签里没初始化。
      // 先推到前台 + 重载播放器再来一次，别像以前那样 40 秒就判死。
      if (!(d > 0)) zeroDur++;
      else zeroDur = 0;
      if (zeroDur >= 3 && reloads < 2) {
        reloads++;rateTried=false;rateAttempts=0;applied=false;sample=null;
        await activate('nof-reload', true);
        if(shouldStop?.())return {k:'stopped'};
        const rr = await page.evaluate(videoReloadExpr(idx)).catch(() => 'err');
        log({ ev: 'video-reload', idx, n: reloads, r: rr, d });
        await sleepUnless(4000, shouldStop);
        g = (await vidGeo(page, idx)) || g;
        if (!shouldStop?.()) await beforeAction?.();
        if (g&&!shouldStop?.()) await page.click(g[0], g[1]).catch(() => {});
        continue;
      }
      if (zeroDur >= 8) {
        log({ ev: 'video-noduration', idx, t, d, clicks, reloads, sec: Math.round((Date.now() - t0) / 1000) });
        return { k: 'nof', d, t, clicks, reloads, quizzes, reason: 'duration-0' };
      }
      if (paused === 1 || (t <= 0.2 && !d)) stuck++;
      else stuck = 0;
      // 一开始就停着：别干等 10 秒，直接先给一次真实点击
      if (clicks === 0 && paused===1 && t <= 0.2) stuck = Math.max(stuck, 2);
      if (stuck >= 2) {
        await activate('stuck');
        if(shouldStop?.())return {k:'stopped'};
        await beforeAction?.();
        if (shouldStop?.()) return {k:'stopped'};
        await page.evaluate(KILL).catch(() => {});
        g = (await vidGeo(page, idx)) || g;
        if (!shouldStop?.()) await beforeAction?.();
        if (g&&!shouldStop?.()) await page.click(g[0], g[1]).catch(() => {});
        clicks++;
        // 真实点击也推不动：直接调 video.play()（和用户脚本同款兜底）
        if (clicks >= 3 && revives < 2) {
          revives++;
          if(shouldStop?.())return {k:'stopped'};
          const rv = await page.evaluate(videoReviveExpr(idx)).catch(() => null);
          log({ ev: 'video-revive', idx, n: revives, r: rv });
        }
        if (clicks > (d > 0 ? 14 : 5)) return { k: 'stuck', d, t, clicks, quizzes, reloads, revives };
        stuck = 0;
      }
      if (paused === 1 && t <= 0.2) await sleepUnless(2000, shouldStop);
      else if(st[4]>2)await sleepUnless(800,shouldStop);
      else await sleepUnless(5000, shouldStop);
    } else {
      if(++unreadable>=6)return {k:'nof',reason:'missing-state',quizzes,reloads}
      await sleepUnless(3000, shouldStop);
    }
  }
  if(shouldStop?.()||Date.now()>=deadline)return {k:'stopped',reason:'deadline-or-stop'};
  st = await vstate(page, idx);
  return { k: 'timeout', d: Array.isArray(st) ? st[1] : 0, t: Array.isArray(st) ? st[0] : 0, quizzes, reloads };
}

/**
 * 滚动第 idx 个文档框架到底（真实滚轮事件）。
 * 返回 {k:'rolled'|'already'|'nogeo', sh, st, wheels}
 */
export async function rollDoc(page, idx, { log = () => {}, maxWheels = 52, step = 760, gapMs = 680, maxMs = 90000, settleMs = 4500, jsGapMs = 200, shouldStop, beforeAction } = {}) {
  const t0 = Date.now();
  // 内层阅读器偶尔会卡住（页面无响应时每次 evaluate 都要等到 20s 超时），
  // 所以这里给单次取度量设短超时，并在总耗时超预算时果断放弃，避免一个文档节点吃掉好几分钟。
  const metric = async () => {
    try {
      return await page.evaluate(pdfMetricExpr(idx), { timeoutMs: 2500 });
    } catch {
      return null;
    }
  };
  if(shouldStop?.())return {k:'stopped'};
  let g = await page.evaluate(pdfGeoExpr(idx)).catch(() => null);
  if (!g) return { k: 'nogeo' };
  let m = await metric();
  if(!m||m[1]<=m[2]+50){
    const read=()=>page.evaluate(readerStateExpr(idx),{timeoutMs:2500}).catch(()=>null)
    let state=await read()
    // Give a single page time to finish painting. Missing metrics or a
    // paginated viewer do not justify 52 wheel actions against an empty shell.
    for(let i=0;state?.layout&&i<6&&['loading','empty','fits'].includes(state.layout);i++){
      await sleepUnless(i===0?350:550,shouldStop)
      if(shouldStop?.())return {k:'stopped'}
      const prev=state.layout
      state=await read()
      if(state?.layout==='fits'&&prev==='fits')break
    }
    if(shouldStop?.())return {k:'stopped'}
    if(state?.layout==='pages'){
      let turns=0,why=''
      while(state.page<state.total&&turns<90&&Date.now()-t0<maxMs){
        if(!state.next){why='disabled-or-ambiguous';break}
        if(shouldStop?.())return {k:'stopped'}
        await beforeAction?.()
        if(shouldStop?.())return {k:'stopped'}
        const clicked=await page.evaluate(pptPageExpr(idx,state.page,state.total),{timeoutMs:2500}).catch(()=>null)
        if(!clicked?.clicked){why='changed-reader';break}
        let next
        for(const ms of [500,400,600,900]){
          await sleepUnless(ms,shouldStop)
          if(shouldStop?.())return {k:'stopped'}
          next=await read()
          if(next?.layout==='pages'&&next.page!==state.page)break
        }
        if(next?.layout!=='pages'||next.total!==state.total||next.page!==state.page+1){
          why='page-not-verified';break
        }
        turns++;state=next
      }
      if(!why&&state.page!==state.total)why='turn-budget'
      const atEnd=!why&&state.page===state.total
      if(atEnd)await sleepUnless(settleMs,shouldStop)
      if(shouldStop?.())return {k:'stopped'}
      log({ev:'doc-ppted',idx,turns,page:state.page,total:state.total,atEnd,why})
      return {k:'pptpaged',turns,page:state.page,total:state.total,atEnd,why}
    }
    if(state?.layout==='fits'){
      await sleepUnless(settleMs,shouldStop)
      if(shouldStop?.())return {k:'stopped'}
      state=await read()
      if(state?.layout==='fits')return {k:'single-page',atEnd:true,wheels:0}
    }
    if(state?.layout&&state.layout!=='scroll')return {k:'reader-unverified',reason:state.layout,wheels:0}
    m=await metric()
    if(!m||m[1]<=m[2]+50)return {k:'nogeo',reason:'no-scroll-range',wheels:0}
  }
  let st = m ? m[0] : 0;
  let sh = m ? m[1] : 0;
  const ch = m ? m[2] : 0;
  if (sh > 0 && sh > ch + 100 && st + ch >= sh - 6) return { k: 'already', sh, st };

  let wheels = 0;
  let miss = 0;
  let stuck = 0;
  let jsScrolls = 0;
  let ch2 = ch;
  let sawMetric = !!(m && (sh > 0 || ch > 0));
  // 真实滚轮在长文档上很慢：CDP 每次 wheel + 回读度量可能耗掉十几秒，
  // 90 秒预算只够滚 7 次（27894px 的文档需要 30+ 次），平台就会判为没读完。
  // 保留前几次真实滚轮，之后对同源内层阅读器直接分块改 scrollTop，快速补到页底；
  // 仍会派发 scroll 事件并留出平台上报时间，不是一次性跳到底。
  const atBottom = () => sh > 0 && sh > ch2 + 50 && st + ch2 >= sh - 6;
  const finishByJs = async (budgetMs = 45000) => {
    const t1 = Date.now();
    let lastSt = st;
    let idle = 0;
    for (let i = 0; i < 80; i++) {
      if(shouldStop?.())return false;
      if (Date.now() - t1 > budgetMs) break;
      await beforeAction?.();
      if (shouldStop?.()) return false;
      if (atBottom()) return true;
      const remaining = sh > 0 ? Math.max(0, sh - ch2 - st) : 0;
      const delta = remaining > 0 ? Math.min(remaining, Math.max(step, 1600)) : Math.max(step, 1600);
      const got = await page.evaluate(pdfScrollExpr(idx, delta), { timeoutMs: 2500 }).catch(() => null);
      jsScrolls++;
      if (!got) { await sleepUnless(180, shouldStop); continue; }
      st = got[0];
      sh = got[1];
      ch2 = got[2] || ch2;
      if (sh > 0 || ch2 > 0) sawMetric = true;
      if (atBottom()) return true;
      if (st <= lastSt) idle++; else idle = 0;
      lastSt = st;
      if (idle >= 4) break;
      await sleepUnless(jsGapMs, shouldStop);
    }
    return false;
  };
  let jsFast = false;
  let jsTried = false;
  for (let i = 0; i < maxWheels; i++) {
    if(shouldStop?.())return {k:'stopped'};
    if (Date.now() - t0 > maxMs) {
      // 超时前先尝试 JS 补到底；成功则不算失败，避免把长文档误记成 doc-unconfirmed。
      if (sawMetric && !atBottom()) {
        jsTried = true;
        const ok = await finishByJs(Math.min(45000, Math.max(10000, maxMs)));
        if (ok) {
          jsFast = true;
          await sleepUnless(settleMs, shouldStop);
          log({ ev: 'doc-rolled', idx, wheels, sh, st, metric: sawMetric, k: 'js-finish', jsScrolls });
          return { k: 'rolled', sh, st, ch: ch2, wheels, jsScrolls, jsFast: true };
        }
      }
      log({ ev: 'doc-rolled', idx, wheels, sh, st, metric: sawMetric, k: 'timeout', jsScrolls });
      return { k: sawMetric ? 'rolled' : 'nogeo', sh, st, ch: ch2, wheels, jsScrolls, timeout: true };
    }
    // 画面可能滚动后 iframe 位置变化，定期重取坐标
    if (i % 6 === 0) {
      const g2 = await page.evaluate(pdfGeoExpr(idx)).catch(() => null);
      if (g2) g = g2;
    }
    if(shouldStop?.())return {k:'stopped'};
    const prevSt = st;
    if (wheels >= 3 && !jsFast && !jsTried && !atBottom() && sh > ch2 + 4000) {
      // 滚轮已经在动但离底部仍很远：切到 JS 分块补滚，别把 90 秒耗在 7 次 wheel 上。
      jsTried = true;
      if (await finishByJs(45000)) {
        jsFast = true;
        break;
      }
    }
    if(shouldStop?.())return {k:'stopped'};
    await beforeAction?.();
    if (shouldStop?.()) return {k:'stopped'};
    if (stuck >= 7)break;
    if (stuck >= 2) {
      // 滚轮每次都“滚了但位置不动” = 指针根本不在真正的滚动容器上（三层嵌套 iframe）。
      // 内层文档同源可访问，直接改它的 scrollTop，比在这儿耗 60s 靠谱。
      const got = await page.evaluate(pdfScrollExpr(idx, Math.max(step, 700)), { timeoutMs: 2500 }).catch(() => null);
      jsScrolls++;
      if (got) {
        st = got[0];
        sh = got[1];
        ch2 = got[2] || ch2;
        if (sh > 0 || ch2 > 0) sawMetric = true;
      }
      await sleepUnless(280, shouldStop);
    } else {
      await page.wheel(g[0], g[1], step).catch(() => {});
      await sleepUnless(gapMs, shouldStop);
      m = await metric();
      if (m) {
        miss = 0;
        st = m[0];
        sh = m[1];
        ch2 = m[2] || ch2;
        if (sh > 0 || (m[2] || 0) > 0) sawMetric = true;
      } else if (++miss >= 4) {
        // 连续读不到度量：页面大概率是无响应的错误页，别继续空转
        log({ ev: 'doc-rolled', idx, wheels, sh, st, metric: sawMetric, k: 'nometric', jsScrolls });
        return { k: 'nogeo', sh, st, wheels, jsScrolls };
      }
    }
    wheels++;
    if (st <= prevSt) stuck++; else stuck = 0;
    if (sh > ch2 + 50 && st + ch2 >= sh - 6) break;
  }
  if(shouldStop?.())return {k:'stopped'};
  if (sawMetric && !atBottom() && !jsFast) {
    if (await finishByJs(30000)) jsFast = true;
  }
  await sleepUnless(settleMs, shouldStop); // 等平台上报阅读进度
  if(shouldStop?.())return {k:'stopped'};
  log({ ev: 'doc-rolled', idx, wheels, sh, st, ch: ch2, metric: sawMetric, k: jsFast ? 'js-finish' : 'wheel' });
  if (!sawMetric) return { k:'nogeo',sh,st,wheels };
  return { k: 'rolled', sh, st, ch: ch2, wheels, jsScrolls, jsFast, atBottom: atBottom() };
}

/** 当前页面是否还有视频/文档框架，用于判断是否需要继续 */
export async function describeFrames(page) {
  const f = await frames(page);
  return f && f.total ? `iframe×${f.total}（video ${f.vid.length} / pdf ${f.pdf.length} / work ${f.work.length}）` : '无子框架';
}

export function summarizeResult(r) {
  if (!r) return '';
  return truncate(JSON.stringify(r), 160);
}
