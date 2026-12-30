import {createVisionFiles} from './lib/host-images.mjs'
import { applyPanel } from './lib/panel.mjs';
import { createTaskCache } from './lib/task-cache.mjs';
// DSH 宿主插件入口：注册学习通工具，串起账号/浏览器/后台任务/模型作答/全自动托管。
import { Store, paths, ensureDir } from './lib/paths.mjs';
import { AccountHub } from './lib/browser.mjs';
import { Engine } from './lib/engine.mjs';
import { pythonPath } from './lib/python.mjs';
import { check as pydepsCheck, ensure as pydepsEnsure, status as pydepsStatus, warm as pydepsWarm } from './lib/pydeps.mjs';
import { createToolDefinitions } from './lib/tools.mjs';
import { LlmClient } from './lib/llm.mjs';
import { Autopilot } from './lib/autopilot.mjs';
import { registerChaoxingCommands } from './lib/commands.mjs';
import { startUiBridge } from './lib/uibridge.mjs';
import { requireInteractivePage } from './lib/guard.mjs';
import { TempCleaner } from './lib/cleanup.mjs';

export const name = 'chaoxing-assistant';
export const inject = ['tools'];

export function apply(ctx, config = {}) {
  if (config && typeof config.dataDir === 'string' && config.dataDir.trim()) {
    process.env.CHAOXING_DATA_DIR = config.dataDir.trim();
  }
  const p = paths();
  ensureDir(p.base);
  const store = new Store(p.stateFile,{exclusive:true});
  const hub = new AccountHub(store);
  const logs = (ch) => (o) => store.pushLog(ch, o);

  // 宿主 LLM 服务（可选）：拿不到就降级为“不自动做题”，刷课/文档不受影响
  const visionFiles=createVisionFiles({ctx,base:p.base,busy:()=>!!deps?.taskCache?.status().running||!!deps?.examRunning?.()||!!deps?.visionBusy?.()})
  let llm = null;
  try {
    const svc = typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm;
    if (svc && store.canRun()) {
      llm = new LlmClient({
        ctx,visionFiles,
        log: logs('llm'),
        provider: config.llm && config.llm.provider,
        model: config.llm && config.llm.model,
        reasoningEffort: config.llm && config.llm.reasoningEffort,
      });
      // 预热路由（路由解析可能是异步的；不阻塞 apply）
      Promise.resolve(llm.ensureReady()).then((ok) => {
        if (ok) store.pushLog('llm', { ev: 'ready', route: llm.route });
        else store.pushLog('llm', { ev: 'unavailable', reason: 'no provider/model route' });
      }).catch(() => {});
    }
  } catch {
    llm = null;
  }

  const py = pythonPath(config.python);
  // OCR 依赖：别的电脑上没有 ddddocr/rapidocr_onnxruntime 时，章节测验会 quiz-font-abort。
  // 这里只做后台探测 + 暴露安装入口；真正装包发生在第一次需要 OCR 时（或在面板点「安装依赖」）。
  const pyCfg = config.pythonDeps || {};
  if (pyCfg.autoInstall === false) process.env.CHAOXING_PYDEPS_AUTO = '0';
  const pyDepsLog = logs('py');
  const pydeps = {
    status: pydepsStatus,
    check: (o = {}) => pydepsCheck({ explicit: config.python, log: pyDepsLog, ...o }),
    ensure: (o = {}) => pydepsEnsure({ explicit: config.python, log: pyDepsLog, ...o }),
  };
  if(store.canRun())pydepsWarm({ explicit: config.python, log: pyDepsLog });
  const engine = new Engine({ hub, store, python: py, llm });
  const autopilot = new Autopilot({
    store,
    hub,
    engine,
    llm,
    paths,
    log: logs('auto'),
    config: config.auto || {},
  });

  // deps.python 给手动工具（quiz_fetch/work_fetch）用：旧版漏传，exam 路径会退化成扫描运行时的自带
  // python，那个解释器常常没装 rapidocr，导致手动抓题永远乱码。
  const deps = { store, hub, engine, llm,visionFiles, autopilot, paths, config, python: py, pydeps };
  engine.onProtect = reason => autopilot.requireManualRestart(reason);
  deps.checkHuman = async page => {
    try { await requireInteractivePage(page); }
    catch (e) { autopilot.requireManualRestart(e.cxStop || 'PAGE_UNVERIFIED'); throw e; }
  };
  // 临时数据清理：用户点「停止」立即清；没点停止则超过 24 小时由后台扫描自动清。
  // 只清任务日志/验证码/截图/临时文件，不碰登录态、字体和 state.json 里的账号/课程/答案。
  const tempCleaner = new TempCleaner({ deps, config, log: logs('cleanup') });
  deps.cleanup = tempCleaner;
  const taskCache = createTaskCache({
    base: p.base, config,
    busy: () => autopilot.running || tempCleaner._hasLiveJobs() || !!deps.uiBridge?.isBusy(),
    report: (summary) => store.pushLog('cleanup', { ev: 'task-finished', ...summary }),
  });
  deps.taskCache = taskCache;
  engine.taskCache = taskCache;
  if(store.canRun())tempCleaner.start();
  const disposers = [];

  // 右侧栏面板与工具共用同一套操作：注册 /chaoxing 命令
  try {
    disposers.push(registerChaoxingCommands(ctx, deps, config));
  } catch (e) {
    store.pushLog('command', { ev: 'register-failed', err: String((e && e.message) || e) });
  }

  try {
    for (const tool of createToolDefinitions(deps)) {
      disposers.push((ctx.tools || ctx.get('tools')).register(tool));
    }
  } catch (e) {
    taskCache.close();tempCleaner.dispose();visionFiles.close();
    store.dispose();
    for (const d of disposers.reverse()) {
      try {
        d();
      } catch {
        /* ignore */
      }
    }
    throw e;
  }

  // 同源认证通道复用原任务处理器。旧脚本可按需启用本机桥。
  let uiBridge = null;
  try {
    // v2.2.2：面板优先走 DSH 自己的同源路由（dsh-app://app/chaoxing/*）。
    // 旧版只有 127.0.0.1:9483 一条路，而桌面端渲染进程的 Origin 是 dsh-app://app，
    // 被桥的 CORS 白名单 403 掉 → 面板永远「未连接」、按钮点了没反应。
    uiBridge = startUiBridge({ deps, config, log: logs('ui') });
    deps.uiBridge = uiBridge;
    // webServer 是宿主里后注册的兄弟插件，启动这一刻通常拿不到；
    // ctx.inject 会在服务就绪（以及被替换）时回调，把同源路由接上去。
    try {
      if (config.legacyBridge !== false && ctx && typeof ctx.inject === 'function') {
        ctx.inject(['webServer'], (webCtx) => {
          try {
            uiBridge?.attachWebServer(webCtx?.webServer);
          } catch (e) {
            store.pushLog('ui', { ev: 'ui-route-fail', err: String((e && e.message) || e).slice(0, 200) });
          }
        });
      }
    } catch (e) {
      store.pushLog('ui', { ev: 'ui-inject-fail', err: String((e && e.message) || e).slice(0, 200) });
    }
    disposers.push(() => {
      try {
        uiBridge.close();
      } catch {
        /* ignore */
      }
    });
  } catch (e) {
    store.pushLog('ui', { ev: 'bridge-fail', err: String((e && e.message) || e) });
  }

  // 旧任务和新面板共享插件的启动、忙碌状态与卸载流程。
  try {
    disposers.push(applyPanel(ctx, config, deps));
  } catch (error) {
    taskCache.close(); tempCleaner.dispose();visionFiles.close();
    for (const off of disposers.reverse()) { try { off?.(); } catch {} }
    store.dispose?.();
    throw error;
  }

  // 启动语义（v1.5.0，按用户要求）：
  //  - 默认「不自启动」：插件启用（DSH 启动）时什么都不跑，必须用户点「开始」或调用
  //    chaoxing_auto start / 「/chaoxing auto」才开始；
  //  - 只有 config.autoStart === true 时才启用下面的自启动 + 重试逻辑（保留给需要的人手动打开）；
  //  - 面板「停止」= 硬停止：终止当前任务 + 清空队列，之后不会自动恢复（autoResumeMinutes 默认 0）；
  //  - 一轮跑完后默认也不自动重新扫描（autoRepeatMinutes 默认 0）。
  let autoTimer = null;
  let autoRetryTimer = null;
  let autoKeepAliveTimer = null;
  const autoCfg = config.auto || {};
  const autoEnabled = config.autoStart === true && store.canRun();
  const keepAliveMs = Math.max(15000, Number(config.autoKeepAliveMs || 45000));
  const resumeDelayMs = Math.max(0, Number(config.autoResumeMinutes ?? 0) * 60000);
  const repeatDelayMs = Math.max(0, Number(config.autoRepeatMinutes ?? 0) * 60000);
  const autoState = { last: '', stoppedAt: 0, doneAt: 0, errorAt: 0, failures: 0 };

  const autoOpts = () => ({
    automatic: true,
    resume: true,
    account: config.autoAccount || autoCfg.account || 'default',
    courses: autoCfg.courses || [],
    concurrency: autoCfg.concurrency,
    maxMinutes: autoCfg.maxMinutes,
    kinds: autoCfg.kinds,
    solveQuizzes: autoCfg.solveQuizzes !== false,
    solveWorks: autoCfg.solveWorks !== false,
    minConfidence: autoCfg.minConfidence,
    autoSubmit: autoCfg.autoSubmit !== false,
    dryRun: !!autoCfg.dryRun,
    worksOnly: !!autoCfg.worksOnly,
    loginWaitMinutes: autoCfg.loginWaitMinutes,
    scanLimit: autoCfg.scanLimit,
    startUrl: autoCfg.startUrl,
  });

  const retryAuto = (attempt, err) => {
    if (closed) return;
    const msg = String((err && err.message) || err);
    store.pushLog('auto', { ev: 'autostart-fail', attempt, err: msg });
    if (attempt >= 3) {
      store.pushLog('auto', { ev: 'autostart-giveup', err: msg });
      return;
    }
    autoRetryTimer = setTimeout(() => startAuto(attempt + 1), attempt * 8000);
    autoRetryTimer.unref?.();
  };

  const startAuto = (attempt = 1, why = 'enable') => {
    if (closed || !autoEnabled || !store.canRun()) return;
    if (!autopilot) {
      store.pushLog('auto', { ev: 'autostart-skip', why: 'no-autopilot' });
      return;
    }
    if (autopilot.snapshot({ logLines: 0 }).manualRestartRequired || tempCleaner._hasLiveJobs() || taskCache.busy()) return;
    const cur = autopilot.phase;
    if (cur && cur !== 'idle' && cur !== 'stopped' && cur !== 'done' && cur !== 'error') {
      store.pushLog('auto', { ev: 'autostart-skip', why: 'already-running', phase: cur });
      return;
    }
    try {
      Promise.resolve(autopilot.start(autoOpts(), why)).then(snap => {
        if (closed || snap?.manualRestartRequired) return;
        autoState.failures = 0;
        store.pushLog('auto', { ev: 'autostart-ok', attempt, why, account: config.autoAccount || autoCfg.account || 'default', resumed: !!snap?.resumed });
      }).catch(e => retryAuto(attempt, e));
    } catch (e) {
      retryAuto(attempt, e);
    }
  };

  // keep-alive 看门狗（仅在 autoStart === true 时启用）：空闲自动拉起、报错 60s 重试；
  // 暂停后的自动继续 / 完成后的自动重扫默认关闭（对应配置为 0）。
  const keepAlive = (why = 'keep-alive') => {
    if (closed || !autoEnabled || !autopilot || !store.canRun()) return;
    let snap;
    try {
      snap = autopilot.snapshot({ logLines: 0 });
    } catch {
      snap = { phase: 'idle' };
    }
    if (snap.manualRestartRequired) return;
    const phase = String((snap && snap.phase) || 'idle');
    const now = Date.now();
    if (phase !== autoState.last) {
      if (phase === 'stopped') autoState.stoppedAt = now;
      if (phase === 'done') autoState.doneAt = now;
      if (phase === 'error') autoState.errorAt = now;
      autoState.last = phase;
    }
    if (phase === 'idle' || phase === 'error') {
      const since = phase === 'error' ? now - autoState.errorAt : Infinity;
      if (phase === 'idle' || since >= 60000) startAuto(1, why);
      return;
    }
    if (phase === 'done') {
      if (repeatDelayMs > 0 && now - autoState.doneAt >= repeatDelayMs) startAuto(1, 'repeat');
      return;
    }
    if (phase === 'stopped') {
      if (resumeDelayMs > 0 && now - autoState.stoppedAt >= resumeDelayMs) {
        store.pushLog('auto', { ev: 'autoresume', afterMin: Math.round((now - autoState.stoppedAt) / 60000) });
        startAuto(1, 'autoresume');
      }
    }
  };

  if (autoEnabled) {
    autoTimer = setTimeout(() => startAuto(1, 'enable'), Math.max(0, Number(config.autoDelayMs ?? 1500)));
    autoTimer.unref?.();
    autoKeepAliveTimer = setInterval(() => {
      try {
        keepAlive('keep-alive');
      } catch (e) {
        store.pushLog('auto', { ev: 'keepalive-error', err: String((e && e.message) || e) });
      }
    }, keepAliveMs);
    autoKeepAliveTimer.unref?.();
  }
  store.pushLog('auto', {
    ev: autoEnabled ? 'autostart-armed' : 'autostart-off',
    note: autoEnabled ? '' : '插件不会自动运行：请点面板「开始」或调用 chaoxing_auto start',
  });
  deps.keepAlive = keepAlive;

  let closed = false;
  const dispose = () => {
    if (closed) return;
    closed = true;
    taskCache.close();
    deps.cancelPendingTasks?.();
    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimer = null;
    }
    if (autoRetryTimer) {
      clearTimeout(autoRetryTimer);
      autoRetryTimer = null;
    }
    if (autoKeepAliveTimer) {
      clearInterval(autoKeepAliveTimer);
      autoKeepAliveTimer = null;
    }
    try {
      tempCleaner.dispose();
    } catch {
      /* ignore */
    }
    try {
      Promise.resolve(autopilot.stop('plugin-dispose')).catch(() => {});
    } catch {
      /* ignore */
    }
    for (const d of disposers.reverse()) {
      try {
        d();
      } catch {
        /* ignore */
      }
    }
    // 让后台任务尽快收尾；不强行 kill 浏览器（登录态和用户窗口要留着）
    try {
      for (const job of engine.jobs.values()) {
        if (['starting','running','need_captcha'].includes(job.state)) engine.stop(job.id);
      }
    } catch {
      /* ignore */
    }
    const jobs=[...engine.jobs.values()].flatMap(j=>j.promise||[])
    if(jobs.length)Promise.allSettled(jobs).finally(()=>hub.dispose())
    else hub.dispose()
    try {
      store.flush();
      store.dispose?.();
    } catch {
      /* ignore */
    }
  };

  if (typeof ctx.effect === 'function') ctx.effect(() => dispose);
  return dispose;
}

export default { name, inject, apply };
