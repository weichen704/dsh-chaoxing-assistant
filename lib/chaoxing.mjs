import {courseId,resolveIndex,distinctCourses} from './course-scope.mjs'
import {inferMedia} from './card-view.mjs'
import { taskPaths } from './task-cache.mjs';
// 学习通站点层：登录探测、课程发现、目录读取、卡片参数、验证码与字体解码。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sleepUnless, truncate, validEnc, parseCourseParams, nowClock } from './util.mjs';
import { mayWrite, stopResult } from './submission.mjs';
import { paths } from './paths.mjs';
import { QUIZ_NAME_RE } from './quizstate.mjs';
import { ocrCaptcha, buildFontMap, decodeText } from './python.mjs';
import {
  PAGE_PROBE,
  COURSE_SCAN,
  CATALOG,
  CATALOG_TOTAL,
  CATALOG_EMPTY,
  CLICK_CHAPTER_TAB,
  CARD_ARGS,
  CAPTCHA_STATE,
  CAPTCHA_IMAGE,
  captchaFillExpr,
  FRAMES,
  vidNeedExpr,
  vidGeoExpr,
  vstateExpr,
  pdfGeoExpr,
  pdfMetricExpr,
  KILL,
  QUIZ_EXTRACT,
  WORK_ENC,
} from './extract.mjs';

export const SITE = {
  mooc: 'https://mooc1.chaoxing.com',
  moocans: 'https://mooc1.chaoxing.com/mooc-ans',
  mooc2: 'https://mooc2-ans.chaoxing.com',
  passport: 'https://passport2.chaoxing.com',
};

export const LOGIN_URL =
  'https://passport2.chaoxing.com/login?fid=&refer=' + encodeURIComponent('https://i.chaoxing.com/base');

/** 课程列表页候选（按命中率排序，逐个尝试） */
export const COURSE_PAGES = [
  'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/interaction',
  'https://mooc1.chaoxing.com/visit/interaction',
  'https://i.chaoxing.com/base',
];

/**
 * 拼 URL 的参数值：已有的 %XX 编码原样保留（enc 等字段常带），其余字符一律转义。
 * courseid/clazzid/cpi/enc/kid 都来自工具参数或页面，直接插值会允许 `1&clazzid=...` 这类参数污染。
 */
export function urlParam(v) {
  const s = String(v == null ? '' : v);
  if (!s) return '';
  if (/^[A-Za-z0-9_.%+-]*$/.test(s) && !/%(?![0-9a-fA-F]{2})/.test(s)) return s;
  return encodeURIComponent(s);
}

export function catUrl(course) {
  return (
    `https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse?courseid=${urlParam(course.courseid)}` +
    `&clazzid=${urlParam(course.clazzid)}&cpi=${urlParam(course.cpi)}&enc=${urlParam(course.enc)}&pageHeader=1`
  );
}

export function middleUrl(course) {
  return (
    `https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=${urlParam(course.courseid)}` +
    `&clazzid=${urlParam(course.clazzid)}&cpi=${urlParam(course.cpi)}&ismooc2=1&v=2`
  );
}

/** 兼容旧版入口；2026-11 起 mooc2-ans 的 stucoursemiddle 返回 404，优先 mooc1 */
export function middleUrlLegacy(course) {
  return (
    `https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stucoursemiddle?courseid=${urlParam(course.courseid)}` +
    `&clazzid=${urlParam(course.clazzid)}&vc=1&cpi=${urlParam(course.cpi)}&ismooc2=1&v=2`
  );
}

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
export function cardsUrl(course, kid, num) {
  return (
    `https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?clazzid=${urlParam(course.clazzid)}` +
    `&courseid=${urlParam(course.courseid)}&knowledgeid=${urlParam(kid)}&num=${urlParam(num)}&ut=s&cpi=${urlParam(course.cpi)}&v=20`
  );
}

export function matchesCoursePage(href, course) {
  if (!href) return true;
  try {
    for (const [key,value] of new URL(href,'https://mooc1.chaoxing.com').searchParams) {
      const expected = /^courseid$/i.test(key) ? course.courseid : /^cla(?:ss|zz)id$/i.test(key) ? course.clazzid : /^cpi$/i.test(key)?course.cpi:null;
      if (expected && value && String(expected)!==value) return false;
    }
    return true;
  } catch { return false; }
}

export function workListUrl(course, enc) {
  return (
    `https://mooc1.chaoxing.com/mooc2/work/list?courseId=${urlParam(course.courseid)}&classId=${urlParam(course.clazzid)}` +
    `&cpi=${urlParam(course.cpi)}&ut=s&enc=${urlParam(enc || course.enc)}`
  );
}

/**
 * 作业列表的 enc 不能复用课程页的 enc（会提示“无权限的操作！”）。
 * 必须先进课程页（mooc1 stucoursemiddle）读隐藏域 #workEnc，每次加载都可能变化。
 */
export async function resolveWorkEnc(page, course, ctx = {}, opts = {}) {
  const log = ctx.log || (() => {});
  const waitMs = Number(opts.waitMs) || 9000;
  const polls = Math.max(1, Number(opts.polls) || 6);
  const pollMs = Number(opts.pollMs) || 1800;
  // 页面上残留的 #workEnc 可能还是上一门课的（goto 没真的跳走时尤其危险）：
  // 只要 URL 能证明页面属于别的课程，就不采信这个 enc，否则作业列表会串到别的课。
  const wrongCourse = href => !matchesCoursePage(href,course);
  for (const url of [middleUrl(course), middleUrlLegacy(course)]) {
    if (ctx.shouldStop?.()) return '';
    try {
      if(await page.goto(url, { waitMs })===false)continue
    } catch (e) {
      if(e?.cxStop||e?.code==='COURSE_SCOPE')throw e
      log({ ev: 'workenc-goto-fail', err: truncate((e && e.message) || e, 120) });
      continue;
    }
    if (!(await mayWrite(page, ctx))) return '';
    for (let i = 0; i < polls; i++) {
      if (ctx.shouldStop?.()) return '';
      const r = await page.evaluate(WORK_ENC).catch(() => null);
      if (ctx.shouldStop?.()) return '';
      if(isLoginHref(r?.href))throw catalogProtection('LOGIN')
      if(isCaptchaHref(r?.href))throw catalogProtection('HUMAN_VERIFICATION')
      if(wrongCourse(r?.href))throw catalogProtection()
      if (r && r.enc) {
        log({ ev: 'workenc', found: true });
        return r.enc;
      }
      await sleepUnless(pollMs, ctx.shouldStop);
    }
    if (ctx.shouldStop?.()) return '';
    log({ ev: 'workenc-miss', href: truncate((await page.evaluate('location.href').catch(() => '')) || '', 90) });
  }
  return '';
}

export function isCaptchaHref(href) {
  return /antispiderShowVerify|antispider/i.test(String(href || ''));
}

/** 浏览器是否被踢到登录页（未登录/登录态失效） */
export function isLoginHref(href) {
  return /passport\d*\.chaoxing\.com|passport2|chaoxing\.com\/login|\/login\?|loginWith/i.test(String(href || ''));
}

/** 把标签页所在窗口提到最前，让用户看得见二维码有机会扫码 */
export async function bringToFront(page) {
  try {
    await page.send?.('Page.bringToFront');
  } catch {
    /* 非致命：窗口被最小化/无权限时忽略 */
  }
}

// ---------------- 登录 ----------------

export async function probeLogin(page) {
  let p;
  try {
    p = await page.evaluate(PAGE_PROBE);
  } catch (e) {
    return { ok: false, href: '', onLoginPage: true, loggedIn: false, hint: String(e.message || e) };
  }
  const href = String(p.href || '');
  const text = String(p.text || '');
  const loginish =
    /passport\d?\.chaoxing\.com|passport2|login/i.test(href) || /扫码登录|手机号登录|新用户注册|登录学习通|账号登录/.test(text);
  const nick = (text.match(/(?:你好|欢迎你)[，,：:\s]*([^\n]{1,20})/) || [])[1] || '';
  return { ok: true, href, title: p.title || '', onLoginPage: loginish, loggedIn: !loginish, nick, hint: truncate(text, 160) };
}

export async function waitLogin(page, { timeoutMs = 180000, log = () => {}, shouldStop } = {}) {
  const t0 = Date.now();
  let lastHref = '';
  while (Date.now() - t0 < timeoutMs) {
    if (shouldStop?.()) return stopResult();
    const st = await probeLogin(page);
    if (shouldStop?.()) return stopResult();
    if (st.href !== lastHref) {
      lastHref = st.href;
      log({ ev: 'login-probe', href: truncate(st.href, 120), loggedIn: st.loggedIn });
    }
    if (st.loggedIn && !/passport/i.test(st.href)) {
      return { ok: true, href: st.href, nick: st.nick, waitedSec: Math.round((Date.now() - t0) / 1000) };
    }
    await sleepUnless(3000, shouldStop);
  }
  if (shouldStop?.()) return stopResult();
  const st = await probeLogin(page);
  return { ok: false, href: st.href, nick: st.nick, waitedSec: Math.round((Date.now() - t0) / 1000) };
}

// ---------------- 课程 ----------------

// 2026-12 起课程列表页默认停在「我教的课」，学生课表要点「我学的课」才经 AJAX 加载；
// 不点这一下，课程列表永远是空的（自动发现会误判为“没有需要完成的课程”）。
export const PICK_MY_COURSES = `(() => {
  const tab = document.querySelector('#myLearn') || [...document.querySelectorAll('.tab-item')].find((e) => (e.textContent || '').trim() === '我学的课');
  if (!tab) return 'no-tab';
  if (tab.classList && tab.classList.contains('current')) return 'already';
  tab.click();
  return 'clicked';
})()`;

/** 课程卡片数量：点击「我学的课」后用它轮询 AJAX 渲染是否完成，替代固定 3.5s 盲等 */
export const COURSE_READY = `(() => document.querySelectorAll('.course').length)()`;

/**
 * 切到「我学的课」并等课程卡片出现（discoverCourses / resolveCourse 共用）。
 * - no-tab：页面没有课程标签（登录页、其他站点页），立即返回；
 * - already：标签已是当前页，仍轮询一次以上，防止刷新后 AJAX 还没渲染完；
 * - clicked：轮询 COURSE_READY，最多 waitMs；超时不抛错——账号真的没课时页面就是 0 张卡片。
 * 返回 { picked, ready, found, waitedMs }；ready=false 表示最终没看到课程卡片。
 */
export async function activateMyCoursesTab(page, ctx = {}) {
  const { log = () => {}, waitMs = 8000, pollMs = 400, shouldStop } = ctx;
  const t0 = Date.now();
  let picked = null;
  const stopped = () => ({ picked, ready: false, found: 0, waitedMs: Date.now() - t0, stopped: true });
  if (!(await mayWrite(page, ctx))) return stopped();
  try {
    picked = await page.evaluate(PICK_MY_COURSES);
  } catch {
    picked = null;
  }
  if (shouldStop?.()) return stopped();
  if (picked !== 'clicked' && picked !== 'already') {
    log({ ev: 'course-tab', picked, ready: false, found: 0, waitedMs: 0 });
    return { picked, ready: false, found: 0, waitedMs: 0 };
  }
  let found = 0;
  let ready = false;
  while (Date.now() - t0 < waitMs) {
    await sleepUnless(pollMs, shouldStop);
    if (shouldStop?.()) return stopped();
    try {
      found = Number(await page.evaluate(COURSE_READY)) || 0;
    } catch {
      found = 0;
    }
    if (shouldStop?.()) return stopped();
    if (found > 0) {
      ready = true;
      break;
    }
  }
  const waitedMs = Date.now() - t0;
  log({ ev: 'course-tab', picked, ready, found, waitedMs });
  return { picked, ready, found, waitedMs };
}

export async function discoverCourses(page, ctx = {}) {
  const log = ctx.log || (() => {});
  const merged = new Map();
  const pages = [];
  const stopped = () => ({ courses: [], pagesTried: pages, login: null, stopped: true });
  for (const url of COURSE_PAGES) {
    if (ctx.shouldStop?.()) return stopped();
    pages.push(url);
    try {
      await page.goto(url, { waitMs: 15000 });
    } catch (e) {
      log({ ev: 'course-page-fail', url, err: truncate(e.message, 120) });
      continue;
    }
    await sleepUnless(1200, ctx.shouldStop);
    if (ctx.shouldStop?.()) return stopped();
    await activateMyCoursesTab(page, ctx);
    if (ctx.shouldStop?.()) return stopped();
    let scan = null;
    try {
      scan = await page.evaluate(COURSE_SCAN);
    } catch (e) {
      log({ ev: 'course-scan-fail', url, err: truncate(e.message, 120) });
    }
    if (ctx.shouldStop?.()) return stopped();
    if (!scan) continue;
    const st = await probeLogin(page).catch(() => null);
    if (ctx.shouldStop?.()) return stopped();
    for (const c of scan.courses || []) {
      const key = courseId(c);
      const prev = merged.get(key);
      if (!prev) merged.set(key, { ...c, source: url, loggedIn: st ? st.loggedIn : undefined });
      else {
        if (!prev.cpi && c.cpi) prev.cpi = c.cpi;
        if (!prev.enc && c.enc) prev.enc = c.enc;
        if (!prev.title && c.title) prev.title = c.title;
      }
    }
    log({ ev: 'course-page', url: truncate(url, 80), found: (scan.courses || []).length, total: merged.size });
    // 已经拿到带 cpi 的课程就别再翻页了
    if (merged.size && Array.from(merged.values()).some((c) => c.cpi)) break;
  }
  if (ctx.shouldStop?.()) return stopped();
  const courses = distinctCourses(merged.values()).map((c) => ({
    courseid: c.courseid,
    clazzid: c.clazzid,
    cpi: c.cpi || '',
    enc: validEnc(c.enc) ? c.enc : '',
    title: (c.title || c.courseid).slice(0, 80),
  }));
  let login = null;
  try {
    login = await probeLogin(page);
  } catch {
    login = null;
  }
  return { courses, pagesTried: pages, login };
}

/**
 * 进入课程并解析出 cpi / enc。
 * 首选课程列表里已经带的参数；缺 enc 时走 stucoursemiddle 的 302 拿 enc。
 */
export async function resolveCourse(page, course, ctx = {}) {
  const log = ctx.log || (() => {});
  const c = { ...course };
  if (c.cpi && validEnc(c.enc)) return c;

  if (!c.cpi) {
    // 先回课程列表页把 cpi 补齐
    for (const url of COURSE_PAGES) {
      if (ctx.shouldStop?.()) return c;
      try {
        await page.goto(url, { waitMs: 12000 });
        await activateMyCoursesTab(page, ctx);
        if (ctx.shouldStop?.()) return c;
        const scan = await page.evaluate(COURSE_SCAN);
        const index = new Map(distinctCourses(scan.courses||[]).map(x=>[courseId(x),x]));
        const hit = resolveIndex(index,c);
        if (hit && hit.cpi) {
          if(!c.clazzid)c.clazzid=hit.clazzid
          c.cpi = hit.cpi;
          if (!c.enc && validEnc(hit.enc)) c.enc = hit.enc;
          break;
        }
      } catch (e) {
        if (e?.cxStop||e?.code==='COURSE_SCOPE') throw e;
        /* 下一页 */
      }
    }
  }

  if (!validEnc(c.enc) || !c.cpi) {
    // 2026-11 起：mooc1 的 stucoursemiddle 会 302 到带 enc 的 studentcourse；旧 mooc2-ans 入口已 404
    for (const url of [middleUrl(c), middleUrlLegacy(c)]) {
      if (ctx.shouldStop?.()) return c;
      try {
        if(await page.goto(url, { waitMs: 9000 })===false)continue
        if (!(await mayWrite(page, ctx))) return c;
        const href = await page.evaluate('location.href').catch(() => '');
        if(isLoginHref(href))throw catalogProtection('LOGIN')
        if(isCaptchaHref(href))throw catalogProtection('HUMAN_VERIFICATION')
        if(!matchesCoursePage(href,c))throw catalogProtection()
        const got = parseCourseParams(href);
        log({ ev: 'resolve-mid', href: truncate(href, 120), enc: got.enc ? 'yes' : 'no' });
        if (got.cpi) c.cpi = got.cpi;
        if (validEnc(got.enc)) {
          c.enc = got.enc;
          break;
        }
      } catch (e) {
        if (e?.cxStop||e?.code==='COURSE_SCOPE') throw e;
        /* 换下一个入口 */
      }
    }
  }
  if (ctx.shouldStop?.()) return c;
  if (!c.cpi) throw new Error(`课程 ${c.courseid} 拿不到 cpi，请先在浏览器里手动进入一次课程再重试`);
  // enc 在 2026-11 后已不是必需（studentcourse / cards 只用 cpi 也能打开），拿不到就继续，由目录读取阶段给出真实诊断
  if (!validEnc(c.enc)) {
    c.encMissing = true;
    log({ ev: 'resolve-noenc', course: c.courseid, hint: 'enc 缺失，直接用 cpi 访问目录' });
  }
  return c;
}

// ---------------- 目录 ----------------

/** CATALOG 表达式返回的[[kid, points, name, done, quiz]] → 统一的行对象 */
function catalogProtection(code='COURSE_SCOPE'){
  const login=code==='LOGIN'
  return Object.assign(Error(login?'课程目录跳到了登录页，请先重新登录。':code==='HUMAN_VERIFICATION'?'课程需要本人验证。':'目录归属不符，请核对课程、班级和身份。'),
    {code,cxStop:login?'LOGIN_REQUIRED':code})
}
function mapCatalogRows(rows,course) {
  if(rows.some(r=>r[5]&&!matchesCoursePage(r[5],course)))throw catalogProtection()
  const list = Array.isArray(rows) ? rows : [];
  const total = list.reduce((a, row) => a + (Number(row[1]) || 0), 0);
  return list.map(([kid, points, name, done, quiz]) => {
    const nm = String(name || '').slice(0, 80);
    return {
      kid: String(kid),
      points: Number(points) || 0,
      name: nm,
      total,
      done: !!done,
      quiz: !!quiz || QUIZ_NAME_RE.test(nm),
    };
  });
}

/** 课程列表索引表达式：从「我的课程」页里抽出 courseid → clazzid/cpi/标题 */
const COURSE_INDEX = `(function () {
  var out = [];
  var seen = {};
  var as = document.querySelectorAll('a[href*="courseid="]');
  for (var i = 0; i < as.length; i++) {
    var h = as[i].getAttribute('href') || '';
    var u;
    try { u = new URL(h, location.href); } catch (e) { continue; }
    var cid = u.searchParams.get('courseid');
    if (!cid) continue;
    var clz = u.searchParams.get('clazzid') || u.searchParams.get('classId') || u.searchParams.get('classid') || '';
    var key = cid + ':' + clz + ':' + (u.searchParams.get('cpi') || '');
    if (seen[key]) continue;
    seen[key] = 1;
    var name = String(as[i].innerText || as[i].textContent || '').replace(/[ \\t\\r\\n]+/g, ' ').trim().slice(0, 60);
    out.push([cid, clz, u.searchParams.get('cpi') || '', name]);
  }
  return out;
})()`;

/**
 * 读「我的课程」列表索引（courseid → clazzid/cpi/标题）。只用于两件事：
 *   ① state.json 里的 clazzid/cpi 过期（换了学期/换了单位）时纠正一次再重试；
 *   ② 判断一门课读不开到底是"参数脏"还是"根本不属于当前登录的单位"，好给准确的话。
 * 失败返回 null（不抛），结果挂在 ctx 上缓存 90 秒。
 */
export async function readCourseIndex(page, ctx = {}) {
  if (ctx.shouldStop?.()) return null;
  const log = ctx.log || (() => {});
  const cache = ctx.__courseIndex;
  if (cache && Date.now() - cache.at < 90000) return cache.map;
  let rows = null;
  try {
    await page.goto(COURSE_PAGES[0], { waitMs: 15000 });
    if (!(await mayWrite(page, ctx))) return null;
    for (let i = 0; i < 6; i++) {
      if (ctx.shouldStop?.()) return null;
      rows = await page.evaluate(COURSE_INDEX).catch(() => null);
      if (Array.isArray(rows) && rows.length) break;
      await sleepUnless(1200, ctx.shouldStop);
    }
  } catch (e) {
    if (e?.cxStop) throw e;
    log({ ev: 'course-index-fail', err: truncate(e.message, 140) });
    return null;
  }
  if (ctx.shouldStop?.()) return null;
  if (!Array.isArray(rows) || !rows.length) {
    log({ ev: 'course-index-empty' });
    return null;
  }
  const map = new Map();
  for (const row of rows) {
    const cid = String(row[0] || '');
    if (!cid) continue;
    const info={ courseid:cid, clazzid:String(row[1]||''), cpi:String(row[2]||''), title:String(row[3]||'') }
    map.set(courseId(info),info)
  }
  ctx.__courseIndex = { at: Date.now(), map };
  log({ ev: 'course-index', count: map.size });
  return map;
}

/**
 * 新版课程页（/mycourse/stu，2026-12 起 mooc2 课程页）读目录。
 * 「章节」不再是主文档里的 .chapter_item，而是塞进一个 sandbox iframe（studentcourse）；
 * 所以先用课程入口（stucoursemiddle 会 302 到带新 enc 的课程页）打开课程页，
 * 点「章节」tab，再在主文档和子框架里都跑 CATALOG。
 * 返回：行数组（可能是 []，表示课程确实没有章节）／null（不是新版课程页或框架没出来，交给老路径）
 * 登录跳转抛 code='LOGIN'（调用方据此纠正参数或给登录提示），不再是"重试 5 轮再报读目录失败"。
 */
async function readCatalogFromFrame(page, course, ctx = {}, opts = {}) {
  const log = ctx.log || (() => {});
  const polls = Math.max(2, Number(opts.polls) || 10);
  const pollMs = Math.max(300, Number(opts.pollMs) || 1100);
  const ready=await page.goto(middleUrl(course), { waitMs: Number(opts.waitMs) || 9000 });
  if (ctx.shouldStop?.()) return null;
  const href = String((await page.evaluate('location.href').catch(() => '')) || '');
  if (!(await mayWrite(page, ctx))) return null;
  if(isCaptchaHref(href))throw catalogProtection('HUMAN_VERIFICATION')
  if (isLoginHref(href)) {
    const e = new Error('课程入口跳到了登录页');
    e.code = 'LOGIN';
    e.href = href;
    throw e;
  }
  if(!matchesCoursePage(href,course))throw catalogProtection()
  if(ready===false)throw Error('页面加载超时')
  if (!/\/mycourse\/(stu|studentcourse)/.test(href)) return null;
  await page.evaluate(CLICK_CHAPTER_TAB).catch(() => 0);
  let emptyHits = 0;
  for (let k = 0; k < polls; k++) {
    if (ctx.shouldStop?.()) return null;
    // 有的课点完「章节」直接把主文档换成 studentcourse，所以主文档和子框架都要看
    const main = await page.evaluate(CATALOG).catch(() => null);
    if (ctx.shouldStop?.()) return null;
    if (Array.isArray(main) && main.length) return main;
    const framed = await page.evaluateInFrame('studentcourse', CATALOG).catch(() => null);
    if (ctx.shouldStop?.()) return null;
    if (Array.isArray(framed) && framed.length) return framed;
    if (!main && !framed) {
      // 课程本来就没有章节：页面会明确写「暂无章节内容」，连续两次命中就当真
      const e1 = await page.evaluate(CATALOG_EMPTY).catch(() => 0);
      if (ctx.shouldStop?.()) return null;
      const e2 = e1 ? 0 : await page.evaluateInFrame('studentcourse', CATALOG_EMPTY).catch(() => 0);
      if (ctx.shouldStop?.()) return null;
      emptyHits = e1 || e2 ? emptyHits + 1 : 0;
      if (emptyHits >= 2) {
        log({ ev: 'catalog-empty', course: course.courseid, why: '页面明确写着暂无章节内容（新版课程页）' });
        return [];
      }
      // 一直没长出「章节」子框架、也没有目录节点：别干等满 10 轮，交给老版目录页
      if (k >= 4) {
        const frames = await page.frameList({ timeoutMs: 4000 }).catch(() => []);
        const hasZj = (frames || []).some((f) => /mycourse\/(stu|studentcourse)/.test(String(f && f.url)));
        if (!hasZj) return null;
      }
    }
    await sleepUnless(pollMs, ctx.shouldStop);
  }
  return null;
}

export async function readCatalog(page, course, ctx = {}, opts = {}) {
  if (ctx.shouldStop?.()) return [];
  const log = ctx.log || (() => {});
  // fast 模式给"全自动发现"用：坏课程最多耗 ~20s，而不是 90s
  const fast = !!opts.fast;
  const attempts = Math.max(1, Number(opts.attempts) || (fast ? 2 : 5));
  const polls = Math.max(1, Number(opts.polls) || (fast ? 3 : 6));
  const pollMs = Math.max(200, Number(opts.pollMs) || (fast ? 1200 : 2500));
  const waitMs = Math.max(2000, Number(opts.waitMs) || (fast ? 7000 : 9000));
  const frameOpts = {
    polls: Math.max(2, Number(opts.framePolls) || (fast ? 6 : 10)),
    pollMs: Math.max(300, Number(opts.framePollMs) || (fast ? 900 : 1100)),
    waitMs: Math.max(2000, Number(opts.frameWaitMs) || (fast ? 7000 : 9000)),
  };
  const allowFix = opts.refreshEntry !== false;
  const c = { ...course };
  const cid = String(c.courseid || '');
  let fixed = false; // 是否已经用课程列表索引纠正过入口参数
  let loginHref = '';
  let emptyHits = 0;

  // 用「我的课程」列表纠正过期的 clazzid/cpi；纠正成功返回 true（再来一轮）
  const fixEntry = async (why) => {
    if (ctx.shouldStop?.() || fixed || !allowFix) return false;
    fixed = true;
    const idx = await readCourseIndex(page, ctx);
    if (!idx) return false;
    const hit = resolveIndex(idx,c,{allowCorrection:!opts.requireScope});
    if (!hit) {
      log({ ev: 'catalog-not-in-index', course: cid, index: idx.size, why });
      return false;
    }
    if (hit.clazzid === String(c.clazzid || '') && hit.cpi === String(c.cpi || '')) {
      log({ ev: 'catalog-entry-ok', course: cid, why });
      return false;
    }
    log({ ev: 'catalog-entry-fix', course: cid, from: c.clazzid + ':' + c.cpi, to: hit.clazzid + ':' + hit.cpi, title: hit.title, why });
    c.enc = '';
    c.clazzid = hit.clazzid || c.clazzid;
    c.cpi = hit.cpi || c.cpi;
    return true;
  };

  // 失败时给一句能照着做的话：区分「不在当前单位的课程列表里」和「真的没登录」
  const fail = async (bounced) => {
    if (ctx.shouldStop?.()) return [];
    if (bounced) {
      const idx = await readCourseIndex(page, ctx);
      if (ctx.shouldStop?.()) return [];
      if (idx && !resolveIndex(idx,c,{allowCorrection:!opts.requireScope})) {
        const cpis = Array.from(new Set(Array.from(idx.values()).map((x) => x.cpi).filter(Boolean)));
        throw new Error(
          '读取课程目录失败（' + cid + '）：这门课不在当前登录的「我的课程」里（当前单位能打开 ' + idx.size + ' 门课，cpi=' + (cpis.join('/') || '未知') + '）。' +
            '它多半属于另一个学习单位，或已结课被移出课程列表 —— 网页版只能操作当前单位里的课。请在学习通里切到该课所在的单位后重新扫码登录，再试。',
        );
      }
      await bringToFront(page);
      if (ctx.shouldStop?.()) return [];
      throw new Error('还没有登录学习通：浏览器跳到了登录页。请点面板「登录」（或 chaoxing_account login），在弹出的 Edge 窗口扫码，登录后再试。');
    }
    const extra = await page
      .evaluate(CATALOG_TOTAL)
      .then((v) => 'hiddenTotal=' + v)
      .catch(() => '');
    if (ctx.shouldStop?.()) return [];
    throw new Error(
      '读取课程目录失败（' + cid + '）。常见原因：enc 失效 / 未登录 / 新版课程页子框架没加载出来。若这门课只有作业和考试、没有章节任务点，可以在面板直接点「作业」，不必点「开始」。' + extra,
    );
  };

  // 连课程入口参数都没有（课程列表刚同步、state.json 还没记）时，先用列表补上，省掉一轮登录跳转
  if (!c.clazzid || !c.cpi) await fixEntry('missing-entry');
  // 入口参数被列表纠正后要多给一次机会，否则 attempts=1 的调用方纠正完就出循环了
  const maxTries = attempts + 1;
  for (let i = 0; i < maxTries; i++) {
    if (ctx.shouldStop?.()) return [];
    // A. 新版课程页：目录在子框架里（登录跳转单独拎出来，别再当"框架没加载"重试）
    if (c.clazzid && c.cpi) {
      const framed = await readCatalogFromFrame(page, c, ctx, frameOpts).catch((e) => {
        if (e?.cxStop) throw e;
        if (e && e.code === 'LOGIN') {
          if(opts.requireScope||!allowFix)throw catalogProtection('LOGIN')
          loginHref = e.href || 'login';
          return null;
        }
        log({ ev: 'catalog-frame-fail', err: truncate(e.message, 160) });
        return null;
      });
      if (ctx.shouldStop?.()) return [];
      if (Array.isArray(framed)) return mapCatalogRows(framed,c);
    }
    if (loginHref) {
      // 落到登录页：先看是不是 state.json 里的 clazzid/cpi 过期了，能纠正就再来一轮
      if (await fixEntry('login-bounce')) {
        loginHref = '';
        continue;
      }
      return fail(true);
    }
    // B. 老版目录页：.chapter_item 直接在文档里
    const ready=await page.goto(catUrl(c) + '&t=' + Date.now(), { waitMs });
    if (!(await mayWrite(page, ctx))) return [];
    let bounced = false;
    for (let k = 0; k < polls; k++) {
      if (ctx.shouldStop?.()) return [];
      const href = await page.evaluate('location.href').catch(() => '');
      if (ctx.shouldStop?.()) return [];
      if (isCaptchaHref(href)) {
        if(opts.requireScope||!allowFix)throw catalogProtection('HUMAN_VERIFICATION')
        await solveCaptcha(page, ctx);
        break;
      }
      // 未登录时别再傻等 5 轮：立刻把窗口提到前面并给一句能照着做的话
      if (isLoginHref(href)) {
        if(opts.requireScope||!allowFix)throw catalogProtection('LOGIN')
        bounced = true;
        break;
      }
      if(!matchesCoursePage(href,c))throw catalogProtection()
      if(ready===false)throw Error('页面加载超时')
      const r = await page.evaluate(CATALOG).catch(() => null);
      if (ctx.shouldStop?.()) return [];
      if (Array.isArray(r)&&r.length) return mapCatalogRows(r,c);
      // 课程本来就没有章节（如插花艺术 261195419）：页面明确写「暂无章节内容」时，连续两次命中即当真
      const empty = await page.evaluate(CATALOG_EMPTY).catch(() => 0);
      if (ctx.shouldStop?.()) return [];
      emptyHits = empty ? emptyHits + 1 : 0;
      if (emptyHits >= 2) {
        log({ ev: 'catalog-empty', course: cid, why: '页面明确写着暂无章节内容（老版目录页）' });
        return [];
      }
      await sleepUnless(pollMs, ctx.shouldStop);
    }
    if (ctx.shouldStop?.()) return [];
    if (bounced) {
      if (await fixEntry('login-bounce')) {
        loginHref = '';
        continue;
      }
      return fail(true);
    }
    log({ ev: 'catalog-retry', try: i + 1, of: attempts, course: cid });
  }
  return fail(!!loginHref);
}

// ---------------- 卡片（知识点） ----------------

/**
 * 打开 cards 页并读到 attachments。返回
 * { ok:true, count, list:[{type,jobid,passed,duration,name}] } 或 { ok:false, reason }
 */
/** 只读当前已打开卡片页的 window.mArg（不导航）；一张卡可能挂多个附件 */
export async function probeCard(page,ctx={},url){
  const started=Date.now()
  let reason='unavailable',stable=0,prior='',att,view
  const evidence=()=>({frames:view?.total??-1,blocked:view?.blocked||0,content:!!view?.hasContent,
    args:!!att,partial:!!view?.limited,readers:view?.pdf?.length||0,players:view?.vid?.length||0,quizzes:view?.work?.length||0})
  // Only stable, fully loaded shells take the short path. Keep polling when
  // an iframe exists, the page is busy or the protocol is unavailable.
  for(const delay of [0,400,700,1000,1100,1600,2000,2200]){
    if(delay)await sleepUnless(delay,ctx.shouldStop)
    if(!(await mayWrite(page,ctx)))return stopResult()
    let readFailed=false
    att=await page.evaluate(CARD_ARGS,{timeoutMs:3000}).catch(()=>{readFailed=true;return null})
    if(ctx.shouldStop?.())return stopResult()
    view=await page.evaluate(FRAMES,{timeoutMs:3000}).catch(()=>null)
    if(ctx.shouldStop?.())return stopResult()
    if(url&&typeof view?.href==='string'&&!sameCard(view.href,url)){reason='different-card';break}
    if(att?.count>0&&Array.isArray(att.list)&&view){
      const list=inferMedia(att.list,view)
      if(!list.some(a=>!a.type&&(a.jobid||a.objectid||a.mid)&&!a.passed)||Date.now()-started>=2100)
        return {ok:true,...att,list,view:evidence(),elapsedMs:Date.now()-started}
    }
    reason=readFailed||!view?'unavailable':view.limited?'frame-limit':view.blocked?'inaccessible':
      view.total?'unpaired':view.loading||view.ready===false?'loading':att?'empty':'noarg-empty'
    const fingerprint=JSON.stringify([reason,evidence()])
    stable=prior===fingerprint?stable+1:1
    prior=fingerprint
    if(reason==='unavailable'&&stable>=3)break
    if(!att?.count&&view?.ready===true&&stable>=3&&(reason==='empty'||(reason==='noarg-empty'&&stable>=4)))break
    if(!att?.count&&att&&view?.ready===undefined&&view&&stable>=2)break
  }
  return {ok:false,reason,frames:view?.total??-1,view:evidence(),elapsedMs:Date.now()-started}
}
export async function cardArgsOnPage(page,ctx={}){
  const data=await probeCard(page,ctx)
  return data.ok?data:null
}

export async function readCardArgs(page,course,kid,num=0,ctx={}){
  const url=cardsUrl(course,kid,num)
  const start=Date.now()
  for(let attempt=0;attempt<2;attempt++){
    if(ctx.shouldStop?.())return stopResult()
    let loaded
    try{loaded=await page.goto(url+(attempt?'&t='+Date.now():''),{waitMs:num?6500:11000})}
    catch(e){
      if(e?.cxStop||!/timeout|超时/i.test(String(e?.message||'')))throw e
      loaded=false
    }
    if(!(await mayWrite(page,ctx)))return stopResult()
    if(await pageIsCaptcha(page)){
      if(ctx.shouldStop?.())return stopResult()
      const solved=await solveCaptcha(page,ctx)
      if(ctx.shouldStop?.())return stopResult()
      if(!solved.ok)return {ok:false,reason:'captcha'}
    }
    const data=loaded===false?{ok:false,reason:'load-timeout'}:await probeCard(page,ctx,url)
    if(ctx.shouldStop?.())return stopResult()
    ctx.log?.({ev:'card-probe',num,attempt,source:data.source,reason:data.ok?'attachments':data.reason,
      count:data.count||0,frames:data.frames,ms:Date.now()-start})
    if(!attempt&&['load-timeout','loading','unavailable'].includes(data.reason))continue
    if(['empty','noarg-empty'].includes(data.reason))ctx.log?.({ev:'node-empty',kid,num,why:data.reason})
    return {...data,elapsedMs:Date.now()-start}
  }
}

// Card zero may only be an introduction. Look past two first empty tabs.
// Gaps are retained for review even when a later card contains a task.
export async function discoverCards(page,course,kid,ctx={},includeQuiz){
  const cards=[],probes=[]
  let empty=0
  for(let num=0;num<25&&!ctx.shouldStop?.();num++){
    const data=await readCardArgs(page,course,kid,num,ctx)
    if(ctx.shouldStop?.()||data.stopped)return {cards,probes,stopped:true}
    const list=data.list||[]
    if(['captcha','different-card'].includes(data.reason))return {cards,probes,error:data.reason}
    if(includeQuiz&&!['unavailable','load-timeout','loading'].includes(data.reason))await includeQuiz(num,list)
    probes.push({num,reason:list.length?'attachments':data.reason||'empty',ms:data.elapsedMs||0,...data.view})
    if(list.length){
      cards.push({num,list})
      empty=0
    }else if(num>0&&++empty>=2)break
  }
  const gaps=probes.filter(p=>p.partial||!['attachments','empty','noarg-empty'].includes(p.reason))
  if(probes.length===25&&empty<2)gaps.push({reason:'card-limit'})
  return {cards,probes,gaps}
}


export async function pageIsCaptcha(page) {
  try {
    const st = await page.evaluate(CAPTCHA_STATE);
    return !!(st && st.inCaptcha);
  } catch {
    return false;
  }
}

// ---------------- 验证码 ----------------

/**
 * 解 9010 验证码：取图 → ddddocr → 填码 → 提交，循环直到通过。
 * 失败时把图片保存到数据目录，返回 { ok:false, imagePath }，由上层决定人工兜底。
 */
export async function solveCaptcha(page, ctx = {}) {
  if (ctx.shouldStop?.()) return stopResult();
  const log = ctx.log || (() => {});
  const tries = Number(ctx.captchaTries) || 8;
  const dir = taskPaths().captchas;
  let lastImage = '';
  for (let i = 0; i < tries; i++) {
    if (!(await mayWrite(page, ctx))) return stopResult();
    let img;
    try {
      img = await page.evaluate(CAPTCHA_IMAGE);
    } catch (e) {
      img = { ok: false, err: String(e.message || e) };
    }
    if (ctx.shouldStop?.()) return stopResult();
    if (!img || !img.ok) {
      if (!(await pageIsCaptcha(page))) return { ok: true, skipped: true, tries: i };
      await sleepUnless(1500, ctx.shouldStop);
      continue;
    }
    const b64 = String(img.data || '').split(',')[1] || '';
    const file = path.join(dir, `cap_${Date.now()}_${i}.png`);
    try {
      fs.writeFileSync(file, Buffer.from(b64, 'base64'));
    } catch {
      /* ignore */
    }
    lastImage = file;
    let text = '';
    try {
      const out = await ocrCaptcha(file, { python: ctx.python, log });
      text = out.text;
    } catch (e) {
      log({ ev: 'captcha-ocr-fail', try: i + 1, err: truncate(e.message, 140) });
    }
    if (ctx.shouldStop?.()) return stopResult();
    if (!/^[A-Za-z0-9]{3,6}$/.test(text)) {
      log({ ev: 'captcha-bad-text', try: i + 1 });
      await sleepUnless(800, ctx.shouldStop);
      continue;
    }
    if (ctx.onCaptchaText) await ctx.onCaptchaText(text, file);
    if (!(await mayWrite(page, ctx))) return stopResult();
    const filled = await page.evaluate(captchaFillExpr(text)).catch((e) => ({ ok: false, err: e.message }));
    await sleepUnless(4500, ctx.shouldStop);
    if (ctx.shouldStop?.()) return stopResult();
    const still = await pageIsCaptcha(page);
    if (ctx.shouldStop?.()) return stopResult();
    const nowText = await page.evaluate(CAPTCHA_STATE).catch(() => null);
    log({ ev: 'captcha', try: i + 1, filled: filled && filled.ok, pass: !still, href: nowText ? truncate(nowText.href, 90) : '' });
    if (!still) return { ok: true, tries: i + 1, text, imagePath: file };
  }
  return { ok: false, tries, imagePath: lastImage, reason: 'captcha-failed' };
}

// ---------------- 字体反爬 ----------------

/** base64 字体 → 映射表（磁盘按 md5 缓存，命中则不跑 OCR） */
export async function resolveFontMap(base64, chars, ctx = {}) {
  const log = ctx.log || (() => {});
  const raw = String(base64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
  if (!raw) return { map: {}, md5: '', cached: false };
  const buf = Buffer.from(raw, 'base64');
  const md5 = crypto.createHash('md5').update(buf).digest('hex');
  ctx.fontMaps = ctx.fontMaps || new Map();
  if (ctx.fontMaps.has(md5)) {
    // 同一个字体可能被多张卡片复用，但每个页面的字符集不同：只有当前页字符全都
    // 被上次建表覆盖时才复用，否则可能拿半张表把新页面的字漏掉。
    const hit = ctx.fontMaps.get(md5);
    const prev = String((hit && hit.chars) || '');
    const missing = Array.from(String(chars || '')).filter((c) => c && prev.indexOf(c) < 0);
    if (!chars || missing.length === 0) {
      return { map: hit.map, md5, cached: true, need: Number(hit.need) || 0, mapped: Number(hit.mapped) || Object.keys(hit.map).length };
    }
  }

  const dir = paths().fonts;
  const ttf = path.join(dir, `${md5}.ttf`);
  const out = path.join(dir, `${md5}.json`);
  try {
    if (!fs.existsSync(ttf)) fs.writeFileSync(ttf, buf);
  } catch (e) {
    throw new Error(`字体文件写入失败：${e.message}`);
  }
  const t0 = Date.now();
  const r = await buildFontMap(ttf, out, chars, { python: ctx.python, log });
  ctx.fontMaps.set(md5, { map: r.map, need: r.need || 0, mapped: r.mapped || 0, chars: String(chars || '') });
  log({ ev: 'font-map', md5, chars: (chars || '').length, need: r.need, mapped: r.mapped, cached: !!r.cached, ms: Date.now() - t0 });
  return { map: r.map, md5, cached: !!r.cached, need: r.need || 0, mapped: r.mapped || 0 };
}

export function decodeWith(map, text) {
  return decodeText(text, map);
}

// ---------------- 其它 ----------------

export function dumpFrames() {
  return FRAMES;
}

export { vidNeedExpr, vidGeoExpr, vstateExpr, pdfGeoExpr, pdfMetricExpr, KILL, QUIZ_EXTRACT };
