// 回归测试：面板「作业/开始/刷课/扫描」遇到上一轮任务时的行为。
// 真机 bug（2026-12-09）：同门课的引擎任务还在跑时点「作业」，
//   旧代码在 stopWebOther 里把同一门课跳过 → engine.start 直接回 busy → 面板只有一句红字；
// 又：点「开始」只停托管循环、不停引擎任务，两边抢同一个页面，课程目录只能读到空
//   （course-catalog-fail hiddenTotal=0），看起来就是点「开始」死机。
// 这里用假依赖起一个 UI 桥，验证新的 stopWebAll：不分课程、循环和引擎任务都停、停不干净要如实报错。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 9501;
const BASE = 'http://127.0.0.1:' + PORT;

let pass = 0;
let failCount = 0;
function ok(cond, name, extra) {
  if (cond) {
    pass += 1;
    console.log('  ✓ ' + name);
  } else {
    failCount += 1;
    console.log('  ✗ ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : ''));
  }
}
function eq(actual, expect, name) {
  ok(actual === expect, name, { actual, expect });
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-replace-'));

const { startUiBridge } = await import(pathToFileURL(path.join(ROOT, 'lib/uibridge.mjs')).href);

// resolveCourse 认 `courseid:clazzid:cpi`（数字冒号串）；带 enc 的写法只从网址里解析
const COURSE_SPEC = '261195419:152798439:491134124';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 假依赖 ---------------- */
const store = {
  data: { accounts: { zzh: { name: 'zzh', port: 9422 } }, courses: {} },
  get(k, d) {
    const v = this.data[k];
    return v === undefined ? d : v;
  },
  set(k, v) {
    this.data[k] = v;
  },
  flush() {},
};

let seq = 0;
const jobs = new Map();
let stopCalls = [];
// stuck=true：模拟「任务卡在导航里、stop 之后迟迟不退」的真机情况
let stuck = false;

const engine = {
  jobs,
  list: () => Array.from(jobs.values()).map((j) => ({ ...j })),
  stop: (id) => {
    stopCalls.push(id);
    const job = jobs.get(id);
    if (!job) return { ok: false };
    if (stuck) return { ok: true, id }; // 卡住：状态一直停在 running
    setTimeout(() => {
      const j = jobs.get(id);
      if (j) j.state = 'stopped';
    }, 500);
    return { ok: true, id };
  },
  start: async (opts) => {
    const id = 'job_' + ++seq;
    jobs.set(id, { id, state: 'running', course: opts.course || null });
    return { ok: true, id };
  },
  startScan: async (opts) => {
    const id = 'scan_' + ++seq;
    jobs.set(id, { id, state: 'running', course: opts.course || null });
    return { ok: true, id };
  },
};

let abortCalls = [];
let lastAutoOpts = null;
const autopilot = {
  phase: 'idle',
  running: false,
  snapshot: () => ({ phase: autopilot.phase, running: autopilot.running, stats: {}, queue: [], current: null }),
  start: (opts) => {
    lastAutoOpts = opts || null;
    autopilot.phase = 'discovering';
    autopilot.running = true;
    return Promise.resolve({ ok: true });
  },
  abort: async (why) => {
    abortCalls.push(why);
    autopilot.phase = 'idle';
    autopilot.running = false;
  },
  stop: async () => {
    autopilot.phase = 'stopped';
    autopilot.running = false;
  },
};

const deps = {
  store,
  hub: { ensurePage: async () => ({ page: {} }) },
  engine,
  autopilot,
  progressText: () => '▸ 网页版 阶段 idle（空闲）',
};

const bridge = startUiBridge({ deps, config: { uiPort: PORT, autoAccount: 'zzh', auto: { maxMinutes: 60 } }, log: () => {} });

const jpost = async (body) => {
  const r = await fetch(BASE + '/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let out = null;
  try {
    out = await r.json();
  } catch {
    out = null;
  }
  return { status: r.status, body: out };
};

setTimeout(() => {
  console.log('\nTIMEOUT');
  process.exit(2);
}, 60000).unref?.();

for (let i = 0; i < 60; i += 1) {
  try {
    const h = await fetch(BASE + '/health');
    if (h.status === 200) break;
  } catch {
    /* not ready */
  }
  await wait(100);
}

const reset = () => {
  jobs.clear();
  stopCalls = [];
  abortCalls = [];
  lastAutoOpts = null;
  stuck = false;
  autopilot.phase = 'idle';
  autopilot.running = false;
};

console.log('\n[1] 没有旧任务时「作业」直接开跑');
{
  reset();
  const r = await jpost({ action: 'works', mode: 'web', course: COURSE_SPEC });
  eq(r.status, 200, 'HTTP 200');
  eq(r.body && r.body.ok, true, 'works ok:true', r.body);
  ok(/作业任务已开始/.test(String(r.body && r.body.text)), '提示是「作业任务已开始」', r.body && r.body.text);
  eq(stopCalls.length, 0, '没有旧任务时不会乱停');
}

console.log('\n[2] 同门课的旧任务在跑时点「作业」：先停掉它，再开新任务（真机 bug 1）');
{
  reset();
  // 模拟用户先点过一次「作业」：同门课的引擎任务还在跑
  jobs.set('job_old', { id: 'job_old', state: 'running', course: { courseid: '261195419', title: '插花艺术' } });
  const r = await jpost({ action: 'works', mode: 'web', course: COURSE_SPEC });
  eq(r.body && r.body.ok, true, 'works ok:true（不再回「同一账号已有任务在跑」）', r.body);
  ok(!/同一账号已有任务在跑/.test(String(r.body && r.body.text)), '错误文案消失', r.body && r.body.text);
  ok(stopCalls.includes('job_old'), '同门课的旧任务被 stop 了', stopCalls);
  eq(jobs.get('job_old') && jobs.get('job_old').state, 'stopped', '旧任务真的退出了');
  ok(/job job_/.test(String(r.body && r.body.text)), '新任务已启动', r.body && r.body.text);
}

console.log('\n[3] 点「开始」指定课程时，引擎任务和托管循环都要让路（真机 bug 2）');
{
  reset();
  jobs.set('job_old', { id: 'job_old', state: 'running', course: { courseid: '261195419', title: '插花艺术' } });
  autopilot.phase = 'scanning';
  autopilot.running = true;
  const r = await jpost({ action: 'start', mode: 'web', course: COURSE_SPEC });
  eq(r.body && r.body.ok, true, 'start ok:true', r.body);
  ok(abortCalls.length === 1, '托管循环被 abort 了一次', abortCalls);
  ok(stopCalls.includes('job_old'), '引擎任务也被停掉（以前只停循环）', stopCalls);
  eq(jobs.get('job_old') && jobs.get('job_old').state, 'stopped', '旧引擎任务退出');
  ok(lastAutoOpts && Array.isArray(lastAutoOpts.courses) && lastAutoOpts.courses.length === 1, '只跑指定的这门课', lastAutoOpts);
  const [id,clazz]=String(lastAutoOpts && lastAutoOpts.courses[0]).split(':');
  eq(id, '261195419', '课程 id 正确');
  eq(clazz, '152798439', '明确输入的班级 id 也要保留');
  ok(/已停止上一轮任务/.test(String(r.body && r.body.text)), '提示说明已停掉上一轮', r.body && r.body.text);
}

console.log('\n[4] 旧任务 stop 之后迟迟不退：如实提示，绝不悄悄开第二个任务');
{
  reset();
  stuck = true;
  jobs.set('job_stuck', { id: 'job_stuck', state: 'running', course: { courseid: '261195419', title: '插花艺术' } });
  const started = Date.now();
  const r = await jpost({ action: 'works', mode: 'web', course: COURSE_SPEC });
  const ms = Date.now() - started;
  eq(r.body && r.body.ok, false, 'ok:false（不会假装已开始）', r.body);
  ok(/还没停干净/.test(String(r.body && r.body.text)), '文案是「还没停干净，等几秒再点」', r.body && r.body.text);
  ok(ms >= 7000, '确实等足了复查时间（约 8 秒）', ms);
  eq(jobs.size, 1, '没有偷偷再开一个任务', jobs.size);
}

await bridge.close();
console.log('\n结果：' + pass + ' 通过 / ' + failCount + ' 失败');
try {
  fs.rmSync(tmpDir, { recursive: true, force: true });
} catch {
  /* ignore */
}
process.exit(failCount ? 1 : 0);
