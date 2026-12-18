// 网页版任务切换及队列复用回归。
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startUiBridge } = await import(pathToFileURL(path.join(ROOT, 'lib/uibridge.mjs')).href);
const { Autopilot } = await import(pathToFileURL(path.join(ROOT, 'lib/autopilot.mjs')).href);

let n = 0;
const ok = (cond, name, extra) => {
  assert.ok(cond, name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : ''));
  n += 1;
};
const eq = (actual, expect, name) => {
  assert.deepEqual(actual, expect, name);
  n += 1;
};
const has = (s, sub, name) => ok(String(s || '').includes(sub), name, s);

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
const autoCalls = { start: [], abort: [] };
const autopilot = {
  phase: 'idle',
  running: false,
  start: async (opts) => {
    autoCalls.start.push(opts);
    return { ok: true };
  },
  abort: async (reason) => {
    autoCalls.abort.push(reason);
    autopilot.phase = 'stopped';
    autopilot.running = false;
    return { ok: true, running: false, phase: 'stopped' };
  },
};
const webCalls = { start: [], startScan: [], stop: [] };
let webStartResult = { ok: true, id: 'web_1' };
let webStopStuck = false;
// 网页版引擎的假实现：jobs 里放真状态，engine.stop 默认真的把任务停掉；
// webStopStuck = 点了停止也不退出（真机上 stop 只是「请求停止」）。
const engine = {
  jobs: new Map(),
  list: () => [...engine.jobs.values()].map((j) => ({ ...j })),
  stop: (id) => {
    webCalls.stop.push(id);
    if (!webStopStuck) engine.jobs.delete(id);
    return { ok: true, id };
  },
  startScan: async (opts) => {
    webCalls.startScan.push(opts);
    return { ...webStartResult };
  },
  start: async (opts) => {
    webCalls.start.push(opts);
    return { ...webStartResult };
  },
};
const deps = {
  store,
  hub: { ensurePage: async () => ({ page: {} }) },
  engine,
  autopilot,
  progressText: () => '▸ 网页版 空闲',
};
const bridge = startUiBridge({ deps, config: { uiPort: 9511, autoAccount: 'zzh', auto: { maxMinutes: 60 } }, log: () => {} });
const BASE = 'http://127.0.0.1:9511';
const jpost = async (body) => {
  const r = await fetch(BASE + '/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
for (let i = 0; i < 60; i += 1) {
  try {
    const h = await fetch(BASE + '/health');
    if (h.status === 200) break;
  } catch {
    /* not ready */
  }
  await new Promise((r) => setTimeout(r, 100));
}

try {
  /* ------------- [4] 网页版：运行中填了课程点「开始」也要换课 ------------- */
  console.log('\n[4] 网页版运行中换课');
  autopilot.phase = 'running';
  autopilot.running = true;
  autoCalls.start = [];
  autoCalls.abort = [];
  const g = await jpost({ mode: 'web', action: 'start', course: '2301' });
  eq(g.body && g.body.ok, true, '网页版 start ok');
  eq(autoCalls.abort, ['ui-course-replace'], '网页版 start 先停旧循环');
  eq(autoCalls.start.length, 1, '网页版 start 调用一次');
  eq(autoCalls.start[0].courses, ['2301'], '网页版 start 只跑指定课程');
  eq(autoCalls.start[0].resume, false, '换课后不续跑旧队列');
  has(g.body && g.body.text, '已停止上一轮任务', '网页版 start 文案说明换课');

  // H. 没填课程又在跑 → 不重启、不误开别的课
  autopilot.phase = 'running';
  autopilot.running = true;
  autoCalls.start = [];
  autoCalls.abort = [];
  const h = await jpost({ mode: 'web', action: 'start' });
  eq(autoCalls.start.length, 0, '未指定课程不重启');
  eq(autoCalls.abort.length, 0, '未指定课程不停旧循环');
  has(h.body && h.body.text, '已在运行', '提示已在运行');

  /* ------- [6] 网页版作业：真换课、失败如实报 ------- */
  console.log('\n[6] 网页版作业：换课与失败文案');
  store.data.courses = {
    'zzh:2301': { courseid: '2301', clazzid: '9001', cpi: '1234', enc: 'aa', title: '电路与磁路' },
    'zzh:2302': { courseid: '2302', clazzid: '9002', cpi: '1234', enc: 'bb', title: '大学英语I' },
  };
  autopilot.phase = 'idle';
  autopilot.running = false;
  engine.jobs.set('old_web', { id: 'old_web', state: 'running', course: { courseid: '2301', title: '电路与磁路' } });
  webStartResult = { ok: true, id: 'web_works' };
  webCalls.stop = [];
  webCalls.start = [];
  // 面板里选的是「大学英语I」，引擎里在跑的是「电路与磁路」的作业
  const p1 = await jpost({ mode: 'web', action: 'works', course: '2302' });
  eq(p1.body && p1.body.ok, true, '网页版作业 ok');
  eq(webCalls.stop, ['old_web'], '先停掉别的课程的网页版任务');
  eq(webCalls.start.length, 1, '只启动一个新任务');
  eq(webCalls.start[0].course.courseid, '2302', '新任务只做指定课程');
  eq(webCalls.start[0].solveWorks, true, '作业任务确实开了做题');
  has(p1.body && p1.body.text, '大学英语I', '作业文案点名课程');

  // engine.start 说「同账号已有任务在跑」→ 必须如实回错（以前照样回「已开始」）
  webStartResult = { ok: false, already: true, id: 'busy_1', text: '同一账号已有任务在跑：先停止或等它结束' };
  const p2 = await jpost({ mode: 'web', action: 'works', course: '2302' });
  eq(p2.body && p2.body.ok, false, 'busy 时面板必须看到失败');
  ok(!/已开始/.test(String(p2.body && p2.body.text)), '不再谎报「作业已开始」', p2.body && p2.body.text);
  has(p2.body && p2.body.text, '已有任务在跑', '文案说明原因');
  webStartResult = { ok: true, id: 'web_works' };

  // 旧任务点了停止也不退出 → 不开新任务（等几秒再点）
  engine.jobs.set('stuck_web', { id: 'stuck_web', state: 'running', course: { courseid: '2301', title: '电路与磁路' } });
  webStopStuck = true;
  webCalls.start = [];
  const p3 = await jpost({ mode: 'web', action: 'works', course: '2302' });
  eq(p3.body && p3.body.ok, false, '旧任务退不出来时不谎报');
  has(p3.body && p3.body.text, '还没停干净', '提示等几秒再点');
  eq(webCalls.start.length, 0, '不启动第二个网页版任务');
  webStopStuck = false;
  engine.jobs.clear();
} finally {
  await bridge.close();
}

/* ---------- [5] autopilot.start：运行中指定另一组课程必须真正生效 ---------- */
console.log('\n[7] autopilot 运行中换课');
const apStore = {
  data: {},
  get(k, d) {
    return this.data[k] === undefined ? d : this.data[k];
  },
  set(k, v) {
    this.data[k] = v;
  },
  touch() {},
  flush() {},
};
const ap = new Autopilot({ store: apStore, hub: {}, engine: {}, config: { courses: [] } });
ap._loop = async () => {}; // 不真跑登录/扫描，只验证 start 的换课决策
const s1 = await ap.start({ courses: ['2301'], resume: false }, 'test');
eq(s1.running, true, '首次 start 在运行');
const aborts = [];
const realAbort = ap.abort.bind(ap);
ap.abort = async (reason) => {
  aborts.push(reason);
  return realAbort(reason);
};
const s2 = await ap.start({ courses: ['电路与磁路'], resume: false }, 'test');
eq(aborts, ['start-replace'], '运行中换课先停旧队列');
eq(ap.config.courses, ['电路与磁路'], '新课程写入 config 并生效');
ok(!String(s2.note).includes('用户停止'), '新任务不残留「用户停止」提示', s2.note);
const s3 = await ap.start({ courses: ['电路与磁路'] }, 'test');
eq(aborts.length, 1, '指定同一门课不重复重启');
eq(s3.running, true, '同课 start 仍在运行');
await ap.stop('test-done');

console.log(n+' 项通过 course-focus');
