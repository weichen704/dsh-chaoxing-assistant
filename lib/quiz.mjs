import {hasDiagram} from './question-media.mjs'
import {treeExpression} from './card-view.mjs'
import {paperFingerprint,inspectPaper,checkedExpr,mayWrite,quizReceipt,stopResult} from './submission.mjs';
// 章节测验：抓题（含反爬字体解码）→ 回填 → 提交 → 校验。
import { sleep, sleepUnless, truncate } from './util.mjs';
import {
  QUIZ_EXTRACT,
  QUIZ_STATE,
  FONT_HARVEST,
  quizFillExpr,
  quizReeditFillExpr,
  QUIZ_SUBMIT,
  QUIZ_CONFIRM,
  QUIZ_RECEIPT_PROBE,
  quizCheckExpr,
  QUIZ_BLANK_COUNT,
} from './extract.mjs';
import { cardsUrl, pageIsCaptcha, solveCaptcha, resolveFontMap, decodeWith } from './chaoxing.mjs';
import { resolveQuizImages } from './stemimg.mjs';

// 字体解码覆盖率低于该值就视为"题干不可读"：不答题、不交卷、不复用旧答案。
// 覆盖率 = 识别出的字形数 / 该字体在本页实际需要的字形数（fontmap.py 的 RESULT.need）。
export const FONT_DECODE_MIN = 0.6;

export function quizAnswerKey(course, kid, num, account) {
  if(account)return [account,course.courseid,course.clazzid,course.cpi,kid,num].map(x=>encodeURIComponent(String(x??''))).join(':')
  return `${course.courseid}:${kid}:${num}`;
}

/** 校验/规整一份答案计划：[{i,letters?:['A'],text?:'...'}] */
export function normalizePlan(answers) {
  if (!Array.isArray(answers)) return [];
  return answers.map((a, idx) => {
    a = a && typeof a === 'object' ? a : {};
    const q = { i: Number(a.i ?? a.index ?? idx) };
    if (a.qid != null && String(a.qid).trim()) q.qid = String(a.qid).trim();
    const letters = a.letters || a.answer || a.answers || a.letter;
    if (Array.isArray(letters)) q.letters = letters.map((x) => String(x).trim().toUpperCase()).filter(Boolean);
    else if (typeof letters === 'string' && letters.trim()) q.letters = letters.replace(/[^A-Za-z]/g, '').toUpperCase().split('');
    // 选项文字：页面每次打开都会打乱选项顺序，按文字匹配比按字母可靠
    const texts = a.texts ?? a.optionTexts;
    if (Array.isArray(texts) && texts.length) q.texts = texts.map((x) => String(x ?? ''));
    // 原始乱码选项文字（字体加密页面上提取到的原文）：回填时优先按它匹配
    const rawTexts = a.rawTexts;
    if (Array.isArray(rawTexts) && rawTexts.length) q.rawTexts = rawTexts.map((x) => String(x ?? ''));
    const text = a.text ?? a.fill ?? a.value;
    if (text !== undefined && text !== null && String(text).trim() !== '') q.text = String(text);
    return q;
  });
}

/**
 * 给答案计划附加「原始乱码选项文字」（rawTexts）。
 * 提取与回填都发生在字体加密的页面上，解码文字对不上页面乱码；
 * 只有提取时的原始文字能 raw↔raw 命中（quizFillExpr 的 matchByText 优先用它）。
 * 纯函数，便于离线测试。
 * @param {Array} answers [{i, letters?, texts?, text?}]
 * @param {Array} items   QUIZ_EXTRACT 的 items（opts 带 raw、letter 为提取侧字母）
 * @returns {Array} 浅拷贝后的答案数组；无匹配时保持原对象引用
 */
export function attachRawTexts(answers, items) {
  if (!Array.isArray(answers) || !Array.isArray(items) || !items.length) return answers;
  const byI = new Map(items.map((it) => [Number(it.i), it]));
  return answers.map((a) => {
    const it = byI.get(Number(a.i));
    if (!it || !Array.isArray(a.letters) || !a.letters.length || !Array.isArray(it.opts)) return a;
    const rawTexts = a.letters.map((L) => {
      const want = String(L).trim().toUpperCase();
      const opt = it.opts.find((o) => String((o && o.letter) || '').toUpperCase() === want);
      return opt && typeof opt.raw === 'string' && opt.raw ? opt.raw : '';
    });
    if (rawTexts.some((t) => t)) return { ...a, rawTexts };
    return a;
  });
}

/**
 * 是否「已经交过卷」的纯判据（给全自动与测试共用）。
 * 只有页面明确回显提交/批阅/成绩，或全部题目都带阅卷信息时才算已交；
 * 单看 graded===total 会把「每题都有空 .Py_answer 占位」的新卷误判成已交。
 */
export function quizAlreadySubmitted({ submitted, attempted, graded, total, answered } = {}) {
  const n = Number(total) || 0;
  if (n <= 0) return false;
  if (submitted) return true;
  if (!attempted) return false;
  // 只有每题都真读出了「我的答案」才认作已经交过卷。未作答的新版测验页每题都有空的
  // .Py_answer 占位，历史上 graded==total 因此恒真，让全自动把整批章节测验都跳过了。
  return (Number(answered) || 0) >= n;
}

/**
 * 缓存答案是否还能直接复用。旧实现只比缓存里的 minConfidence，缓存命中就伪造 gate.ok=true，
 * 于是字体解码失败时存下的乱码答案会在下一轮被当成"高置信度答案"原样提交。
 * 这里额外要求：缓存必须带字体指纹，且当时字体解码覆盖率够高（否则题干本身是乱码）。
 * @returns {{ok:boolean, why?:string, cacheMin?:number}}
 */
export function answerCacheUsable(cached, quiz, minConfidence) {
  if (!cached || !Array.isArray(cached.answers) || !cached.answers.length) return { ok: false, why: 'empty' };
  if(quiz?.items?.some(hasDiagram)&&cached.diagramVerified!==true)return {ok:false,why:'diagram-unreviewed'}
  // Every live extraction has a fingerprint. Older caches can remain as
  // references but cannot authorize a submission against a different paper.
  if (quiz && Object.hasOwn(quiz,'fingerprint')) {
    if (!quiz.fingerprint || cached.fingerprint !== quiz.fingerprint) return {ok:false, why:'paper-mismatch'};
    if (!Number.isFinite(cached.gateMin) || cached.gateMin < 0 || cached.gateMin > 1) return {ok:false, why:'missing-confidence'};
  }
  const cacheMin = Number.isFinite(Number(cached.minConfidence)) ? Number(cached.minConfidence) : 0.75;
  if (cached.gateMin != null && (!Number.isFinite(cached.gateMin) || cached.gateMin < Number(minConfidence))) return {ok:false, why:'below-threshold',cacheMin:cached.gateMin};
  if (Number(minConfidence) > cacheMin) return { ok: false, why: 'threshold', cacheMin };
  const md5 = String((quiz && quiz.md5) || '');
  const got = String(cached.fontMd5 || '');
  if (got !== md5) return { ok: false, why: 'font-mismatch', cacheMin };
  // 题干/选项图片的识别结果也进了题干：图片集合或识别文字变了，旧答案就不可复用。
  // 旧缓存没有 imgSig，会被判一次失效（安全方向：重抓重解，而不是拿旧答案盲交）。
  if (String(cached.imgSig || '') !== String((quiz && quiz.imgSig) || '')) return { ok: false, why: 'img-mismatch', cacheMin };
  if (quiz && quiz.fontFound) {
    // 当前这一页本身就没解开（字体换了、OCR 失败）：旧答案也不能交，题干和图
    // 选项的对应关系已经不可靠。
    const now = Number(quiz.decodeRatio);
    if (!Number.isFinite(now) || now < FONT_DECODE_MIN) return { ok: false, why: 'decode-low-now', cacheMin };
    const ratio = Number(cached.decodeRatio);
    if (!Number.isFinite(ratio) || ratio < FONT_DECODE_MIN) return { ok: false, why: 'decode-low', cacheMin };
  }
  return { ok: true, cacheMin: cached.gateMin ?? cacheMin };
}

/**
 * 打开测验页并抓题。返回
 * { ok, items:[{i,stem,opts,type,inputs,correct,graded}], md5, mapped, alreadySubmitted }
 */
export async function fetchQuiz(page, course, kid, num = 0, ctx = {}) {
  const log = ctx.log || (() => {});
  const url = cardsUrl(course, kid, num);
  let raw = null;
  for (let attempt = 0; attempt < 3 && !raw; attempt++) {
    if (ctx.shouldStop?.()) return stopResult();
    await page.goto(url + (attempt ? '&t=' + Date.now() : ''), { waitMs: 13000 });
    if (!(await mayWrite(page, ctx))) return stopResult();
    if (await pageIsCaptcha(page)) {
      const solved = await solveCaptcha(page, ctx);
      if (!solved.ok) return { ok: false, reason: 'captcha', imagePath: solved.imagePath };
    }
    // 等题目框架真正渲染：题目在 cards → modules/work → api/work → doHomeWorkNew 的
    // 多层 iframe 里，只数顶层 document 永远看不到 .TiMu（chaoxing_exam quiz_fetch 超时的原因）。
    // 这里逐层下钻统计，命中后才跑一次完整抓取（避免每 2s 重跑含字体表 base64 的 QUIZ_EXTRACT）。
    const timuCount = `(function () {
      function count(d, depth) {
        var n = 0;
        try { n = d.querySelectorAll('.TiMu').length; } catch (e) { n = 0; }
        if (n > 0) return n;
        if (depth >= 4) return 0;
        try {
          var fs = d.querySelectorAll('iframe');
          for (var i = 0; i < fs.length; i++) {
            try { n += count(fs[i].contentDocument, depth + 1); } catch (e) {}
          }
        } catch (e) {}
        return n;
      }
      try { return count(document, 0); } catch (e) { return 0; }
    })()`;
    for (let w = 0; w < 48; w++) {
      if (ctx.shouldStop?.()) return stopResult();
      const n = await page.evaluate(timuCount).catch(() => 0);
      if (n > 0) {
        raw = await page.evaluate(QUIZ_EXTRACT).catch(() => null);
        if (raw && raw.ok && raw.items && raw.items.length) break;
        raw = null;
      }
      await sleepUnless(500, ctx.shouldStop);
    }
    if (!raw) log({ ev: 'quiz-retry', kid, num, attempt });
  }
  if (!raw) return { ok: false, reason: 'no-quiz' };
  return finalizeQuiz(raw,ctx,kid,page);
}

/** 把题目解析结果转成对外的 items（含字体解码） */
async function finalizeQuiz(raw,ctx={},kid='',page) {
  if (ctx.shouldStop?.()) return stopResult();
  const log = ctx.log || (() => {});
  let map = {};
  let md5 = '';
  let mapped = 0;
  let need = 0;
  if (raw.font) {
    try {
      const r = await resolveFontMap(raw.font, raw.chars, ctx);
      map = r.map;
      md5 = r.md5;
      mapped = Object.keys(map).length;
      need = Number(r.need) || 0;
    } catch (e) {
      log({ ev: 'quiz-font-fail', kid, err: truncate(e.message, 160) });
    }
  }
  const fontChars = String(raw.chars || '').length;
  // 字体解码覆盖率 = mapped/need。need 是「本页字符 ∩ 该字体 cmap」的数量（fontmap.py 的
  // RESULT.need）；页面里的普通汉字（不在反爬字体 cmap 里）本来就无需解码，不能算进分母。
  // 拿全部汉字当分母会把「字体只覆盖题目区」的页面误判成解码失败。
  const decodeBase = need > 0 ? need : fontChars;
  const decodeRatio = decodeBase > 0 ? Math.max(0, Math.min(1, mapped / decodeBase)) : mapped > 0 ? 1 : 0;
  const decode = (s) => decodeWith(map, s);
  const items = (raw.items || []).map((it) => ({
    ...it,
    stem: decode(it.stem),
    opts: (it.opts || []).map((o) => ({ ...o, text: decode(o.text) })),
  }));
  // 题干里 [[CXIMG:n]] 是图片占位符：下载 + 识别后替换成 Ω、μ、"220" 等文字。
  // 识别不了就保留【图片】并让 imgUnresolved>0，engine 会拒绝答题/交卷——
  // 缺单位的题干（R=125, C=31.8F）会让模型算出错误答案，宁可跳过也不能盲交。
  if (ctx.shouldStop?.()) return stopResult();
  const imgInfo = await resolveQuizImages(items, {
    referer: raw.url,
    page,shouldStop:ctx.shouldStop,vision:(!raw.submitted&&!raw.attempted&&!items.some(q=>q.graded||q.answered)&&(!raw.font||decodeRatio>=FONT_DECODE_MIN))?ctx.vision:null,
    log,
    python: ctx.python,
  }).catch((e) => {
    if(e?.cxStop)throw e
    log({ev:'quiz-img-fail',kid,reason:'recognition-unavailable'});
    let total = 0;
    for (const it of items) {
      total += (it.imgs || []).length;
      for (const o of it.opts || []) total += (o.imgs || []).length;
    }
    return { imgTotal: total, imgResolved: 0, imgUnresolved: total, imgSig: '', images: [] };
  });
  if(ctx.shouldStop?.())return stopResult()
  const graded = items.filter((it) => it.graded).length;
  // 判「已交过」只看真凭据：页面回显（我的答案/得分/待批阅/提交成功）或题目本身带阅卷信息。
  // 绝不能因为「每道题都有 .Py_answer 占位」就判定 graded 满 → 已提交；
  // 2026-11 的新卷每道题都有空 .Py_answer，旧逻辑把全自动里的每一份新测验都当成已交而跳过。
  const answered = items.filter((it) => it.answered).length;
  const alreadySubmitted = !raw.editable && quizAlreadySubmitted({
    submitted: !!raw.submitted,
    attempted: !!raw.attempted,
    graded,
    total: items.length,
    answered,
  });
  return {
    ok: true,
    url: raw.url,
    fingerprint: paperFingerprint(raw),
    items,
    md5,
    mapped,
    need,
    chars: fontChars,
    decodeRatio,
    fontFound: !!raw.font,
    alreadySubmitted,
    attempted: !!raw.attempted,
    graded,
    answered,
    bodySample: decode(raw.bodyTextSample || '').slice(0, 300),
    imgTotal: imgInfo.imgTotal,
    imgResolved: imgInfo.imgResolved,
    imgUnresolved: imgInfo.imgUnresolved,
    imgSig: imgInfo.imgSig,
    images: imgInfo.images,
  };
}

/** 当前卡片页里有几个 modules/work 框架（一张卡可能挂多个测验） */
export async function quizFrameCount(page) {
  const n = await page
    .evaluate(
      treeExpression+'.info.work.length',
    )
    .catch(() => 0);
  return Number(n) || 0;
}

/** 把 window.__cxRoot 指向第 frameIdx 个 work 框架，后续抓题/回填/提交都只作用在这个测验上 */
export async function setQuizRoot(page, frameIdx = 0) {
  const ok = await page
    .evaluate(
      `(function(){var tree=${treeExpression};var f=tree.nodes[tree.info.work[${Number(frameIdx)||0}]]?.el;window.__cxRoot=f?.contentDocument||null;return !!window.__cxRoot})()`,
    )
    .catch(() => false);
  return !!ok;
}

/** 已经在卡片页上（且 __cxRoot 已设）时抓当前这一个测验的题目 */
export async function fetchQuizHere(page, ctx = {}, kid = '') {
  const log = ctx.log || (() => {});
  let raw = null;
  for (let w = 0; w < 8; w++) {
    if (ctx.shouldStop?.()) return stopResult();
    raw = await page.evaluate(QUIZ_EXTRACT).catch(() => null);
    if (raw && raw.ok && raw.items && raw.items.length) break;
    raw = null;
    await sleepUnless(1200, ctx.shouldStop);
  }
  if (!raw) {
    log({ ev: 'quiz-here-fail', kid });
    return { ok: false, reason: 'no-quiz' };
  }
  return finalizeQuiz(raw,ctx,kid,page);
}

/** 把答案回填到测验页（必须已经停在该测验页上） */
export async function fillQuiz(page, plan, ctx = {}, fingerprint) {
  return fillAndVerify(page, plan, ctx, fingerprint, false);
}

async function fillAndVerify(page, plan, ctx, fingerprint, reedit) {
  if (ctx.shouldStop?.()) return stopResult();
  const p = normalizePlan(plan);
  const paper = fingerprint === undefined ? null : await inspectPaper(page, QUIZ_EXTRACT, fingerprint);
  if (fingerprint !== undefined && !paper) {
    return {ok:false, verified:false, reason:'paper-changed', unverified:p.map(q=>q.i)};
  }
  if (!(await mayWrite(page,ctx))) return stopResult();
  const write = reedit ? quizReeditFillExpr(p) : quizFillExpr(p);
  const result = await page.evaluate(checkedExpr(write,paper)).catch(()=>null);
  if (!result?.ok) return {...result,ok:false,verified:false,reason:result?.reason || 'fill-unavailable'};
  await sleepUnless(reedit?1500:1200, ctx.shouldStop);
  if (!(await mayWrite(page,ctx))) return stopResult();
  const check = await page.evaluate(checkedExpr(quizCheckExpr(p,reedit),paper)).catch(()=>null);
  if (ctx.shouldStop?.()) return stopResult();
  const verified = check?.verified === true && check.total===p.length && check.answered===p.length &&
    Array.isArray(check.missing) && !check.missing.length && !check.mismatch?.length;
  ctx.log?.({ev:reedit?'quiz-reedit-fill':'quiz-fill', plan:p.length, clicked:result.clicked,
    filled:result.filled, missing:check?.missing, mismatch:check?.mismatch, verified});
  return {...result,ok:verified,verified,total:p.length,answered:check?.answered||0,missing:check?.missing||p.map(q=>q.i),
    mismatch:check?.mismatch||[],reason:verified?'':check?.reason||'readback-failed'};
}

/** 点提交 + 二次确认 + 读结果 */
export async function submitQuiz(page, ctx = {}, fingerprint, plan, reedit=false) {
  if (ctx.shouldStop?.()) return stopResult();
  const paper = fingerprint === undefined ? null : await inspectPaper(page, QUIZ_EXTRACT, fingerprint);
  if (fingerprint !== undefined && !paper) {
    return {ok:false, stage:'paper-changed', reason:'题目或页面已发生变化，请核对。'};
  }
  if (!(await mayWrite(page, ctx))) return stopResult();
  const log = ctx.log || (() => {});
  let sub;
  if (paper && !plan?.length) return {ok:false,stage:'answer-changed'};
  const review = plan ? quizCheckExpr(normalizePlan(plan),reedit) : '';
  try { sub = await page.evaluate(checkedExpr(QUIZ_SUBMIT,paper,review)); }
  catch { return { ok: false, stage: 'interrupted', unconfirmed: true }; }
  log({ ev: 'quiz-submit', sub });
  if (!sub?.ok) return { ok: false, stage: sub?.reason || 'submit', unconfirmed: !sub, sub };
  let confirmed = null, state = null, navUrl = '';
  // 最多尝试一次真正的确认。传输中断意味着点击可能已到达页面，禁止再次点击。
  for (let i = 0; i < 38; i++) {
    if (ctx.shouldStop?.()) return stopResult(true);
    if (!(await mayWrite(page, ctx))) return stopResult(true);
    if (!confirmed && i < 24) {
      const c = await page.evaluate(checkedExpr(QUIZ_CONFIRM,paper,review,true)).catch(() => null);
      if (!c || (!c.ok && !c.pending)) return {ok:false,stage:c?.reason || c?.err || 'confirm-interrupted',unconfirmed:true};
      if (c.ok) {
        confirmed = c;
        if (!(await mayWrite(page,ctx))) return stopResult(true);
      }
    }
    if (ctx.shouldStop?.()) return stopResult(true);
    state = await page.evaluate(QUIZ_STATE).catch(() => null);
    if (ctx.shouldStop?.()) return stopResult(true);
    const probe = await page.evaluate(QUIZ_RECEIPT_PROBE).catch(() => null);
    if (ctx.shouldStop?.()) return stopResult(true);
    if (!probe && !state) break;
    if (sub.framed) {
      if (!probe?.scoped || probe.blocked) break;
      // A completed frame can lose all .TiMu nodes. Never fall through to
      // the first remaining quiz on the card, even for a negative receipt.
      if (!probe.hasQuestions) state = null;
      else if (!state?.scoped) break;
    }
    navUrl = probe?.url || '';
    if (state?.failed || probe?.failed || /提交失败|提交超时|无法提交|提交异常/.test(probe?.text || '')) {
      return {ok:false,stage:'rejected',submitted:false};
    }
    // 跳转路径、消失的窗口和已点过的确认框均不能单独证明成功。
    if (probe && !probe.blocked && !probe.pending && !probe.hasSubmit &&
        !state?.hasSubmit && !state?.pending && (probe.success || quizReceipt(state, probe.text))) {
      if (!(await mayWrite(page,ctx))) return stopResult(true);
      const captcha = await pageIsCaptcha(page);
      if (ctx.shouldStop?.()) return stopResult(true);
      const ok = !captcha;
      log({ev:'quiz-result', confirmed, ok, total:state?.total, answered:state?.answered});
      return {ok, stage:ok?'done':'unconfirmed', unconfirmed:!ok, confirmed, submitted:ok, state, captcha, navUrl};
    }
    await sleepUnless(i < 24 ? 500 : 1200, ctx.shouldStop);
  }
  log({ev:'quiz-result',confirmed,ok:false});
  return {ok:false,stage:'unconfirmed',unconfirmed:true,submitted:false,confirmed,state,navUrl};
}

/** 提交前数空题：数不清时返回 {ok:false}，调用方必须当成「可能有空题」处理 */
export async function countQuizBlanks(page) {
  const r = await page.evaluate(QUIZ_BLANK_COUNT).catch((e) => ({ ok: false, err: String((e && e.message) || e) }));
  return r || { ok: false, err: 'no-result' };
}

/** 交卷前发现有空白题时，尽量先点「保存」存草稿（点不到就如实返回，绝不偷偷改成交卷） */
export async function saveQuizDraft(page, ctx = {}, fingerprint) {
  if (ctx.shouldStop?.()) return stopResult();
  if (fingerprint !== undefined && !await inspectPaper(page,QUIZ_EXTRACT,fingerprint)) return {ok:false,reason:'paper-changed'};
  if (!(await mayWrite(page, ctx))) return stopResult();
  const log = ctx.log || (() => {});
  const r = await page
    .evaluate(
      `(function () {
        var target = null;
        function walk(d, depth) {
          if (target || depth > 4) return;
          try { if (d.querySelectorAll('.TiMu').length) { target = d; return; } } catch (e) {}
          try { var fs = d.querySelectorAll('iframe'); for (var i = 0; i < fs.length; i++) { try { if (fs[i].contentDocument) walk(fs[i].contentDocument, depth + 1); } catch (e) {} } } catch (e) {}
        }
        walk(window.__cxRoot || document, 0);
        if (!target) return { ok: false, reason: 'no-quiz' };
        var all = target.querySelectorAll('a,button,input[type=button],span');
        for (var i = 0; i < all.length; i++) {
          var el = all[i];
          var t = String(el.innerText || el.value || '').replace(/\\s+/g, '');
          if ((t === '保存' || t === '暂存' || t === '保存草稿' || t === '保存答案') && el.offsetParent !== null) {
            el.click();
            return { ok: true, label: t };
          }
        }
        return { ok: false, reason: 'no-save-button' };
      })()`,
    )
    .catch((e) => ({ ok: false, err: String((e && e.message) || e) }));
  await sleepUnless(1500, ctx.shouldStop);
  log({ ev: 'quiz-draft-save', ok: !!(r && r.ok), reason: (r && (r.reason || r.err)) || '' });
  return r;
}

/** 提交后等待判分（章节测验一般立即判分） */
export async function waitQuizGraded(page, { timeoutMs = 20000 } = {}) {
  const t0 = Date.now();
  let state = null;
  while (Date.now() - t0 < timeoutMs) {
    state = await page.evaluate(QUIZ_STATE).catch(() => null);
    if (state && state.ok && state.total > 0 && (state.submitted || state.answered >= state.total)) return { ok: true, state };
    await sleep(2000);
  }
  return { ok: false, state };
}

/** 从已判分的测验页里读回正确答案（用作答案缓存/自查） */
export function extractCorrect(items) {
  return items
    .map((it) => ({ i: it.i, stem: it.stem, correct: it.correct || [] }))
    .filter((x) => x.correct.length);
}

export async function harvestFont(page, ctx = {}) {
  const raw = await page.evaluate(FONT_HARVEST).catch(() => null);
  if (!raw || !raw.font) return { map: {}, md5: '' };
  const r = await resolveFontMap(raw.font, raw.chars, ctx);
  return r;
}

/**
 * 已交但没过的测验会显示「修改答案」按钮（span.reediter onclick=location.href="...reEdit=2..."），
 * 拿它的重做页地址。
 */
export async function quizReeditHref(page) {
  const href = await page
    .evaluate(`(function () {
      var root = window.__cxRoot || document;
      function walk(d, depth) {
        if (depth > 4) return null;
        try {
          var el = d.querySelector('span.reediter, a.reediter, .reediter');
          if (el) {
            var oc = String((el.getAttribute && el.getAttribute('onclick')) || '');
            var m = oc.match(/location\\.href\\s*=\\s*["']([^"']+)/);
            if (m) return m[1];
            // 常见写法 onclick="reediter();"，真正地址在函数体里（可能由多段字符串拼成）
            var fn = oc.match(/^\\s*([A-Za-z_$][\\w$]*)\\s*\\(/);
            var f = fn && d.defaultView ? d.defaultView[fn[1]] : null;
            if (typeof f === 'function') {
              var src = String(f);
              var at = src.indexOf('location.href');
              if (at >= 0) {
                var tail = src.slice(at);
                var re = /["']([^"']*)["']/g;
                var parts = [];
                var mm;
                while ((mm = re.exec(tail))) parts.push(mm[1]);
                var joined = parts.join('');
                if (joined) return joined;
              }
            }
          }
        } catch (e) {}
        try {
          var fs = d.querySelectorAll('iframe');
          for (var i = 0; i < fs.length; i++) {
            try { var r = fs[i].contentDocument && walk(fs[i].contentDocument, depth + 1); if (r) return r; } catch (e) {}
          }
        } catch (e) {}
        return null;
      }
      return walk(root, 0);
    })()`)
    .catch(() => null);
  return href || '';
}

/** 抓当前页面（不做 302 跳转）的题目；用于「修改答案」重做页。 */
export async function fetchQuizOnPage(page, ctx = {}, kid = '') {
  const raw = await page.evaluate(QUIZ_EXTRACT).catch((e) => ({ ok: false, err: String(e.message || e) }));
  if (!raw || !raw.ok) return { ok: false, reason: raw && raw.err === 'no-quiz' ? 'no-quiz' : 'extract-fail', raw };
  return finalizeQuiz(raw,ctx,kid,page);
}

/** 「修改答案」重做页的回填（走 UEditor 实例 window.answerEditor<qid>_<k>）。 */
export async function fillQuizReedit(page, plan, ctx = {}, fingerprint) {
  return fillAndVerify(page,plan,ctx,fingerprint,true);
}
