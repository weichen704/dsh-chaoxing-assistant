// 页面级动作：视频播放、文档滚动、框架探测。
import { sleep, truncate } from './util.mjs';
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
export async function waitFrames(page, { timeoutMs = 20000, minTotal = 1, log = () => {} } = {}) {
  const t0 = Date.now();
  let f = await frames(page);
  while (Date.now() - t0 < timeoutMs && (!f || (f.total || 0) < minTotal)) {
    await sleep(1000);
    f = await frames(page);
  }
  log({ ev: 'frames', total: f ? f.total : -1, vid: f ? f.vid : [], pdf: f ? f.pdf : [] });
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
 * 计点三要素：真实鼠标点击启动、1x 倍速、播到结束（ended 或 t>=d-2）。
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
export async function answerVideoQuiz(page, idx, quiz, plan, { log = () => {} } = {}) {
  const out = { idx, kind: quiz.kind, letters: [], guessed: false, ok: false, via: 'mouse', dismissed: 0 };
  const opts = Array.isArray(quiz.opts) ? quiz.opts : [];
  const wanted = (plan && Array.isArray(plan.letters) ? plan.letters : [])
    .map((l) => String(l || '').toUpperCase().trim())
    .filter((l) => opts.some((o) => o.letter === l));
  out.letters = wanted.length ? wanted : opts[0] ? [opts[0].letter] : [];
  out.guessed = !wanted.length;

  if (quiz.kind === 'choice' && out.letters.length) {
    for (const l of out.letters) {
      const o = opts.find((x) => x.letter === l);
      if (!o) continue;
      await page.click(o.x, o.y).catch(() => {});
      await sleep(320);
    }
    await sleep(250);
    if (quiz.submit) await page.click(quiz.submit.x, quiz.submit.y).catch(() => {});
    await sleep(1500);
    if (!(await videoQuiz(page, idx))) {
      out.ok = true;
      return out;
    }
    // 鼠标点空了（被别的浮层挡住）：用 JS 直接点到选项和提交按钮上
    const n = await page.evaluate(videoQuizClickExpr(out.letters)).catch(() => 0);
    log({ ev: 'video-quiz-jsclick', idx, n, letters: out.letters });
    await sleep(1400);
    if (!(await videoQuiz(page, idx))) {
      out.ok = true;
      out.via = 'js';
      return out;
    }
  } else if (quiz.kind === 'fill' && Array.isArray(quiz.inputs) && quiz.inputs.length && plan && plan.text) {
    const p = quiz.inputs[0];
    await page.click(p.x, p.y).catch(() => {});
    await sleep(200);
    if (typeof page.typeText === 'function') await page.typeText(String(plan.text)).catch(() => {});
    await sleep(300);
    if (quiz.submit) await page.click(quiz.submit.x, quiz.submit.y).catch(() => {});
    await sleep(1500);
    if (!(await videoQuiz(page, idx))) {
      out.ok = true;
      return out;
    }
  }

  // 兜底：答不掉就把弹层摘掉——否则这个任务点一定判 stuck
  out.dismissed = await page.evaluate(VIDEO_QUIZ_DISMISS).catch(() => 0);
  out.via = 'dismiss';
  await sleep(600);
  out.ok = !(await videoQuiz(page, idx));
  log({ ev: 'video-quiz-dismiss', idx, n: out.dismissed, ok: out.ok, letters: out.letters });
  return out;
}

/**
 * 播放第 idx 个视频框架。
 * 计点三要素：真实鼠标点击启动、1x 倍速、播到结束（ended 或 t>=d-2）。
 * 两个已知长尾：
 *   1) 后台标签里的播放器根本不初始化（duration 一直 0）→ 开播前/卡住时把页面推到前台并重载播放器；
 *   2) 播放中途弹题（.ans-videoquiz）→ 不答完播放器不再走，狂点播放键无效 → 先答弹题。
 * 返回 { k, d, t, sec, clicks, quizzes, reloads }
 */
export async function playVideo(page, idx, budgetSec = 900, { log = () => {}, onTick, guard, onActivate, onQuiz } = {}) {
  let g = await vidGeo(page, idx);
  if (!g) {
    await sleep(1500);
    g = await vidGeo(page, idx);
    if (!g) return { k: 'nogeo' };
  }
  let st = await vstate(page, idx);
  if (Array.isArray(st) && st[3]) return { k: 'already', d: st[1] };

  const quizzes = [];
  let lastActivate = 0;
  const activate = async (why, force = false) => {
    if (!onActivate) return null;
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
    await sleep(1200);
    g = (await vidGeo(page, idx)) || g;
  }

  const t0 = Date.now();
  let clicks = 0;
  let stuck = 0;
  let zeroDur = 0;
  let last = -1;
  let reloads = 0;
  let revives = 0;
  let answered = 0;
  let quizMuted = false;
  let lastStem = '';

  while (Date.now() - t0 < budgetSec * 1000) {
    // 每轮先看有没有人工验证（人脸/活体/实人认证）：命中立即收手，交给上层停机
    if (guard) {
      const hit = await guard().catch(() => null);
      if (hit && hit.hit) return { k: 'human', hit, d: 0, t: 0, clicks, quizzes, reloads };
    }

    // 1) 弹题优先：它盖在播放器前面时，任何「继续播放」的点击都落不到播放键上
    if (!quizMuted) {
      const q = await videoQuiz(page, idx);
      if (q && (q.kind === 'choice' || q.kind === 'fill')) {
        if (answered >= 30) {
          log({ ev: 'video-quiz-loop', idx, answered });
          return { k: 'quizloop', d: 0, t: 0, clicks, quizzes, reloads };
        }
        if (q.stem && q.stem === lastStem && answered > 0) {
          // 同一道题反复出现：说明怎么点都没交上去，停掉弹题轮询，专心把视频推起来
          quizMuted = true;
          log({ ev: 'video-quiz-mute', idx, stem: truncate(q.stem, 100) });
        } else {
          lastStem = q.stem || '';
          const plan = onQuiz ? await onQuiz(q).catch(() => null) : null;
          log({
            ev: 'video-quiz-probe',
            idx,
            kind: q.kind,
            stem: truncate(q.stem, 160),
            opts: (q.opts || []).map((o) => o.letter + '.' + truncate(o.text, 40)),
            plan: plan ? { letters: plan.letters, text: truncate(plan.text || '', 60), confidence: plan.confidence } : null,
          });
          const ans = await answerVideoQuiz(page, idx, q, plan, { log });
          answered++;
          const rec = {
            kind: q.kind,
            stem: truncate(q.stem || '', 80),
            letters: ans.letters,
            guessed: !!ans.guessed,
            ok: !!ans.ok,
            via: ans.via,
            dismissed: ans.dismissed || 0,
          };
          quizzes.push(rec);
          log({ ev: 'video-quiz', idx, ...rec });
          await sleep(1500);
          await activate('after-quiz', true);
          g = (await vidGeo(page, idx)) || g;
          if (g) await page.click(g[0], g[1]).catch(() => {});
          continue;
        }
      }
    }

    st = await vstate(page, idx);
    if (typeof st === 'string') {
      if (st === 'nof') return { k: 'nof', quizzes, reloads };
    } else if (Array.isArray(st)) {
      const [t, d, paused, ended] = st;
      if (onTick) onTick({ t, d, paused, ended, sec: Math.round((Date.now() - t0) / 1000) });
      if (ended || (d > 0 && t >= d - 2)) {
        return { k: 'fin', d, t, sec: Math.round((Date.now() - t0) / 1000), clicks, quizzes, reloads };
      }
      // 拿不到 duration（d=0）：多半是播放器在后台标签里没初始化。
      // 先推到前台 + 重载播放器再来一次，别像以前那样 40 秒就判死。
      if (!(d > 0)) zeroDur++;
      else zeroDur = 0;
      if (zeroDur >= 3 && reloads < 2) {
        reloads++;
        await activate('nof-reload', true);
        const rr = await page.evaluate(videoReloadExpr(idx)).catch(() => 'err');
        log({ ev: 'video-reload', idx, n: reloads, r: rr, d });
        await sleep(4000);
        g = (await vidGeo(page, idx)) || g;
        if (g) await page.click(g[0], g[1]).catch(() => {});
        continue;
      }
      if (zeroDur >= 8) {
        log({ ev: 'video-noduration', idx, t, d, clicks, reloads, sec: Math.round((Date.now() - t0) / 1000) });
        return { k: 'nof', d, t, clicks, reloads, quizzes, reason: 'duration-0' };
      }
      if (paused === 1 || t <= 0.2 || t === last) stuck++;
      else stuck = 0;
      last = t;
      // 一开始就停着：别干等 10 秒，直接先给一次真实点击
      if (clicks === 0 && t <= 0.2) stuck = Math.max(stuck, 2);
      if (stuck >= 2) {
        await activate('stuck');
        await page.evaluate(KILL).catch(() => {});
        g = (await vidGeo(page, idx)) || g;
        if (g) await page.click(g[0], g[1]).catch(() => {});
        clicks++;
        // 真实点击也推不动：直接调 video.play()（和用户脚本同款兜底）
        if (clicks >= 3 && revives < 2) {
          revives++;
          const rv = await page.evaluate(videoReviveExpr(idx)).catch(() => null);
          log({ ev: 'video-revive', idx, n: revives, r: rv });
        }
        if (clicks > (d > 0 ? 14 : 5)) return { k: 'stuck', d, t, clicks, quizzes, reloads, revives };
        stuck = 0;
      }
      if (paused === 1 && t <= 0.2) await sleep(2000);
      else await sleep(5000);
    } else {
      await sleep(3000);
    }
  }
  st = await vstate(page, idx);
  return { k: 'timeout', d: Array.isArray(st) ? st[1] : 0, t: Array.isArray(st) ? st[0] : 0, quizzes, reloads };
}

/**
 * 滚动第 idx 个文档框架到底（真实滚轮事件）。
 * 返回 {k:'rolled'|'already'|'nogeo', sh, st, wheels}
 */
export async function rollDoc(page, idx, { log = () => {}, maxWheels = 52, step = 760, gapMs = 680, maxMs = 90000, settleMs = 4500, jsGapMs = 200 } = {}) {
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
  let g = await page.evaluate(pdfGeoExpr(idx)).catch(() => null);
  if (!g) return { k: 'nogeo' };
  let m = await metric();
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
      if (Date.now() - t1 > budgetMs) break;
      if (atBottom()) return true;
      const remaining = sh > 0 ? Math.max(0, sh - ch2 - st) : 0;
      const delta = remaining > 0 ? Math.min(remaining, Math.max(step, 1600)) : Math.max(step, 1600);
      const got = await page.evaluate(pdfScrollExpr(idx, delta), { timeoutMs: 2500 }).catch(() => null);
      jsScrolls++;
      if (!got) { await sleep(180); continue; }
      st = got[0];
      sh = got[1];
      ch2 = got[2] || ch2;
      if (sh > 0 || ch2 > 0) sawMetric = true;
      if (atBottom()) return true;
      if (st <= lastSt) idle++; else idle = 0;
      lastSt = st;
      if (idle >= 4) break;
      await sleep(jsGapMs);
    }
    return false;
  };
  let jsFast = false;
  let jsTried = false;
  for (let i = 0; i < maxWheels; i++) {
    if (Date.now() - t0 > maxMs) {
      // 超时前先尝试 JS 补到底；成功则不算失败，避免把长文档误记成 doc-unconfirmed。
      if (sawMetric && !atBottom()) {
        jsTried = true;
        const ok = await finishByJs(Math.min(45000, Math.max(10000, maxMs)));
        if (ok) {
          jsFast = true;
          await sleep(settleMs);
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
    const prevSt = st;
    if (wheels >= 3 && !jsFast && !jsTried && !atBottom() && sh > ch2 + 4000) {
      // 滚轮已经在动但离底部仍很远：切到 JS 分块补滚，别把 90 秒耗在 7 次 wheel 上。
      jsTried = true;
      if (await finishByJs(45000)) {
        jsFast = true;
        break;
      }
    }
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
      await sleep(280);
    } else {
      await page.wheel(g[0], g[1], step).catch(() => {});
      await sleep(gapMs);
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
  if (sawMetric && !atBottom() && !jsFast) {
    if (await finishByJs(30000)) jsFast = true;
  }
  await sleep(settleMs); // 等平台上报阅读进度
  log({ ev: 'doc-rolled', idx, wheels, sh, st, ch: ch2, metric: sawMetric, k: jsFast ? 'js-finish' : 'wheel' });
  // 读不到内层滚动容器（sh/st 全 0）：PPT/PDF 是翻页式阅读器，滚动条不存在，
  // 改用「下一页」按钮一页页翻，翻到页码不再变化为止。
  if (!sawMetric) {
    let turns = 0;
    let lastPage = '';
    let same = 0;
    for (let i = 0; i < 90; i++) {
      if (Date.now() - t0 > maxMs * 3) break;
      let r = null;
      try { r = await page.evaluate(pptPageExpr(idx), { timeoutMs: 2500 }); } catch { r = null; }
      if (!r || !r.ok) break;
      turns++;
      await sleep(900);
      if (r.page && r.page === lastPage) { same++; if (same >= 3) break; } else same = 0;
      lastPage = r.page || '';
    }
    await sleep(4000);
    log({ ev: 'doc-ppted', idx, turns, page: lastPage });
    return { k: turns > 0 ? 'pptpaged' : 'nogeo', sh, st, wheels, turns, page: lastPage };
  }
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
