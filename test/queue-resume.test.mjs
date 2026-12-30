import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Autopilot } from '../lib/autopilot.mjs';
import { Store } from '../lib/paths.mjs';
import { createTaskCache, taskPaths } from '../lib/task-cache.mjs';

const course = { courseid: '111', clazzid: '10', title: '模拟甲' };
const second = { courseid: '222', clazzid: '20', title: '模拟乙' };
const login = { loggedIn: true, href: 'https://example.invalid/mock' };
const workList = { ok: true, items: [{ canDo: true }, { status: '已提交' }, { canDo: false }] };
const account = { name: 'default', port: 9422, profileDir: 'mock-profile' };
const queued = (overrides = {}) => ({
  account: 'default', phase: 'working',
  queue: [{ ...course, state: 'working', worksOnly: true, worksPending: 1, worksTotal: 3 }],
  ...overrides,
});
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
function memory(previous) {
  const state = { auto: previous, accounts: { default: account } };
  return {
    get: (key, fallback) => state[key] ?? fallback,
    set: (key, val) => { state[key] = structuredClone(val); },
  };
}
function setup({ previous, store = memory(previous), config, llm = {}, catalog = [], works = workList } = {}) {
  const calls = { browser: 0, page: 0, goto: 0, discover: 0, catalog: 0, works: 0, start: [], stop: [] };
  const page = { goto: async () => { calls.goto++; }, evaluate: async () => '' };
  const hub = {
    async ensureBrowser() { calls.browser++; return { port: 9422 }; },
    async ensurePage() { calls.page++; return { page }; },
  };
  const engine = {
    start(args) { calls.start.push(args); return { id: 'fake', state: 'done' }; },
    stop(id) { calls.stop.push(id); },
  };
  const ap = new Autopilot({
    store, hub, engine, config: { pollMs: 2, ...config }, llm,
    deps: {
      probeLogin: async () => login,
      discoverCourses: async () => { calls.discover++; return { courses: [course] }; },
      readCatalog: async () => { calls.catalog++; return catalog; },
      listWorks: async () => { calls.works++; return works; },
    },
  });
  async function run(opts) {
    await ap.start(opts);
    await ap._loopPromise;
    return ap.snapshot();
  }
  return { ap, run, hub, page, engine, store, calls };
}

test('work-only discovery skips chapter reads and never schedules a quiz or video', async () => {
  const { run, calls, store } = setup({ catalog: [{ points: 5, quiz: true }] });
  const snap = await run({ worksOnly: true });
  assert.equal(snap.phase, 'done');
  assert.equal(calls.catalog, 0);
  assert.equal(calls.works, 1);
  assert.equal(calls.start.length, 1);
  assert.deepEqual(calls.start[0].kinds, []);
  assert.equal(calls.start[0].quizPolicy, 'skip');
  assert.equal(calls.start[0].solveWorks, true);
  assert.equal(store.get('auto').queue[0].worksOnly, true);
  assert.equal(snap.queue[0].worksTotal, 3);
  assert.equal(snap.queue[0].worksPending, 1);
});

test('work-only discovery skips completed assignments and does not expand to other tasks without a model', async () => {
  const empty = setup({ works: { ok: true, items: [{ canDo: false }] } });
  await empty.run({ worksOnly: true });
  assert.equal(empty.calls.start.length, 0);
  const noModel = setup({ llm: null, catalog: [{ points: 4 }] });
  const snap = await noModel.run({ worksOnly: true });
  assert.match(snap.note, /未检测到/);
  assert.equal(noModel.calls.start.length, 0);
});

test('zero-point quizzes and assignments coexist, with no fallback to quizzes when disabled', async () => {
  for (const solveQuizzes of [true, false]) {
    const { run, calls } = setup({ catalog: [{ points: 0, quiz: true }] });
    const snap = await run({ solveQuizzes, dryRun: true, autoSubmit: true });
    assert.equal(snap.queue.length, 1);
    assert.equal(snap.queue[0].quizPending, Number(solveQuizzes));
    assert.equal(snap.queue[0].worksOnly, !solveQuizzes);
    assert.equal(snap.queue[0].worksPending, 1);
    const [args] = calls.start;
    assert.equal(args.quizPolicy, solveQuizzes ? 'auto' : 'skip');
    assert.equal(args.solveWorks, true);
    assert.equal(args.dryRun, true);
    assert.equal(args.autoSubmit, false);
    assert.deepEqual(args.kinds, solveQuizzes ? ['video', 'document'] : []);
  }
});

test('legacy work-only queue preserves assignment counts and scope across browser failure and retry', async () => {
  const { run, calls, hub, store, ap } = setup({ previous: queued() });
  hub.ensureBrowser = async () => { throw Error('mock disconnected'); };
  const error = await run();
  assert.equal(error.phase, 'error');
  assert.equal(error.resumed, true);
  assert.equal(calls.start.length, 0);
  assert.equal(store.get('auto').queue[0].worksTotal, 3);
  await ap.stop('plugin-dispose');
  const retry = setup({ store });
  const out = await retry.run();
  assert.equal(out.phase, 'done');
  assert.equal(retry.calls.discover, 0);
  assert.equal(out.queue[0].worksOnly, true);
  assert.equal(out.queue[0].worksPending, 1);
  assert.equal(out.queue[0].worksTotal, 3);
  assert.deepEqual(retry.calls.start[0].kinds, []);
  assert.equal(retry.calls.start[0].quizPolicy, 'skip');
});

test('a real isolated Store round trip preserves dry run, kind filters and submission limits', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-resume-'));
  const file = path.join(dir, 'state.json');
  t.after(() => { fs.unlinkSync(file); fs.rmdirSync(dir); });
  const firstStore = new Store(file);
  firstStore.set('accounts', { default: account });
  const original = setup({ store: firstStore, catalog: [{ points: 1, quiz: true }] });
  const started = deferred();
  original.engine.start = () => { started.resolve(); return { id: 'test', state: 'running' }; };
  await original.ap.start({ dryRun: true, kinds: ['document'], solveQuizzes: false, maxBlanks: 0, minConfidence: 0.9 });
  await started.promise;
  await original.ap.stop('plugin-dispose');
  firstStore.dispose();
  const restoredStore = new Store(file);
  t.after(() => restoredStore.dispose());
  const restored = setup({ store: restoredStore });
  const snap = await restored.run({ autoSubmit: true, dryRun: false, maxBlanks: 3, solveQuizzes: true });
  assert.equal(snap.resumed, true);
  assert.equal(restored.calls.discover, 0);
  const [args] = restored.calls.start;
  assert.deepEqual(args.kinds, ['document']);
  assert.equal(args.autoSubmit, false);
  assert.equal(args.dryRun, true);
  assert.equal(args.maxBlanks, 0);
  assert.equal(args.minConfidence, 0.9);
  assert.equal(args.quizPolicy, 'skip');
  assert.equal(args.humanGuard, true);
});

test('resume respects stricter current limits and filters completed or unrelated courses', async () => {
  const previous = queued({
    phase: 'waiting-login',
    queue: [
      { ...course, state: 'done' },
      { ...second, state: 'pending', quizPending: 1, worksPending: 1, worksTotal: 2 },
    ],
  });
  const { run, calls } = setup({ previous, config: { autoSubmit: false } });
  const out = await run({ courses: ['222'], worksOnly: true, autoSubmit: true });
  assert.equal(out.resumed, true);
  assert.equal(out.queue.length, 1);
  assert.equal(out.queue[0].courseid, '222');
  assert.equal(out.queue[0].quizPending, 1);
  assert.equal(out.queue[0].worksOnly, true);
  assert.deepEqual(calls.start[0].kinds, []);
  assert.equal(calls.start[0].autoSubmit, false);
  assert.equal(calls.start[0].quizPolicy, 'skip');
});

test('fresh start, account mismatch and explicit course change do not reuse a stale queue', async () => {
  for (const [previous, options] of [
    [queued(), { resume: false }],
    [queued({ account: 'other' }), {}],
    [queued({ queue: [{ ...second, state: 'pending' }] }), { courses: ['111'] }],
  ]) {
    const { run, calls } = setup({ previous, catalog: [{ points: 1 }] });
    const out = await run(options);
    assert.equal(out.resumed, false);
    assert.equal(calls.discover, 1);
    assert.equal(calls.start[0].course.courseid, '111');
    assert.deepEqual(calls.start[0].kinds, ['video', 'document']);
  }
});

test('disabled work solver cannot expand a restored work-only queue', async () => {
  const { run, calls } = setup({ previous: queued() });
  const out = await run({ solveWorks: false });
  assert.equal(out.resumed, true);
  assert.equal(out.queue[0].state, 'skipped');
  assert.equal(calls.start.length, 0);
  assert.equal(calls.discover, 0);
});

test('a late browser start cannot navigate or overwrite the next generation after abort', async () => {
  const { ap, calls, hub, run, store } = setup();
  const late = deferred();
  hub.ensureBrowser = () => late.promise;
  await ap.start();
  const stopped = ap.abort();
  hub.ensureBrowser = async () => ({});
  await run({ resume: false });
  const saved = structuredClone(store.get('auto'));
  late.resolve({});
  const prior = await stopped;
  assert.equal(prior.queueCleared, true);
  assert.equal(prior.phase, 'stopped');
  assert.deepEqual(store.get('auto'), saved);
  assert.equal(calls.page, 1);
  assert.equal(calls.goto, 1);
  assert.equal(ap.phase, 'done');
});

test('stopping during login probe prevents navigation and ignores late session data', async () => {
  const { ap, calls } = setup();
  const entered = deferred(), released = deferred();
  ap.deps.probeLogin = () => { entered.resolve(); return released.promise; };
  await ap.start();
  await entered.promise;
  const stopping = ap.abort();
  released.resolve({ loggedIn: false, nick: 'late' });
  await stopping;
  assert.equal(ap.snapshot().login.nick, '');
  assert.equal(calls.goto, 1);
  assert.equal(calls.discover, 0);
});

test('cancelled catalog discovery cannot retry, list assignments or repopulate the cleared queue', async () => {
  for (const failed of [true, false]) {
    const { ap, store, calls } = setup();
    const entered = deferred(), released = deferred();
    ap.deps.readCatalog = async (_page, _course, ctx) => {
      entered.resolve(ctx);
      await released.promise;
      if (failed) throw Error('Target closed');
      return [];
    };
    await ap.start();
    const ctx = await entered.promise;
    const stopped = ap.abort();
    assert.equal(ctx.shouldStop(), true);
    released.resolve();
    await stopped;
    assert.equal(calls.page, 1);
    assert.equal(calls.works, 0);
    assert.equal(calls.start.length, 0);
    assert.deepEqual(store.get('auto').queue, []);
  }
});

test('late engine startup stops only newly created jobs, never an already-running job', async () => {
  for (const already of [false, true]) {
    const { ap, engine, calls, store } = setup();
    const entered = deferred(), released = deferred();
    engine.start = () => { entered.resolve(); return released.promise; };
    await ap.start();
    await entered.promise;
    const stopped = ap.abort();
    released.resolve({ id: 'late', state: 'running', already });
    await stopped;
    assert.deepEqual(calls.stop, already ? [] : ['late']);
    assert.deepEqual(store.get('auto').queue, []);
    assert.deepEqual(store.get('auto').results, []);
  }
});

test('a later stop cancels a queued course replacement and stale startup errors', async () => {
  const { ap, engine, calls, store } = setup();
  const entered = deferred(), released = deferred();
  engine.start = async () => { entered.resolve(); await released.promise; throw Error('late failure'); };
  await ap.start({ courses: ['111'] });
  await entered.promise;
  const swapping = ap.start({ courses: ['222'] });
  await ap.abort();
  released.resolve();
  await swapping;
  assert.equal(ap.phase, 'stopped');
  assert.equal(calls.browser, 1);
  assert.equal(ap.snapshot().error, '');
  assert.deepEqual(store.get('auto').results, []);
});

test('a hard stop survives host reload and blocks automatic timers until a manual start', async () => {
  const first = setup({ previous: queued() });
  await first.ap.abort();
  const restored = setup({ store: first.store });
  const blocked = await restored.ap.start({ automatic: true }, 'keep-alive');
  assert.equal(blocked.manualRestartRequired, true);
  assert.equal(restored.calls.browser, 0);
  const restart = await restored.run();
  assert.equal(restart.manualRestartRequired, false);
  assert.equal(restart.resumed, false);
  assert.equal(restored.calls.discover, 1);
});

test('human verification pauses the whole queue including the next course, with explicit manual recovery', async () => {
  const { ap, engine, store, run } = setup();
  ap.deps.discoverCourses = async () => ({ courses: [course, second] });
  const launched = [];
  engine.start = (args) => {
    launched.push(args.course.courseid);
    return { id: 'human', state: 'error', error: '请完成人工验证', stopReason: 'HUMAN_VERIFICATION', stopRequested: true };
  };
  const result = await run();
  assert.equal(result.phase, 'error');
  assert.equal(result.manualRestartRequired, true);
  assert.match(result.note, /人工验证/);
  assert.deepEqual(launched, ['111']);
  assert.deepEqual(result.queue.map((row) => row.state), ['pending', 'pending']);
  const retry = setup({ store });
  await retry.ap.start({ automatic: true }, 'enable');
  assert.equal(retry.calls.browser, 0);
  const next = await retry.run({ courses: ['111'] });
  assert.equal(next.resumed, true);
  assert.equal(next.manualRestartRequired, false);
  assert.equal(retry.calls.start.length, 1);
});

test('discovery cache uses its own task directory and releases temporary data on cancellation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-discovery-'));
  const { ap, engine } = setup();
  const entered = deferred(), released = deferred();
  engine.taskCache = createTaskCache({ base: dir });
  ap.deps.listWorks = async () => {
    const file = path.join(taskPaths().captchas, 'work_1700000000000.png');
    if (file.startsWith(dir + path.sep)) fs.writeFileSync(file, 'mock');
    entered.resolve(file);
    await released.promise;
    return workList;
  };
  await ap.start();
  const file = await entered.promise;
  const stopped = ap.abort();
  released.resolve();
  await stopped;
  assert.equal(file.startsWith(dir + path.sep), true);
  assert.equal(fs.existsSync(file), false);
  assert.equal(engine.taskCache.status().last.deleted, 1);
  assert.equal(engine.taskCache.busy(), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'task-cache')), []);
  fs.rmdirSync(path.join(dir, 'task-cache'));
  fs.rmdirSync(dir);
});

test('duplicate interrupted rows are merged without expanding the work-only scope', async()=>{
  const original = queued({queue:[{...course,state:'working'},{...course,state:'pending',worksOnly:true}]})
  const fixture = setup({previous:original})
  assert.equal(fixture.ap.resumeInfo().count,1)
  await fixture.run()
  assert.equal(fixture.calls.start.length,1)
  assert.deepEqual(fixture.calls.start[0].kinds,[])
  assert.equal(fixture.calls.start[0].quizPolicy,'skip')
})

for (const failure of ['busy','throw','invalid','crash']) {
  test('keep interrupted course and later queue pending on '+failure,async()=>{
    const previous=queued({queue:[{...course,state:'working'},{...second,state:'pending'}]})
    const {run,engine,store}=setup({previous})
    let started=0
    engine.start=()=>{
      started++
      if(failure==='busy')return {id:'different',ok:false,already:true}
      if(failure==='invalid')return {}
      if(failure==='crash')return {id:'crashed',state:'error',error:'test host disconnected'}
      throw Error('fixture')
    }
    const result=await run()
    assert.equal(started,1)
    assert.equal(result.phase,'error')
    assert.equal(result.manualRestartRequired,true)
    assert.deepEqual(store.get('auto').queue.map(r=>r.state),['pending','pending'])
    const restored=setup({store})
    await restored.ap.start({automatic:true})
    assert.equal(restored.calls.browser,0)
    assert.equal(restored.ap.resumeInfo().count,2)
    const snap=await restored.run({courses:['111']})
    assert.equal(snap.resumed,true)
    assert.equal(snap.phase,'done')
  })
}

test('an unwritable queue cannot authorize launch or report a durable hard stop',async()=>{
  const store=memory(queued())
  store.flush=()=>false
  const {run,ap,calls}=setup({store})
  const result=await run()
  assert.equal(result.phase,'error')
  assert.equal(result.persistError,true)
  assert.equal(calls.start.length,0)
  const failed=await ap.abort()
  assert.equal(failed.queueCleared,false)
  store.flush=()=>true
  const saved=await ap.abort()
  assert.equal(saved.persistError,false)
  assert.equal(saved.queueCleared,true)
})

test('same course in different classes requires choosing the class explicitly',async()=>{
  const {run,ap,calls}=setup()
  ap.deps.discoverCourses=async()=>({courses:[course,{...course,clazzid:'20'}]})
  assert.equal((await run({courses:['111']})).phase,'error')
  assert.equal(calls.start.length,0)
  assert.equal((await run({courses:['111:20:3:abcd1234abcd1234']})).phase,'done')
  assert.equal(calls.start[0].course.clazzid,'20')
})

test('restored and explicit requests cannot lower the host threshold or disable human checks', async()=>{
  const {run,calls}=setup({previous:queued(),config:{minConfidence:0.88}})
  await run({minConfidence:0.1,humanGuard:false})
  assert.equal(calls.start[0].humanGuard,true)
  assert.equal(calls.start[0].minConfidence,0.88)
})

test('a failed catalog or unreadable work list is distinct from verified zero tasks',async()=>{
  for(const route of ['readCatalog','listWorks']){
    const {ap,run,calls}=setup()
    ap.deps[route]=async()=>{if(route==='readCatalog')throw Error('offline');return {ok:false,reason:'no-list'}}
    const snap=await run()
    assert.equal(snap.stats.discoveryUnverified,1)
    assert.match(snap.note,/模拟甲/)
    assert.ok(!snap.logs?.some(row=>row.ev==='nothing-todo'))
    assert.equal(calls.start.length,0)
  }
  const clean=await setup({works:{ok:true,items:[]}}).run()
  assert.equal(clean.stats.discoveryUnverified,0)
})
test('a partial discovery reports the missing course without dropping readable courses',async()=>{
  const {ap,run,calls}=setup()
  ap.deps.discoverCourses=async()=>({courses:[course,second]})
  ap.deps.readCatalog=async(_,c)=>{if(c===null || c.courseid===course.courseid)throw Error('unavailable');return [{points:1}]}
  const result=await run()
  assert.equal(result.stats.discoveryUnverified,1)
  assert.equal(calls.start.length,1)
  assert.equal(result.queue[0].courseid,second.courseid)
  assert.match(result.note,/模拟甲/)
})
test('an empty course discovery requests manual verification and does not auto-repeat',async()=>{
  const {ap,run,calls,store}=setup()
  ap.deps.discoverCourses=async()=>{calls.discover++;return {courses:[]}}
  const result=await run()
  assert.equal(result.phase,'error')
  assert.equal(store.get('auto').manualRestartRequired,true)
  await ap.start({automatic:true})
  await ap._loopPromise
  assert.equal(calls.discover,1)
})

test('saved homework preference remains separate from quiz settings and cannot upgrade an old preview queue',async()=>{
  for(const [scope, expected] of [[undefined,'auto'],[{dryRun:true,autoSubmit:false},'preview'],[{workMode:'review'},'review'],[{workMode:'auto',dryRun:true,autoSubmit:false},'auto']]){
    const {run,engine,calls,store}=setup({config:{dryRun:true,autoSubmit:false},previous:scope?queued({scope}):null})
    engine.workPolicyFor=()=> 'auto'
    const result=await run({worksOnly:true,useWorkPreference:true})
    assert.equal(calls.start.length,1)
    assert.equal(calls.start[0].workMode,expected)
    assert.equal(result.config.workMode,expected)
    assert.equal(store.get('auto').scope.workMode,expected)
    assert.equal(calls.start[0].dryRun,true)
    assert.equal(calls.start[0].autoSubmit,false)
  }
})

test('rc.12 legacy idle disposal snapshot prevents automatic restart and keeps the original bytes in memory',async()=>{
  const previous={updatedAt:new Date().toISOString(),trigger:'',phase:'stopped',account:'default',
    startedAt:'',finishedAt:new Date().toISOString(),elapsedSec:0,stats:{nodesDone:0},queue:[],results:[]}
  const {ap,calls,store}=setup({previous})
  const before=JSON.stringify(store.get('auto'))
  assert.equal(ap.snapshot().manualRestartRequired,true)
  assert.equal(ap.resumeInfo(),null)
  const blocked=await ap.start({automatic:true},'enable')
  assert.equal(blocked.running,false)
  assert.equal(calls.browser,0)
  await ap.stop('plugin-dispose')
  assert.equal(JSON.stringify(store.get('auto')),before)
})
test('rc.12 explicit false in a modern paused scope remains distinguishable from a missing field',()=>{
  const {ap}=setup({previous:queued({phase:'stopped',manualRestartRequired:false})})
  assert.equal(ap.snapshot().manualRestartRequired,false)
  assert.equal(ap.resumeInfo().count,1)
})
