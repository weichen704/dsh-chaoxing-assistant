import {readOrder,classifyProgress,conditionPlan,dispatchNodes,uniqueRows,homeworkFirst,limitValue,mediaFailure,retryableRead,taskOrder} from './automation.mjs'
import {quizHeld,quizConfirmed,guardedQuizSubmit} from './quiz-attempts.mjs'
import {validCheckpoint,captureCheckpoint,inspectAttachments,rememberAttachment} from './checkpoints.mjs'
import {cached,slot} from './course-scope.mjs'
import {visionSession} from './vision.mjs'
import {CARD_VIEW,actionEvidence,refreshAction,readerFinished,retryReaders} from './card-session.mjs'
import {inferMedia} from './card-view.mjs'
import {cardIssue,syncNodes,recordPlan,recordDocuments,rememberQuiz,lowIssues,roleOf} from './course-progress.mjs'
import {FRAMES} from './extract.mjs'
import {readVideoRate} from './video-rate.mjs'
import {attachmentsConfirmed,documentStatus,trackDocuments,reconcileCatalog,markNodeDone,priorQuiz,imageIssues,bindView} from './course-check.mjs'
export {attachmentsConfirmed} from './course-check.mjs'
import {countWorkReview,distinctWorks,submitOnce,workReview,workKey,quizFillVerified,validBlankCount} from './submission.mjs'
// 自动刷课引擎：目录规划 → 逐节点开窗处理视频/文档/测验 → 进度与止损。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sleepUnless, nowClock, truncate, fmtDur, randInt, clamp, confThreshold, chaoxingUrl, safeAccountName, safeStartUrl } from './util.mjs';
import { paths, appendLog, flushLogsSync } from './paths.mjs';
import { readCatalog, discoverCards, sameCard, resolveCourse, pageIsCaptcha, solveCaptcha, cardsUrl, probeLogin, bringToFront } from './chaoxing.mjs';
import { waitFrames, playVideo, rollDoc, vidNeed } from './actions.mjs';
import {
  fetchQuiz,
  fetchQuizHere,
  setQuizRoot,
  quizFrameCount,
  fillQuiz,
  submitQuiz,
  quizAnswerKey,
  answerCacheUsable,
  attachRawTexts,
  FONT_DECODE_MIN,
  quizReeditHref,
  fetchQuizOnPage,
  fillQuizReedit,
  countQuizBlanks,
  saveQuizDraft,
} from './quiz.mjs';
import {digest,openForWork,readBack,reconcile,outcome,assignmentKey,navigationError} from './work-flow.mjs'
import {workLocked,startReport,solveWithDraft,partialItems,observeWorkList,reviewDraft,reportId,completePlan,matchApprovedDraft} from './work-drafts.mjs'
import {readWorkPolicy,resolveWorkMode} from './work-policy.mjs'
import { solveQuiz } from './solver.mjs';
import { listWorks, fetchWork, fillWork, submitWork, countBlanks, saveWorkDraft, workReadIssue, workAvailable } from './work.mjs';
import { releaseTaskPage } from './cdp.mjs';
import { submitGate, shouldStopUnconfirmed } from './judge.mjs';
import { scanHumanVerification } from './guard.mjs';
import { QUIZ_NAME_RE } from './quizstate.mjs';
import { collectQuizGaps, quizGapKinds, noteQuizGaps as applyQuizGaps, clearQuizGaps } from './quizaudit.mjs';

const approvalKey=Symbol('single approved draft')
const protectTab=job=>['PAGE_UNVERIFIED','HUMAN_VERIFICATION','CAPTCHA_TIMEOUT','CAPTCHA_FAILED','LOGIN_REQUIRED'].includes(job.stopReason)||!!job.captcha

export function makeCtx({ store, python, log = () => {} }) {
  return { store, python, log, fontMaps: new Map(), captchaTries: 8, captchaLog: [] };
}

function jobId() {
  return 'run_' + Date.now().toString(36) + '_' + crypto.randomBytes(2).toString('hex');
}

// 同一账号同时只允许跑一个任务（重复 start 会把两个任务压进同一个 Edge 窗口、互抢验证码）；
// 终态任务只留最近若干个，避免 list()/snapshot 随历史任务线性变慢。
const BUSY_STATES = new Set(['starting', 'running', 'need_captcha']);
const TERMINAL_JOB_STATES = new Set(['done', 'stopped', 'error']);
const KEEP_TERMINAL_JOBS = 20;

/** 兼容历史任务中的账号对象和当前的字符串键。 */
function accountNameOf(account) {
  if (!account) return '';
  if (typeof account === 'string') return account;
  return String(account.name || '');
}

function summarize(atts) {
  return atts
    .map((a,i) => `${a.idx??i}:${a.type}${a.passed ? '(已完成)' : ''}`)
    .join(' ');
}

export function normalizeRunKinds(kinds, quizPolicy) {
  const selected = [...new Set(kinds.filter(k => k === 'video' || k === 'document'))];
  // 空列表是仅作业。测验也可能是整张卡里唯一需要执行的任务。
  if (quizPolicy !== 'skip' && (selected.length || kinds.includes('quiz'))) selected.push('quiz');
  return selected;
}

export class Engine {
  constructor({ hub, store, python, llm = null }) {
    this.hub = hub;
    this.store = store;
    this.python = python;
    // llm: LlmClient（宿主模型桥接）；没有模型时 quizPolicy=auto / solveWorks 会自动降级为跳过
    this.llm = llm || null;
    this.jobs = new Map();
    this.seq = 0;
  }

  workPolicyFor(account) { return readWorkPolicy(this.store,account); }

  // The request supplies no answers or URL. Resolve both against our own
  // saved record, then verify them again against a fresh list and paper.
  approveWork({account,id,at,reviewToken,threshold=0.75}={}){
    if(!account||!reviewToken)return {ok:false,text:'请先打开并核对作业草稿。'};
    if(this._busyJobFor(account))return {ok:false,text:'该账号还有任务在运行，请等待结束。'};
    const r=reviewDraft(this.store,account,id,at);
    if(!r.canSubmit||!r.course||r.reviewToken!==reviewToken)
      return {ok:false,text:r.blockReason||'草稿已经更新，请重新打开并核对。'};
    const cache=cached(this.store.get('courses',{}),account,r.course);
    const course={...r.course};
    if(cache&&String(cache.clazzid)===String(course.clazzid)&&String(cache.cpi)===String(course.cpi))course.enc=cache.enc;
    const job=this.start({account,course,kinds:[],quizPolicy:'skip',solveWorks:true,
      concurrency:1,workLimit:1,maxMinutes:10,minConfidence:threshold,autoSubmit:true,dryRun:false,
      [approvalKey]:{id,at,reviewToken}});
    if(!job||job.already||job.ok===false)return {ok:false,text:job?.text||'提交任务未能启动。'};
    // A login/list failure can end the job before it reaches the row loop.
    // Invalidate the old review without discarding the draft or claiming a click.
    job.promise=job.promise.finally(()=>{
      const owner=digest(account);
      const all=this.store.get('workReports',{});
      const rows=all[owner]||[];
      const existing=rows.find(x=>x.id===id&&x.at===at&&x.status==='draft');
      if(!existing)return;
      const reason=job.stopRequested?'审核任务已停止，未提交。请核对平台状态。':
        job.error?.includes('登录')?'登录状态未确认，未提交。请先登录再审核。':
        '未能确认这份作业仍可提交，请先核对平台列表。';
      const updated={...existing,at:new Date(Math.max(Date.now(),Date.parse(at)+1||0)).toISOString(),reason};
      this.store.set('workReports',{...all,[owner]:rows.map(x=>x===existing?updated:x)});
      this.store.flush?.();
    }).catch(()=>{job.error='未能记录审核任务结果，请在学习通核实。';job.state='error'});
    return {ok:true,id:job.id,text:'正在核对《'+r.row.title+'》的网页状态和答案，请在作业结果中查看最终回执。'};
  }

  /** 同账号正在跑（含等验证码）的任务：没有则 null */
  _busyJobFor(accountName) {
    const name = String(accountName || '');
    for (const job of this.jobs.values()) {
      if (BUSY_STATES.has(job.state) && accountNameOf(job.account) === name) return job;
    }
    return null;
  }

  /**
   * 淘汰历史终态任务：只保留最近 20 个。
   * 正在跑的任务绝不删除；删 job 时顺手清日志文件，失败忽略（文件可能不存在/被占用）。
   */
  evictTerminalJobs(keep = KEEP_TERMINAL_JOBS) {
    try {
      const terminal = [];
      for (const job of this.jobs.values()) {
        if (TERMINAL_JOB_STATES.has(job.state)) terminal.push(job);
      }
      if (terminal.length <= keep) return;
      flushLogsSync();
      terminal.sort((a, b) => (Number(b.endedAt) || Number(b.startedAt) || 0) - (Number(a.endedAt) || Number(a.startedAt) || 0));
      for (const job of terminal.slice(keep)) {
        this.jobs.delete(job.id);
        try {
          if (job.logPath) fs.unlinkSync(job.logPath);
        } catch {
          /* 日志文件可能不存在：忽略 */
        }
      }
    } catch {
      /* 清理逻辑绝不能影响任务本身 */
    }
  }

  ctxFor(job) {
    const ctx = makeCtx({ store: this.store, python: this.python });
    ctx.log = (obj) => this.logLine(job, obj);
    ctx.shouldStop = () => {
      if(!job.stopRequested&&this.store.canRun?.()===false){
        job.stopRequested=true;job.stopReason='STATE_CONFLICT';job.error='实例或状态文件发生变化，已停止写入。'
        job.controller?.abort();this.onProtect?.(job.stopReason)
      }
      if(!job.stopRequested&&job.deadline&&Date.now()>=job.deadline){
        job.stopRequested=true
        job.error='已到任务时间上限，暂停处理'
        job.budgetReached=true
        job.controller?.abort()
      }
      return !!job.stopRequested
    };
    ctx.checkHuman = page => this.checkHuman(page, job, 'page-action');
    ctx.preservePage=()=>protectTab(job);
    if(job.kind!=='scan')ctx.vision=visionSession({llm:this.llm,store:this.store,account:job.account,ctx,signal:job.controller?.signal,threshold:job.minConfidence,progress:job.progress})
    ctx.onCaptchaText = (text, file) => {
      this.logLine(job, { ev: 'captcha-ocr', file: path.basename(file || '') });
    };
    return ctx;
  }

  logLine(job, obj) {
    const rec = { t: nowClock(), ...obj };
    job.logs.push(rec);
    if (job.logs.length > 400) job.logs.splice(0, job.logs.length - 400);
    appendLog(job.logPath, { at: new Date().toISOString(), job: job.id, ...obj });
  }

  /**
   * 测验没交上去也要记账，口径同 doc-unconfirmed：节点可以继续 done（视频/文档已经做完），
   * 但必须在 progress.nodesQuizUnconfirmed 和 job.unconfirmedQuizzes 里留下痕迹，
   * 不许只在 quizzesSkipped 里 +1 就被节点完成信号盖过去。
   * @returns {number} 本节点漏做的卷数
   */
  noteQuizGaps(job, node, results) {
    const gaps = collectQuizGaps(results);
    if (!gaps.length) return 0;
    // 同一节点因「限次重试」会被记账多次：进度计数与明细只记第一次，
    // 避免 nodesQuizUnconfirmed 重复累加（面板按它显示「测验漏交 N 节点」）。
    job.quizAuditKids = job.quizAuditKids || new Set();
    const kid = String((node && node.kid) || '');
    const first = !job.quizAuditKids.has(kid);
    job.unconfirmedQuizzes = job.unconfirmedQuizzes || [];
    if (first) {
      applyQuizGaps({ progress: job.progress, bucket: job.unconfirmedQuizzes, node, gaps });
      job.quizAuditKids.add(kid);
    }
    this.logLine(job, {
      ev: 'quiz-unconfirmed',
      kid,
      name: truncate(String((node && node.name) || ''), 40),
      n: gaps.length,
      kinds: quizGapKinds(gaps),
      repeat: !first,
    });
    return gaps.length;
  }

  /**
   * 重试成功后撤销该节点的漏做痕迹（计数 -1、明细移除）。
   * 只在之前确实记过漏做时生效；没记过就是空操作。
   */
  clearQuizGapRecords(job, node) {
    const kid = String((node && node.kid) || '');
    job.quizAuditKids = job.quizAuditKids || new Set();
    if (!job.quizAuditKids.delete(kid)) return false;
    const cleared = clearQuizGaps({ progress: job.progress, bucket: job.unconfirmedQuizzes, kid });
    this.logLine(job, { ev: 'quiz-recovered', kid, cleared });
    return cleared;
  }

  /** 启动一个后台刷课任务 */
  start({
    account,
    course,
    kinds = ['video', 'document'],
    concurrency = 2,
    maxMinutes = 120,
    deadline,
    only = [],
    quizPolicy = 'skip',
    startUrl,
    solveWorks = false,
    minConfidence = 0.75,
    autoSubmit = true,
    dryRun = false,
    assumeLogin = false,
    workLimit = 0,
    scanLimit=0,order,worksPending=null,checkpoint=null,onCheckpoint=null,
    workMode, useWorkPreference = false, [approvalKey]:approval,
    // 允许提交的空白题数上限：0（默认）= 只要还有空题就不交，改为保存草稿
    maxBlanks = 0,
    // 连续多少节「播放器说放完了、但平台没确认为已完成」就停机（0=不检查）
    videoNotConfirmedMax = 3,
    // 默认启用空题上限。即使关闭，也必须核实题量和实际作答。
    blankGuard = true,
    // 所有入口都保留人工接管保护。
    // true=每个任务页新开一个窗口；false（默认）=在当前窗口开标签，避免弹一堆窗口
    taskWindow = false,
  }) {
    const accountName = typeof account === 'string' ? account : account && account.name;
    // 同账号已有任务（含扫描任务、等验证码）→ 直接拒绝，别把两个任务压进同一个 Edge 窗口
    const busy = this._busyJobFor(accountName);
    if (busy) {
      return { ok: false, already: true, id: busy.id, text: '同一账号已有任务在跑：先停止或等它结束' };
    }
    if (!this.store || this.store.canRun?.(true) === false)
      return {ok:false,text:'状态文件或写入实例异常，未启动任务。'};
    if(!validCheckpoint(checkpoint,accountName,course))
      return {ok:false,text:'任务检查点与课程不符或已损坏，未扩大执行范围。'};
    const previous=checkpoint?.version===2?checkpoint.evidence:[];
    const id = jobId();
    const llmReady = !!this.llm;
    const job = {
      id,
      kind: 'run',
      controller: new AbortController(),
      account: accountName,
      course: { ...course },
      // quiz 随 quizPolicy 一起保留：wantRow 的 r.quiz 子句与「无 workid 的章节测验兜底」都依赖它。
      // 之前这里把 quiz 滤掉了，导致 quizPolicy!=skip 时这两处永远是死代码。
      kinds: normalizeRunKinds(kinds, quizPolicy),
      concurrency: clamp(concurrency, 1, 4),
      maxMinutes: clamp(maxMinutes, 1, 24 * 60),
      only: Array.isArray(only) ? only.map(String) : [],
      quizPolicy,
      solveWorks: !!solveWorks && (llmReady||!!approval),
      workMode:approval?'approved':resolveWorkMode(this.workPolicyFor(accountName),{workMode,useWorkPreference,dryRun,autoSubmit}),
      [approvalKey]:approval,
      priorAttachments:new Set(previous),provenAttachments:new Set(previous),
      minConfidence: confThreshold(minConfidence),
      autoSubmit: autoSubmit !== false,
      dryRun: !!dryRun,
      assumeLogin: !!assumeLogin,
      workLimit: Math.max(0, Number(workLimit) || 0),
      scanLimit:limitValue(scanLimit),order:taskOrder(order??readOrder(this.store,accountName)),worksPending,checkpoint,onCheckpoint,
      maxBlanks: Math.max(0, Number(maxBlanks) || 0),
      videoRate:readVideoRate(this.store,accountName),
      videoNotConfirmedMax: Math.max(0, Math.min(10, Number(videoNotConfirmedMax) || 0)),
      blankGuard: blankGuard !== false,
      humanGuard: true,
      videoUnconfirmed: 0,
      stopReason: '',
      taskWindow: !!taskWindow,
      llmReady,
      state: 'starting',
      startedAt: Date.now(),
      endedAt: 0,
      logs: [],
      logPath: path.join(paths().logs, `job_${id}.jsonl`),
      progress: {
        rounds: 0,
        catalogTotal: 0,
        catalogPending: 0,
        nodesPlanned: 0,
        nodesDone: 0,
        nodesFailed: 0,
        nodesSkipped: 0,
        pointsAtStart: 0,
        pointsNow: 0,
        quizzesPlanned: 0,
        quizzesSolved: 0,
        quizzesSkipped: 0,
        videoQuizzes: 0,
        videoQuizzesSolved: 0,
        worksPlanned: 0,
        worksDrafted: 0,
        worksSolved: 0,
        worksUnconfirmed: 0,
        worksUnverified: 0,
        worksUnreadable: 0,
        quizzesUnverified: 0,
        skippedLowConfidence: 0,
        quizzesUnconfirmed: 0,
        videosUnconfirmed: 0,
        nodesDocUnconfirmed: 0,
        // 测验没交上去的节点数（与 nodesDocUnconfirmed 同口径）：节点可能仍然记 done，
        // 但这里单独计数，报告/面板才能看出「这一章测验其实没做」。
        nodesQuizUnconfirmed: 0,
        workQuestionsUnverified: 0,
        worksFailed: 0,
        worksSkipped: 0,
      },
      nodes: {},
      current: [],
      captcha: null,
      error: '',
      stopRequested: false,
      captchaWaiter: null,
      // 本轮已经处理过的测验节点：新版目录的「章节测验」不计任务点，交完后目录点数不会下降，
      // 不能靠 points>0 把它们从队列里移除，否则刷新目录后会一直重复开同一份卷。
      quizzesHandled: new Set(),
      // 测验漏做、本轮放行重试的节点：刷新目录后仍会进队列；stale 止损对纯重试队列豁免。
      quizRetryKids: new Set(),
    };
    this.jobs.set(id, job);
    this.logLine(job, {
      ev: 'start',
      account: job.account,
      course: course.courseid,
      kinds: job.kinds,
      k: job.concurrency,
      maxMinutes: job.maxMinutes,
      quizPolicy: job.quizPolicy,
      solveWorks: job.solveWorks,
      dryRun: job.dryRun, autoSubmit:job.autoSubmit, minConfidence:job.minConfidence,workMode:job.workMode,
      llm: llmReady ? 'ready' : 'none',
    });
    job.deadline=Math.min(job.startedAt+job.maxMinutes*60000,Number.isFinite(deadline)&&deadline>0?deadline:Infinity)
    const expire=()=>{
      if(job.stopRequested||!BUSY_STATES.has(job.state))return
      job.error='已到任务时间上限，暂停处理'
      job.budgetReached=true
      this.logLine(job,{ev:'budget-exhausted',min:job.maxMinutes})
      this.stop(job.id)
    }
    const timer=setTimeout(expire,Math.max(0,job.deadline-Date.now()))
    timer.unref?.()
    const execute = () => this.run(job, { startUrl });
    job.promise = (this.taskCache ? this.taskCache.run(execute) : execute()).catch((e) => {
      const protection=e?.cxStop || (e?.code==='COURSE_SCOPE'?'COURSE_SCOPE':e?.code==='LOGIN'?'LOGIN_REQUIRED':'')
      if(protection&&!job.stopRequested){
        job.stopRequested=true
        job.stopReason=protection
        job.controller?.abort()
        this.onProtect?.(protection)
      }
      if (job.stopRequested && !job.stopReason) {
        job.state = 'stopped';
        job.endedAt = Date.now();
        this.logLine(job, {ev:'end', state:job.state});
        this.evictTerminalJobs();
        return;
      }
      job.state = 'error';
      job.error = String((e && e.message) || e);
      job.endedAt = Date.now();
      this.logLine(job, { ev: 'fatal', err: truncate(job.error, 400), stack: truncate(String((e && e.stack) || ''), 800) });
      this.evictTerminalJobs();
    }).finally(()=>clearTimeout(timer));
    return job;
  }

  /** 后台扫描任务：读目录 + 逐节点读卡片附件，结果写 store.scans */
  startScan({ account, course, limit = 0, concurrency = 2 }) {
    account = accountNameOf(account);
    const busy = this._busyJobFor(account);
    if (busy) return { ok:false, already:true, id:busy.id, text:'同一账号已有任务在跑，请先停止或等它结束' };
    if (!this.store || this.store.canRun?.(true) === false)
      return {ok:false,text:'状态文件或写入实例异常，未启动扫描。'};
    const id = jobId();
    const job = {
      id,
      kind: 'scan',
      account,
      course: { ...course },
      kinds: [],
      concurrency: clamp(concurrency, 1, 3),
      maxMinutes: 60,
      only: [],
      quizPolicy: 'skip',
      state: 'starting',
      startedAt: Date.now(),
      endedAt: 0,
      logs: [],
      logPath: path.join(paths().logs, `job_${id}.jsonl`),
      progress: { scanned: 0, scanTotal: 0, nodesPlanned: 0, nodesDone: 0, nodesFailed: 0, nodesSkipped: 0, rounds: 0, catalogTotal: 0, catalogPending: 0, pendingCount: 0 },
      nodes: {},
      current: [],
      captcha: null,
      error: '',
      stopRequested: false,
      captchaWaiter: null,
      scanSummary: null,
    };
    this.jobs.set(id, job);
    this.logLine(job, { ev: 'scan-start', account, course: course.courseid, limit, k: job.concurrency });
    const scanTask = async () => {
      job.state = 'running';
      const scan = await scanCourse({
        checkHuman: page => this.checkHuman(page, job, 'scan'),
        preservePage:()=>protectTab(job),
        hub: this.hub,
        store: this.store,
        python: this.python,
        account,
        course,
        concurrency: job.concurrency,
        limit,
        log: (o) => this.logLine(job, o),
        onProgress: (done, total) => {
          job.progress.scanned = done;
          job.progress.scanTotal = total;
        },
        shouldStop: () => {
          if(!job.stopRequested&&this.store.canRun?.()===false){
            job.stopRequested=true;job.stopReason='STATE_CONFLICT';job.error='扫描期间写入实例发生冲突。'
            this.onProtect?.(job.stopReason)
          }
          return job.stopRequested
        },
      });
      job.course = scan.course || job.course;
      job.scanSummary = {
        totalPoints: scan.totalPoints,
        pendingCount: scan.pendingCount,
        nodeCount: scan.nodeCount,
        scannedCount: scan.scannedCount,
        truncated: scan.truncated,
        partial: scan.partial,
      };
      job.progress.catalogTotal = scan.totalPoints;
      job.progress.pendingCount = scan.pendingCount;
      job.progress.nodesPlanned = scan.pendingCount;
      job.state = job.stopReason ? 'error' : job.stopRequested ? 'stopped' : 'done';
      job.outcome=job.state==='done'&&(scan.truncated||scan.partial)?'partial':job.state
      job.endedAt = Date.now();
      this.logLine(job, { ev: 'scan-done', ...job.scanSummary });
      this.evictTerminalJobs();
    };
    job.promise = (this.taskCache ? this.taskCache.run(scanTask) : scanTask()).catch((e) => {
      const protection=e?.cxStop || (e?.code==='COURSE_SCOPE'?'COURSE_SCOPE':e?.code==='LOGIN'?'LOGIN_REQUIRED':'')
      if(protection&&!job.stopRequested){
        job.stopRequested=true
        job.stopReason=protection
        job.controller?.abort()
        this.onProtect?.(protection)
      }
      if (job.stopRequested && !job.stopReason) {
        job.state = 'stopped';
        job.endedAt = Date.now();
        this.logLine(job, {ev:'end', state:job.state});
        this.evictTerminalJobs();
        return;
      }
      job.state = 'error';
      job.error = truncate((e && e.message) || String(e), 400);
      job.endedAt = Date.now();
      this.logLine(job, { ev: 'scan-fatal', err: job.error });
      this.evictTerminalJobs();
    });
    return job;
  }

  get(id) {
    return this.jobs.get(String(id || ''));
  }

  /** 最近创建的任务（含扫描任务） */
  latest() {
    const all = Array.from(this.jobs.values());
    return all.length ? all[all.length - 1] : null;
  }

  list() {
    return Array.from(this.jobs.values()).map((j) => this.snapshot(j, { logLines: 0, results: false }));
  }

  stop(id) {
    const job = this.get(id);
    if (!job) return { ok: false, err: 'job-not-found' };
    if (!BUSY_STATES.has(job.state) || job.stopRequested) return { ok:true, id:job.id, already:true };
    job.stopRequested = true;
    job.controller?.abort();
    // 正在等人工验证码时要把 waiter 一并放掉，否则 stop 之后 job 还要挂满 5 分钟才超时
    try {
      job.captcha?.resolve?.('');
    } catch {
      /* ignore */
    }
    if (job.captchaWaiter) job.captchaWaiter('');
    this.logLine(job, { ev: 'stop-requested' });
    return { ok: true, id: job.id };
  }

  /** 人工验证码：把用户输入的码填进当前卡住的验证码页 */
  async submitCaptchaCode(id, code) {
    const job = this.get(id);
    if (!job) return { ok: false, err: 'job-not-found' };
    if (job.stopRequested || !job.captcha || !job.captcha.resolve) return { ok: false, err: '该任务当前没有等待验证码' };
    const value = String(code || '').trim();
    if (!value) return { ok:false, err:'请输入验证码' };
    job.captcha.resolve(value);
    return { ok: true, jobId: job.id };
  }

  snapshot(job, { logLines = 30, results = true } = {}) {
    const elapsed = Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000);
    const nodeVals = Object.values(job.nodes);
    return {
      id: job.id,
      kind: job.kind || 'run',
      account: job.account,
      course: job.course,
      state: job.state, outcome:job.outcome||job.state,order:job.order,scanLimit:job.scanLimit,
      elapsedSec: elapsed,
      elapsed: fmtDur(elapsed),
      budgetMin: job.maxMinutes,
      concurrency: job.concurrency,
      kinds: job.kinds,
      quizPolicy: job.quizPolicy,
      solveWorks: !!job.solveWorks,
      workMode:job.workMode,
      minConfidence: job.minConfidence,
      autoSubmit: job.autoSubmit,
      dryRun: !!job.dryRun,
      maxBlanks: job.maxBlanks,
      videoRate:job.videoRate,
      videoNotConfirmedMax: job.videoNotConfirmedMax,
      blankGuard: job.blankGuard !== false,
      humanGuard: job.humanGuard !== false,
      videoUnconfirmed: job.videoUnconfirmed || 0,
      stopReason: job.stopReason || '',
      llmReady: !!job.llmReady,
      progress: job.progress,
      nodes: {
        planned: job.progress.nodesPlanned,
        done: job.progress.nodesDone,
        failed: job.progress.nodesFailed,
        skipped: job.progress.nodesSkipped,
        running: job.current.map((c) => ({ kid: c.kid, phase: c.phase, rate:c.rate,observed:c.observed,budgetLeft:c.budgetLeft, sec: Math.round((Date.now() - c.t0) / 1000) })),
        recent: results
          ? nodeVals
              .filter((n) => n.finishedAt)
              .sort((a, b) => b.finishedAt - a.finishedAt)
              .slice(0, 6)
              .map((n) => ({ kid: n.kid, name: n.name, state: n.state, tookSec: n.tookSec, detail: truncate(n.detail, 120) }))
          : [],
      },
      captcha: job.captcha ? { imagePath: job.captcha.imagePath, at: job.captcha.at, hint: '用 chaoxing_exam 的 captcha 动作传 code' } : null,
      scanSummary: job.scanSummary || null,
      // 漏做的测验明细（最近 20 条）：工具层直接可见，不用去翻日志
      unconfirmedQuizzes: (job.unconfirmedQuizzes || []).slice(-20),
      // 漏做测验节点数（诚实口径：节点 done 也可能带着没交上的测验，重试仍失败后会一直留在这里）
      quizUnconfirmed: job.progress.nodesQuizUnconfirmed || 0,
      works: {
        planned: job.progress.worksPlanned,
        solved: job.progress.worksSolved,
        failed: job.progress.worksFailed,
        skipped: job.progress.worksSkipped,
        unverified: job.progress.worksUnverified,
        questionsUnverified: job.progress.workQuestionsUnverified,
        recent: job.workRecent || [],
      },
      error: job.error,
      logPath: job.logPath,
      logTail: logLines > 0 ? job.logs.slice(-logLines) : [],
    };
  }

  /** 人工验证码等待：返回用户输入的 code 或 '' */
  waitManualCaptcha(job, imagePath) {
    if (job.stopRequested) return Promise.resolve('');
    return new Promise(resolve => {
      const finish = code => {
        clearTimeout(timer);
        if (job.captcha?.resolve === finish) job.captcha = null;
        resolve(code || '');
      };
      const timer = setTimeout(() => finish(''), 300000);
      timer.unref?.();
      job.captcha = { imagePath, at: Date.now(), resolve: finish };
      job.state = 'need_captcha';
    });
  }

  async runCaptcha(page, ctx, job, phase) {
    if (job.stopRequested) return {ok:false, stopped:true};
    // 人工验证码可能永远填不对：限制轮次，避免 solve→manual→still→solve 无限递归
    job.captchaRounds = Number(job.captchaRounds || 0) + 1;
    if (job.captchaRounds > 6) {
      this.fatalStop(job, 'CAPTCHA_FAILED', '验证码连续 6 轮仍未通过，请手动登录后再试。');
    }
    const solved = await solveCaptcha(page, ctx);
    if (job.stopRequested) return {ok:false, stopped:true};
    if (solved.ok) {
      this.logLine(job, { ev: 'captcha-solved', phase, tries: solved.tries });
      return { ok: true };
    }
    this.logLine(job, { ev: 'captcha-need-manual', phase, imagePath: solved.imagePath, tries: solved.tries });
    const code = await this.waitManualCaptcha(job, solved.imagePath);
    if (job.stopRequested) return {ok:false, stopped:true};
    if (!code) {
      // 直接写 job.state='stopped' 会被 runNode 的 catch 吃掉、job 继续跑后面的节点，
      // 与 autopilot 的终态判断打架（同一浏览器上出现两个 job）。统一走 stopRequested。
      this.fatalStop(job, 'CAPTCHA_TIMEOUT', '未收到人工输入，已停止。请在网页核对后手动继续。');
    }
    await this.checkHuman(page, job, phase);
    if (job.stopRequested) return {ok:false, stopped:true};
    this.logLine(job, { ev: 'captcha-manual', phase });
    job.state = 'running';
    // 在同一个页面上填人工码
    const filled = await page
      .evaluate(
        `(function(){var inp=document.querySelector('#ucode');if(!inp)return {ok:false};inp.value=${JSON.stringify(code)};inp.dispatchEvent(new Event('input',{bubbles:true}));var f=inp.form||document.querySelector('form');if(f){f.submit();return {ok:true}}return {ok:false};})()`,
      )
      .catch(() => null);
    await sleepUnless(4500, ctx.shouldStop);
    if (job.stopRequested) return {ok:false, stopped:true};
    const still = await pageIsCaptcha(page);
    if (still) {
      job.state = 'running';
      return this.runCaptcha(page, ctx, job, phase);
    }
    return { ok: true, manual: true, filled };
  }

  async checkHuman(page, job, phase) {
    if (job.stopRequested) return;
    // 先看人工验证（人脸/活体/实人认证）：命中即停机，绝不尝试点击或绕过
    if (job.humanGuard !== false) {
      const human = await scanHumanVerification(page);
      if (job.stopRequested) return;
      if (human.unavailable) this.fatalStop(job, 'PAGE_UNVERIFIED', '无法检查页面验证状态，请确认原网页可用后手动继续。', { phase });
      if (human && human.hit) {
        this.fatalStop(
          job,
          'HUMAN_VERIFICATION',
          `页面出现人工验证（${human.where || 'page'}：${human.label || '人脸/活体'}）：已停止后续操作，未点击验证控件。请在原网页完成人工验证，再点「开始」继续。`,
          { phase, where: human.where, label: human.label, url: human.url || '' },
        );
      }
    }
  }

  async ensureOkPage(page, ctx, job, phase) {
    await this.checkHuman(page, job, phase);
    if (job.stopRequested) return {ok:false, stopped:true};
    if (await pageIsCaptcha(page)) return this.runCaptcha(page, ctx, job, phase);
    return { ok: true };
  }

  /** 回读平台是否确认这个视频已完成（附件 passed / isUnFinishJob=done）。探针不可用返回 unverified，不误停。 */
  async confirmVideoWatched(job, ctx, page, att, frameIdx, url, all) {
    const timeoutMs = Number(process.env.CX_VIDEO_CONFIRM_MS || 16000);
    const t0 = Date.now();
    let need = 'unk';
    while (Date.now() - t0 < timeoutMs && !job.stopRequested) {
      if(ctx.shouldStop?.())return {ok:false,stopped:true}
      await ctx.checkHuman?.(page)
      if(ctx.shouldStop?.())return {ok:false,stopped:true}
      const sample=await page.evaluate(CARD_VIEW,{timeoutMs:3500}).catch(()=>null)
      if(!sample||!sameCard(sample.href,url))return {ok:false,need:'different-card'}
      const vids=inferMedia(sample.args?.list||[],sample.frames).filter(a=>a.type==='video')
      if(ctx.shouldStop?.())return {ok:false,stopped:true}
      const passed=!!(att.jobid||att.objectid||att.mid)&&attachmentsConfirmed([att],vids)
      if (passed) {
        const waitedMs = Date.now() - t0;
        this.logLine(job, { ev: 'video-confirmed', via: 'attachment', waitedMs, matched: !!(att?.jobid || att?.name) });
        return { ok: true, via: 'attachment', waitedMs };
      }
      if(actionEvidence(sample,url,'vid',frameIdx,all,att)!=='ready')return {ok:false,need:'identity'}
      need = await vidNeed(page, frameIdx).catch(() => 'unk');
      if (need === 'done') {
        const waitedMs = Date.now() - t0;
        this.logLine(job, { ev: 'video-confirmed', via: 'isUnFinishJob', waitedMs });
        return { ok: true, via: 'isUnFinishJob', waitedMs };
      }
      await sleepUnless(2000, ctx.shouldStop);
    }
    if (need === 'unk') {
      // 页面上没有 isUnFinishJob 探针（或读不到）：无法确认不等于确认失败，记一条日志放过，避免误停。
      this.logLine(job, { ev: 'video-confirm-unknown', need });
      return { ok: true, via: 'unknown', unverified: true };
    }
    return { ok: false, need, waitedMs: Date.now() - t0 };
  }

  /** 触发不可恢复的停止并抛错：所有调用方都会按 error/stopped 收尾，不会继续点下去 */
  fatalStop(job, reason, message, extra = {}) {
    job.stopRequested = true;
    job.stopReason = reason;
    job.controller?.abort();
    job.error = message;
    job.captcha?.resolve?.('');
    this.onProtect?.(reason);
    this.logLine(job, { ev: 'fatal-stop', reason, ...extra });
    const e = new Error(message);
    e.cxStop = reason;
    throw e;
  }

  async run(job, { startUrl }) {
    const { account, course } = job;
    const hub = this.hub;
    // startUrl 来自工具/HTTP 参数：只允许 http(s)，拒绝 `--foo` 与 file:// 这类值。
    const start = safeStartUrl(startUrl);
    if (!start) throw new Error('startUrl 非法：只允许 http(s) 网址');
    job.state = 'starting';
    const ctx = this.ctxFor(job);
    const stopped = () => {
      if(!ctx.shouldStop())return false;
      job.state=job.stopReason?'error':'stopped';
      job.endedAt=Date.now();
      this.logLine(job,{ev:'end',state:job.state});
      this.evictTerminalJobs();
      return true;
    };
    if(stopped())return job;
    const accName = safeAccountName(account || 'default');
    const acc = hub.store.get('accounts', {})[accName] || {
      name: accName,
      port: 9422,
      profileDir: path.join(paths().profiles, accName),
    };

    // 1. 浏览器 + 控制器页
    const { page: ctrl } = await hub.ensurePage(acc, { startUrl: start });
    if(stopped())return job;
    job.state = 'running';
    this.logLine(job, { ev: 'browser-ready', port: (await hub.status(acc)).port });

    // 先确认已登录，否则后面读目录只会给出含糊的报错。
    // 注意：新建窗口第一次打开 i.chaoxing.com/base 有时会被瞬时 302 到 passport 登录页，
    // 重试同一地址就能拿到已登录状态，所以这里最多探测 3 次再判定未登录。
    if(stopped())return job;
    const preHref = await ctrl.evaluate('location.href').catch(() => '?');
    this.logLine(job, { ev: 'login-pre', href: truncate(preHref, 120), target: ctrl.targetId || '' });
    // autopilot 刚验过登录态时 assumeLogin=true：这里的探测只做记录，失败也不拦（探测本身有误判，
    // 真正是否可用由后面的 resolveCourse/readCatalog 决定，报错也更准确）。
    let loginProbe = null;
    if(stopped())return job;
    if (job.assumeLogin) {
      loginProbe = await ctrl
        .goto(start, { waitMs: 5000 })
        .then(() => ctx.shouldStop?.() ? null : probeLogin(ctrl))
        .catch(() => null);
      this.logLine(job, {
        ev: 'login-assumed',
        href: truncate((loginProbe && loginProbe.href) || '', 120),
        loggedIn: !!(loginProbe && loginProbe.loggedIn),
      });
    } else {
      for (let attempt = 0; attempt < 3; attempt++) {
        if(stopped())return job;
        const target = start;
        const probeUrl = attempt ? `${target}${target.includes('?') ? '&' : '?'}t=${Date.now()}` : target;
        loginProbe = await ctrl
          .goto(probeUrl, { waitMs: attempt ? 9000 : 7000 })
          .then(() => ctx.shouldStop?.() ? null : probeLogin(ctrl))
          .catch(() => null);
        if (loginProbe && !loginProbe.onLoginPage && loginProbe.loggedIn !== false) break;
        if (attempt < 2) {
          this.logLine(job, { ev: 'login-retry', attempt: attempt + 1, href: truncate((loginProbe && loginProbe.href) || '', 120) });
          await sleepUnless(1500, ctx.shouldStop);
        }
      }
      if(stopped())return job;
      if(job[approvalKey]&&!loginProbe?.loggedIn)throw Error('无法确认学习通登录状态，请先在原网页登录再审核。');
      if (loginProbe && (loginProbe.onLoginPage || loginProbe.loggedIn === false)) {
        this.logLine(job, { ev: 'login-required', href: truncate(loginProbe.href, 120) });
        await bringToFront(ctrl);
        throw new Error('还没有登录学习通：请点面板「登录」（或 chaoxing_account 的 login 动作），在弹出的 Edge 窗口扫码，登录后再点「开始」');
      }
    }
    if(loginProbe?.onLoginPage || /passport\d*\.chaoxing\.com\/login/i.test(loginProbe?.href||''))
      this.fatalStop(job,'LOGIN_REQUIRED','登录状态已失效，请本人重新登录。')
    this.logLine(job, { ev: 'login-ok', href: loginProbe ? truncate(loginProbe.href, 100) : '' });

    if(stopped())return job;

    // 2. 解析 cpi/enc
    const resolved = await resolveCourse(ctrl, course, ctx);
    if(stopped())return job;
    job.course = { ...course, ...resolved };
    if(!validCheckpoint(job.checkpoint,job.account,job.course))
      this.fatalStop(job,'COURSE_SCOPE','解析后的课程与检查点不符，已暂停。');
    const courses=this.store.get('courses', {});
    courses[slot(courses,account,job.course)] = { ...job.course, at: new Date().toISOString() };
    if(this.store.set)this.store.set('courses',courses)
    else this.store.touch();
    this.logLine(job, { ev: 'course-resolved', cpi: job.course.cpi, enc: job.course.enc ? 'yes' : 'no' });

    // 章节测验在新版目录里往往不计任务点（catalog_points_yi=0），但 name 里带「章节测验」；
    // 只按 points>0 过滤会把它们整行丢掉，全自动于是只刷视频/文档、测验永远不做。
    // 处理过的测验节点要从队列摘掉：它的目录点数不会下降，不能靠点数判断它做完了。
    const quizWanted = job.quizPolicy !== 'skip' && job.kinds.includes('quiz');

    const worksStage=async()=>{
      if(!job.solveWorks||job.workStageEntered||job.state!=='running'||ctx.shouldStop())return
      job.workStageEntered=true
      this.logLine(job,{ev:'work-stage',order:job.order})
      try{await this.runWorks(job,ctx,ctrl,acc)}
      catch(e){
        if(e?.cxStop&&!job.stopRequested)this.fatalStop(job,e.cxStop,'作业处理需要本人核对')
        if(!job.stopRequested)job.progress.worksFailed++
        this.logLine(job,{ev:'works-fatal',err:truncate(e.message,200)})
      }
      if(!ctx.shouldStop())this.checkpoint(job)
    }
    if(homeworkFirst(job))await worksStage()
    if(stopped())return job

    // 3. 读目录
    // 只做作业（kinds 为空、也不碰测验）时目录根本用不上，直接跳过：
    // 学习通新版课程页的「章节」iframe 会返回「暂无章节内容」，读目录要重试 5 次（≈75 秒）才 fatal，
    // 「作业」按钮于是整轮报错 —— 2026-12-09 用户反馈的「点作业做不了」根因就在这里。
    const needCatalog = job.kinds.length > 0 || quizWanted;
    let catalog = [];
    if (needCatalog) {
      try{catalog=await readCatalog(ctrl,job.course,ctx,{requireScope:true})}
      catch(e){
        if(e?.cxStop||job.stopRequested||!retryableRead(e))throw e
        job.progress.catalogUnavailable=1
        this.logLine(job,{ev:'catalog-unavailable'})
        await worksStage()
        if(stopped())return job
        await this.finalWorkCheck(job,ctx,ctrl)
        if(stopped())return job
        this.checkpoint(job)
        job.outcome=classifyProgress(job.progress)
        job.state='done'; job.endedAt=Date.now()
        this.logLine(job,{ev:'end',state:job.state,outcome:job.outcome})
        this.evictTerminalJobs()
        return job
      }
    } else {
      this.logLine(job, { ev: 'catalog-skip', why: 'works-only' });
    }
    if(stopped())return job;
    const totalPoints = catalog.reduce((a, r) => a + r.points, 0);
    job.progress.catalogTotal = totalPoints;
    job.progress.pointsAtStart = totalPoints;
    job.progress.pointsNow = totalPoints;
    job.reviewHolds=new Set()
    const wantRow = (r) => (!job.ordinals||job.ordinals.has(String(r.kid)))&&!job.catalogCleared?.has(String(r.kid))&&!r.done && !job.nodes?.[r.kid]?.counted && !job.reviewHolds.has(String(r.kid)) && !job.quizzesHandled.has(String(r.kid)) && (r.points > 0 || (quizWanted && r.quiz));
    const quizRows = catalog.filter((r) => r.quiz).length;
    let queue = catalog.filter(wantRow);
    if (job.only.length) queue = queue.filter((r) => job.only.includes(String(r.kid)));
    queue=conditionPlan(job,queue)
    job.progress.nodesPlanned = queue.length;
    job.ordinals=new Map(queue.map((r,i)=>[String(r.kid),i+1]))
    syncNodes(job)
    this.checkpoint(job)
    this.logLine(job, { ev: 'catalog', totalPoints, pending: queue.length, quizRows, only: job.only.length });
    // 目录只有 kid/points，没有附件名；保留上一次「扫描」写下的 nodes（含 attachments[].name），
    // 否则面板的「最近扫描」会退化成只剩一串 knowledgeid
    // 不读目录（只做作业）时别覆盖已有扫描结果，否则面板「最近扫描」会被清空
    if (needCatalog) {
      const scanKey = slot(this.store.get('scans',{}),account,job.course);
      const prevScan = this.store.get('scans', {})[scanKey] || {};
      const richNodes = String(prevScan.course?.clazzid)===String(job.course.clazzid)&&String(prevScan.course?.cpi)===String(job.course.cpi)&&Array.isArray(prevScan.nodes) && prevScan.nodes.some((n) => n && Array.isArray(n.attachments) && n.attachments.length);
      this.store.get('scans', {})[scanKey] = {
        ...prevScan,
        at: new Date().toISOString(),
        course: job.course,
        totalPoints,
        pendingPoints:totalPoints,checkedAt:new Date().toISOString(),
        pendingCount:catalog.filter(r=>!r.done&&(r.points>0||r.quiz)).length,
        catalog,
        nodes: richNodes ? prevScan.nodes : catalog,
      };
      this.recordCatalog(job,catalog);
    }

    const deadline = job.deadline??=job.startedAt + job.maxMinutes * 60000;
    let staleRounds = 0;
    let round = 0;

    if (!job.kinds.length && job.quizPolicy === 'skip') {
      // 只做作业、且不碰测验时不必逐个节点开卡片（每个节点要 3~5 秒），直接进作业阶段
      this.logLine(job, { ev: 'catalog-skip', why: 'no-kinds', pending: queue.length });
      queue = [];
    }
    while (queue.length && !job.stopRequested) {
      round++;
      job.progress.rounds = round;
      const roundStart=job.progress.pointsNow
      const checkPoint=async()=>{
        if(ctx.shouldStop()||Date.now()>=deadline)return
        let rows
        try{rows=await readCatalog(ctrl,{...job.course},ctx,{fast:true,attempts:1,refreshEntry:false})}
        catch(e){
          // Cancel active siblings before dispatchNodes waits for them to
          // finish. A later top-level catch is too late to stop their actions.
          if(e?.cxStop&&!job.stopRequested)this.fatalStop(job,e.cxStop,e.message)
        }
        if(ctx.shouldStop())return
        await this.lateReceipts(job,ctx,ctrl,2)
        if(ctx.shouldStop())return
        const check=reconcileCatalog(job,catalog,rows)
        if(check){
          this.recordCatalog(job,rows)
          job.progress.catalogTotal=job.progress.pointsNow=check.total
          job.progress.catalogChecks=(job.progress.catalogChecks||0)+1
        }
        this.logLine(job,{ev:'catalog-checkpoint',matched:!!check,totalPoints:check?.total??null,
          transitions:check?.transitions||[],recovered:check?.recovered||0,docsPending:job.progress.nodesDocUnconfirmed||0})
      }
      await dispatchNodes({
        queue,width:job.concurrency,want:wantRow,stopped:ctx.shouldStop,checkpoint:checkPoint,
        run:async node=>{
          try{await this.runNode(job,ctx,node)}
          catch(e){
            if(e?.cxStop&&!job.stopRequested)this.fatalStop(job,e.cxStop,'任务待本人处理')
            if(job.stopRequested)return
            const row=job.nodes[node.kid]??={kid:node.kid,ordinal:job.ordinals.get(String(node.kid))}
            row.state='failed'
            job.reviewHolds.add(String(node.kid))
            syncNodes(job)
            this.logLine(job,{ev:'node-fatal',kid:node.kid,err:truncate(e.message,200)})
          }
        },
        settled:()=>{if(!ctx.shouldStop())this.checkpoint(job)}
      })
      if(ctx.shouldStop())break

      // 4. 刷新目录，检查是否还有待完成（同时更新剩余点数）
      let fresh
      for(let attempt=1;attempt<=2&&!ctx.shouldStop();attempt++){
        try{
          fresh=await readCatalog(ctrl,job.course,ctx,{refreshEntry:false,...(attempt===2?{fast:true,attempts:1}:{})})
          break
        }catch(e){
          if(e?.cxStop||job.stopRequested)throw e
          this.logLine(job,{ev:'catalog-refresh-fail',attempt,err:truncate(e.message,160)})
          if(!retryableRead(e))break
          if(attempt===2)job.progress.catalogUnavailable=1
        }
      }
      if (job.stopRequested) break;
      if (!fresh || (catalog.length && !fresh.length)) {
        // A transport outage leaves chapter evidence pending. A different
        // course or login failure never authorizes the next stage.
        if(!job.progress.catalogUnavailable)job.state = 'error';
        job.error = '无法复核最新的课程目录，请刷新网页后再查看进度。';
        break;
      }
      const freshTotal = fresh.reduce((a, r) => a + r.points, 0);
      const base = roundStart;
      await this.lateReceipts(job,ctx,ctrl,6)
      if(ctx.shouldStop())break
      const checked=reconcileCatalog(job,catalog,fresh)
      if(!checked){job.state='error';job.error='目录节点不完整或不一致，保留上次核验结果';break}
      this.logLine(job,{ev:'catalog-transition',transitions:checked.transitions})
      this.recordCatalog(job,fresh)
      job.progress.catalogChecks=(job.progress.catalogChecks||0)+1
      job.progress.catalogTotal = freshTotal;
      job.progress.pointsNow = freshTotal;
      queue = fresh.filter(wantRow);
      if (job.only.length) queue = queue.filter((r) => job.only.includes(String(r.kid)));
      this.logLine(job, {
        ev: 'catalog-refresh',
        round,
        totalPoints: freshTotal,
        pending: queue.length,
        gained: base - freshTotal,
      });

      if (!queue.length) {
        this.logLine(job, { ev: job.reviewHolds.size?'review-pending':'all-clear', round, held:job.reviewHolds.size });
        break;
      }
      // 待跑队列全是「测验漏做待重试」的节点时，不进 stale 止损：
      // 章节测验行本来就不掉任务点，重试轮必然 freshTotal>=base，误判会中止整个任务。
      const quizRetryOnly = queue.length > 0 && queue.every((r) => job.quizRetryKids.has(String(r.kid)));
      if (freshTotal >= base && !quizRetryOnly) {
        staleRounds++;
        this.logLine(job, { ev: 'no-progress', round, staleRounds });
        // 第一轮完全没有进账时先等一会儿复核一次，仍为 0 就立刻止损，
        // 避免把整门课（例如全是文档的课）再原样跑一遍、白耗十几分钟。
        if (staleRounds === 1 && round === 1) {
          this.logLine(job, { ev: 'stale-confirm', waitMs: 30000, pending: queue.length });
          await sleepUnless(30000,ctx.shouldStop);
          if (job.stopRequested) break;
          const again = await readCatalog(ctrl, job.course, ctx,{refreshEntry:false}).catch((e) => {
            if(e?.cxStop||job.stopRequested)throw e
            this.logLine(job, { ev: 'catalog-recheck-fail', err: truncate(e.message, 160) });
            return null;
          });
          if (job.stopRequested)break;
          if (again && (!catalog.length||again.length)) {
            const checked=reconcileCatalog(job,catalog,again)
            if(!checked){job.state='error';job.error='目录不完整，无法核实';break}
            this.logLine(job,{ev:'catalog-transition',transitions:checked.transitions})
            this.recordCatalog(job,again)
            job.progress.catalogChecks=(job.progress.catalogChecks||0)+1
            const t2 = again.reduce((a, r) => a + r.points, 0);
            this.logLine(job, {
              ev: 'catalog-recheck',
              totalPoints: t2,
              pending: again.filter(wantRow).length,
              gained: freshTotal - t2,
            });
            if (t2 >= freshTotal) {
              job.progress.catalogTotal = t2;
              job.progress.pointsNow = t2;
              job.error = '本轮没有任何任务点被计入（复核 30 秒后仍为 0），可能该课程不计点或页面行为变了，已停止以免空转';
              this.logLine(job, { ev: 'stale-stop', staleRounds: 2, afterRecheck: true });
              break;
            }
            job.progress.catalogTotal = t2;
            job.progress.pointsNow = t2;
            queue = again.filter(wantRow);
            if (job.only.length) queue = queue.filter((r) => job.only.includes(String(r.kid)));
            if (!queue.length) {
              this.logLine(job, { ev: job.reviewHolds.size?'review-pending':'all-clear', round, held:job.reviewHolds.size });
              break;
            }
            staleRounds = 0;
            continue;
          }
        }
        if (staleRounds >= 2) {
          job.error = '连续两轮目录任务点没有下降，可能该课程不计点或页面行为变了，已停止以免空转';
          this.logLine(job, { ev: 'stale-stop', staleRounds });
          break;
        }
      } else {
        staleRounds = 0;
      }
    }

    // If a transient navigation failed, retain it for one bounded final pass.
    if(job.state==='running'&&!ctx.shouldStop()){
      if(!ctx.shouldStop())await worksStage()
      if(job.lateDocs?.size&&!ctx.shouldStop())await this.lateReceipts(job,ctx,ctrl,6,true)
    }
    if(!ctx.shouldStop()&&job.state==='running'){
      await this.finalWorkCheck(job,ctx,ctrl)
      if(!ctx.shouldStop()){
        this.checkpoint(job)
        job.outcome=classifyProgress(job.progress,job.error)
        this.logLine(job,{ev:'round-verdict',outcome:job.outcome,deferred:job.progress.nodesDeferred||0})
      }
    }

    // 6. 收尾
    if (!job.stopRequested && job.state === 'running') job.state = 'done';
    // 用户主动停止 = stopped；风控/人工验证/未确认等硬停 = error，面板才会显示为异常而不是"跑完了"
    if (job.stopRequested) job.state = job.stopReason ? 'error' : 'stopped';
    job.endedAt = Date.now();
    this.logLine(job, {
      ev: 'end',
      state: job.state, outcome:job.outcome||job.state,
      min: Math.round((job.endedAt - job.startedAt) / 60000),
      done: job.progress.nodesDone,
      failed: job.progress.nodesFailed,
      quizzesSolved: job.progress.quizzesSolved,
      quizzesSkipped: job.progress.quizzesSkipped,
      quizUnconfirmed: job.progress.nodesQuizUnconfirmed || 0,
      videoQuizzes: job.progress.videoQuizzes || 0,
      videoQuizzesSolved: job.progress.videoQuizzesSolved || 0,
      worksSolved: job.progress.worksSolved,
      worksPlanned:job.progress.worksPlanned,worksDrafted:job.progress.worksDrafted,worksFailed:job.progress.worksFailed,
      worksSkipped:job.progress.worksSkipped,worksUnconfirmed:job.progress.worksUnconfirmed,
      worksUnverified:job.progress.worksUnverified,workQuestionsUnverified:job.progress.workQuestionsUnverified,
      pointsFrom: job.progress.pointsAtStart,
      pointsTo: job.progress.pointsNow,
      pointsRechecked:!!job.progress.catalogChecks,
      videosConfirmed:job.progress.videosConfirmed||0,videosUnconfirmed:job.progress.videosUnconfirmed||0,
      docUnconfirmed:job.progress.nodesDocUnconfirmed||0,cardUnverified:job.progress.nodesCardUnverified||0,
      priorQuizzes:job.progress.quizzesPreviouslySubmitted||0,quizImageBlocked:job.progress.quizImageBlocked||0,
    });
    this.evictTerminalJobs();
    return job;
  }

  checkpoint(job){
    if(job.stopRequested||typeof job.onCheckpoint!=='function')return
    const captured=captureCheckpoint(job)
    if(captured.checksum===job.checkpointChecksum)return
    let saved=false
    try{saved=job.onCheckpoint(captured,job.course)!==false}catch{}
    if(!saved)this.fatalStop(job,'CHECKPOINT_FAILED','任务检查点写入失败，已暂停')
    job.checkpointChecksum=captured.checksum
  }

  noteAttachments(job,kid,card,list){
    let changed=false
    for(const att of list)if(rememberAttachment(job,kid,card,att))changed=true
    if(changed)this.checkpoint(job)
  }

  async finalWorkCheck(job,ctx,ctrl){
    if(!job.workStageEntered||job[approvalKey]||ctx.shouldStop()||(!job.progress.worksChecked&&!job.progress.workListFailed)||
       (!job.progress.worksUnconfirmed&&!job.progress.worksFailed&&!job.progress.workListPartial))return
    try{
      const r=await listWorks(ctrl,job.course,ctx,{attempts:1,waitMs:5000,polls:2,pollMs:650})
      if(ctx.shouldStop())return
      if(r?.reason==='captcha'||r?.reason==='verify')this.fatalStop(job,'HUMAN_VERIFICATION','作业复核需要本人确认')
      if(r?.reason==='login'||r?.reason==='wrong-course')this.fatalStop(job,r.reason==='login'?'LOGIN_REQUIRED':'COURSE_SCOPE','作业复核无法确定登录或课程归属')
      if(!r?.ok||r.partial)return
      const seen=observeWorkList(this.store,job.account,job.course,r.observations||r.items)
      this.logLine(job,{ev:'work-final-check',seen,partial:!!r.partial})
      if(job.progress.workListPartial||job.progress.workListFailed){
        const deferred=(r.items||[]).filter(workAvailable).length
        job.progress.workListRechecked=1
        this.logLine(job,{ev:'work-list-recovered',deferred})
      }
    }catch(e){
      if(e?.cxStop&&!job.stopRequested)this.fatalStop(job,e.cxStop,'作业复核需要本人处理')
      this.logLine(job,{ev:'work-final-unavailable'})
    }
  }

  recordCatalog(job,rows){
    const scans=this.store.get('scans',{})
    const key=slot(scans,job.account,job.course)
    const last=scans[key]
    if(!last||String(last.course?.clazzid)!==String(job.course.clazzid)||String(last.course?.cpi)!==String(job.course.cpi))return
    const catalog=new Map(rows.map(r=>[String(r.kid),r]))
    const nodes=(last.nodes||[]).map(n=>({...n,...catalog.get(String(n.kid))}))
    const pending=rows.filter(r=>!r.done&&(r.points>0||r.quiz))
    const total=rows.reduce((sum,r)=>sum+r.points,0)
    scans[key]={...last,nodes,catalog:rows,checkedAt:new Date().toISOString(),
      totalPoints:total,pendingPoints:total,pendingCount:pending.length}
    this.store.touch?.()
  }

  // A failed read can retry once after a backoff. No second scroll.
  async lateReceipts(job,ctx,ctrl,limit,final=false){
    if(!job.lateDocs?.size)return
    for(const [key,pending] of [...job.lateDocs]){
      const {kid,num,expected,at}=pending
      if(limit<=0||ctx.shouldStop())break
      if(Date.now()-at<15000||pending.retryAt>Date.now()||job.nodes?.[kid]?.state==='running')continue
      if(job.deadline&&Date.now()+1000>=job.deadline)break
      const defer=()=>{
        pending.failures=(pending.failures||0)+1
        if(final||pending.failures>=2)job.lateDocs.delete(key)
        else pending.retryAt=Date.now()+5000
      }
      limit--
      const node=job.nodes[kid]
      try{
        const loaded=await ctrl.goto(cardsUrl(job.course,kid,num)+'&t='+Date.now(),{waitMs:6500})
        if(ctx.shouldStop())break
        if(loaded===false||!(await this.ensureOkPage(ctrl,ctx,job,'late-document')).ok){if(!ctx.shouldStop())defer();continue}
        const status=await documentStatus(ctrl,ctx,job.course,kid,num,expected,[0,800])
        if(ctx.shouldStop())break
        if(status.reason==='unavailable'){defer();continue}
        job.lateDocs.delete(key)
        recordDocuments(job,kid,num,expected,status)
        this.noteAttachments(job,kid,num,(status.accepted||[]).map(i=>expected[i]))
        this.logLine(job,{ev:'doc-verify',stage:'late',ordinal:node.ordinal,card:num,...status})
        syncNodes(job)
        if(!status.passed)continue
        trackDocuments(job,kid,num,true,0)
        if(node.state==='review'&&node.docOnly&&!job.unconfirmedDocs.some(d=>String(d.kid)===String(kid))){
          node.state='done';node.detail='延迟收到附件通过标志'
          job.reviewHolds?.delete(String(kid))
          markNodeDone(job,node)
          syncNodes(job)
        }
      }catch(e){
        if(e?.cxStop||job.stopRequested)throw e
        if(job.lateDocs.has(key))defer()
        this.logLine(job,{ev:'doc-late-unavailable',ordinal:node.ordinal,card:num})
      }
    }
  }

  async runNode(job, ctx, node) {
    if (job.stopRequested||ctx.shouldStop?.()) return;
    const state = (job.nodes[node.kid] = job.nodes[node.kid] || {
      kid: node.kid,
      name: node.name,
      attempts: 0,
      state: 'running',
      detail: '',
      tookSec: 0,
    });
    state.attempts++;
    state.state='running'
    state.ordinal??=job.ordinals?.get(String(node.kid))||Object.keys(job.nodes).length
    syncNodes(job)
    const tStart = Date.now();
    job.current.push({ kid: node.kid, phase: 'open', t0: tStart });
    this.logLine(job, { ev: 'node-start', kid: node.kid, ordinal:state.ordinal, points: node.points });

    const acc = this.hub.store.get('accounts', {})[job.account] || { name: job.account, port: 9422 };
    let page = null;
    try {
      this.checkpoint(job)
      if(ctx.shouldStop?.()){state.state='stopped';return}
      page = (await this.hub.openTaskPage(acc, { newWindow: !!job.taskWindow })).page;
      if (job.stopRequested) { state.state='stopped'; return; }
      const cur = job.current.find(entry => entry.kid === node.kid);
      cur.phase = 'cards';

      // 知识点页可能有多张卡（num=0,1,2…），每张卡又可能挂多个附件：
      // 先把所有卡摸一遍（连续两张空卡就停），再按卡处理，避免把“附件序号”当成“卡号”。
      
      if (job.stopRequested) { state.state='stopped'; return; }
      // 注意：num=0 常常只是「目标要求」这类信息页（0 附件），真正的视频/文档/测验在 num=1、2…
      // 所以 num=0 为空不能直接判定整节点为空，必须继续摸后面的卡。
      const quizRow = job.quizPolicy !== 'skip' && job.kinds.includes('quiz') &&
        !!(node.quiz || QUIZ_NAME_RE.test(String(node.name || '')));
      // A chapter test can have a work frame but no workid attachment. Keep
      // the actual card number before navigation moves on to empty cards.
      const implicitFrames = new Set();
      async function includeQuizFrame(num, list) {
        if (!quizRow || job.stopRequested || list.some(a=>a.type==='workid')) return;
        const sources = await page.evaluate("Array.from(document.querySelectorAll('iframe'),f=>f.src||'').filter(s=>s.includes('modules/work'))").catch(()=>null);
        if (!Array.isArray(sources) || !sources.length || job.stopRequested) return;
        const key = JSON.stringify(sources.map(workKey));
        if (implicitFrames.has(key)) return;
        implicitFrames.add(key);
        list.push({type:'workid',passed:0,implicit:true,name:'章节测验',card:num});
      }
      const discovery=await discoverCards(page,job.course,node.kid,ctx,includeQuizFrame)
      if(job.stopRequested||discovery.stopped){state.state='stopped';return}
      if(discovery.error)throw Error('卡片归属或验证异常 '+discovery.error)
      const {cards,gaps,probes}=discovery
      state.cardIssue=cardIssue(discovery)
      const evidence=recordPlan(job,state,cards)
      if(inspectAttachments(job,node.kid,cards))this.checkpoint(job)
      state.types=[...new Set(evidence.map(x=>x.type))]
      this.logLine(job,{ev:'card-evidence',ordinal:state.ordinal,probes,evidence})
      if(gaps.length){
        ;(job.emptyCardKids??=new Set()).add(String(node.kid))
        job.progress.nodesCardUnverified=job.emptyCardKids.size
      }
      cur.phase = 'plan';
      const allAtts = cards.flatMap((c) => c.list);
      const plannedCards = [];
      for (const c of cards) {
        const wanted = [];
        for (let idx = 0; idx < c.list.length; idx++) {
          const a = c.list[idx];
          if (a.passed||a.duplicate||a.conflict||roleOf(a)==='material') continue;
          const kind =
            a.type === 'video' && job.kinds.includes('video')
              ? 'video'
              : a.type === 'document' && job.kinds.includes('document')
                ? 'doc'
                : a.type === 'workid' && job.quizPolicy !== 'skip' && job.kinds.includes('quiz')
                  ? 'quiz'
                  : '';
          if (kind) wanted.push({ idx, kind, a });
        }
        if (wanted.length) plannedCards.push({ num: c.num, wanted, list:c.list });
      }
      this.logLine(job, {
        ev: 'node-plan',
        kid: node.kid,
        cards: cards.length,
        atts: summarize(allAtts),
        planned: plannedCards.map((p) => `card${p.num}[${p.wanted.map((w) => `${w.idx}:${w.kind}`).join(',')}]`).join(' '),
      });
      if(!gaps.length&&allAtts.length && job.emptyCardKids?.delete(String(node.kid)))job.progress.nodesCardUnverified=job.emptyCardKids.size
      if (job.stopRequested){state.state='stopped';return}
      if (!plannedCards.length) {
        if(!allAtts.length && node.points>0){
          const missing=job.emptyCardKids??=new Set()
          missing.add(String(node.kid))
          job.progress.nodesCardUnverified=missing.size
          this.logLine(job,{ev:'node-unreadable',kid:node.kid,reason:gaps[0]?.reason||probes[0]?.reason||'no-attachments'})
        }
        if (quizRow && !allAtts.some(a=>a.type==='workid' && (a.passed||a.role==='material'))) {
          job.progress.quizzesSkipped++;
          this.noteQuizGaps(job, node, [{k:'quiz-node-noframe'}]);
          this.logLine(job,{ev:'quiz-node-noframe',kid:node.kid});
        }
        state.state = allAtts.some(a=>a.conflict)?'review':'skipped';
        ;(job.reviewHolds??=new Set()).add(String(node.kid))
        state.detail = allAtts.some(a=>a.role==='material')&&allAtts.every(a=>a.passed||a.role==='material')?'仅资料或已完成附件':!allAtts.length?'目录仍有任务点，未定位附件':allAtts.every((a) => a.passed) ? '卡片附件都已通过' : `没有可处理类型（${summarize(allAtts)}）`;
        job.progress.nodesSkipped++;
        return;
      }

      const results = [];
      state.startedAction=true
      let videoPending=false;
      const unresolved=gaps.length>0||allAtts.some(a=>a.conflict||(!a.passed&&a.role==='required'&&!['video','document','workid'].includes(a.type)))
      for (const pc of plannedCards) {
        if (ctx.shouldStop()) break;
        const cur2 = job.current.find(entry => entry.kid === node.kid);
        cur2.phase = `card#${pc.num}`;
        // 发现阶段最后停在空卡上，所以处理每张卡都重新导航一次
        const loaded=await page.goto(cardsUrl(job.course, node.kid, pc.num), { waitMs: 10000 });
        if(loaded===false)throw Error('卡片加载未确认，未继续操作')
        const okp = await this.ensureOkPage(page, ctx, job, `${node.kid}/${pc.num}`);
        if (!okp.ok){state.state=job.stopRequested?'stopped':'failed';if(!job.stopRequested)job.progress.nodesFailed++;return}
        const wantKinds = new Set(pc.wanted.map((w) => w.kind));
        const required = Array.from(wantKinds, kind => ({video:'vid',doc:'pdf',quiz:'work'})[kind]);
        const matches=view=>required.every(id=>{
          const type=({vid:'video',pdf:'document',work:'workid'})[id]
          const all=pc.list.filter(a=>a.type===type)
          if(id==='work'&&all.some(a=>a.implicit))return view.work?.length>0
          return bindView(view,id,all).length>=pc.wanted.filter(w=>w.a.type===type).length
        })
        const f=await waitFrames(page,{required,matches,expectedCount:pc.wanted.length,
          checkHuman:ctx.checkHuman,shouldStop:ctx.shouldStop,timeoutMs:22000,minTotal:1,log:ctx.log});

        if(ctx.shouldStop())break
        const targetUrl=cardsUrl(job.course,node.kid,pc.num)
        if(!f||typeof f.href==='string'&&!sameCard(f.href,targetUrl))throw Error('任务卡片归属不匹配')
        const checkTarget=async(kind,index,all,att)=>{
          await this.checkHuman(page,job,kind==='vid'?'video':'document')
          if(ctx.shouldStop())return
          const live=await page.evaluate(FRAMES,{timeoutMs:3000}).catch(()=>null)
          if(!live||!sameCard(live.href,targetUrl)||!bindView(live,kind,all)
            .some(x=>x.index===index&&x.att===att))throw Error('任务框架或卡片已变化，停止操作')
        }
        if (wantKinds.has('video')) {
          const allVideos = pc.list.filter(a => a.type === 'video');
          const wantedVideos = pc.wanted.filter(w => w.kind === 'video').map(w=>w.a);
          const pairs=bindView(f,'vid',allVideos)
          const vlist=pairs.map(x=>x.index),vatts=pairs.map(x=>x.att)
          if (vlist.length < wantedVideos.length) {
            state.cardIssue=f.blocked?'inaccessible':'unpaired'
            videoPending=true;job.progress.videosUnconfirmed += wantedVideos.length - vlist.length;
            results.push({ card: pc.num, k:'novframe',missing:wantedVideos.length-vlist.length });
          }
          for (let k = 0; k < vlist.length; k++) {
            const vi = vlist[k];
            const entry=await refreshAction(page,ctx,targetUrl,'vid',vi,allVideos,vatts[k])
            if(entry==='stopped')break
            if(entry!=='ready'){
              if(entry==='completed'){
                job.progress.videosAlreadyDone=(job.progress.videosAlreadyDone||0)+1
                this.noteAttachments(job,node.kid,pc.num,[vatts[k]])
              }
              else{videoPending=true;job.progress.videosUnconfirmed++}
              results.push({card:pc.num,frame:vi,k:'video-skip',why:entry})
              continue
            }
            let need = await vidNeed(page, vi).catch(() => 'unk');
            // Some native players expose no completion API. Only a required,
            // uniquely identified attachment may use that compatibility path.
            if(need==='unk'&&vatts[k].role==='required'&&vatts[k].jobid&&
                f?.ids?.vid?.[vi]===String(vatts[k].jobid)&&f?.playable?.[vi])need='need'
            if (need !== 'need') {
              if (need==='done')job.progress.videosAlreadyDone=(job.progress.videosAlreadyDone||0)+1
              if (need !== 'done'){videoPending=true;job.progress.videosUnconfirmed++;}
              results.push({ card: pc.num, frame: vi, k: 'video-skip', why: need });
              continue;
            }
            const cur3 = job.current.find(entry => entry.kid === node.kid);
            delete cur3.rate;delete cur3.observed;delete cur3.budgetLeft;
            const dur = Number(vatts[k]?.duration || 1200);
            const budget = Math.ceil(dur+Math.max(240,dur*0.12));
            cur3.phase='video-wait';syncNodes(job)
            this.logLine(job, { ev: 'video-start', kid: node.kid, card: pc.num, frame: vi, budgetSec: budget });
            let last = null;
            if (job.stopRequested) break;
            // 视频串行闸门：同一时刻只让一个视频在前台播，后台标签里的播放器拿不到时长（0 完成率的主因）
            const releaseSlot = await this.acquireVideoSlot(job, node, pc.num);
            cur3.phase='video#'+pc.num+'/'+vi;syncNodes(job)
            if (ctx.shouldStop()) {
              releaseSlot();
              break;
            }
            let r = null;
            try {
              const afterWait=await refreshAction(page,ctx,targetUrl,'vid',vi,allVideos,vatts[k])
              if(ctx.shouldStop()){state.state='stopped';return}
              if(afterWait==='completed'||(afterWait==='ready'&&await vidNeed(page,vi)==='done')){
                job.progress.videosAlreadyDone=(job.progress.videosAlreadyDone||0)+1
                if(afterWait==='completed')this.noteAttachments(job,node.kid,pc.num,[vatts[k]])
                results.push({card:pc.num,frame:vi,k:'video-skip',why:'completed-during-wait'})
                continue
              }
              if(afterWait!=='ready'){
                videoPending=true;job.progress.videosUnconfirmed++
                results.push({card:pc.num,frame:vi,k:'video-skip',why:afterWait})
                continue
              }
              r = await playVideo(page, vi, budget, {
                videoRate:job.videoRate,deadline:job.deadline,
                shouldStop: ctx.shouldStop,
                log: ctx.log,
                guard: job.humanGuard === false ? null : () => scanHumanVerification(page),
                onActivate: (why) => this.activateTaskPage(job, page, why),
                allowQuizSubmit: !job.dryRun && job.autoSubmit,
                requirePlan: true,
                beforeAction: () => checkTarget('vid',vi,allVideos,vatts[k]),
                onQuiz: (quiz) => this.answerVideoQuiz(job, ctx, node, quiz),
                onTick: (tick) => {
                  last = tick;
                  if(Number.isFinite(tick.rate))cur3.rate=tick.rate;
                  cur3.observed=tick.observed;cur3.budgetLeft=tick.budgetLeft
                  if (tick.sec % 30 < 5) this.logLine(job, { ev: 'video-tick', kid: node.kid, d: tick.d, t: tick.t, paused: tick.paused, rate:tick.rate,observed:tick.observed,budgetLeft:tick.budgetLeft });
                },
              });
            } finally {
              cur3.phase='video-check'
              releaseSlot();
            }
            if(job.stopRequested){state.state='stopped';return;}
            if (r && Array.isArray(r.quizzes) && r.quizzes.length) {
              job.progress.videoQuizzes += r.quizzes.length;
              job.progress.videoQuizzesSolved += r.quizzes.filter((q) => q.ok).length;
              r={...r,quizzes:r.quizzes.map(({letters,stem,...metrics})=>metrics)}
            }
            if (r?.k === 'unverified') this.fatalStop(job, 'PAGE_UNVERIFIED', '无法核实视频页状态，已停止。');
            if (r && r.k === 'human') {
              this.fatalStop(
                job,
                'HUMAN_VERIFICATION',
                `视频播放中出现人工验证（${(r.hit && r.hit.where) || 'page'}：${(r.hit && r.hit.label) || '人脸/活体'}）：已停止后续操作，未点击验证控件。请在原网页完成人工验证，再点「开始」继续。`,
                { kid: node.kid, card: pc.num, frame: vi },
              );
            }
            if(ctx.shouldStop()){state.state='stopped';return}
            if (!r || !['fin','already'].includes(r.k)){
              videoPending=true;job.progress.videosUnconfirmed++
              const reason=mediaFailure(r)
              job.progress.videoFaults??={}
              job.progress.videoFaults[reason]=(job.progress.videoFaults[reason]||0)+1
              this.logLine(job,{ev:'video-interrupted',reason,ordinal:state.ordinal})
            }
            results.push({ card: pc.num, frame: vi, ...r });
            this.logLine(job, { ev: 'video-end', kid: node.kid, card: pc.num, ...r, last });
            // 播完不等于平台记账：回读任务点/附件，连续未确认到上限就停机，避免"假刷完"一直空转
            if (r && ['fin','already'].includes(r.k)) {
              const conf = await this.confirmVideoWatched(job, ctx, page, vatts[k], vi,cardsUrl(job.course,node.kid,pc.num),allVideos);
              if (job.stopRequested) { state.state='stopped'; return; }
              if (conf.ok) {
                if (conf.unverified){videoPending=true;job.progress.videosUnconfirmed++}
                else {
                  if(conf.via==='attachment')this.noteAttachments(job,node.kid,pc.num,[vatts[k]])
                  const field=conf.via==='attachment'?'videosByAttachment':'videosByPlayer'
                  job.progress[field]=(job.progress[field]||0)+1
                  job.progress.videosConfirmed=(job.progress.videosConfirmed||0)+1
                }
                job.videoUnconfirmed = 0;
              } else {
                videoPending=true;job.videoUnconfirmed++;
                job.progress.videosUnconfirmed = (job.progress.videosUnconfirmed || 0) + 1;
                this.logLine(job, { ev: 'video-unconfirmed', kid: node.kid, card: pc.num, streak: job.videoUnconfirmed, max: job.videoNotConfirmedMax, need: conf.need });
                if (job.videoNotConfirmedMax>0 && shouldStopUnconfirmed(job.videoUnconfirmed, job.videoNotConfirmedMax)) {
                  this.fatalStop(
                    job,
                    'VIDEO_NOT_CONFIRMED',
                    `连续 ${job.videoUnconfirmed} 个视频播放器显示已放完、但平台未确认为已完成（${conf.need || 'need'}）：可能被判定为无效观看，已停机。请人工检查一个视频后再跑。`,
                    { kid: node.kid, card: pc.num },
                  );
                }
              }
            }
          }
        }

        if (wantKinds.has('doc')) {
          const allDocs=pc.list.filter(a=>a.type==='document')
          const current=wantKinds.has('video')?await page.evaluate(FRAMES).catch(()=>null):f
          if(!current||typeof current.href==='string'&&!sameCard(current.href,cardsUrl(job.course,node.kid,pc.num)))throw Error('阅读框架归属不符')
          const frames=current.pdf||[]
          const plist=bindView(current,'pdf',allDocs);
          this.logLine(job,{ev:'reader-bind',ordinal:state.ordinal,card:pc.num,found:frames.length,
            paired:plist.length,blocked:current.blocked||0,readers:current.readers||[]})
          if(plist.length<pc.wanted.filter(w=>w.kind==='doc').length)state.cardIssue=current.blocked?'inaccessible':'unpaired'
          if (!plist.length) results.push({ card: pc.num, k: 'nopdfframe' });
          const finished=new Set()
          for (const {index:fi,att} of plist) {
            if(job.stopRequested)break;
            const cur3 = job.current.find(entry => entry.kid === node.kid);
            cur3.phase = `doc#${pc.num}/${fi}`;
            const entry=await refreshAction(page,ctx,targetUrl,'pdf',fi,allDocs,att)
            if(entry!=='ready'){
              if(entry==='completed')finished.add(att)
              this.logLine(job,{ev:'reader-skip',ordinal:state.ordinal,card:pc.num,reason:entry})
              continue
            }
            const r = await rollDoc(page, fi, { beforeAction: () => checkTarget('pdf',fi,allDocs,att), shouldStop: ctx.shouldStop, log: ctx.log });
            if(readerFinished(r))finished.add(att)
            results.push({ card: pc.num, frame: fi, ...r });
            this.logLine(job, { ev: 'doc-end', kid: node.kid, card: pc.num, ...r });
          }
          // Re-enter the exact card to pick up fresh server state. A stale
          // mArg snapshot or a second scroll is not evidence of credit.
          const expected=pc.wanted.filter(w=>w.kind==='doc').map(w=>w.a)
          const probe=async stage=>{
            const status=await documentStatus(page,ctx,job.course,node.kid,pc.num,expected)
            recordDocuments(job,node.kid,pc.num,expected,status)
            this.noteAttachments(job,node.kid,pc.num,(status.accepted||[]).map(i=>expected[i]))
            this.logLine(job,{ev:'doc-verify',ordinal:state.ordinal,kid:node.kid,card:pc.num,stage,...status})
            return status
          }
          let status=await probe('reader')
          if(!status.passed && !job.stopRequested && status.reason!=='different-card'){
            await this.checkHuman(page,job,'document-recheck')
            if(job.stopRequested){state.state='stopped';return}
            const ok=await page.goto(cardsUrl(job.course,node.kid,pc.num)+'&t='+Date.now(),{waitMs:10000})
            if(ok===false || job.stopRequested || !(await this.ensureOkPage(page,ctx,job,'document-reload')).ok){
              if(job.stopRequested){state.state='stopped';return}
              status={passed:false,n:0,reason:'reload-failed'}
            }else{
              status=await probe('fresh')
              const retryable=retryReaders(expected.map(att=>({att})),expected,finished,status)
              if(!status.passed&&retryable.length&&!job.stopRequested){
                const again=await waitFrames(page,{required:['pdf'],checkHuman:ctx.checkHuman,shouldStop:ctx.shouldStop,timeoutMs:12000,minTotal:1,log:ctx.log,
                  expectedCount:retryable.length,matches:view=>retryable.every(x=>bindView(view,'pdf',allDocs).some(y=>y.att===x.att))})
                const bound=bindView(again,'pdf',allDocs)
                for(const {index:fi,att} of retryReaders(bound,expected,finished,status)){
                  if(await refreshAction(page,ctx,targetUrl,'pdf',fi,allDocs,att)!=='ready')continue
                  if(job.stopRequested)break
                  const r=await rollDoc(page,fi,{beforeAction:()=>checkTarget('pdf',fi,allDocs,att),shouldStop:ctx.shouldStop,log:ctx.log,maxMs:60000})
                  results.push({card:pc.num,frame:fi,retry:1,...r})
                  this.logLine(job,{ev:'doc-end',kid:node.kid,card:pc.num,retry:1,...r})
                }
                if(!job.stopRequested)status=await probe('retry')
              }
            }
          }
          if(job.stopRequested){state.state='stopped';return}
          recordDocuments(job,node.kid,pc.num,expected,status)
          trackDocuments(job,node.kid,pc.num,status.passed,expected.length)
          if(!status.passed){
            if(['pending','missing-pass-flag','unknown-pass-flag','unavailable','reload-failed'].includes(status.reason)&&expected.some(a=>a.jobid||a.objectid||a.mid)){
              const pending=job.lateDocs??=new Map()
              pending.set(JSON.stringify([node.kid,pc.num]),{kid:node.kid,num:pc.num,expected,at:Date.now()})
            }
            results.push({card:pc.num,k:'doc-unconfirmed',docs:status.n})
            this.logLine(job,{ev:'doc-unconfirmed',kid:node.kid,card:pc.num,docs:status.n,reason:status.reason})
            if(['reload-failed','different-card','unavailable'].includes(status.reason)){
              if(wantKinds.has('quiz'))results.push({card:pc.num,k:'quiz-node-noframe'})
              continue
            }
          }
        }

        if (wantKinds.has('quiz')) {
          const qn = await quizFrameCount(page);
          const allQuizzes=pc.list.filter(a=>a.type==='workid')
          const activeFrame=await page.evaluate(FRAMES).catch(()=>null)
          if(!activeFrame||typeof activeFrame.href==='string'&&!sameCard(activeFrame.href,cardsUrl(job.course,node.kid,pc.num)))throw Error('测验卡片归属不匹配')
          if(activeFrame.work?.length!==qn)throw Error('测验框架列表发生变化')
          const validFrames=Array.from({length:qn},(_,i)=>i)
          const implicit=allQuizzes.length===1&&allQuizzes[0].implicit
          const selected=implicit?validFrames.map(index=>({index,att:allQuizzes[0]})):bindView(activeFrame,'work',allQuizzes)
          if (!qn||!selected.length||selected.length<pc.wanted.filter(w=>w.kind==='quiz').length) {
            state.cardIssue=activeFrame.blocked?'inaccessible':'unpaired'
            results.push({card:pc.num,k:'quiz-node-noframe'});
            job.progress.quizzesSkipped++;
          }
          for (const {index:fi,att} of selected) {
            if (ctx.shouldStop()) break;
            if(!implicit){
              const entry=await refreshAction(page,ctx,targetUrl,'work',fi,allQuizzes,att)
              if(entry==='stopped')break
              if(entry!=='ready'){
                if(entry==='completed')this.noteAttachments(job,node.kid,pc.num,[att])
                else{
                  job.progress.quizzesSkipped++
                  results.push({k:'quiz-node-changed',card:pc.num,frame:fi})
                }
                continue
              }
            }
            const cur3 = job.current.find(entry => entry.kid === node.kid);
            cur3.phase = `quiz#${pc.num}/${fi}`;
            const baseKey = quizAnswerKey(job.course, node.kid, pc.num,job.account);
            const key = fi === 0 ? baseKey : `${baseKey}#f${fi}`;
            job.progress.quizzesPlanned++;
            const r = await this.solveQuizNode(job, ctx, page, node, { idx: pc.num }, { cardNum: pc.num, frameIdx: fi, key, onPage: true });
            if(quizHeld(this.store,key))state.holdQuiz=true
            rememberQuiz(job,node,pc.num,fi,r)
            results.push({ card: pc.num, frame: fi, ...r });
          }
        }
      }

      // 卡片循环里测验失败也不许静默 done：单独记账（视频/文档已做完，节点仍然算处理过）
      if (job.stopRequested) { state.state='stopped'; return; }
      const quizGaps = this.noteQuizGaps(job, node, results);
      const isQuizNode = !!(node.quiz || QUIZ_NAME_RE.test(String(node.name || '')));
      const imageBlocked=results.some(r=>r.k==='quiz-stem-img-abort')
      if(imageBlocked){
        const blocked=job.blockedImageKids??=new Set()
        blocked.add(String(node.kid));job.progress.quizImageBlocked=blocked.size
      }
      const lowBlocked=results.some(r=>r.k==='quiz-low-confidence')
      const receiptPending=results.some(r=>r.k==='quiz'&&!r.ok||r.k==='quiz-node-changed')
      if (quizGaps > 0 && !imageBlocked && !lowBlocked && !receiptPending && state.attempts < 2) {
        // 测验没交上：同任务内限次重试一次，别急着摘队列（配合回填修复一般能成功）。
        state.state = 'retry';
        state.detail = `测验漏做 ${quizGaps} 卷，待重试`;
        job.quizRetryKids.add(String(node.kid));
        this.logLine(job, { ev: 'node-retry', kid: node.kid, quizGaps, attempts: state.attempts });
        return;
      }
      if (isQuizNode) {
        job.quizzesHandled.add(String(node.kid));
      }
      job.quizRetryKids.delete(String(node.kid));
      if (!quizGaps) this.clearQuizGapRecords(job, node);
      const docsPending=job.unconfirmedDocs?.some(r=>String(r.kid)===String(node.kid))
      const preview=results.some(r=>['quiz-dry','quiz-reedit-dry'].includes(r.k))
      state.preview=preview;state.videoPending=videoPending
      if(preview)job.progress.quizPreviews=(job.progress.quizPreviews||0)+1
      if(preview&&!docsPending&&!quizGaps&&!videoPending&&!unresolved){
        state.state='skipped'
        state.detail='测验已演练，未交卷'
        ;(job.reviewHolds??=new Set()).add(String(node.kid))
        return
      }
      if(docsPending||quizGaps||videoPending||unresolved){
        state.state='review'
        state.docOnly=!!docsPending&&!quizGaps&&!videoPending&&!unresolved&&!preview
        state.detail=[preview&&'测验仅演练',unresolved&&'附件或框架待核对',docsPending&&'文档尚未获平台确认',videoPending&&'视频待核对',quizGaps&&(imageBlocked?'测验图片需人工核对':lowBlocked?'低置信度题目待核对':'测验待核对')].filter(Boolean).join('，')
        ;(job.reviewHolds??=new Set()).add(String(node.kid))
        this.logLine(job,{ev:'node-review',kid:node.kid,docsPending:!!docsPending,videoPending,quizGaps})
        return
      }
      state.state = 'done';
      state.detail = summarize(allAtts) + (results.length ? ' | ' + truncate(JSON.stringify(results), 220) : '');
      markNodeDone(job,state);
      this.logLine(job, { ev: 'node-done', kid: node.kid, results });
    } catch (e) {
      if (job.stopRequested) { state.state='stopped'; return; }
      if(e?.cxStop)this.fatalStop(job,e.cxStop,'任务需要本人处理')
      // A fresh owned page is safe only before the first attachment action.
      if(!state.startedAction&&retryableRead(e)&&state.attempts===1){
        state.state='retry';state.readRetry=true
        job.quizRetryKids.add(String(node.kid))
        this.logLine(job,{ev:'node-read-retry',ordinal:state.ordinal})
        return
      }
      job.quizRetryKids.delete(String(node.kid))
      job.reviewHolds.add(String(node.kid))
      state.state = 'failed';
      state.detail = truncate(e.message, 200);
      job.progress.nodesFailed++;
      this.logLine(job, { ev: 'node-error', kid: node.kid, err: truncate(e.message, 300) });
    } finally {
      job.current = job.current.filter((c) => c.kid !== node.kid);
      syncNodes(job)
      state.tookSec = Math.round((Date.now() - tStart) / 1000);
      state.finishedAt = Date.now();
      await releaseTaskPage(page,protectTab(job)||state.holdQuiz,ctx.log)
    }
  }

  /** 确保模型客户端已能解析出 provider/model（惰性路由） */
  /**
   * 视频槽位：同一账号同一时刻只让一个视频在真实前台播。
   * 原因：并发开的第二个任务页在后台标签里，学习通播放器常常连 duration 都拿不到（视频 0 完成率的主因）。
   * 文档/测验不受影响，仍然按并发跑。
   */
  async acquireVideoSlot(job, node, cardNum) {
    if (!this._videoChain) this._videoChain = Promise.resolve();
    let release = () => {};
    const mine = new Promise((res) => {
      release = res;
    });
    const prev = this._videoChain;
    this._videoChain = prev.then(
      () => mine,
      () => mine,
    );
    const t0 = Date.now();
    let wake
    const aborted=new Promise(resolve=>{wake=resolve})
    job.controller?.signal.addEventListener('abort',wake,{once:true})
    try{
      if(!job.stopRequested)await Promise.race([prev.catch(()=>{}),aborted])
    }finally{job.controller?.signal.removeEventListener('abort',wake)}
    const waited = Date.now() - t0;
    if (waited > 2500) this.logLine(job, { ev: 'video-wait', kid: node && node.kid, card: cardNum, ms: waited });
    let done = false;
    return () => {
      if (done) return;
      done = true;
      release();
    };
  }

  /** 把任务页推到真实前台（激活标签 + 生命周期 active + 焦点模拟），后台标签的视频才有机会初始化 */
  async activateTaskPage(job, page, why) {
    if (!page || typeof page.activate !== 'function') return null;
    try {
      const out = await page.activate();
      this.logLine(job, {
        ev: 'video-front',
        why: String(why || ''),
        front: !!(out && out.front),
        lifecycle: !!(out && out.lifecycle),
        focus: !!(out && out.focus),
      });
      return out;
    } catch (e) {
      return null;
    }
  }

  /** 视频内弹题同样服从本轮自动提交和置信度设置。 */
  async answerVideoQuiz(job, ctx, node, quiz) {
    const stem = truncate(String((quiz && quiz.stem) || ''), 300);
    this.logLine(job, {
      ev: 'video-quiz-hit',
      kid: node && node.kid,
      kind: (quiz && quiz.kind) || '',
      stem,
      n: ((quiz && quiz.opts) || []).length,
      text: truncate(String((quiz && quiz.text) || ''), 200),
    });
    if (!quiz || !Array.isArray(quiz.opts) || !quiz.opts.length) return null;
    if (!(await this.ensureLlm())) {
      this.logLine(job, { ev: 'video-quiz-no-llm', kid: node && node.kid });
      return null;
    }
    const multi = quiz.opts.length > 2 && /多选|至少选出|选出所有/.test(stem);
    const items = [
      {
        i: 0,
        stem: quiz.stem || '（视频弹题）',
        opts: quiz.opts.map((o) => ({ letter: o.letter, text: o.text })),
        inputs: 0,
        type: multi ? 'multi' : 'single',
      },
    ];
    const solved = await solveQuiz({
      llm: this.llm,
      signal: job.controller?.signal,
      log: (o) => this.logLine(job, o),
      course: job.course,
      kid: String((node && node.kid) || '') + '/video-quiz',
      items,
      extra: { where: '视频内弹题' },
      minConfidence: job.minConfidence,
    });
    if (job.stopRequested || !solved?.gate?.ok) return null;
    const ans = (solved && solved.ok && Array.isArray(solved.plan) && solved.plan[0]) || null;
    if (!ans) {
      this.logLine(job, {
        ev: 'video-quiz-fail',
        kid: node && node.kid,
        err: truncate((solved && solved.error) || '', 160),
        min: job.minConfidence,
      });
      return null;
    }
    this.logLine(job, {
      ev: 'video-quiz-plan',
      kid: node && node.kid,
      choices:ans.letters?.length||0,
      conf: ans.confidence,
      model: (solved && solved.model) || '',
    });
    return {
      letters: Array.isArray(ans.letters) ? ans.letters : [],
      text: ans.text || '',
      confidence: ans.confidence,
      reason: ans.reason || '',
      model: (solved && solved.model) || '',
    };
  }
  async ensureLlm() {
    if (!this.llm) return false;
    if (typeof this.llm.ensureReady === 'function') {
      await this.llm.ensureReady();
    }
    return !!this.llm.ready;
  }

  belowThreshold(job, gate, kind) {
    if (!gate?.low?.length && Number.isFinite(gate?.min) && gate.min <= 1 && gate.min >= job.minConfidence) return false;
    job.progress.skippedLowConfidence = (job.progress.skippedLowConfidence || 0) + 1;
    this.logLine(job, {ev:'low-confidence', kind, min:gate?.min, required:job.minConfidence,issues:lowIssues(gate)});
    return true;
  }

  saveAnswer(key, rec) {
    const all = this.store.get('answers', {}) || {};
    all[key] = rec;
    this.store.set('answers', all);
  }

  /** 测验节点：cached=只交已缓存答案；auto=让宿主模型作答（低置信度默认不提交） */
  /**
   * 已交但没通过的测验：页面若有「修改答案」入口，就打开重做页重新作答并提交。
   * 返回 null 表示没有重做入口（交给调用方按 skip 处理）。
   */
  async tryQuizReedit(job, ctx, page, node, where, key) {
    if (job.stopRequested) return {k:'stopped'};
    let href = '';
    try {
      href = await quizReeditHref(page);
    } catch (e) {
      href = '';
    }
    if (job.stopRequested) return {k:'stopped'};
    if (!href) return null;
    const target = chaoxingUrl(href);
    if (!target) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-reedit-blocked', kid: node.kid, num: where, href: truncate(String(href), 180) });
      return { k: 'quiz-reedit-blocked' };
    }
    href = target;
    this.logLine(job, { ev: 'quiz-reedit', kid: node.kid, num: where, href: truncate(href, 180) });
    try {
      await page.goto(href, { waitMs: 9000, timeoutMs: 35000 });
    } catch (e) {
      this.logLine(job, { ev: 'quiz-reedit-fail', kid: node.kid, num: where, err: truncate(e.message, 160) });
      return { k: 'quiz-reedit-fail' };
    }
    await this.checkHuman(page, job, 'quiz-reedit');
    if (job.stopRequested) return {k:'stopped'};
    if (await pageIsCaptcha(page)) {
      const cap = await this.runCaptcha(page, ctx, job, 'quiz-reedit');
      if (!cap.ok) return { k: 'quiz-captcha' };
    }
    const data = await fetchQuizOnPage(page, ctx, node.kid);
    if (job.stopRequested) return {k:'stopped'};
    if(data.ok&&quizConfirmed(this.store,key,data.fingerprint))return priorQuiz(job,key)
    if (data.ok && (!data.fingerprint || data.alreadySubmitted)) {
      job.progress.quizzesSkipped++;
      return {k:'quiz-reedit-blocked'};
    }
    if (!data.ok || !(data.items || []).length) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-reedit-fetch-fail', kid: node.kid, num: where, why: data.reason });
      return { k: 'quiz-reedit-fetch-fail', why: data.reason };
    }
    // 字体解码不出来时题干是乱码：继续作答/交卷只会把乱码答案当成真的交上去。
    // 这里宁可不交（quiz-font-abort），等字体链路恢复后重跑；这是 2026-11 那台机器
    // fonts 写不进去、连交 30 份乱码卷的兜底。
    if (data.fontFound && Number(data.decodeRatio) < FONT_DECODE_MIN) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-font-abort', kid: node.kid, num: where, src: 'reedit', need: data.need, mapped: data.mapped, ratio: data.decodeRatio });
      return { k: 'quiz-font-abort', src: 'reedit', ratio: data.decodeRatio };
    }
    // 题干/选项里有识别不出的图片：缺单位会导致算错，重做页也不交。
    if (Number(data.imgUnresolved) > 0) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-stem-img-abort', kid: node.kid, num: where, src: 'reedit', total: data.imgTotal, resolved: data.imgResolved, unresolved: data.imgUnresolved, issues: imageIssues(data) });
      return { k: 'quiz-stem-img-abort', src: 'reedit', unresolved: data.imgUnresolved,issues:imageIssues(data) };
    }
    const cached = (this.store.get('answers', {}) || {})[key];
    let solved;
    // 缓存复用还要求字体指纹一致、当时解码覆盖率够高；否则旧缓存里的题干可能是乱码。
    // 命中后也不能再伪造 gate.ok=true 直接提交（旧实现只比门限，字体一坏就会把乱码答案交上去）。
    const cache = answerCacheUsable(cached, data, job.minConfidence);
    if (cache.ok) {
      solved = { ok: true, plan: cached.answers, answers: cached.answers, diagramVerified:cached.diagramVerified===true, gate: cached.gate || { ok: false, min: cache.cacheMin, low: [] } };
      this.logLine(job, { ev: 'quiz-cache-hit', kid: node.kid, num: where, src: 'reedit', fontMd5: String(data.md5 || '').slice(0, 8), ratio: data.decodeRatio });
    } else {
      if (cached) this.logLine(job, { ev: 'quiz-cache-invalid', kid: node.kid, num: where, src: 'reedit', why: cache.why });
      this.logLine(job, { ev: 'quiz-solve', kid: node.kid, num: where, items: data.items.length, model: (this.llm && this.llm.route && this.llm.route.model) || '', src: 'reedit' });
      solved = await solveQuiz({
        llm: this.llm,
        signal: job.controller?.signal,
        log: (o) => this.logLine(job, o),
        course: job.course,
        kid: node.kid,
        items: data.items,
        extra: { node: node.name, title: data.title, redo: true },
        minConfidence: job.minConfidence,
      });
    }
    if (!solved || !solved.ok || !(solved.plan || []).length) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-solve-fail', kid: node.kid, num: where, err: truncate((solved && solved.error) || '', 200), src: 'reedit' });
      return { k: 'quiz-solve-fail', src: 'reedit' };
    }
    const answers = attachRawTexts(solved.plan, data.items || []);
    const gate = solved.gate || { ok: false, min: null, low: [] };
    if(gate.diagramIssues?.length){
      job.progress.quizzesSkipped++
      this.logLine(job,{ev:'quiz-diagram-review',issues:gate.diagramIssues})
      return {k:'quiz-stem-img-abort',issues:gate.diagramIssues,unresolved:gate.diagramIssues.length}
    }
    if(job.stopRequested)return {k:'stopped'};
    this.saveAnswer(key, { at: new Date().toISOString(), answers, minConfidence: Number(job.minConfidence), gateMin: gate.min, diagramVerified:solved.diagramVerified===true, reviewIssues:lowIssues(gate), model: (solved.model || ''), fingerprint:data.fingerprint, fontMd5: String(data.md5 || ''), decodeRatio: Number(data.decodeRatio) || 0, fontFound: !!data.fontFound, imgSig: String(data.imgSig || '') });
    if (this.belowThreshold(job, gate, 'quiz')) {
      job.progress.quizzesSkipped++;
      return {k:'quiz-low-confidence',min:gate.min,issues:lowIssues(gate)};
    }
    this.logLine(job, { ev: 'quiz-answer', kid: node.kid, num: where, n: answers.length, min: gate.min, src: 'reedit' });
    if (job.dryRun || !job.autoSubmit) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-reedit-dry', kid: node.kid, num: where, n:answers.length });
      return { k: 'quiz-reedit-dry', min: gate.min, n: answers.length };
    }
    if(job.stopRequested)return {k:'stopped'};
    const fill = await fillQuizReedit(page, answers, ctx, data.fingerprint);
    if(job.stopRequested)return {k:'stopped'};
    const g = await this.quizSubmitGate(job, ctx, page, node, where, data.items || [], answers, fill, data.fingerprint);
    if (!g.ok) {
      this.logLine(job, { ev: 'quiz-blank-abort', kid: node.kid, num: where, src: 'reedit', blanks: g.blanks, saved: g.saved });
      return { k: 'quiz-blank-abort', src: 'reedit', blanks: g.blanks, saved: g.saved };
    }
    const sub = await this.sendQuiz(job,ctx,page,key,data.fingerprint,answers,true);
    this.recordQuizReview(job,sub);
    if (sub.ok) job.progress.quizzesSolved++;
    else job.progress.quizzesSkipped++;
    this.logLine(job, { ev: 'quiz-submit', kid: node.kid, num: where, ok: sub.ok, src: 'reedit', n: answers.length, filled: fill && fill.filled, min: gate.min });
    return { k: 'quiz', ok: sub.ok, src: 'reedit', n: answers.length };
  }

  /**
   * 交卷前闸门：回读页面实际空题数（不信任模型计划），超过允许值就点「保存」存草稿并放弃本次提交。
   * 数不清也按「可能有空题」处理（fail-closed）。
   */
  async sendQuiz(job,ctx,page,key,fingerprint,answers,reedit=false) {
    const result=await submitOnce(job,'quiz:'+key,()=>guardedQuizSubmit({
      store:this.store,key,fingerprint,shouldStop:ctx.shouldStop,
      send:()=>submitQuiz(page,ctx,fingerprint,answers,reedit)
    }))
    if(result.stage==='persistence-failed'||result.stage==='receipt-write-failed')
      this.fatalStop(job,'CHECKPOINT_FAILED','无法保存测验提交状态，请先核对原网页。')
    return result
  }

  recordQuizReview(job,sub) {
    if(sub.unconfirmed) job.progress.quizzesUnconfirmed=(job.progress.quizzesUnconfirmed||0)+1;
    else if(['paper-changed','answer-changed'].includes(sub.stage)) job.progress.quizzesUnverified=(job.progress.quizzesUnverified||0)+1;
  }

  async quizSubmitGate(job, ctx, page, node, where, items, plan, fill, fingerprint) {
    if(job.stopRequested)return {ok:false,stopped:true};
    if (!quizFillVerified(fill) || fill.total!==plan.length) {
      job.progress.quizzesUnverified=(job.progress.quizzesUnverified||0)+1;
      job.progress.quizzesSkipped++;
      this.logLine(job, {ev:'quiz-fill-unverified', kid:node.kid, num:where});
      return {ok:false, saved:false, reason:'回填未核实'};
    }
    const counted = await countQuizBlanks(page).catch(() => ({ ok: false, err: 'probe-fail' }));
    // 页内探针只在题数与抓到的题一致时才可信（父框架、练习题、旧卷都会让 total 对不上）
    const probeOk = counted?.ok === true && validBlankCount(counted, items.length);
    const gate = submitGate({
      items,
      plan,
      blanks: probeOk ? counted.blanks : null,
      countOk: probeOk,
      maxBlanks: job.maxBlanks,
    });
    if (probeOk && plan.length+counted.blanks!==items.length) {
      job.progress.quizzesSkipped++;
      job.progress.quizzesUnverified=(job.progress.quizzesUnverified||0)+1;
      return {ok:false,saved:false,reason:'未覆盖的草稿或答案变化'};
    }
    if (probeOk && job.blankGuard === false) gate.ok = true;
    if(!probeOk)Object.assign(gate,{ok:false,reason:'无法核实题目数量或空题数'});
    this.logLine(job, {
      ev: 'quiz-blank-gate',
      kid: node.kid,
      num: where,
      blanks: gate.blanks,
      source: gate.source,
      maxBlanks: job.maxBlanks,
      ok: gate.ok,
      reason: gate.reason || '',
      probe: probeOk ? `total=${counted.total}` : `skip:${truncate(String((counted && counted.err) || 'total-mismatch'), 80)}`,
      // 空题具体是哪几道：以前只有个数，换台机器复盘时没法定位（报告2 就是卡在这）
      blankIds: gate.ok ? undefined : truncate(JSON.stringify((counted && counted.ids) || []), 160),
      probeTotal: counted && counted.total,
      itemsTotal: items.length,
    });
    if(job.stopRequested)return {ok:false,stopped:true};
    if (gate.ok) return gate;
    if(!probeOk){job.progress.quizzesSkipped++;job.progress.quizzesUnverified=(job.progress.quizzesUnverified||0)+1;return {...gate,saved:false};}
    // 有空题：存草稿（点不到保存按钮就如实返回，绝不退化成提交）
    const saved = await saveQuizDraft(page, ctx, fingerprint).catch(() => null);
    job.progress.quizzesSkipped++;
    return { ...gate, saved: !!(saved && saved.ok), saveReason: (saved && (saved.reason || saved.err)) || '' };
  }

  async solveQuizNode(job, ctx, page, node, p, opts = {}) {
    const cardNum = opts.cardNum != null ? opts.cardNum : p.idx;
    const frameIdx = opts.frameIdx || 0;
    const key = opts.key || quizAnswerKey(job.course, node.kid, cardNum,job.account);
    if(job.stopRequested)return {k:'stopped'};
    if(quizHeld(this.store,key)){
      job.progress.quizzesSkipped++
      job.progress.quizzesUnconfirmed=(job.progress.quizzesUnconfirmed||0)+1
      this.logLine(job,{ev:'quiz-held',kid:node.kid,card:cardNum})
      return {k:'quiz',ok:false,reason:'pending-receipt'}
    }
    if(job.submissionAttempts?.has('quiz:'+key))return {k:'quiz',ok:false,reason:'already-attempted'};
    const where = frameIdx ? `${cardNum}/f${frameIdx}` : String(cardNum);
    // 已经在卡片页上（按卡处理）时只抓当前这一个 work 框架；否则自己导航
    const grab = async () => {
      if (opts.onPage) {
        const rooted = await setQuizRoot(page, frameIdx);
        if (!rooted) return { ok: false, reason: 'no-quiz' };
        return fetchQuizHere(page, ctx, node.kid);
      }
      return fetchQuiz(page, job.course, node.kid, cardNum, ctx);
    };
    const cached = (this.store.get('answers', {}) || {})[key];
    const policy = job.quizPolicy;

    if (policy === 'cached') {
      if (!cached || !Array.isArray(cached.answers) || !cached.answers.length) {
        job.progress.quizzesSkipped++;
        this.logLine(job, { ev: 'quiz-skip', kid: node.kid, num: where, why: 'no-cached-answer' });
        return { k: 'quiz-no-answer' };
      }
      // cached 策略同样受 dryRun/autoSubmit 约束：这是「只交缓存答案」，不是「绕过演练模式」。
      if (job.dryRun || !job.autoSubmit) {
        job.progress.quizzesSkipped++;
        this.logLine(job, { ev: 'quiz-dry', kid: node.kid, num: where, src: 'cache', n: cached.answers.length });
        return { k: 'quiz-dry', src: 'cache', n: cached.answers.length };
      }
      const cacheMin = Number.isFinite(Number(cached.minConfidence)) ? Number(cached.minConfidence) : 0.75;
      if (Number(job.minConfidence) > cacheMin) {
        job.progress.quizzesSkipped++;
        this.logLine(job, { ev: 'quiz-skip', kid: node.kid, num: where, why: 'cached-below-threshold', cacheMin, min: Number(job.minConfidence) });
        return { k: 'quiz-low-confidence', min: cacheMin,issues:cached.reviewIssues||[] };
      }
      const q = await grab();
      if(q.ok && (q.alreadySubmitted||quizConfirmed(this.store,key,q.fingerprint))){
        this.logLine(job,{ev:'quiz-prior-record',kid:node.kid,num:where})
        return priorQuiz(job,key)
      }
      if (!q.ok) {
        job.progress.quizzesSkipped++;
        return { k: 'quiz-fetch', q: q.reason || 'submitted' };
      }
      if (q.fontFound && Number(q.decodeRatio) < FONT_DECODE_MIN) {
        job.progress.quizzesSkipped++;
        this.logLine(job, { ev: 'quiz-font-abort', kid: node.kid, num: where, src: 'cache', need: q.need, mapped: q.mapped, ratio: q.decodeRatio });
        return { k: 'quiz-font-abort', src: 'cache', ratio: q.decodeRatio };
      }
      // 题干/选项里有识别不出的图片（Ω、μ、数值…）：文字缺单位，模型会算错。不答题、不交卷。
      if (Number(q.imgUnresolved) > 0) {
        job.progress.quizzesSkipped++;
        this.logLine(job, { ev: 'quiz-stem-img-abort', kid: node.kid, num: where, src: 'cache', total: q.imgTotal, resolved: q.imgResolved, unresolved: q.imgUnresolved, issues: imageIssues(q) });
        return { k: 'quiz-stem-img-abort', src: 'cache', unresolved: q.imgUnresolved,issues:imageIssues(q) };
      }
      // 抓题后才知道字体指纹/解码率：旧缓存（无 fontMd5）或当时字体没解开 → 拒绝复用，
      // 否则会把「题干是乱码时猜的答案」在字体正常后原样提交。
      const cacheUse = answerCacheUsable(cached, q, job.minConfidence);
      if (!cacheUse.ok) {
        job.progress.quizzesSkipped++;
        this.logLine(job, { ev: 'quiz-skip', kid: node.kid, num: where, why: 'cached-' + cacheUse.why, cacheMin: cacheUse.cacheMin });
        return { k: 'quiz-low-confidence', min: cacheUse.cacheMin,issues:cached.reviewIssues||[] };
      }
      // 回填优先按原始乱码文本匹配：旧缓存只有解码文本，用本次抓取的 items 补 rawTexts
      const answers = attachRawTexts(cached.answers, q.items || []);
      if(job.stopRequested)return {k:'stopped'};
      const fill = await fillQuiz(page, answers, ctx, q.fingerprint);
      if(job.stopRequested)return {k:'stopped'};
      const g = await this.quizSubmitGate(job, ctx, page, node, where, q.items || [], answers, fill, q.fingerprint);
      if (!g.ok) {
        this.logLine(job, { ev: 'quiz-blank-abort', kid: node.kid, num: where, src: 'cache', blanks: g.blanks, saved: g.saved });
        return { k: 'quiz-blank-abort', src: 'cache', blanks: g.blanks, saved: g.saved };
      }
      const sub = await this.sendQuiz(job,ctx,page,key,q.fingerprint,answers);
      this.recordQuizReview(job,sub);
      if (sub.ok) job.progress.quizzesSolved++;
      else job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-submit', kid: node.kid, num: where, ok: sub.ok, src: 'cache' });
      return { k: 'quiz', ok: sub.ok, src: 'cache' };
    }
    if (policy !== 'auto') return { k: 'quiz-skip' };
    if (!(await this.ensureLlm())) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-skip', kid: node.kid, num: where, why: 'no-llm' });
      return { k: 'quiz-no-llm' };
    }

    const q = await grab();
    if (!q.ok) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-fetch-fail', kid: node.kid, num: where, why: q.reason });
      return { k: 'quiz-fetch', q: q.reason };
    }
    if (job.stopRequested) return {k:'stopped'};
    if (!q.fingerprint) {
      job.progress.quizzesSkipped++;
      job.progress.quizzesUnverified++;
      return {k:'quiz-fetch',q:'invalid-paper'};
    }
    if (!q.alreadySubmitted&&quizConfirmed(this.store,key,q.fingerprint))return priorQuiz(job,key)
    if (q.alreadySubmitted) {
      // 已交但没拿到分（目录里还挂着）：页面上有「修改答案」就去重做页再答一次
      const redo = await this.tryQuizReedit(job, ctx, page, node, where, key);
      if (redo) return redo;
      this.logLine(job,{ev:'quiz-prior-record',kid:node.kid,num:where})
      return priorQuiz(job,key);
    }
    if (q.fontFound && Number(q.decodeRatio) < FONT_DECODE_MIN) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-font-abort', kid: node.kid, num: where, src: 'llm', need: q.need, mapped: q.mapped, ratio: q.decodeRatio });
      return { k: 'quiz-font-abort', src: 'llm', ratio: q.decodeRatio };
    }
    // 题干/选项里有识别不出的图片（Ω、μ、数值…）：缺单位的题干会让模型算出错误答案，宁可跳过。
    if (Number(q.imgUnresolved) > 0) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-stem-img-abort', kid: node.kid, num: where, src: 'llm', total: q.imgTotal, resolved: q.imgResolved, unresolved: q.imgUnresolved, issues: imageIssues(q) });
      return { k: 'quiz-stem-img-abort', src: 'llm', unresolved: q.imgUnresolved,issues:imageIssues(q) };
    }
    let solved;
    // 缓存复用前提：门限不高于生成缓存时的门限，且字体指纹/解码覆盖率一致（旧缓存缺这些字段 → 重解）。
    const cache = answerCacheUsable(cached, q, job.minConfidence);
    if (cache.ok) {
      solved = { ok: true, plan: cached.answers, answers: cached.answers, diagramVerified:cached.diagramVerified===true, gate: cached.gate || { ok: false, min: cache.cacheMin, low: [] } };
      this.logLine(job, { ev: 'quiz-cache-hit', kid: node.kid, num: where, fontMd5: String(q.md5 || '').slice(0, 8), ratio: q.decodeRatio });
    } else {
      if (cached) this.logLine(job, { ev: 'quiz-cache-invalid', kid: node.kid, num: where, why: cache.why });
      this.logLine(job, { ev: 'quiz-solve', kid: node.kid, num: where, items: (q.items || []).length, model: (this.llm.route && this.llm.route.model) || '' });
      solved = await solveQuiz({
        llm: this.llm,
        signal: job.controller?.signal,
        log: (o) => this.logLine(job, o),
        course: job.course,
        kid: node.kid,
        items: q.items || [],
        extra: { node: node.name, title: q.title },
        minConfidence: job.minConfidence,
      });
    }
    if (!solved || !solved.ok) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-solve-fail', kid: node.kid, num: where, err: truncate((solved && solved.error) || '', 200) });
      return { k: 'quiz-solve-fail' };
    }
    // 回填按「原始乱码文本」匹配才可靠：旧缓存只有解码文本，这里用本次抓取的 items 补上 rawTexts（已在缓存里的原样保留）。
    const answers = attachRawTexts(solved.plan || solved.answers || [], q.items || []);
    const gate = solved.gate || { ok: false, min: null, low: [] };
    if(gate.diagramIssues?.length){
      job.progress.quizzesSkipped++
      this.logLine(job,{ev:'quiz-diagram-review',issues:gate.diagramIssues})
      return {k:'quiz-stem-img-abort',issues:gate.diagramIssues,unresolved:gate.diagramIssues.length}
    }
    const dropped = Number.isFinite(Number(solved.dropped)) ? Number(solved.dropped) : (gate.low || []).length;
    this.logLine(job, { ev: 'quiz-answer', kid: node.kid, num: where, n: answers.length, min: gate.min, low: gate.low?.length||0, dropped, chunks: solved.chunks || 1 });
    if (!answers.length) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-skip', kid: node.kid, num: where, why: 'no-confident-answer', min: gate.min });
      return { k: 'quiz-low-confidence', min: gate.min,issues:lowIssues(gate) };
    }
    // 只在真正有答案时落缓存；记录本次「请求的门限」，重放时据此判断能不能复用。
    if(job.stopRequested)return {k:'stopped'};
    this.saveAnswer(key, { at: new Date().toISOString(), answers, minConfidence: Number(job.minConfidence), gateMin: gate.min, diagramVerified:solved.diagramVerified===true, reviewIssues:lowIssues(gate), model: (solved.model || ''), fingerprint:q.fingerprint, fontMd5: String(q.md5 || ''), decodeRatio: Number(q.decodeRatio) || 0, fontFound: !!q.fontFound, imgSig: String(q.imgSig || '') });
    if (this.belowThreshold(job, gate, 'quiz')) {
      job.progress.quizzesSkipped++;
      return {k:'quiz-low-confidence',min:gate.min,issues:lowIssues(gate)};
    }
    if (job.dryRun || !job.autoSubmit) {
      job.progress.quizzesSkipped++;
      this.logLine(job, { ev: 'quiz-dry', kid: node.kid, num: where, n:answers.length });
      return { k: 'quiz-dry', min: gate.min, n: answers.length };
    }
    if(job.stopRequested)return {k:'stopped'};
    const fill = await fillQuiz(page, answers, ctx, q.fingerprint);
    if(job.stopRequested)return {k:'stopped'};
    const g = await this.quizSubmitGate(job, ctx, page, node, where, q.items || [], answers, fill, q.fingerprint);
    if (!g.ok) {
      this.logLine(job, { ev: 'quiz-blank-abort', kid: node.kid, num: where, src: 'llm', blanks: g.blanks, saved: g.saved });
      return { k: 'quiz-blank-abort', src: 'llm', blanks: g.blanks, saved: g.saved };
    }
    const sub = await this.sendQuiz(job,ctx,page,key,q.fingerprint,answers);
    this.recordQuizReview(job,sub);
    if (sub.ok) job.progress.quizzesSolved++;
    else job.progress.quizzesSkipped++;
    this.logLine(job, { ev: 'quiz-submit', kid: node.kid, num: where, ok: sub.ok, src: 'llm', n: answers.length, dropped, min: gate.min });
    return { k: 'quiz', ok: sub.ok, src: 'llm', min: gate.min, n: answers.length, dropped };
  }

  /** 新任务可选完整性自动提交，单份审核仅复用指定版本的草稿。 */
  async runWorks(job, ctx, ctrl, acc) {
    if (!ctrl || job.stopRequested) return;
    const approval=job[approvalKey];
    const policy=job.workMode || resolveWorkMode('inherit',job);
    const fullAuto=policy==='auto';
    if (!approval && !(await this.ensureLlm())) {
      job.progress.worksSkipped++;
      job.progress.modelUnavailable=1
      this.logLine(job, { ev: 'works-skip', why: 'no-llm' });
      return;
    }
    const log = (o) => this.logLine(job, o);
    let listed = null;
    for (let attempt = 0; attempt < 2 && !listed && !job.stopRequested; attempt++) {
      const r = await listWorks(ctrl, job.course, ctx, {
        attempts: 2,
        waitMs: attempt ? 6000 : 9000,
        polls: 4,
        pollMs: 1500,
      }).catch(e=>{if(e?.cxStop)throw e;return {ok:false,reason:e.message}})
      if(ctx.shouldStop?.())return
      if(r?.reason==='captcha'||r?.reason==='verify')this.fatalStop(job,'HUMAN_VERIFICATION','作业列表需要本人确认')
      if(r?.reason==='login')this.fatalStop(job,'LOGIN_REQUIRED','作业列表登录状态已失效')
      if(r?.reason==='wrong-course')this.fatalStop(job,'COURSE_SCOPE','作业列表与当前课程不符')
      if (r && r.ok) listed = r;
      else {
        this.logLine(job, { ev: 'works-list-retry', attempt: attempt + 1, reason: truncate((r && r.reason) || '', 160) });
        if(attempt===0)await sleepUnless(1500,ctx.shouldStop);
      }
    }
    if (job.stopRequested)return;
    if (!listed) {
      job.progress.workListFailed=1
      job.progress.worksFailed++;
      this.logLine(job, { ev: 'works-list-fail' });
      return;
    }
    if(listed.partial){
      job.progress.workListPartial=1
      this.logLine(job,{ev:'work-list-partial',pages:listed.pages})
      if(approval){job.progress.worksSkipped++;job.error='作业列表不完整，已停止审核提交。';return}
    }
    const items = Array.isArray(listed.items) ? listed.items : [];
    const observed=listed.partial?0:observeWorkList(this.store,job.account,job.course,listed.observations||items);
    if(observed)log({ev:'work-platform-check',matched:observed});
    let pending = items.filter(workAvailable);
    const identity = w=>assignmentKey(w.url,job.course)
    const closed=new Set(items.filter(w=>!workAvailable(w)).map(identity))
    pending = [...new Map(distinctWorks(pending).filter(w=>identity(w)&&!closed.has(identity(w)))
      .map(w=>[identity(w),w])).values()];
    if(approval){
      const same=w=>reportId(digest(job.account),job.course,w)===approval.id;
      pending=pending.filter(same);
      const observedRows=(listed.observations||items).filter(same);
      if(pending.length!==1||!observedRows.length||observedRows.some(w=>!workAvailable(w)||!/^(未交|未完成|未提交)$/.test(w.status))){
        job.progress.worksSkipped++;
        job.error='列表中无法唯一确认审核的作业仍可提交，未执行回填，请先核对平台状态。';
        log({ev:'work-approval-blocked',reason:'not-pending'});
        return;
      }
    }
    // A held assignment cannot consume the single allowed place in the
    // queue and starve later, unrelated homework.
    pending=pending.filter(w=>{
      if(!workLocked(this.store,job.account,job.course,w))return true
      job.progress.worksSkipped++
      job.progress.worksHeld=(job.progress.worksHeld||0)+1
      log({ev:'work-held',reason:'previous-attempt'})
      return false
    })
    if (job.workLimit > 0) pending = pending.slice(0, job.workLimit);
    job.progress.worksChecked=1;
    job.progress.worksPlanned = pending.length;
    this.logLine(job, {
      ev: 'works-list',
      total: items.length,
      pending: pending.length,
      states:items.slice(0,5).map(w=>w.status||''),
    });
    const create=acc && this.hub?.openTaskPage
      ? async()=> (await this.hub.openTaskPage(acc,{newWindow:false,spoof:'',width:0})).page : null;
    for (const w of pending) {
      if (ctx.shouldStop?.()||job.stopRequested) break;
      const url = w.url || '';
      if(workLocked(this.store,job.account,job.course,w)){
        job.progress.worksSkipped++
        this.logLine(job,{ev:'work-held',reason:'previous-attempt'})
        continue
      }
      const report=startReport(this.store,job,w);
      let keepNewerRevision=false;
      const row=report.row;
      if(listed.partial)row.platform='待核实'
      // Keep the stored plan on early failure, including a previous failed
      // navigation. Do not mutate the saved version while we check it.
      if(approval&&report.previous){
        for(const name of ['draft','low','count','signature','savedAt','binding','reused']){
          if(report.previous[name]!==undefined)row[name]=report.previous[name];
        }
      }
      const record=(status,reason)=>Object.assign(row,{status,reason});
      log({ev:'work-start',ref:row.id.slice(0,10)});
      const owned=new Set();
      let preserve=null;
      try {
        if(fullAuto && (!/^(未交|未完成|未提交)$/.test(w.status)||row.previousAttempt||report.previous?.status==='confirmed')){
          job.progress.worksSkipped++;
          record('skipped','状态不明确或此前已有提交，请在原网页核对。未自动重交。');
          continue;
        }
        const opened=await openForWork({ctrl,create,ctx,course:job.course,url,owned});
        if (job.stopRequested) break;
        if (!opened?.ok) {
          job.progress.worksFailed++;
          if(opened?.reason==='captcha'){
            preserve=opened.page
            this.fatalStop(job,'HUMAN_VERIFICATION','作业页需要本人验证，请在原窗口核对。')
          }
          record('failed',opened?.reason==='navigation-timeout'?'打开作业超时，未能恢复':
            opened?.reason==='captcha'?'网页要求验证码，请在原网页处理':'未能确认作业页面或课程，请从课程列表检查');
          log({ev:'work-open-fail',reason:opened?.reason});
          continue;
        }
        const page=opened.page;
        const f=await fetchWork(page,ctx);
        if (job.stopRequested) break;
        if (!f?.ok) {
          job.progress.worksFailed++;
          record('failed','未读取到题目，请检查登录状态和作业页');
          log({ev:'work-fetch-fail',reason:f?.reason});
          continue;
        }
        if(f.viewMode){
          job.progress.worksSkipped++;
          record('skipped','作业已只读，未重复提交');
          log({ev:'work-skip',why:'read-only'});continue;
        }
        const problem=workReadIssue(f);
        if(problem){
          job.progress.worksSkipped++;
          job.progress.worksUnreadable++;
          const eligible=approval?[]:partialItems(f)
          if(eligible.length&&eligible.length<f.items.length&&this.llm?.ready&&!ctx.shouldStop()){
            const result=await solveWithDraft({report,job,work:w,f,llm:this.llm,log,eligible})
            if(result?.answered)record('draft',problem+'。已存可核实的 '+result.answered+' 题，未回填或提交。')
            else record('skipped',problem)
          }else record('skipped',problem)
          log({ev:'work-unreadable',reason:problem,readable:eligible.length});
          continue;
        }
        const wit=f.items;
        log({ev:'work-fetch',items:wit.length});
        let answers
        if(approval){
          const current=reviewDraft(this.store,job.account,approval.id,approval.at);
          if(!current.canSubmit||current.reviewToken!==approval.reviewToken){
            keepNewerRevision=true;
            job.progress.worksSkipped++;
            record('skipped','审核后草稿或状态发生变化，未提交。');
            continue;
          }
          const match=await matchApprovedDraft({row:current.row,account:job.account,course:job.course,
            work:w,f,llm:this.llm,threshold:job.minConfidence});
          if(!match.ok||match.plan?.length!==wit.length){
            job.progress.worksSkipped++;
            record('skipped',match.reason||'草稿与当前题目不一致，请重新生成草稿。');
            log({ev:'work-approval-blocked',reason:'paper-mismatch'});
            continue;
          }
          answers=match.plan;
          log({ev:'work-approved',n:answers.length});
        }else{
          const solved=await solveWithDraft({report,job,work:w,f,llm:this.llm,log});
          if(job.stopRequested)break;
          if(!solved?.ok){
            job.progress.worksFailed++;
            record('failed','模型未返回可用答案，请检查模型连接和题目内容');
            log({ev:'work-solve-fail',err:'no-usable-answer'});
            continue;
          }
          const {gate,low}=solved;
          answers=completePlan(row.draft,wit);
          const rejected=answers.length===wit.length?[]:wit.flatMap((q,i)=>{
            const a=row.draft?.[i]?.answer
            if(completePlan([{...row.draft?.[i],i:0,answer:a?{...a,i:0}:null}],[{...q,i:0}]).length)return []
            return [{number:i+1,code:!a?'missing-answer':(q.inputs>1||q.editors>1)?'blank-layout':'invalid-answer',
              inputs:q.inputs??0,editors:q.editors??0}]
          })
          log({ev:'work-answer',n:answers.length,generated:solved.answered,issues:rejected.slice(0,24),min:gate.min,low:low.length,mode:policy});
          const incomplete=answers.length!==wit.length;
          const below=!fullAuto&&this.belowThreshold(job,gate,'work');
          if(incomplete || (!fullAuto && (below||low.length))){
            job.progress.worksSkipped++;
            record('draft',incomplete?(rejected.length?'第 '+rejected.slice(0,8).map(x=>x.number).join('、')+' 题作答与控件未能匹配':'部分题目缺少有效答案')+'，已保留本地草稿，未提交。':
              low.length+' 题需复核，已保留本地草稿，未回填或提交');
            log({ev:'work-skip',why:incomplete?'incomplete':'no-confident-answer',min:gate.min,review:low});
            continue;
          }
          if(listed.partial){
            job.progress.worksSkipped++
            record('draft','列表未完整核实，仅存草稿，未回填或提交')
            continue
          }
          if(policy==='review'||policy==='preview'){
            job.progress.worksSkipped++;
            record('draft',policy==='review'?'全部题目已有答案，等待你审核后提交。':
              job.dryRun?'演练完成，已保存本地草稿':'自动提交已关闭，已保存本地草稿');
            log({ev:'work-dry',count:answers.length,mode:policy});continue;
          }
        }
        if(job.stopRequested)break;
        // This authorization is local to this paper. Never relax quiz gates.
        const workJob={
          get stopRequested(){return job.stopRequested},
          autoSubmit:!!approval||fullAuto||job.autoSubmit,
          dryRun:!approval&&!fullAuto&&job.dryRun,
          maxBlanks:0,submissionAttempts:job.submissionAttempts??=new Set()
        };
        const filled=await fillWork(page,answers,ctx,f.fingerprint);
        if (filled && Array.isArray(filled.unverified) && filled.unverified.length) {
          this.logLine(job, {
            ev: 'work-fill-unverified',
            expected: filled.expected,
            answered: filled.answered,
            retried: filled.retried,
            retriedFixed: filled.retriedFixed,
            blockedQuestions:filled.unverified.length,
            affected:filled.affected?.map(i=>i+1)??null,
            unverified: (filled.affected?.length?filled.affected:filled.unverified).slice(0, 15),
            issues: (filled.issues||[]).slice(0,24),
          });
        }
        if(job.stopRequested)break;
        const blanks = await countBlanks(page);
        // 重要：空题太多就不要交——交了只会拿低分，还浪费作业次数。
        // 默认 maxBlanks = 0：只要还有空题就放弃提交，改为保存草稿并留日志（用户可手动补交）。
        const maxBlanks=0;
        const review=workReview({job:workJob,filled,blanks,total:wit.length});
        if(review==='stopped'||review==='preview')break;
        if(review==='unverified'||review==='unknown'){
          countWorkReview(job.progress,wit.length,filled?.affected?.length?filled.affected:filled?.unverified);
          job.progress.worksSkipped++;
          const detail=filled?.issues?.filter(x=>x.code!=='missing')||[];
          const summary=detail.length?outcome({stage:'answer-changed',issues:detail}):
            filled?.reason==='paper-changed'?'试卷已变化，未提交':'无法核实题目、回填或空题，未提交';
          record('skipped',summary);
          const draft = review==='unknown' || filled?.mismatch?.length || !filled?.verified ? null:await saveWorkDraft(page, ctx, f.fingerprint).catch((e) => ({ ok: false, err: String((e && e.message) || e) }));
          this.logLine(job, {
            ev: 'work-blank-unknown',
            reason:review,
            draftSaved: !!(draft && draft.ok),
          });
          continue;
        }
        this.logLine(job, { ev: 'work-blanks', total: blanks.total, blanks: blanks.blanks, byType: blanks.byType || {}, ids: blanks.ids || [] });
        if (review==='blank') {
          job.progress.worksSkipped++;
          record('skipped','还有空题，请对照本地草稿在原网页核对');
          const skipped = await saveWorkDraft(page, ctx, f.fingerprint);
          this.logLine(job, {
            ev: 'work-blank-abort',
            blanks: blanks.blanks,
            total: blanks.total,
            byType: blanks.byType || {},
            maxBlanks,
            draftSaved: !!(skipped && skipped.ok),
          });
          continue;
        }
        if(approval && reviewDraft(this.store,job.account,approval.id,approval.at).reviewToken!==approval.reviewToken){
          keepNewerRevision=true;
          job.progress.worksSkipped++;
          record('skipped','原草稿记录已改变，已停止提交。');
          continue;
        }
        record('unknown','提交结果待核对，请先检查平台记录');
        report.save();
        if(this.store.flush?.()===false){
          job.progress.worksFailed++;
          record('failed','无法保存提交状态，已停止交卷，请检查本机存储。');
          continue;
        }
        const sent=await submitOnce(workJob,'work:'+identity(w),()=>submitWork(page,ctx,f.fingerprint,answers));
        const verdict=!job.stopRequested && (sent.ok||sent.unconfirmed||sent.stage==='rejected')
          ? await readBack({create,ctx,course:job.course,work:w,enc:listed.enc}) : 'unavailable';
        const sub=reconcile(sent,verdict);
        if(['confirmed','pending','conflict'].includes(verdict)){
          row.platform=verdict==='confirmed'?'已交':verdict==='pending'?'未交':'待核实';
          row.observedAt=new Date().toISOString();
        }else if(sent.ok||sent.unconfirmed){
          delete row.platform;
          delete row.observedAt;
        }
        if(sub.ok)delete row.previousAttempt;
        if(sub.unconfirmed||sub.stage==='verify')preserve=page;
        record(sub.ok?'confirmed':sub.unconfirmed?'unknown':
          ['paper-changed','answer-changed'].includes(sub.stage)||sub.duplicate||sub.stopped?'skipped':'failed',outcome(sub,verdict));
        if (sub.ok) job.progress.worksSolved++;
        else if(sub.unconfirmed)job.progress.worksUnconfirmed=(job.progress.worksUnconfirmed||0)+1;
        else if(['paper-changed','answer-changed'].includes(sub.stage)){
          countWorkReview(job.progress,wit.length,sub.issues?.map(x=>x.number-1));
          job.progress.worksSkipped++;
        }
        else if(sub.stopped||sub.duplicate)job.progress.worksSkipped++;
        else job.progress.worksFailed++;
        log({ev:'work-submit',ok:!!sub.ok,stage:sub.stage,sourceStage:sent.stage,verdict,answered:filled.answered,
          phase:sent.phase,issues:sent.issues});
        if (w !== pending.at(-1)) await sleepUnless(randInt(2500,5000),()=>job.stopRequested);
      } catch (e) {
        if(job.stopRequested)break;
        if(e?.cxStop&&!job.stopRequested)this.fatalStop(job,e.cxStop,'作业保护，已暂停')
        job.progress.worksFailed++;
        if(row.status!=='unknown')record('failed',navigationError(e)?'浏览器导航超时或断开，请检查网页':'作业处理异常，请在学习通核对后再继续');
        log({ev:'work-error',err:row.reason});
      } finally {
        if(job.stopRequested && ['skipped','draft'].includes(row.status))row.reason=job.stopReason==='HUMAN_VERIFICATION'?'请在原网页完成人工验证':'任务已停止';
        for(const tab of owned)await releaseTaskPage(tab,tab===preserve||protectTab(job)||row.status==='unknown',log)
        if(!keepNewerRevision)report.save();
        if(approval||row.status==='confirmed'||row.status==='unknown')this.store.flush?.();
        if(row.status==='draft'&&row.count)job.progress.worksDrafted++;
        const {id,title,status,at,reason,low,count,reused}=row;
        job.workRecent=[{id,title,status,at,reason,low,count,reused},...(job.workRecent||[])].slice(0,100);
        log({ev:'work-result',ref:id.slice(0,10),status,reason,review:low,reused});
      }
    }
  }
}

/** 扫描课程：目录 + 逐节点卡片附件（不做任何计点动作） */
export async function scanCourse({ hub, store, python, account, course, concurrency = 2, limit = 0, taskWindow = false, log = () => {}, onProgress = null, shouldStop = null, checkHuman = null, preservePage = null }) {
  const ctx = makeCtx({ store, python });
  ctx.log = (o) => log(o);
  ctx.shouldStop = shouldStop;
  ctx.checkHuman = checkHuman;
  const cancelled = () => { if (shouldStop?.()) throw new Error('扫描已停止'); };
  cancelled();
  const acc = store.get('accounts', {})[account] || { name: account, port: 9422 };
  const { page: ctrl } = await hub.ensurePage(acc);
  // 先确认登录态：未登录时 readCatalog 只会含糊地报「读取目录失败」，还会白等 5 轮。
  // 注意：导航中 evaluate 偶尔失败（execution context destroyed），此时 probeLogin 会返回
  // loggedIn:false 的兜底值——不能据此判定「未登录」，多试几次、只有真的停在登录页才算。
  let pre = null;
  for (let i = 0; i < 3; i += 1) {
    cancelled();
    pre = await ctrl
      .goto('https://i.chaoxing.com/base', { waitMs: 6000 })
      .then(() => ctx.shouldStop?.() ? null : probeLogin(ctrl))
      .catch(() => null);
    if (pre && pre.ok) break;
    await sleepUnless(900, shouldStop);
  }
  cancelled();
  const preHref = String((pre && pre.href) || '');
  const onLoginPage = !!(pre && pre.onLoginPage && /passport\d?\.chaoxing\.com|\/login/i.test(preHref));
  log({ ev: 'scan-login', href: truncate(preHref, 120), loggedIn: !onLoginPage, probed: !!(pre && pre.ok) });
  if (onLoginPage) {
    await bringToFront(ctrl);
    throw new Error('还没有登录学习通：请点面板「登录」（或 chaoxing_account login），在弹出的 Edge 窗口扫码，登录后再点「扫描」。');
  }
  const resolved = await resolveCourse(ctrl, course, ctx);
  cancelled();
  const c = { ...course, ...resolved };
  const catalog = await readCatalog(ctrl, c, ctx, {requireScope:true});
  cancelled();
  const totalPoints = catalog.reduce((a, r) => a + r.points, 0);
  const pendingAll = catalog.filter((r) => !r.done && (r.points > 0 || r.quiz));
  const pending = limit > 0 ? pendingAll.slice(0, limit) : pendingAll;
  uniqueRows(pending)
  let stopped=false, completed=0
  const byId=new Map()
  const stop=()=>stopped||!!shouldStop?.()
  ctx.shouldStop=stop
  await dispatchNodes({
    queue:pending,width:clamp(concurrency,1,3),want:()=>true,stopped:stop,
    run:async node=>{
      let page,protectedPage=false
      try{
        page=(await hub.openTaskPage(acc,{newWindow:!!taskWindow})).page
        if(stop())return
        const args=await discoverCards(page,c,node.kid,ctx)
        if(stop())return
        byId.set(node.kid,{...node,attachments:args.cards.flatMap(card=>card.list.map(a=>({...a,card:card.num}))),
          scanError:args.error||args.gaps?.[0]?.reason||(args.cards.length?'':args.probes[0]?.reason||'unavailable')})
      }catch(e){
        if(e?.cxStop){stopped=true;protectedPage=true;throw e}
        if(!stop())byId.set(node.kid,{...node,attachments:[],scanError:truncate(e.message,120)})
      }finally{await releaseTaskPage(page,protectedPage||preservePage?.(),log)}
    },
    settled:node=>{
      if(stop()||!byId.has(node.kid))return
      log({ev:'scan-node',done:++completed,total:pending.length})
      onProgress?.(completed,pending.length)
    }
  })
  stopped=stop()
  const nodes=pending.map(r=>byId.get(r.kid)).filter(Boolean)
  const truncated = pendingAll.length > pending.length || stopped;
  const scan = {
    at: new Date().toISOString(),
    account,
    course: c,
    totalPoints,
    pendingPoints: totalPoints,
    nodeCount: catalog.length,
    pendingCount: pendingAll.length,
    scannedCount: nodes.length,
    truncated,
    partial: stopped || nodes.some(n=>!!n.scanError),
    catalog,
    nodes,
  };
  if (stopped || shouldStop?.()) return {...scan, partial:true, truncated:true};
  const scans=store.get('scans', {})
  scans[slot(scans,account,c)] = scan;
  store.touch();
  return scan;
}
