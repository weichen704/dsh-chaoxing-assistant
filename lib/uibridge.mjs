import {classifyProgress,readOrder,saveOrder} from './automation.mjs'
import {cached,slot,accountRows,courseId} from './course-scope.mjs'
import {readVision,saveVision} from './vision.mjs'
import {readVideoRate,saveVideoRate} from './video-rate.mjs';
import {reports,reviewDraft} from './work-drafts.mjs';
import {readWorkPolicy,saveWorkPolicy,displayWorkMode,resolveWorkMode,resumeWorkMode} from './work-policy.mjs';
import {randomUUID} from 'node:crypto';
import {stopWebTasks} from './stop.mjs';
import {reviewStats} from './submission.mjs';
// 学习通助手 · 面板数据桥（宿主侧）
// DSH Connection 为右栏提供认证传输，旧版脚本可选本机 HTTP 桥。
import http from 'node:http';
import { parseCourseParams, courseSpec, confThreshold } from './util.mjs';
import { LOGIN_URL, probeLogin, discoverCourses } from './chaoxing.mjs';

const DEFAULT_PORT = 9483;

/** 回给面板/HTTP 的错误里不要带完整用户目录（profile、exe、数据目录都会出现在错误文案里） */
function redact(msg) {
  const s = String(msg == null ? '' : msg);
  const home = process.env.USERPROFILE || process.env.HOME || '';
  return home ? s.split(home).join('~') : s;
}

function norm(s) {
  return String(s == null ? '' : s)
    .replace(/[\s\u3000:：,，.。()（）\[\]【】\-_*"'"'、/\\]/g, '')
    .toLowerCase();
}

function firstAccount(store) {
  try {
    const accounts = store.get('accounts', {}) || {};
    const names = Object.keys(accounts);
    return names.length ? names[0] : '';
  } catch {
    return '';
  }
}

function splitSpec(text) {
  const out = { courseid: '', clazzid: '', cpi: '', enc: '' };
  const parts = String(text || '').split(':');
  if (parts[0]) out.courseid = parts[0].replace(/\D/g, '');
  if (parts[1]) out.clazzid = parts[1].replace(/\D/g, '');
  if (parts[2]) out.cpi = parts[2].replace(/\D/g, '');
  if (parts[3]) out.enc = /^[0-9a-fA-F]{16,40}$/.test(parts[3]) ? parts[3] : '';
  return out;
}

export function startUiBridge({ deps, config = {}, log = () => {}, webServer = null }) {
  const { store, hub, engine, autopilot } = deps;
  const autoCfg = config.auto || {};
  const port = Number(config.uiPort || DEFAULT_PORT);
  const accountName = () => config.autoAccount || autoCfg.account || firstAccount(store) || 'default';

  // 取"完整"的账号记录（含 port/profileDir）。只传 {name} 会让 ensureBrowser 用默认
  // 9422 + 空 profile 另起一个浏览器，历史 bug 就是这么来的。
  function accRecord(name) {
    const key = name || accountName();
    try {
      const acc = (store.get('accounts', {}) || {})[key];
      if (acc) return acc;
    } catch {
      /* ignore */
    }
    return { name: key };
  }

  function courseMap(account) {
    const rows = [];
    try {
      const all = store.get('courses', {}) || {};
      for (const [key, value] of accountRows(all,account)) {
        rows.push({ ...value, key });
      }
    } catch {
      /* ignore */
    }
    return rows;
  }

  function enrich(course, account) {
    const out = { ...course };
    if (!out.courseid) return out;
    {
      const hit = cached(store.get('courses',{}),account,out);
      if (hit && (!out.clazzid || String(hit.clazzid)===String(out.clazzid))) {
        if (!out.clazzid && hit.clazzid) out.clazzid = hit.clazzid;
        if (!out.cpi && hit.cpi) out.cpi = hit.cpi;
        if (!out.enc && hit.enc) out.enc = hit.enc;
        if (!out.title && hit.title) out.title = hit.title;
      }
    }
    return out;
  }

  async function refreshCourses(account, shouldStop) {
    try {
      const { page } = await hub.ensurePage(accRecord(account), { newWindow: false });
      if (shouldStop?.()) return 0;
      const found = await discoverCourses(page, { log, account, shouldStop, checkHuman: deps.checkHuman });
      if (shouldStop?.()) return 0;
      const courses = (found && found.courses) || [];
      const map = { ...(store.get('courses', {}) || {}) };
      for (const c of courses) {
        if (!c || !c.courseid) continue;
        map[slot(map,account,c)] = {
          courseid: String(c.courseid),
          clazzid: String(c.clazzid || ''),
          cpi: String(c.cpi || ''),
          enc: c.enc || '',
          title: c.title || map[slot(map,account,c)]?.title || '',
          at: new Date().toISOString(),
        };
      }
      store.set('courses', map);
      store.flush();
      return courses.length;
    } catch (e) {
      log({ ev: 'ui-courses-fail', err: redact(String((e && e.message) || e)).slice(0, 200) });
      return 0;
    }
  }

  async function resolveCourse(raw, account, shouldStop) {
    // 面板里「扫描/刷课/作业」传的是 courses: [课程名]，命令行传的是 course —— 两种都认
    const rawOne = Array.isArray(raw) ? raw.filter(Boolean)[0] : raw;
    // 「python程序设计作业」这种连动作一起写的课程名先剥成「python程序设计」：
    // 课程标题里不会有「作业」后缀，带后缀一定匹配不到（面板上就是「找不到课程」）。
    const text = courseSpec(String(rawOne == null ? '' : rawOne).trim());
    if (!text) return { error: '请先在「目标课程」里填课程名（或留空后改点「开始」跑全部课程）' };
    if (/^https?:\/\//i.test(text)) {
      const p = parseCourseParams(text);
      const course = { courseid: p.courseid || '', clazzid: p.clazzid || '', cpi: p.cpi || '', enc: p.enc || '' };
      if (!course.courseid) return { error: '网址里没有课程 id，请检查是不是课程页面链接' };
      return { course: enrich(course, account) };
    }
    if (/^\d+:\d+(?::\d+(?::[a-f0-9]{1,64})?)?$/i.test(text)) {
      const p = splitSpec(text);
      return { course: enrich(p, account) };
    }
    if (/^\d{4,}$/.test(text)) return { course: enrich({ courseid: text }, account) };

    const q = norm(text);
    const pick = () => courseMap(account).filter((c) => norm(c.title).includes(q) || String(c.courseid) === text);
    let hits = pick();
    if (!hits.length) {
      const n = await refreshCourses(account, shouldStop);
      hits = pick();
      if (!hits.length && n === 0) {
        return { error: `找不到课程「${text}」：课程列表也没读到（可能未登录），请先点「登录」扫码，再试。` };
      }
    }
    if (!hits.length) {
      const names = courseMap(account)
        .map((c) => c.title)
        .filter(Boolean)
        .slice(0, 6)
        .join('、');
      return { error: `找不到课程「${text}」。可选课程名：${names || '（暂无）'}` };
    }
    if (hits.length > 1) {
      const exact = hits.filter((c) => norm(c.title) === q);
      if (exact.length === 1) hits = exact;
      else return { error: `「${text}」匹配到多门课：${hits.slice(0, 5).map((c) => `${c.title}(${c.courseid})`).join('、')}，请输入更完整的名字或 courseid` };
    }
    return { course: hits[0] };
  }

  function targetId(course,raw) {
    // A resolved title can identify a specific class. Dropping it here
    // could resume the only unfinished row of a different class instead.
    if(/^\d+$/.test(String(raw||'').trim()) || !course.clazzid)return String(course.courseid)
    return course.cpi ? courseId(course) : course.courseid+':'+course.clazzid
  }
  function autoOpts(extra = {}) {
    return {
      account: accountName(),
      courses: autoCfg.courses || [],
      worksOnly: !!autoCfg.worksOnly,scanLimit:autoCfg.scanLimit,
      order:readOrder(store,accountName(),autoCfg.order),
      concurrency: Number(autoCfg.concurrency) || 2,
      maxMinutes: Number(autoCfg.maxMinutes || 180),
      kinds: Array.isArray(autoCfg.kinds) ? autoCfg.kinds : ['video', 'document'],
      solveQuizzes: autoCfg.solveQuizzes !== false,
      solveWorks: autoCfg.solveWorks !== false,
      minConfidence: confThreshold(autoCfg.minConfidence, 0.75),
      autoSubmit: autoCfg.autoSubmit !== false,
      dryRun: !!autoCfg.dryRun, useWorkPreference:true,
      loginWaitMinutes: Number(autoCfg.loginWaitMinutes || 30),
      maxBlanks: Number(autoCfg.maxBlanks)||0,
      videoNotConfirmedMax: Number(autoCfg.videoNotConfirmedMax??3),
      blankGuard: autoCfg.blankGuard!==false,
      humanGuard: autoCfg.humanGuard!==false,
      taskWindow: !!autoCfg.taskWindow,
      ...extra,
    };
  }

  function phaseOf() {
    try {
      return (autopilot && autopilot.phase) || 'idle';
    } catch {
      return 'idle';
    }
  }

  function progressText(mode = '') {
    let webLine = '';
    if (typeof deps.progressText === 'function') {
      try {
        webLine = deps.progressText() || '';
      } catch {
        webLine = '';
      }
    }
    if (!webLine) {
      const snap = (autopilot && autopilot.snapshot && autopilot.snapshot({ logLines: 0 })) || {};
      webLine = `▸ 网页版 阶段 ${snap.phase || 'idle'}（${snap.running ? '运行中' : '空闲'}）`;
    }
    return webLine + scanLine();
  }

  /** 最近一次网页版扫描结果 */
  function scanLine() {
    try {
      const scans = store.get('scans', {}) || {};
      const acc = accountName();
      const rows = accountRows(scans,acc)
        .map(([, v]) => v)
        .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
      // 刷课任务也会写这条记录，但只存目录（没有附件名）——优先挑带附件名的扫描记录，
      // 这样面板里显示的是「扫描」那次的可读标题，而不是一堆 knowledgeid
      const rich = rows.find((r) => Array.isArray(r.nodes) && r.nodes.some((n) => n && ((Array.isArray(n.attachments) && n.attachments.length) || String(n.name || '').trim())));
      const s = rich || rows[0];
      if (!s) return '';
      const pendTotal = s.pendingCount != null ? s.pendingCount : (Array.isArray(s.nodes) ? s.nodes.filter((r) => r && Number(r.points) > 0).length : null);
      const title = (s.course && (s.course.title || s.course.courseid)) || '-';
      const when = String(s.checkedAt||s.at || '').slice(5, 16).replace('T', ' ');
      let out = `\n▸ 最近扫描 《${title}》 任务点 ${s.totalPoints != null ? s.totalPoints : '-'} · 未完成 ${pendTotal != null ? pendTotal : '-'}（${when}）`;
      // 待完成节点标题：优先扫描到的节点（标题在 attachments[].name 里，且带 <font> 高亮标签）
      const clean = (t) => String(t || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
      const pend = (Array.isArray(s.nodes) ? s.nodes : [])
        .filter((r) => r && Number(r.points) > 0)
        .slice(0, 5)
        .map((r) => {
          const items=Array.isArray(r.attachments)?r.attachments:[]
          const att=items.find(a=>a&&!a.passed&&a.role!=='material'&&a.name)||items.find(a=>a?.name)
          const flag={required:'必做',completed:'原已完成',material:'资料',unknown:'属性未知'}[att?.role]
          return (flag?'['+flag+'] ':'')+(clean(att?.name)||clean(r.name)||String(r.kid||''));
        })
        .filter(Boolean);
      if (pend.length) out += '\n' + pend.map((t) => '  · ' + t).join('\n');
      const more = Number(pendTotal || 0) - pend.length;
      if (more > 0) out += `\n  · …还有 ${more} 个未完成节点`;
      return out;
    } catch {
      return '';
    }
  }

  const ACTIVE_STATES = ['starting', 'running', 'need_captcha'];

  /** 只取活跃任务：历史任务不参与 /state，避免每次轮询都给全部历史 job 算 snapshot */
  function activeJobs() {
    if (!engine) return [];
    try {
      if (engine.jobs && typeof engine.jobs.values === 'function') {
        const out = [];
        for (const j of engine.jobs.values()) {
          if (j && ACTIVE_STATES.includes(j.state)) out.push(j);
        }
        return out;
      }
      if (typeof engine.list === 'function') return engine.list().filter((j) => ACTIVE_STATES.includes(j.state));
      return [];
    } catch {
      return [];
    }
  }

  // Only the authenticated DSH task transport may issue and consume a
  // short-lived approval. Neither the public snapshot nor the optional
  // compatibility HTTP bridge contains a usable review token.
  const reviews=new Map();
  function busyForReview(){
    return !!(activeJobs().length||autopilot?.running||deps.examRunning?.()||pyInstalling);
  }
  function policyView(current,running){
    const mode=readWorkPolicy(store,accountName());
    const effective=displayWorkMode(resolveWorkMode(mode,{...autoCfg,useWorkPreference:true}));
    return {mode,effective,order:readOrder(store,accountName(),autoCfg.order),vision:readVision(store,accountName()),videoRate:readVideoRate(store,accountName())??1,busy:!!running||busyForReview(),
      ...(running&&current?.workMode?{active:displayWorkMode(current.workMode)}:{})};
  }
  function readDraft(body){
    const account=accountName();
    const item=reviewDraft(store,account,body.id,body.at);
    if(!item.ok)return {ok:false,text:item.blockReason||'草稿有更新，请重新展开。'};
    let reviewToken='';
    if(item.canSubmit){
      for(const [ticket,r] of reviews)if(r.expires<=Date.now())reviews.delete(ticket);
      while(reviews.size>=100)reviews.delete(reviews.keys().next().value);
      reviewToken=randomUUID();
      reviews.set(reviewToken,{account,id:body.id,at:body.at,digest:item.reviewToken,expires:Date.now()+30*60*1000});
    }
    return {ok:true,items:item.items,canSubmit:!!item.canSubmit,blockReason:item.blockReason||'',reviewToken};
  }

  function stateJson() {
    let snap = {};
    try {
      snap = (autopilot && autopilot.snapshot && autopilot.snapshot({ logLines: 0 })) || {};
    } catch {
      /* ignore */
    }
    const jobs = activeJobs();
    const lastJob = typeof engine?.latest==='function'?engine.latest():null;
    const manual=!snap.running&&lastJob&&
      (!snap.finishedAt||Number(lastJob.startedAt)>new Date(snap.finishedAt).getTime());
    const progress=manual?lastJob.progress||{}:null;
    const scan=manual && lastJob.kind==='scan';
    const resume = !jobs.length && autopilot?.resumeInfo?.(autoOpts());
    // At cold start snap.config holds the next defaults. It is not evidence
    // of how the interrupted queue ran. Read only a matched account's scope.
    const prior=resume && !manual && snap.phase==='idle' && !snap.startedAt ? store.get('auto',null) : null
    const saved=prior?.account===accountName()?prior.scope:null
    const mode=manual&&!scan ? lastJob : saved || snap.config || autoCfg;
    const resumeInfo = resume ? {count:resume.count, worksOnly:resume.worksOnly || !!autoCfg.worksOnly,
      mode:resume.dryRun || autoCfg.dryRun ? '演练模式' : !resume.autoSubmit || autoCfg.autoSubmit===false ? '不自动提交' : '自动提交已开启'} : null;
    const workPolicy=policyView(mode,snap.running||jobs.length>0);
    if(resumeInfo&&(workPolicy.mode!=='inherit'||resume.workMode)){
      const requested=resolveWorkMode(workPolicy.mode,{...autoCfg,useWorkPreference:true});
      resumeInfo.workMode=displayWorkMode(resumeWorkMode(requested,resume));
    }
    const manualOutcome=manual&&lastJob.state==='done' ?
      (scan ? (lastJob.scanSummary?.partial||lastJob.scanSummary?.truncated?'partial':'done')
       : lastJob.outcome||classifyProgress(progress,lastJob.error)) : lastJob?.state
    const display=manual?{
      ...reviewStats(progress),quizReview:progress.quizReview||[],cardReviews:progress.cardReviews||[],pointsFrom:progress.pointsAtStart,pointsTo:progress.pointsNow,quizzesSkipped:progress.quizzesSkipped||0,skippedLowConfidence:progress.skippedLowConfidence||0,nodesDone:scan ? progress.scanned||0 : progress.nodesDone||0,nodesFailed:progress.nodesFailed||0,
      courses:1,coursesDone:manualOutcome==='done'?1:0,quizzesSolved:progress.quizzesSolved||0,
      nodesQuizUnconfirmed:progress.nodesQuizUnconfirmed||0,worksSolved:progress.worksSolved||0
    }:snap.stats||{};
    return {
      ok: true,
      at: new Date().toISOString(),
      phase: manual?(ACTIVE_STATES.includes(lastJob.state)?'working':lastJob.state):snap.phase||'idle',
      running: !!snap.running||jobs.length>0||!!deps.examRunning?.(),
      stats: display,workPolicy,canPause:!!snap.running&&!snap.persistError,
      runtime:snap.runtime,outcome:manual?manualOutcome:snap.outcome,
      videoClocks:jobs.filter(j=>j.account===accountName()).flatMap(j=>(j.current||[])
        .filter(c=>String(c.phase||'').startsWith('video#')&&Number.isFinite(c.observed))
        .map(c=>({rate:c.observed,remaining:c.budgetLeft}))).slice(0,4),
      videoRates:jobs.filter(j=>j.account===accountName()).flatMap(j=>(j.current||[])
        .filter(c=>String(c.phase||'').startsWith('video#')&&Number.isFinite(c.rate))
        .map(c=>c.rate)).slice(0,4),
      workReports: reports(store,accountName()),
      elapsedSec: manual?Math.max(0,Math.floor(((lastJob.endedAt||Date.now())-lastJob.startedAt)/1000)):Number(snap.elapsedSec)||0,
      stopping: jobs.some(j=>j.stopRequested) || (!!snap.running && snap.phase==='stopping'),
      stopReason: (manual || jobs.length ? lastJob?.stopReason : snap.stopReason) || '',
      manualRestartRequired: !!snap.manualRestartRequired,
      persistError: !!snap.persistError,
      resumed: !manual && !!snap.resumed,
      resumeInfo,
      taskKind: scan || jobs.some(j=>j.kind==='scan') ? 'scan' : (manual ? !lastJob.kinds?.length : mode.worksOnly) ? 'works' : 'course',
      nextSubmissionMode: autoCfg.dryRun?'演练模式':autoCfg.autoSubmit===false?'不自动提交':'自动提交已开启',
      submissionMode: scan?'仅扫描':mode.workMode==='approved'?'单份审核提交':mode.dryRun?'演练模式':mode.autoSubmit===false?'不自动提交':'自动提交已开启',
      cleanup: deps.taskCache?.status().last||null,
      queue: (snap.queue || []).slice(0, 12),
      current: snap.current || null,
      // OCR 依赖状态：面板据此显示「缺依赖 / 正在装 / 装失败」，不用等测验 abort 了才发现
      pydeps: (() => {
        try {
          return deps.pydeps && typeof deps.pydeps.status === 'function' ? deps.pydeps.status() : null;
        } catch {
          return null;
        }
      })(),
      jobs: jobs.slice(0, 8).map((j) => ({ id: j.id, state: j.state, course: (j.course && j.course.title) || (j.course && j.course.courseid) })),
    };
  }

  // 面板每 2.5 秒轮询一次；/progress 与 /state 会各自重算同一份 snapshot。
  // 这里按 400ms 做一层记忆，并让 /snapshot 一次取齐「进度文本 + 状态」，把请求数减半。
  const MEMO_MS = 400;
  let stateMemo = { at: 0, val: null };
  let textMemo = { at: 0, mode: '\u0000', val: '' };

  /** 任何会改状态的操作结束后清掉记忆，保证面板下一次立刻看到新状态 */
  function invalidateMemo() {
    stateMemo = { at: 0, val: null };
    textMemo = { at: 0, mode: '\u0000', val: '' };
  }

  function memoState() {
    const now = Date.now();
    if (stateMemo.val && now - stateMemo.at < MEMO_MS) return stateMemo.val;
    let val;
    try {
      val = stateJson();
    } catch (e) {
      val = { ok: false, at: new Date().toISOString(), phase: 'idle', running: false, stats: {}, jobs: [], error: redact(String((e && e.message) || e)) };
    }
    stateMemo = { at: now, val };
    return val;
  }

  function memoText(mode) {
    const now = Date.now();
    if (textMemo.mode === mode && now - textMemo.at < MEMO_MS) return textMemo.val;
    let val;
    try {
      val = progressText(mode);
    } catch (e) {
      val = '▸ 进度读取失败：' + redact(String((e && e.message) || e));
    }
    textMemo = { at: now, mode, val: String(val || '') };
    return textMemo.val;
  }

  function snapshotPayload(mode) {
    return { ok: true, at: Date.now(), text: memoText(mode), state: memoState() };
  }

  const WEB_BUSY = ['starting', 'running', 'need_captcha'];

  function webBusyJobs() {
    try {
      return (typeof engine.list === 'function' ? engine.list() : []).filter((j) => WEB_BUSY.includes(j.state));
    } catch {
      return [];
    }
  }

  /** 网页版同一时间只跑一个任务：点「开始/刷课/作业/扫描」前先把上一轮停干净，并等它真的退出。
   *  两个真机 bug 都出在「同一门课就保留旧任务」这条捷径上：
   *  - 点「作业」时同门课的引擎任务还在跑，旧代码会跳过它，接着 engine.start 直接回
   *    「同账号已有任务在跑」→ 面板只弹一句红字，用户看到的就是「点了作业做不了作业」；
   *  - 全自动循环和直接开的引擎任务会同时抢同一个页面：一个在导航，另一个读目录只能读到
   *    空目录（course-catalog-fail hiddenTotal=0），「开始」点下去像死机一样什么都没发生。
   *  所以这里不再按课程区分：托管循环和所有引擎任务全部停掉再开新的。
   *  返回 null = 本来就没有任务在跑；{victims, still, loop} = 停过哪些、是否还没退干净。 */
  async function stopWebAll(why = 'ui-replace') {
    const phase = phaseOf();
    const loopRunning = !!(autopilot && (autopilot.running || !['idle', 'stopped', 'done', 'error'].includes(phase)));
    if (!loopRunning && !webBusyJobs().length) return null;
    if (loopRunning) {
      const result = await (typeof autopilot.abort === 'function' ? autopilot.abort(why) : autopilot.stop(why));
      if (result?.persistError || result?.queueCleared===false)
        throw Error('上一轮停止状态未能保存，请检查数据目录后再次停止。');
      if (result?.ok===false || result?.running || autopilot.running)
        throw Error('上一轮队列尚未停止，请刷新核对。');
    }
    const victims = [];
    for (const job of webBusyJobs()) {
      const stopped = await engine.stop(job.id);
      if (stopped?.ok !== true) throw Error('未能确认上一轮网页任务停止，请刷新核对。');
      victims.push({
        id: job.id,
        title: (job.course && job.course.title) || String((job.course && job.course.courseid) || ''),
      });
    }
    if (!victims.length) return { victims: [], still: false, loop: loopRunning };
    const left = () => webBusyJobs().filter((j) => victims.some((v) => v.id === j.id));
    const until = Date.now() + 8000;
    while (Date.now() < until && left().length) await new Promise((r) => setTimeout(r, 400));
    return { victims, still: left().length > 0, loop: loopRunning };
  }

  /** engine.start 的真实结果：以前的三个入口不看它，busy 时也回「已开始（job xxx）」 */
  function webStartReply(job, okText) {
    if (!job || job.ok === false || job.already) {
      return { ok: false, text: (job && job.text) || '同一账号已有任务在跑：先点「停止」或等它结束' };
    }
    return { ok: true, text: `${okText}（job ${job.id}）` };
  }

  function webStillReply(rep) {
    const names = (rep.victims || []).map((v) => v.title || v.id).join('、');
    return { ok: false, text: `上一轮网页版任务（${names}）还没停干净：等几秒再点一次（不会再去开别的课）` };
  }

  /** 用户点「停止」后清掉本轮任务的临时数据（任务真正退出后 cleaner 会再补一刀） */
  async function cleanupAfterStop(where) {
    try {
      const c = deps.cleanup;
      if (!c || typeof c.afterStop !== 'function') return null;
      return c.afterStop(where) || null;
    } catch {
      return null;
    }
  }

  function cleanupSuffix(cleaned) {
    const n = Number(cleaned && cleaned.deleted) || 0;
    return n > 0 ? `；已清理 ${n} 个临时文件` : '';
  }

  async function action(name, body = {}, generation=stopGeneration) {
    const cancelled=()=>generation!==stopGeneration
    const stoppedReply={ok:false,text:'已取消之前的任务请求。'}
    if(cancelled())return stoppedReply
    const account = accountName();
    if (body.mode && body.mode !== 'web') return { ok: false, text: '仅支持学习通网页版，请刷新面板。' };
    const mode = 'web';
    const prefer=!(body.dryRun || body.autoSubmit===false);
    const workRequest=prefer ? {useWorkPreference:true} : {useWorkPreference:false,workMode:'preview',dryRun:true,autoSubmit:false};
    if (deps.examRunning?.() && ['start','focus','run','works','scan'].includes(name)) return {ok:false, text:'独立作业或测验操作尚未结束。'};
    switch (name) {
      case 'pause':return autopilot?.pause?.()??{ok:false,text:'当前不支持暂停。'}
      case 'task-order':{
        if(body.confirmed!==true||busyForReview())return {ok:false,text:'请在任务空闲时设置执行顺序。'}
        return {...saveOrder(store,account,body.order),workPolicy:policyView()}
      }
      case 'image-vision': {
        if(body.confirmed!==true||busyForReview())return {ok:false,text:'请在任务空闲时调整宿主识图。'}
        return {...saveVision(store,account,body.enabled),workPolicy:policyView()}
      }
      case 'video-rate': {
        if(body.confirmed!==true || busyForReview())return {ok:false,text:'请在任务空闲时调整视频倍速。'};
        const saved=saveVideoRate(store,account,body.rate);
        return {...saved,workPolicy:policyView()};
      }
      case 'work-policy': {
        if(body.confirmed!==true||!['inherit','review','auto'].includes(body.policy))return {ok:false,text:'请确认要切换的作业提交方式。'};
        if(busyForReview())return {ok:false,text:'请等当前任务结束再切换作业提交方式。'};
        const saved=saveWorkPolicy(store,account,body.policy);
        return {...saved,workPolicy:policyView()};
      }
      case 'work-approve': {
        if(body.confirmed!==true)return {ok:false,text:'请先审核并确认本次真实提交。'};
        if(busyForReview())return {ok:false,text:'还有其他任务在运行，请稍后再提交。'};
        const t=reviews.get(body.reviewToken);
        if(!t||t.account!==account||t.at!==body.at||t.id!==body.id||t.expires<=Date.now())
          return {ok:false,text:'审核凭据已失效，请重新打开并核对这份草稿。'};
        for(const [ticket,r] of reviews)if(r.id===t.id&&r.account===account)reviews.delete(ticket);
        if(cancelled())return stoppedReply;
        return engine.approveWork({account,id:t.id,at:t.at,reviewToken:t.digest,threshold:confThreshold(autoCfg.minConfidence,0.75)});
      }
      case 'start': {
        const phase = phaseOf();
        const runningNow = !['idle', 'stopped', 'done', 'error'].includes(phase);
        // 面板里填了「目标课程」就只跑这门：以前这里完全不读课程输入，
        // 用户填了课程点「开始」仍会跑全部课程/续跑旧队列。
        const rawCourse =
          Array.isArray(body.courses) && body.courses.filter(Boolean).length
            ? body.courses.filter(Boolean)[0]
            : body.course != null && String(body.course).trim()
              ? body.course
              : '';
        if (rawCourse) {
          const r = await resolveCourse(rawCourse, account, cancelled);
          if (cancelled()) return stoppedReply;
          if (r.error) return { ok: false, text: r.error };
          const title = r.course.title || r.course.courseid;
          // 正在跑上一轮（常常是「全部课程」队列）时，用户新填的课程不能只回一句「已在运行」——
          // 旧队列会继续打开其他课程，看起来就是「指定了 A 课却一直开 B 课」。这里先停旧循环再只跑这门。
          // 循环和「作业/刷课」开出来的引擎任务都要停：只停循环时，作业任务会继续抢页面，
          // 新一轮扫描就只能读到空目录（course-catalog-fail hiddenTotal=0）。
          if(cancelled())return stoppedReply;
          const replaced = await stopWebAll('ui-course-replace');
          if (replaced && replaced.still) return webStillReply(replaced);
          if(cancelled())return stoppedReply;
          const courses=[targetId(r.course,rawCourse)]
          const resume=!replaced&&!!autopilot.resumeInfo?.({account,courses})
          const started=await autopilot.start(autoOpts({courses,resume,...workRequest}),replaced?'ui-course-replace':'ui-course')
          if(started?.persistError)return {ok:false,text:'队列保存失败，请核对本机状态。'}
          if(started?.resumed&&!cancelled())return {ok:true,text:'已按原检查点继续指定课程，沿用原范围与提交限制。'}
          if (cancelled()) return stoppedReply;
          return {
            ok: true,
            text: replaced
              ? `已停止上一轮任务，改为只处理《${title}》：登录检测 → 扫描章节/作业 → 刷课`
              : `已开始《${title}》：只处理这门课（登录检测 → 扫描章节/作业 → 刷课）`,
          };
        }
        if (runningNow) {
          return { ok: true, text: '全自动已在运行（点「停止」可终止；要换课程请填课程名再点「开始」）' };
        }
        if(cancelled())return stoppedReply;
        const prior = await stopWebAll('ui-start');
        if (cancelled()) return stoppedReply;
        if (prior?.still) return webStillReply(prior);
        const started = await autopilot.start(autoOpts({ resume: true, ...workRequest }), 'ui');
        if(started?.persistError)return {ok:false,text:'队列保存失败，请核对本机状态。'}
        if (cancelled()) return stoppedReply;
        return { ok: true, text: started?.resumed ? '已继续上一轮的队列（点「刷新进度」或等自动刷新看阶段）' : '全自动已开始：登录检测 → 扫描 → 刷课 → 做作业/测验' };
      }
      case 'stop': {
        const {count:stopped} = await stopWebTasks(deps,'ui-stop');
        const cleaned = await cleanupAfterStop('ui-stop-all');
        return { ok: true, text: '已请求停止 '+stopped+' 个网页任务，队列已清空。'+cleanupSuffix(cleaned) };
      }
      case 'focus': {
        const r = await resolveCourse(body.course != null ? body.course : body.courses, account, cancelled);
        if (cancelled()) return stoppedReply;
        if (r.error) return { ok: false, text: r.error };
        const c = r.course;
        const title = c.title || c.courseid;
        if(cancelled())return stoppedReply;
        const previous=await stopWebAll('ui-focus');
        if(previous?.still)return webStillReply(previous);
        if(cancelled())return stoppedReply;
        const started=await autopilot.start(autoOpts({ courses: [targetId(c,body.course ?? body.courses?.[0])], resume: false, ...workRequest }), 'ui-focus');
        if(started?.persistError)return {ok:false,text:'队列保存失败，请核对本机状态。'}
        if (cancelled()) return stoppedReply;
        return { ok: true, text: `已优先处理《${title}》，按当前设置执行指定课程。` };
      }
      case 'login': {
        const { page } = await hub.ensurePage(accRecord(account), { newWindow: false });
        if (cancelled()) return stoppedReply;
        const st = await probeLogin(page);
        if (cancelled()) return stoppedReply;
        if (st.loggedIn) return { ok: true, text: `已登录（${st.nick || '未知昵称'}）` };
        await page.goto(LOGIN_URL, { waitMs: 5000, timeoutMs: 30000 }).catch(() => {});
        // 二维码会过期：把窗口提到最前，并让 CDP 重新加载一次拿新码
        try {
          if (cancelled()) return stoppedReply;
          await page.send?.('Page.reload', { ignoreCache: true });
          if (cancelled()) return stoppedReply;
          await page.send?.('Page.bringToFront');
        } catch {
          try {
            if (cancelled()) return stoppedReply;
            await page.send?.('Page.bringToFront');
          } catch {
            /* ignore */
          }
        }
        return { ok: false, text: '已打开学习通登录页（窗口已提到最前面，二维码是刚刷新的）：请在 Edge 窗口扫码，登录后再点「检查」' };
      }
      case 'check': {
        const acc = accRecord(account);
        let { page } = await hub.ensurePage(acc, { newWindow: false });
        if (cancelled()) return stoppedReply;
        let st = await probeLogin(page);
        if (cancelled()) return stoppedReply;
        // 扫码登录后浏览器里通常同时留着「登录页」和「个人空间」两个标签；
        // 若控制器页正好停在登录页，check 会误报未登录 → 丢掉缓存页、重挑一个已登录标签再探一次
        if (!st.loggedIn) {
          try {
            if (typeof hub.invalidatePage === 'function') hub.invalidatePage(acc);
            ({ page } = await hub.ensurePage(acc, { newWindow: false }));
            if (cancelled()) return stoppedReply;
            const st2 = await probeLogin(page);
            if (st2.loggedIn) st = st2;
          } catch {
            /* 重挑失败就用第一次的结果 */
          }
        }
        return { ok: !!st.loggedIn, text: st.loggedIn ? `已登录（${st.nick || '未知昵称'}）` : '未登录：点「登录」打开扫码页', href: st.href || '' };
      }
      case 'scan': {
        const r = await resolveCourse(body.course != null ? body.course : body.courses, account, cancelled);
        if (cancelled()) return stoppedReply;
        if (r.error) return { ok: false, text: r.error };
        const title = r.course.title || r.course.courseid;
        if(cancelled())return stoppedReply;
        const replaced = await stopWebAll('ui-course-replace');
        if (replaced && replaced.still) return webStillReply(replaced);
        if(cancelled())return stoppedReply;
        const job = await engine.startScan({ account, course: r.course, concurrency: 2 });
        return webStartReply(job, `扫描已开始：只扫描《${title}》`);
      }
      case 'run': {
        const r = await resolveCourse(body.course != null ? body.course : body.courses, account, cancelled);
        if (cancelled()) return stoppedReply;
        if (r.error) return { ok: false, text: r.error };
        const title = r.course.title || r.course.courseid;
        if(cancelled())return stoppedReply;
        const replaced = await stopWebAll('ui-course-replace');
        if (replaced && replaced.still) return webStillReply(replaced);
        if(cancelled())return stoppedReply;
        const job = await engine.start({
          account,
          course: r.course,
          kinds: ['video', 'document'],scanLimit:autoCfg.scanLimit,order:readOrder(store,account,autoCfg.order),
          concurrency: 2,
          maxMinutes: Number(autoCfg.maxMinutes || 120),
          quizPolicy: autoCfg.solveQuizzes===false?'skip':'auto',
          solveWorks: autoCfg.solveWorks !== false,
          minConfidence: confThreshold(autoCfg.minConfidence, 0.75),
          autoSubmit: autoCfg.autoSubmit !== false,
          dryRun: !!autoCfg.dryRun, ...workRequest,
          maxBlanks: Number(autoCfg.maxBlanks) || 0,
          videoNotConfirmedMax: Number(autoCfg.videoNotConfirmedMax??3),
          blankGuard: autoCfg.blankGuard !== false,
          humanGuard: autoCfg.humanGuard !== false,
        });
        return webStartReply(job, `刷课已开始：只刷《${title}》`);
      }
      case 'works': {
        const r = await resolveCourse(body.course != null ? body.course : body.courses, account, cancelled);
        if (cancelled()) return stoppedReply;
        if (r.error) return { ok: false, text: r.error };
        const title = r.course.title || r.course.courseid;
        if(cancelled())return stoppedReply;
        const replaced = await stopWebAll('ui-course-replace');
        if (replaced && replaced.still) return webStillReply(replaced);
        if(cancelled())return stoppedReply;
        const job = await engine.start({
          account,
          course: r.course,
          kinds: [],
          concurrency: 1,
          maxMinutes: Number(autoCfg.maxMinutes || 60),
          quizPolicy: 'skip',
          solveWorks: true,
          minConfidence: confThreshold(autoCfg.minConfidence, 0.75),
          autoSubmit: autoCfg.autoSubmit !== false,
          dryRun: !!autoCfg.dryRun, ...workRequest,
          maxBlanks: Number(autoCfg.maxBlanks) || 0,
          blankGuard: autoCfg.blankGuard !== false,
          humanGuard: autoCfg.humanGuard !== false,
        });
        return webStartReply(job, `作业任务已开始：只做《${title}》的作业`);
      }
      // 面板「刷新」按钮：直接回当前进度文本（不再往会话里发命令）
      case 'refresh':
      case 'progress':
        return { ok: true, text: progressText(mode) };
      // 「网页入口」：在插件驱动的 Edge 窗口里打开学习通网页版（复用登录态）
      case 'web': {
        try {
          const { page } = await hub.openTaskPage(
            accRecord(account),
            { url: 'https://i.chaoxing.com/base', newWindow: false, width: 1400, height: 900 }
          );
          const href = await page.evaluate('String(location.href)').catch(() => '');
          // 未登录时 i.chaoxing.com/base 会跳到 passport 登录页：把窗口提到前面并直说下一步
          const needLogin = /passport\d*\.chaoxing\.com|passport2|\/login/i.test(href);
          try {
            if (cancelled()) return stoppedReply;
            await page.send?.('Page.bringToFront');
          } catch {
            /* ignore */
          }
          return {
            ok: true,
            text: needLogin
              ? '已打开学习通网页版：还没登录，请在刚弹到前面的 Edge 窗口里扫码登录，登录后点「检查」'
              : `已打开学习通网页版${href ? '：' + href : ''}（在你的 Edge 窗口里）`,
          };
        } catch (e) {
          return { ok: false, text: `打开网页版失败：${redact(String((e && e.message) || e))}` };
        }
      }
      default:
        return { ok: false, text: `未知操作 ${name}` };
    }
  }

  // 只给本机页面开 CORS。这里曾经放行 null / 私网 Origin，等于任何网站都能用沙箱 iframe
  // （Origin: null）读 /state、POST /action 启停刷课，属于可被任意网页利用的 CSRF。
  // 收紧后的规则：
  //   - 独立端口 9483：只接受回环 Origin（面板退路 / 本机脚本）
  //   - DSH 同源路由：只接受与 Host 完全一致的 Origin（面板与 DSH 页面同源）
  //   - 无 Origin（本机 curl / node / 同源 GET）放行；浏览器跨站请求一定带 Origin
  //   - 一律拒绝 "null"（data:/file:/sandboxed iframe 的 Origin）
  // 同时校验 Host 必须是 IP 字面量或 localhost，避免 DNS rebinding 把攻击者域名解析到
  // 127.0.0.1 后「同源」通过。
  const LOOPBACK_ORIGIN = /^https?:\/\/(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|localhost|\[::1\])(:\d{1,5})?$/i;
  const LOCAL_HOST = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|localhost|\[::1\])(:\d{1,5})?$/i;
  const PRIVATE_HOST = /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d{1,5})?$/i;
  // DSH 桌面端把渲染进程托管在自定义协议 dsh-app://app 下（Electron registerSchemesAsPrivileged
  // standard:true/secure:true/corsEnabled:true），页面带的是真实 Origin 而不是 null。
  // v2.2.2 之前这里只认 http(s) 与 null，于是面板每个请求都被 403 掉 → 永远「未连接」、按钮点了没反应。
  const DSH_APP_ORIGIN = /^dsh-app:\/\/[a-z0-9][a-z0-9.-]*$/i;

  function originOf(req) {
    const raw = String((req.headers && req.headers.origin) || '').trim();
    return raw;
  }

  function hostOf(req) {
    return String((req.headers && req.headers.host) || '').trim().toLowerCase();
  }

  function sameOrigin(origin, host) {
    if (!origin || !host) return false;
    const m = /^(https?):\/\/([^/]+)\/?$/i.exec(origin);
    return !!m && m[2].toLowerCase() === host;
  }

  /**
   * 逐请求判定来源：空 Origin（本机脚本）放行；dsh-app://（DSH 桌面端）放行；
   * null 一律拒绝；http(s) 必须满足「回环 Origin + 本机 Host」或「与 Host 同源 + IP/localhost Host」。
   */
  function originAllowed(req, via) {
    const origin = originOf(req);
    if (!origin) return true;
    if (origin === 'null') return false;
    if (DSH_APP_ORIGIN.test(origin)) return true;
    const host = hostOf(req);
    const hostOk = LOCAL_HOST.test(host) || PRIVATE_HOST.test(host);
    if (via === 'route'||via==='connection') return hostOk && sameOrigin(origin, host);
    return LOOPBACK_ORIGIN.test(origin) && (hostOk || !host);
  }

  // 一个请求处理器，两个入口：
  //  - 127.0.0.1:9483 的独立 HTTP 服务（旧面板 / 外部脚本 / 自测用）
  //  - 兼容旧客户端的 /chaoxing/* 路由。新版面板由 DSH Connection 认证并转发。
  const ROUTE_PREFIX = '/chaoxing';
  // 面板连通过来的请求计数：/health 里能直接看到面板到底有没有在轮询（诊断「未连接」用）
  const hits = { server: 0, route: 0 };
  let pyInstalling = false;

  const makeHandler = (via) => (req, res) => {
    const origin = originOf(req);
    const allowed = originAllowed(req, via);
    const headers = {
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'content-type',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    // Chrome 的 Private Network Access 预检会要求这个响应头，否则跨源到 127.0.0.1 仍会被拦。
    // 只对通过校验的来源发，失败分支不能再放行。
    if (allowed) headers['Access-Control-Allow-Private-Network'] = 'true';
    if (allowed && origin) headers['Access-Control-Allow-Origin'] = origin;
    const send = (code, body, type = 'application/json; charset=utf-8') => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(code, { ...headers, 'Content-Type': type });
      res.end(body);
    };
    res.on('error', () => {});
    if (req.method === 'OPTIONS') return send(204, '');
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let path = url.pathname.replace(/\/+$/, '') || '/';
    // 同源路由以 /chaoxing 为前缀，去掉后与独立端口的路径语义完全一致
    if (path === ROUTE_PREFIX || path.startsWith(ROUTE_PREFIX + '/')) {
      path = path.slice(ROUTE_PREFIX.length) || '/';
    }
    if (via === 'server') hits.server += 1;
    else hits.route += 1;
    const hit = via === 'server' ? hits.server : hits.route;
    if (via !== 'server') {
      // 轮询 /snapshot 只在前几次和每 40 次记一行，避免日志刷屏
      if (path !== '/snapshot' || hit <= 3 || hit % 40 === 0) {
        log({ ev: 'ui-req', via, method: req.method, path, origin: origin || '-', hit });
      }
    }

    if (!allowed) {
      // 被拒绝的来源必须留痕：面板「未连接」或有人在别的网页里试 /action 时能查到原因
      log({ ev: 'ui-req-denied', via, origin: origin || '-', host: hostOf(req) || '-', path });
      return send(403, JSON.stringify({ ok: false, error: 'origin-not-allowed' }));
    }

    if (req.method === 'GET' && path === '/health') {
      // 不回账号别名和命中计数：这个端点不需要身份就能读，别把它当账号枚举/访问面侦察入口
      return send(200, JSON.stringify({ ok: true, port, route: routeDisposers.length > 0 }));
    }

    // 一次取齐进度文本 + 状态：面板每 tick 只发 1 个请求
    if (req.method === 'GET' && path === '/snapshot') {
      try {
        const mode = 'web';
        return send(200, JSON.stringify(snapshotPayload(mode)));
      } catch (e) {
        return send(500, JSON.stringify({ ok: false, error: redact(String((e && e.message) || e)) }));
      }
    }

    if (req.method === 'GET' && path === '/progress') {
      try {
        const mode = 'web';
        return send(200, memoText(mode), 'text/plain; charset=utf-8');
      } catch (e) {
        return send(500, JSON.stringify({ ok: false, error: redact(String((e && e.message) || e)) }));
      }
    }

    if (req.method === 'GET' && path === '/state') {
      try {
        return send(200, JSON.stringify(memoState()));
      } catch (e) {
        return send(500, JSON.stringify({ ok: false, error: redact(String((e && e.message) || e)) }));
      }
    }

    if (req.method === 'POST' && path === '/action') {
      // 只接受 application/json：跨站「简单请求」/表单无法带这个头，必须先过 preflight；
      // 缺头也拒绝（无头 POST 只可能是非浏览器客户端，本机脚本应显式声明）
      const ctype = String((req.headers && req.headers['content-type']) || '').toLowerCase();
      if (!ctype.includes('application/json')) {
        return send(415, JSON.stringify({ ok: false, text: 'Content-Type 必须是 application/json' }));
      }
      const chunks = [];
      let size = 0;
      let tooBig = false;
      req.on('data', (c) => {
        if (tooBig) return;
        size += c.length;
        if (size > 64 * 1024) {
          tooBig = true;
          chunks.length = 0;
          return;
        }
        chunks.push(c);
      });
      req.on('end', async () => {
        if (tooBig) return send(413, JSON.stringify({ ok: false, text: '请求体过大' }));
        const raw = Buffer.concat(chunks).toString('utf8');
        let body = {};
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {
          body = {};
        }
        if (!body || typeof body!=='object'||Array.isArray(body)) return send(400,JSON.stringify({ok:false,text:'请求无效'}));
        const name = String(body.action || '');
        if(store.canRun?.(true)===false&&!['stop','progress','refresh','work-draft'].includes(name))
          return send(200,JSON.stringify({ok:false,text:'检测到其他实例或数据异常，操作已阻止。'}))
        if(['pause','task-order','work-draft','work-policy','work-approve','video-rate','image-vision'].includes(name)){
          if(via!=='connection'||body.mode!=='web')return send(403,JSON.stringify({ok:false,text:'请使用宿主认证面板。'}));
          if(name==='work-draft'){
            try{return send(200,JSON.stringify(readDraft(body)))}
            catch{return send(200,JSON.stringify({ok:false,text:'无法读取该草稿，请刷新后重试。'}))}
          }
        }
        // 同一个动作在飞时直接拒绝，避免两个面板/两个标签页重复 start/stop；
        // 不同动作串行执行，避免 start 与 stop 交错。
        if (inflight.has(name)) {
          return send(200, JSON.stringify({ ok: false, busy: true, text: `「${ACTION_LABELS[name] || name}」正在执行，请稍候再试` }));
        }
        if (name === 'pydeps-install') {
          // 装依赖要几分钟：立刻回话、后台继续装，进度由 /state 的 pydeps 字段推给面板，
          // 免得面板的 90 秒请求超时先弹一个假的「失败」，而其实还在装。
          if (pyInstalling) return send(200, JSON.stringify({ ok: false, busy: true, text: 'OCR 依赖正在安装中，稍等，顶部会显示进度' }));
          const cur = deps.pydeps && typeof deps.pydeps.status === 'function' ? deps.pydeps.status() : null;
          if (cur && cur.state === 'ready') return send(200, JSON.stringify({ ok: true, text: 'OCR 依赖已经就绪，不需要重装' }));
          pyInstalling = true;
          Promise.resolve()
            .then(() => (deps.pydeps && typeof deps.pydeps.ensure === 'function' ? deps.pydeps.ensure({ force: true }) : { ok: false, message: '依赖模块未加载：请重启 DSH 后再试' }))
            .then((d) => log({ ev: 'ui-pydeps-install', ok: !!d.ok, message: d.ok ? '' : String(d.message || '').slice(0, 200) }))
            .catch((e) => log({ ev: 'ui-pydeps-install', ok: false, message: redact(String((e && e.message) || e)).slice(0, 200) }))
            .finally(() => {
              pyInstalling = false;
              invalidateMemo();
            });
          return send(200, JSON.stringify({ ok: true, text: '已开始安装 OCR 依赖（约 150MB，只装一次）；顶部会显示进度，装完就能做章节测验了' }));
        };
        inflight.add(name);
        // Stop takes priority over slow reads. An earlier queued start may not
        // resume after the stop, even if a course lookup finishes very late.
        if (name === 'stop') deps.cancelPendingTasks();
        const epoch=stopGeneration;
        const run=name==='stop'?action(name,body,epoch):actionChain.then(()=>action(name,body,epoch));
        actionChain = (name==='stop'?Promise.allSettled([actionChain,run]):run).then(
          () => undefined,
          () => undefined,
        );
        try {
          const out = await run;
          log({ ev: 'ui-action', action: name, course: String(body.course || '').slice(0, 60), ok: !!out.ok });
          return send(200, JSON.stringify(out));
        } catch (e) {
          const err = redact(String((e && e.message) || e)).slice(0, 300);
          log({ ev: 'ui-action-fail', action: name, err });
          return send(200, JSON.stringify({ ok: false, text: `操作失败：${err}` }));
        } finally {
          inflight.delete(name);
          invalidateMemo();
        }
      });
      return;
    }

    return send(404, JSON.stringify({ ok: false, error: 'not found' }));
  };

  const server = http.createServer(makeHandler('server'));

  // 旧客户端兼容地址 /chaoxing/snapshot，默认关闭。
  // 与页面同源 → 不受 CORS / Private Network Access 约束，也不需要额外端口。
  // 插件启动时 webServer 服务往往还没就绪（宿主里它是后注册的兄弟插件），
  // 所以对外暴露 attachWebServer()，由 index.js 用 ctx.inject(['webServer']) 在服务就绪时接入。
  const routeDisposers = [];
  const disposeRoutes = () => {
    while (routeDisposers.length) {
      const off = routeDisposers.pop();
      try {
        if (typeof off === 'function') off();
      } catch {
        /* ignore */
      }
    }
  };
  const attachWebServer = (ws) => {
    if (!ws || typeof ws.register !== 'function') {
      log({ ev: 'ui-route-skip', why: 'no-web-server' });
      return false;
    }
    // 热重载 / 重复接入：先撤旧路由，否则 register 会因前缀重复而抛错
    disposeRoutes();
    try {
      const off = ws.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: makeHandler('route') });
      if (typeof off === 'function') routeDisposers.push(off);
      log({ ev: 'ui-route', path: ROUTE_PREFIX });
      return true;
    } catch (e) {
      log({ ev: 'ui-route-fail', err: redact(String((e && e.message) || e)).slice(0, 200) });
      return false;
    }
  };
  if (webServer) attachWebServer(webServer);
  else if(config.legacyBridge===false)log({ev:'legacy-bridge-disabled'});
  else log({ ev: 'ui-route-skip', why: 'no-web-server-yet' });

  const ACTION_LABELS = {
    start: '开始',
    stop: '停止',
    login: '登录',
    check: '检查',
    scan: '扫描',
    run: '刷课',
    works: '作业',
    refresh: '刷新进度',
    focus: '锁定课程',
    progress: '刷新进度',
    web: '网页版',
    'pydeps-install': '安装OCR依赖',
  };
  const inflight = new Set();
  let actionChain = Promise.resolve();
  let stopGeneration=0;
  // 面板、命令、工具共用同一轮次，任何入口的停止均使此前未完成的请求失效。
  deps.taskGeneration = () => stopGeneration;
  deps.cancelPendingTasks = () => { ++stopGeneration; reviews.clear(); invalidateMemo(); };

  let closing=false;
  let listenTimer = null;
  let listenTries = 0;
  const listen = () => {
    if(closing||store.canRun?.()===false)return;
    try {
      server.listen(port, '127.0.0.1');
    } catch (e) {
      log({ ev: 'ui-bridge-listen-fail', port, err: redact(String((e && e.message) || e)) });
    }
  };
  server.on('listening', () => {
    listenTries = 0;
    log({ ev: 'ui-bridge', port, url: `http://127.0.0.1:${port}/progress` });
  });
  server.on('error', (e) => {
    const code = (e && e.code) || '';
    log({ ev: 'ui-bridge-error', code, err: redact(String((e && e.message) || e)) });
    // listen 的 EADDRINUSE 是异步错误：旧进程还没释放端口时退避重试同一端口
    if (!closing && code === 'EADDRINUSE' && listenTries < 40) {
      listenTries += 1;
      listenTimer = setTimeout(listen, 3000);
      listenTimer.unref?.();
    }
  });
  if (config.legacyBridge !== false) listen();

  return {
    port,
    taskHandler: makeHandler('connection'),
    isBusy: () => inflight.size > 0 || pyInstalling,
    attachWebServer,
    detachWebServer() {
      disposeRoutes();
    },
    close() {
      closing=true;
      deps.cancelPendingTasks();
      disposeRoutes();
      if (listenTimer) {
        clearTimeout(listenTimer);
        listenTimer = null;
      }
      return new Promise((resolve) => {
        try {
          server.close(() => resolve(true));
          setTimeout(() => {
            // 有在飞的 /action（scan/run 会 await）时，别让连接拖住插件重载
            try {
              server.closeIdleConnections?.();
              server.closeAllConnections?.();
            } catch {
              /* ignore */
            }
            resolve(false);
          }, 1500).unref?.();
        } catch {
          resolve(false);
        }
      });
    },
  };
}

export const UI_PORT = DEFAULT_PORT;
