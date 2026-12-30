import {readOrder} from './automation.mjs'
import {cached,courseId,accountRows} from './course-scope.mjs'
import {stopWebTasks} from './stop.mjs';
import { arithmetic } from './study.mjs';
// 学习通助手的宿主侧命令：让右侧栏 UI（以及手打斜杠命令）能触发同一套操作。
// 与 chaoxing_* 工具共用 engine / autopilot / hub 实例，不在 UI 里另写一份逻辑。
import fs from 'node:fs';
import path from 'node:path';
import { probeLogin, LOGIN_URL } from './chaoxing.mjs';
import { parseCourseParams, truncate } from './util.mjs';

const COMMAND_NAME = 'chaoxing';

function shortErr(e) {
  const msg = String((e && e.message) || e || '') || '未知错误';
  return msg.length > 300 ? `${msg.slice(0, 300)}…` : msg;
}

function fmtJob(job) {
  if (!job) return '';
  const p = job.progress || {};
  const parts = [
    `job ${job.id}`,
    `state=${job.state}`,
    `kind=${job.kind || 'run'}`,
  ];
  if (job.course) parts.push(`course=${job.course.courseid}`);
  if (p.total !== undefined) parts.push(`nodes ${p.done || 0}/${p.planned || 0}`);
  if (job.kind === 'scan' && job.scanSummary) {
    parts.push(`pending=${job.scanSummary.pendingCount}`);
  }
  return parts.join(' ');
}

export function registerChaoxingCommands(ctx, deps, config = {}) {
  const { store, hub, engine, autopilot } = deps;
  const disposers = [];
  // 用完整账号记录（含 port/profileDir），不要传 {name} 桩——否则会另起浏览器
  const accOf = (name) => {
    try {
      return (store.get('accounts', {}) || {})[name] || { name };
    } catch {
      return { name };
    }
  };
  const log = (o) => {
    try {
      store.pushLog('command', o);
    } catch {
      /* ignore */
    }
  };

  const autoCfg = config.auto || {};
  const generation = () => deps.taskGeneration?.() || 0;
  const defaultAccount = () =>
    config.autoAccount || autoCfg.account || firstAccount() || 'default';

  function firstAccount() {
    try {
      const accounts = store.get('accounts', {}) || {};
      const names = Object.keys(accounts);
      return names.length ? names[0] : '';
    } catch {
      return '';
    }
  }

  function accountList() {
    try {
      const accounts = store.get('accounts', {}) || {};
      return Object.entries(accounts).map(([key, value]) => ({
        name: key,
        port: value && value.port,
        profileDir: value && value.profileDir,
        running: !!(value && value.pid),
      }));
    } catch {
      return [];
    }
  }

  function scanList(account) {
    try {
      const scans = store.get('scans', {}) || {};
      return accountRows(scans,account||defaultAccount())
        .map(([key, value]) => ({
          key,
          courseid: value && value.course && value.course.courseid, clazzid:value?.course?.clazzid, cpi:value?.course?.cpi,
          title: (value && value.course && value.course.title) || '',
          totalPoints: value && value.totalPoints,
          pendingPoints: value && value.pendingPoints,
          pendingCount: value && value.pendingCount,
        }))
        .filter((row) => row && row.courseid);
    } catch {
      return [];
    }
  }

  /**
   * 支持用户直接输入课程名（"电工电子技术"）：先查已保存的课程/扫描记录，
   * 查不到再在线拉一次课程列表；同名或多门近似课会列出候选让用户选。
   */
  async function resolveCourseInput(raw, account) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return pickCourse('', account);
    // 纯数字 courseid / courseid:clazzid[:cpi[:enc]]
    if (/^\d+$/.test(trimmed)) return enrich({ courseid: trimmed }, account);
    if (/^\d+:\d+(?::\d+(?::[a-f0-9]{1,64})?)?$/i.test(trimmed)) {
      const [courseid, clazzid, cpi, enc] = trimmed.split(':');
      return enrich({ courseid, clazzid, cpi, enc }, account);
    }
    const looksLikeUrl = /[?=&]/.test(trimmed) || /courseid=|courseId=/i.test(trimmed);
    if (!looksLikeUrl) {
      const hit = findCourseByName(trimmed, account);
      if (hit) return enrich({ ...hit, courseid: String(hit.courseid) }, account);
      const fetched = await fetchCourses(account);
      const hit2 = findCourseByName(trimmed, account, fetched);
      if (hit2) return enrich({ ...hit2, courseid: String(hit2.courseid) }, account);
      const saved = courseCandidates(account);
      const sample = saved.slice(0, 10).map((c) => c.title).filter(Boolean).join('、');
      throw new Error(
        `找不到课程「${trimmed}」${saved.length ? `，可能的课程名：${sample}${saved.length > 10 ? '…' : ''}` : '（还没有课程列表，先点「刷新状态」或在工具里跑 chaoxing_account courses）'}`
      );
    }
    const parsed = parseCourseParams(trimmed);
    if (!parsed || !parsed.courseid) throw new Error('课程参数不完整，至少需要 courseid（也可以直接给课程名）');
    return enrich(parsed, account);
  }

  function courseCandidates(account) {
    const rows = [];
    const seen = new Map();
    try {
      const saved = store.get('courses', {}) || {};
      for (const [, c] of accountRows(saved,account||defaultAccount())) {
        const row = { courseid: String(c.courseid), title: c.title || '', clazzid: c.clazzid, cpi: c.cpi, enc: c.enc };
        const prev = seen.get(courseId(row));
        if (prev) {
          if (!prev.title && row.title) Object.assign(prev, row);
          continue;
        }
        seen.set(courseId(row), row);
        rows.push(row);
      }
    } catch {
      /* ignore */
    }
    for (const scan of scanList(account)) {
      const prev = seen.get(courseId(scan));
      if (prev && (prev.title || !scan.title)) continue;
      const row = { courseid: String(scan.courseid),clazzid:scan.clazzid,cpi:scan.cpi,title: scan.title || '', pendingPoints: scan.pendingPoints };
      if (prev) Object.assign(prev, row);
      else {
        seen.set(courseId(row), row);
        rows.push(row);
      }
    }
    return rows;
  }

  function findCourseByName(name, account, extra = []) {
    const norm = (s) => String(s || '').toLowerCase().replace(/[\s\u3000·\-—_()（）【】\[\]《》]/g, '');
    const target = norm(name);
    if (!target) return null;
    const all = courseCandidates(account).concat(extra);
    const title = (c) => norm(c.title);
    const exact = all.filter((c) => title(c) === target);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) {
      const ids = new Set(exact.map(courseId));
      if (ids.size === 1) return exact[0];
      throw new Error(`课程名「${name}」匹配到多门课：${exact.map((c) => `${c.title}（${c.courseid}）`).join('、')}，请补 courseid 区分`);
    }
    const loose = all.filter((c) => {
      const t = title(c);
      return t && (t.includes(target) || target.includes(t));
    });
    if (!loose.length) return null;
    if (loose.length === 1) return loose[0];
    const best = loose.slice().sort((a, b) => String(a.title).length - String(b.title).length)[0];
    const ids = new Set(loose.map(courseId));
    if (ids.size === 1) return best;
    throw new Error(
      `课程名「${name}」匹配到多门课：${loose
        .slice(0, 6)
        .map((c) => `${c.title}（${c.courseid}）`)
        .join('、')}，请写得更具体或直接用 courseid`
    );
  }

  /** 在线拉一次课程列表（需要浏览器已登录；失败不致命）。 */
  async function fetchCourses(account) {
    const token = generation();
    try {
      const { page } = await hub.ensurePage(accOf(account), { newWindow: false });
      if (!page) return [];
      const { discoverCourses } = await import('./chaoxing.mjs');
      const ctx = { store, python: deps.python, log: () => {}, checkHuman: deps.checkHuman, shouldStop: () => generation() !== token };
      const res = await discoverCourses(page, ctx);
      const list = (res && res.courses) || [];
      return list.map((c) => ({ courseid: String(c.courseid), title: c.title || '', clazzid: c.clazzid, cpi: c.cpi, enc: c.enc }));
    } catch {
      return [];
    }
  }


  function enrich(course, account) {
    if (!course || !course.courseid) return course;
    const saved = store.get('courses', {}) || {};
    const match = cached(saved,account,course);
    if (match) {
      if (!course.clazzid && match.clazzid) course.clazzid = match.clazzid;
      if (!course.cpi && match.cpi) course.cpi = match.cpi;
      if (!course.enc && match.enc) course.enc = match.enc;
      if (!course.title && match.title) course.title = match.title;
    }
    return course;
  }

  function pickCourse(raw, account) {
    const trimmed = String(raw || '').trim();
    if (trimmed) {
      let parsed = null;
      if (/^\d+$/.test(trimmed)) {
        parsed = { courseid: trimmed };
      } else if (/^\d+:\d+(?::\d+(?::[a-f0-9]{1,64})?)?$/i.test(trimmed)) {
        const [courseid, clazzid, cpi, enc] = trimmed.split(':');
        parsed = { courseid, clazzid, cpi, enc };
      } else {
        parsed = parseCourseParams(trimmed);
      }
      if (!parsed || !parsed.courseid) throw new Error('课程参数不完整，至少需要 courseid（也可以直接给 courseid:clazzid:cpi）');
      return enrich(parsed, account);
    }
    const pending = scanList(account).filter((row) => (row.pendingPoints || 0) > 0 || (row.pendingCount || 0) > 0);
    const fallback = pending[0] || scanList(account)[0];
    if (!fallback) {
      throw new Error('还没有扫描记录：请先运行 scan <courseid:clazzid:cpi>，或在工具里用 chaoxing_tasks scan');
    }
    return enrich({courseid:String(fallback.courseid),clazzid:fallback.clazzid,cpi:fallback.cpi,title:fallback.title}, account);
  }

  async function loggedInHint() {
    try {
      const { page } = await hub.ensurePage(accOf(defaultAccount()));
      const info = await probeLogin(page);
      return info;
    } catch (e) {
      return { ok: false, error: shortErr(e) };
    }
  }

  function compactJob(job) {
    const p = job.progress || {};
    const course = (job.course && (job.course.title || job.course.courseid)) || job.id;
    const tail = job.state === 'need_captcha' ? '（等验证码）' : '';
    return `${course} ${p.nodesDone || 0}/${p.nodesPlanned || 0}节点 作业${p.worksSolved || 0}${tail}`;
  }

  function fmtClock(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = s % 60;
    return h ? `${h}小时${String(m).padStart(2, '0')}分` : `${m}分${String(ss).padStart(2, '0')}秒`;
  }

  function bar(ratio, width = 10) {
    const r = Math.max(0, Math.min(1, Number(ratio) || 0));
    const filled = Math.round(r * width);
    return '▰'.repeat(filled) + '▱'.repeat(width - filled);
  }

  /** 面板用的多行进度：阶段 / 本轮 / 当前课程 / 累计 / 待跑，一眼看清。 */
  function progressText() {
    const lines = [];
    let snap = null;
    try {
      snap = autopilot ? autopilot.snapshot({ logLines: 0 }) : null;
    } catch {
      snap = null;
    }
    const st = (snap && snap.stats) || {};
    const phase = snap ? String(snap.phase || '') : '';

    if (snap && phase) {
      const marks = {
        idle: '⏸ 空闲（点「开始」启动）',
        'starting-browser': '🚀 正在启动浏览器',
        'waiting-login': '🔐 等待登录（在 Edge 窗口扫码）',
        discovering: '🔎 正在扫描课程',
        working: '⚡ 正在刷课 / 做作业',
        done: st.discoveryUnverified ? '本轮结束，课程扫描待核对' : snap.outcome==='partial'?'本轮结束，仍有待核对项目':'本轮结束（点「开始」可重新扫描）',
        stopped: snap.stopReason==='manual-pause'?'⏸ 已暂停，保留原队列和检查点':'⏹ 已停止（点「开始」重新运行）',
        error: '⚠ 出错（点「开始」重试）',
      };
      const head = marks[phase] || `全自动 ${phase}`;
      lines.push(`▸ ${head}${snap.elapsedSec ? ` · 已运行 ${fmtClock(snap.elapsedSec)}` : ''}`);
      if (snap.error) lines.push(`▸ 错误：${truncate(snap.error, 160)}`);
      if (snap.note) lines.push(`▸ 说明：${truncate(snap.note, 160)}`);

      const total = Number(st.courses) || 0;
      const doneCount = Number(st.coursesDone) || 0;
      if (total) {
        const left = snap.queue.filter((q) => q.state === 'pending').length;
        lines.push(`▸ 本轮 ${doneCount}/${total} 门完成${left ? ` · 剩余 ${left} 门` : ''}`);
      }
      const cur = snap.current;
      if (cur) {
        const p = cur.progress || {};
        const planned = Number(p.nodesPlanned ?? p.planned ?? p.total ?? 0);
        const doneNodes = Number(p.done ?? p.nodesDone ?? 0);
        const ratio = planned ? doneNodes / planned : 0;
        const courseName = cur.title || cur.courseid || '';
        lines.push(
          `▸ 当前 ${courseName}${planned ? ` · 节点 ${doneNodes}/${planned} ${bar(ratio)} ${Math.round(ratio * 100)}%` : ''}${cur.state === 'need_captcha' ? ' · 等验证码' : ''}`
        );
      }
      // snapshot().stats 已包含当前课程的实时进度（lib/autopilot.mjs 的 _liveStats），
      // 这里不能再叠加 cur.progress，否则运行期间面板会双计。
      if(st.nodesPlanned){
        lines.push('▸ 计划 '+st.nodesPlanned+' · 已进入 '+(st.nodesEntered||0)+' · 未进入 '+(st.nodesUnseen||0)+' · 余下处理 '+(st.nodesRemaining||0))
        lines.push('  · 处理中 '+(st.nodesActive||0)+'（含排队 '+(st.nodesWaiting||0)+'） · 跳过 '+(st.nodesSkipped||0)+' · 待重试 '+(st.nodesRetry||0)+' · 待核对 '+(st.nodesReview||0))
      }
      const aggNodes = Number(st.nodesDone) || 0;
      const aggFail = Number(st.nodesFailed) || 0;
      const aggQuiz = Number(st.quizzesSolved) || 0;
      const aggWork = Number(st.worksSolved) || 0;
      const aggQuizGap = Number(st.nodesQuizUnconfirmed) || 0;
      lines.push(
        `▸ 累计 节点 ${aggNodes} 完成 / ${aggFail} 失败 · 测验 ${aggQuiz} · 作业 ${aggWork}${aggQuizGap ? ` · 测验漏交 ${aggQuizGap} 节点` : ''} · 目录待办 ${Number(st.pointsFrom) || 0}→${Number(st.pointsTo) || 0}`
      );
      const review = [['课程扫描待核对',st.discoveryUnverified],['作业提交待核对',st.worksUnconfirmed],['作业回填待核对（份）',st.worksUnverified],['未核实题数',st.workQuestionsUnverified],['作业内容待核对',st.worksUnreadable],['测验回填待核对',st.quizzesUnverified],['作业未提交',st.worksSkipped],['本地草稿',st.worksDrafted],['作业失败',st.worksFailed],['测验提交待核对',st.quizzesUnconfirmed],['视频未确认',st.videosUnconfirmed],['文档待核节点',st.nodesDocUnconfirmed],['文档缺回执',st.documentsPending],['卡片待核对',st.nodesCardUnverified]].filter(([,n])=>n>0);
      if(review.length)lines.push('▸ '+review.map(([k,n])=>k+' '+n).join(' · '));
      const pendingCourses = snap.queue.filter((q) => q.state === 'pending').slice(0, 3);
      if (pendingCourses.length) {
        lines.push(`▸ 待跑 ${pendingCourses.map((q) => `${q.title || q.courseid}${q.pendingPoints ? `(${q.pendingPoints}点)` : ''}`).join(' · ')}${leftMore(snap.queue)}`);
      }
    }

    let jobs = [];
    try {
      jobs = (engine.list() || []).filter((j) => j.state === 'running' || j.state === 'starting' || j.state === 'need_captcha');
    } catch {
      /* ignore */
    }
    if (!snap || !phase || phase === 'idle' || phase === 'stopped') {
      if (jobs.length) lines.push(`▸ 手动任务 ${jobs.length} 个：${jobs.slice(0, 2).map(compactJob).join('；')}`);
      else if (!lines.length) lines.push('▸ 空闲（点「开始」启动全自动，或刷新状态）');
    }
    return lines.join('\n');
  }

  function leftMore(queue) {
    const left = queue.filter((q) => q.state === 'pending').length;
    return left > 3 ? ` 等 ${left} 门` : '';
  }

  async function statusText() {
    const lines = [];
    lines.push(`账号：${accountList().map((a) => `${a.name}${a.running ? '（运行中）' : ''}`).join('、') || '（未登记）'}`);
    const scans = scanList();
    const pending = scans.filter((row) => (row.pendingPoints || 0) > 0 || (row.pendingCount || 0) > 0);
    lines.push(`扫描记录：${scans.length} 门，待完成 ${pending.length} 门`);
    for (const row of pending.slice(0, 4)) {
      lines.push(`  · ${row.title || row.courseid} 剩 ${row.pendingPoints ?? '?'} 点 / ${row.pendingCount ?? '?'} 节点`);
    }
    const jobs = (engine && engine.list ? engine.list() : []).filter((job) => job.state === 'running' || job.state === 'starting' || job.state === 'need_captcha');
    if (jobs.length) {
      lines.push(`运行中的任务：${jobs.length}`);
      for (const job of jobs.slice(0, 3)) lines.push(`  · ${fmtJob(job)}`);
    } else {
      lines.push('运行中的任务：无');
    }
    if (autopilot && autopilot.phase) {
      lines.push(`全自动托管：${autopilot.phase}${autopilot.running ? '' : ''}`);
    }
    return lines.join('\n');
  }

  async function handleLogin() {
    const { page } = await hub.ensurePage(accOf(defaultAccount()));
    const before = await probeLogin(page);
    if (before && before.loggedIn) {
      return `已登录${before.nick ? `：${before.nick}` : ''}（${before.href || ''}）`;
    }
    await page.goto(LOGIN_URL, { waitMs: 6000, timeoutMs: 30000 }).catch(() => {});
    return '已打开学习通登录页：请在 Edge 窗口里扫码，登录完成后点「刷新」或再点「登录检测」';
  }

  async function handleScan(raw) {
    const account = defaultAccount();
    const token = generation();
    const course = await resolveCourseInput(raw, account);
    if (generation() !== token) throw new Error('已取消之前的任务请求。');
    if (autopilot?.running) throw new Error('全自动队列仍在运行，请先停止后再选择单课任务。');
    if (!course.cpi) throw new Error('缺少 cpi，无法扫描：请给出完整 courseid:clazzid:cpi');
    const job = engine.startScan({ account, course, concurrency: 2 });
    if (!job || job.already || job.ok === false) throw new Error(job?.text || '扫描未能启动');
    return `已开始扫描 ${course.title || course.courseid}（job ${job.id}），点「刷新」查看进度`;
  }

  async function handleRun(raw, { worksOnly = false } = {}) {
    const account = defaultAccount();
    const token = generation();
    const course = await resolveCourseInput(raw, account);
    if (generation() !== token) throw new Error('已取消之前的任务请求。');
    if (autopilot?.running) throw new Error('全自动队列仍在运行，请先停止后再选择单课任务。');
    if (!course.cpi) throw new Error('缺少 cpi，无法启动：请给出完整 courseid:clazzid:cpi');
    const job = engine.start({
      account,
      course,
      kinds: worksOnly ? [] : ['video', 'document'],
      concurrency: 2,scanLimit:autoCfg.scanLimit,order:readOrder(store,account,autoCfg.order),
      maxMinutes: Number(autoCfg.maxMinutes || 120),
      quizPolicy: worksOnly||autoCfg.solveQuizzes===false?'skip':'auto',
      solveWorks: worksOnly||autoCfg.solveWorks!==false,
      minConfidence: Number(autoCfg.minConfidence ?? 0.75),
      maxBlanks: Number(autoCfg.maxBlanks) || 0,
      videoNotConfirmedMax: Number(autoCfg.videoNotConfirmedMax ?? 3),
      taskWindow: !!autoCfg.taskWindow,
      autoSubmit: autoCfg.autoSubmit !== false,
      dryRun: !!autoCfg.dryRun, useWorkPreference:true,
    });
    if (!job || job.already || job.ok === false) throw new Error(job?.text || '任务未能启动');
    return `已开始${worksOnly ? '做作业' : '刷课+做题'} ${course.title || course.courseid}（job ${job.id}），点「刷新」查看进度`;
  }

  async function handleAuto(continueOnly=false) {
    const account = defaultAccount();
    if (autopilot?.running) return '全自动队列已在运行。';
    if (engine._busyJobFor?.(account)) throw new Error('已有网页任务，请先停止或等它结束。');
    if(continueOnly&&!autopilot.resumeInfo?.({account,courses:autoCfg.courses||[]}))
      throw new Error('当前范围没有可继续的队列。如需新建任务，请先核对课程和提交设置，再使用 /chaoxing auto。');
    const token = generation();
    const snap = await autopilot.start({ account, resume: true,
      scanLimit:autoCfg.scanLimit,courses: autoCfg.courses || [], worksOnly: !!autoCfg.worksOnly,
      solveQuizzes: autoCfg.solveQuizzes !== false, solveWorks: autoCfg.solveWorks !== false,
      autoSubmit: autoCfg.autoSubmit !== false, dryRun: !!autoCfg.dryRun, useWorkPreference:true,
      minConfidence: Number(autoCfg.minConfidence ?? 0.75),
      maxMinutes: Number(autoCfg.maxMinutes || 240),
    }, 'command');
    if (generation() !== token) throw new Error('已取消之前的任务请求。');
    if(snap?.persistError)throw new Error('队列保存失败，请核对本机状态。');
    return snap?.resumed ? '已恢复未完成队列，按原任务范围继续。' : '已开始登录检测和课程扫描，请通过进度查看运行情况。';
  }

  async function handleStop() {
    deps.cancelPendingTasks?.();
    const {count:stopped}=await stopWebTasks(deps,'command');
    // 点停止即清临时数据（任务收尾时的最后一行日志由 cleaner 10s/45s 后补刀）
    let cleaned = null;
    try {
      const c = deps.cleanup;
      if (c && typeof c.afterStop === 'function') cleaned = c.afterStop('command-stop');
    } catch {
      /* ignore */
    }
    const cleanNote = cleaned && cleaned.deleted ? `；已清理 ${cleaned.deleted} 个临时文件` : '';
    return `已请求停止 ${stopped} 个网页任务，队列已清空，不会自动恢复${cleanNote}；点「开始」重新扫描`;
  }

  /** 字体映射缓存：几张表、最后一次生成时间 */
  function fontCacheInfo() {
    let n = 0;
    let last = 0;
    try {
      const dir = deps.paths().fonts;
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        n += 1;
        try {
          const m = fs.statSync(path.join(dir, f)).mtimeMs;
          if (m > last) last = m;
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
    return { n, last };
  }

  /** 最近几次 quiz-font-abort：读最新几个任务日志，找退出原因 */
  function lastFontAbort() {
    let best = null;
    try {
      const dir = deps.paths().logs;
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.jsonl') && f !== 'plugin.jsonl')
        .map((f) => {
          const full = path.join(dir, f);
          try {
            return { full, m: fs.statSync(full).mtimeMs, f };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => b.m - a.m)
        .slice(0, 3);
      for (const file of files) {
        let text = '';
        try {
          text = fs.readFileSync(file.full, 'utf8');
        } catch {
          continue;
        }
        const lines = text.split(/\r?\n/);
        for (let i = lines.length - 1; i >= 0 && i > lines.length - 800; i--) {
          const line = lines[i];
          if (!line.includes('quiz-font-abort')) continue;
          try {
            const o = JSON.parse(line);
            best = { at: o.at, ev: o.ev, src: o.src, ratio: o.ratio, need: o.need, mapped: o.mapped, file: file.f, job: o.job };
          } catch {
            best = { raw: line.slice(0, 200), file: file.f };
          }
          return best;
        }
      }
    } catch {
      /* ignore */
    }
    return best;
  }

  /** OCR / 字体链路自检：解释器、依赖、缓存、上次 abort 原因 */
  async function doctorText() {
    const lines = [];
    let st = null;
    try {
      st = deps.pydeps && typeof deps.pydeps.status === 'function' ? deps.pydeps.status() : null;
    } catch (e) {
      lines.push(`依赖状态读取失败：${shortErr(e)}`);
    }
    if (st && st.state !== 'ready' && st.state !== 'installing' && typeof deps.pydeps.check === 'function') {
      try {
        st = await deps.pydeps.check({});
      } catch (e) {
        lines.push(`依赖探测失败：${shortErr(e)}`);
      }
    }
    lines.push('▌ OCR 依赖（章节测验字体解码 / 9010 验证码）');
    if (!st) {
      lines.push('  状态：未加载，请检查插件配置并重启宿主');
    } else {
      const stateText =
        {
          ready: `就绪（Python ${st.pyVersion || '?'}）`,
          checking: '正在探测…',
          installing: `正在安装（${st.progress || 0}%）`,
          missing: process.env.CHAOXING_PYDEPS_AUTO === '0' ? '缺失（已关闭自动安装）' : '缺失（首次需要 OCR 时可能自动安装）',
          failed: '安装失败',
          unknown: '未知',
        }[st.state] || st.state;
      lines.push(`  状态：${stateText}`);
      lines.push(`  解释器：${st.python || '（未确定）'}`);
      if (st.venv) lines.push(`  插件环境：${st.venv}${st.venvExists ? '' : '（尚未创建）'}`);
      if (st.missing && st.missing.length) lines.push(`  缺少模块：${st.missing.join('、')}`);
      if (st.lastError && st.state !== 'ready') lines.push(`  最近错误：${String(st.lastError).slice(0, 200)}`);
      if (st.state !== 'ready' && st.state !== 'installing') lines.push('  下一步：/chaoxing doctor install（或面板点「安装依赖」）');
    }
    const fc = fontCacheInfo();
    lines.push('▌ 字体映射缓存');
    lines.push(fc.n ? `  ${fc.n} 张映射表，最后一次 ${new Date(fc.last).toLocaleString()}` : '  还没有映射表（没做过带反爬字体的测验）');
    const ab = lastFontAbort();
    lines.push('▌ 最近一次字体解码失败');
    if (!ab) lines.push('  未发现相关记录。请结合依赖检查和本轮任务输出判断。');
    else if (ab.ev)
      lines.push(
        `  ${ab.at ? new Date(ab.at).toLocaleString() : '?'} 系数 ${ab.ratio ?? '?'}（需解码 ${ab.need ?? '?'} 字、成功 ${ab.mapped ?? '?'} 字，来源 ${ab.src || '?'}）` +
          `\n  → 低于 0.6 会拒绝交卷；补上 OCR 依赖后重跑这次测验即可。`,
      );
    else lines.push(`  ${ab.raw || ''}`);
    return lines.join('\n');
  }

  async function handler(invocation) {
    const raw = String((invocation && invocation.rawInput) || '').trim();
    const [verb, ...rest] = raw.split(/\s+/);
    const arg = rest.join(' ');
    if(store.canRun?.(true)===false&&!/^(status|progress|stop|help)?$/i.test(verb))return {kind:'error',text:'状态保护已生效。'}
    if (deps.examRunning?.() && /^(scan|run|works|auto|continue)$/i.test(verb)) return {kind:'error',text:'独立作业或测验操作尚未结束。'};
    // 审计：记录每次命令（便于排查面板/命令来源），不打印大对象
    try {
      if (String(verb || 'status').toLowerCase() !== 'progress') {
        const inv = invocation || {};
        const agent = inv.agent || {};
        log({
          ev: 'cmd',
          verb: String(verb || 'status'),
          hasArgument: !!arg,
          cmdId: truncate(String(inv.commandId || ''), 40),
          agent: truncate(String(agent.id || agent.name || ''), 40),
          session: truncate(String(inv.sessionId || ''), 40),
        });
      }
    } catch {
      /* ignore */
    }
    try {
      switch ((verb || 'status').toLowerCase()) {
        case 'calc': {
          const amount = arithmetic(arg);
          return amount == null ? {kind:'error',text:'请输入有效的四则表达式'} : {kind:'success',text:'本地计算结果为 '+amount};
        }
        case 'status':
          return { kind: 'success', text: await statusText() };
        case 'progress':
          return { kind: 'success', text: progressText() };
        case 'login': {
          const text = await handleLogin();
          return { kind: 'success', text };
        }
        case 'check': {
          const info = await loggedInHint();
          if (!info || info.error) throw new Error(info && info.error ? info.error : '无法检测登录状态');
          return { kind: 'success', text: info.loggedIn ? `已登录${info.nick ? `：${info.nick}` : ''}` : `未登录：${info.href || ''}` };
        }
        case 'scan':
          return { kind: 'success', text: await handleScan(arg) };
        case 'run':
          return { kind: 'success', text: await handleRun(arg) };
        case 'works':
          return { kind: 'success', text: await handleRun(arg, { worksOnly: true }) };
        case 'pause': {
          const result=await autopilot.pause();
          return {kind:result.ok?'success':'error',text:result.text};
        }
        case 'auto':
        case 'continue':
          return { kind: 'success', text: await handleAuto(verb.toLowerCase()==='continue') };
        case 'stop':
          deps.stopDrafts?.();
          return { kind: 'success', text: await handleStop() };
        case 'doctor': {
          if (/^install$/i.test(arg.trim())) {
            if (!deps.pydeps) return { kind: 'error', text: '依赖模块未加载：请重启 DSH 后再试' };
            const d = await deps.pydeps.ensure({ force: true });
            if (!d.ok) return { kind: 'error', text: d.message || '安装失败' };
            return { kind: 'success', text: 'OCR 依赖已就绪\n\n' + (await doctorText()) };
          }
          return { kind: 'success', text: await doctorText() };
        }
        case 'courses': {
          const rows = scanList();
          if (!rows.length) return { kind: 'success', text: '还没有扫描记录' };
          return { kind: 'success', text: rows.map((row) => `${row.courseid}  ${row.title}  剩 ${row.pendingPoints ?? '?'}/${row.pendingCount ?? '?'}`).join('\n') };
        }
        default:
          return {
            kind: 'error',
            text: '用法：/chaoxing status | progress | login | check | courses | scan <course> | run <course> | works <course> | auto | pause | continue | doctor [install] | calc <表达式> | stop',
          };
      }
    } catch (e) {
      return { kind: 'error', text: shortErr(e) };
    }
  }

  const commands = ctx.get && ctx.get('commands');
  if (!commands || typeof commands.register !== 'function') {
    return () => {};
  }
  disposers.push(
    commands.register({
      name: COMMAND_NAME,
      description: '学习通网页版助手。查看进度、扫描、开始或继续任务、停止。运行可能交卷，人工验证请本人完成。',
      input: { hint: 'status | progress | login | check | courses | scan <course> | run <course> | works <course> | auto | pause | continue | doctor [install] | calc <表达式> | stop' },
      handler,
    }),
  );

  // 让工具也能返回同一份“多行进度”文本（chaoxing_auto action=progress）
  try {
    deps.progressText = progressText;
  } catch {
    /* ignore */
  }

  return () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose();
      } catch {
        /* ignore */
      }
    }
  };
}

export { COMMAND_NAME };
