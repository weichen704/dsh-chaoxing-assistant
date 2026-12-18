// 验证网页任务桥状态、来源限制、并发与关闭行为。
// CORS、/action 去重与串行、以及 paths.mjs 的日志批量落盘与状态档压缩。
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const utf8 = { encoding: 'utf8' };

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

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-bridge-'));

const { startUiBridge } = await import(pathToFileURL(path.join(ROOT, 'lib/uibridge.mjs')).href);
const pathsMod = await import(pathToFileURL(path.join(ROOT, 'lib/paths.mjs')).href);

/* ---------------- 假依赖 ---------------- */
let webSnapCalls=0;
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

let webStartCalls = 0;
let lastStartOpts = null;
const autopilot = {
  phase: 'idle',
  running: false,
  snapshot: () => {webSnapCalls++;return {phase:'idle',running:false,stats:{nodesDone:1,nodesFailed:0},queue:[],current:null}},
  start: (opts) => {
    webStartCalls += 1;
    lastStartOpts = opts || null;
    // 指定了课程时立即返回（[5b] 用）；不指定课时永不结束（[6] 用来验证同动作去重）
    if (opts && Array.isArray(opts.courses) && opts.courses.length) return Promise.resolve({ ok: true });
    return new Promise(() => {});
  },
  abort: async () => {},
  stop: async () => {},
};

const engine = {
  jobs: new Map(),
  list: () => [],
};

const deps = {
  store,
  hub: { ensurePage: async () => ({ page: {} }) },
  engine,
  autopilot,
  progressText: () => '▸ 网页版 阶段 idle（空闲）\n▸ 累计 节点 0 完成 / 0 失败',
};

const logs = [];
const bridge = startUiBridge({ deps, config: { uiPort: 9499, autoAccount: 'zzh', auto: { maxMinutes: 60 } }, log: (o) => logs.push(o) });
const BASE = 'http://127.0.0.1:9499';

const jget = async (p, headers) => {
  const r = await fetch(BASE + p, { headers: headers || {} });
  let body = null;
  try {
    body = await r.json();
  } catch {
    body = null;
  }
  return { status: r.status, body, headers: r.headers };
};

const jpost = async (p, body, headers) => {
  const r = await fetch(BASE + p, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  let out = null;
  try {
    out = await r.json();
  } catch {
    out = null;
  }
  return { status: r.status, body: out };
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 原样发请求：fetch 会改写 Host / 自动补 Content-Type，测「缺头」和 DNS rebinding 得自己发
const rawRequest = ({ method = 'GET', path: p = '/', headers = {}, body = '' }) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: 9499, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });

setTimeout(() => {
  console.log('\nTIMEOUT');
  process.exit(2);
}, 30000).unref?.();

// 等端口就绪
for (let i = 0; i < 60; i += 1) {
  try {
    const h = await jget('/health');
    if (h.status === 200) break;
  } catch {
    /* not ready */
  }
  await wait(100);
}

console.log('\n[1] 只读接口');
{
  const h = await jget('/health');
  eq(h.status, 200, '/health 200');
  eq(h.body && h.body.ok, true, '/health ok');
  eq(h.body && h.body.account, undefined, '/health 不回账号别名');

  const s = await jget('/snapshot?mode=web');
  eq(s.status, 200, '/snapshot 200');
  ok(s.body && typeof s.body.text === 'string' && s.body.text.includes('网页版'), '/snapshot.text 含网页版进度', s.body && s.body.text);
  ok(s.body && s.body.state && s.body.state.phase === 'idle', '/snapshot.state.phase=idle');
  eq(s.body.state.desktop,undefined,'不暴露学习通桌面状态');
}

eq((await jget('/input')).status,404,'不提供系统输入探测');
console.log('\n[3] 400ms 记忆层（不重复算 snapshot）');
{
  await wait(450);
  const before = webSnapCalls;
  await jget('/state');
  await jget('/snapshot?mode=web');
  const after = webSnapCalls;
  ok(after - before <= 2, '400ms 内两次请求最多各算一次快照', { before, after });
  await wait(450);
  await jget('/state');
  ok(webSnapCalls > after, '过了 400ms 会重新计算', { after, now: webSnapCalls });
}

console.log('\n[4] CORS 白名单');
{
  const evil = await jget('/state', { Origin: 'https://evil.example.com' });
  eq(evil.status, 403, '陌生 Origin → 403');
  eq(evil.body && evil.body.error, 'origin-not-allowed', '403 原因');

  const local = await jget('/state', { Origin: 'http://127.0.0.1:49434' });
  eq(local.status, 200, '本机 Origin → 200');
  eq(local.headers.get('access-control-allow-origin'), 'http://127.0.0.1:49434', '回显允许的 Origin');
  eq(local.headers.get('vary'), 'Origin', '带 Vary: Origin');

  const none = await jget('/state');
  eq(none.status, 200, '无 Origin（本机 curl）→ 200');
  eq(none.headers.get('access-control-allow-origin'), null, '无 Origin 时不回 ACAO');

  const pre = await fetch(BASE + '/action', { method: 'OPTIONS', headers: { Origin: 'https://evil.example.com' } });
  eq(pre.status, 204, 'OPTIONS 预检 204');

  // DSH 桌面端渲染进程的真实 Origin：Electron registerSchemesAsPrivileged(standard:true) 的自定义协议
  const desk = await jget('/state', { Origin: 'dsh-app://app' });
  eq(desk.status, 200, 'dsh-app://app（DSH 桌面端）→ 200');
  eq(desk.headers.get('access-control-allow-origin'), 'dsh-app://app', '回显 dsh-app Origin');
  eq(desk.headers.get('access-control-allow-private-network'), 'true', '带 Private Network Access 允许头');
  const deskBad = await jget('/state', { Origin: 'dsh-app-evil://app' });
  eq(deskBad.status, 403, '仿冒的 dsh-app-evil:// → 403');
}

console.log('\n[4b] CSRF 回归：null / 私网 Origin 与 DNS rebinding 必须被拒');
{
  // sandboxed iframe / data: URL / file: 的 Origin 都是 null：任意网页都能造出来，
  // 以前这里放行，等于任何网站都能读 /state、POST /action 启停刷课。
  const nul = await jget('/state', { Origin: 'null' });
  eq(nul.status, 403, 'Origin: null → 403');
  eq(nul.headers.get('access-control-allow-origin'), null, 'null 不回 ACAO');

  const nulPost = await jpost('/action', { action: 'stop' }, { Origin: 'null' });
  eq(nulPost.status, 403, 'null 来源 POST /action → 403');

  const lan = await jget('/state', { Origin: 'http://192.168.1.5:3000' });
  eq(lan.status, 403, '局域网网页 Origin → 403（不再信任私网段）');

  // DNS rebinding：攻击者域名解析到 127.0.0.1 后 Host 仍是 evil.com，Host 校验必须拦住
  const rebind = await rawRequest({
    path: '/state',
    headers: { Origin: 'http://evil.example.com:9499', Host: 'evil.example.com:9499' },
  });
  eq(rebind.status, 403, 'Host 是域名（rebinding）→ 403');

  const pre = await fetch(BASE + '/action', { method: 'OPTIONS', headers: { Origin: 'https://evil.example.com' } });
  eq(pre.status, 204, '陌生 Origin 的预检仍回 204');
  eq(pre.headers.get('access-control-allow-origin'), null, '陌生 Origin 预检不回 ACAO');
  eq(pre.headers.get('access-control-allow-private-network'), null, '陌生 Origin 预检不发 PNA 头');

  const honest = await fetch(BASE + '/action', { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:49434' } });
  eq(honest.headers.get('access-control-allow-origin'), 'http://127.0.0.1:49434', '本机 Origin 预检回显 ACAO');

  // POST /action 必须显式 application/json：以前缺 Content-Type 也放行
  const noType = await rawRequest({
    method: 'POST',
    path: '/action',
    headers: { Origin: 'http://127.0.0.1:49434', 'Content-Length': '17' },
    body: '{"action":"stop"}',
  });
  eq(noType.status, 415, '缺 Content-Type 的 POST → 415');
}

console.log('\n[5] /action 协议');
{
  const bad = await jpost('/action', 'action=start', { 'Content-Type': 'text/plain' });
  eq(bad.status, 415, '非 JSON Content-Type → 415');

  const scan=await jpost('/action',{action:'scan',mode:'desktop'});
  ok(scan.body?.ok===false&&scan.body.text.includes('网页版'),'废弃模式不能触发任务');

  const badJson = await jpost('/action', '{oops');
  ok(badJson.status === 200 && badJson.body && badJson.body.ok === false, '坏 JSON body → ok:false', badJson.body);
}

console.log('\n[5b] 网页版「开始」带上指定课程');
{
  // 面板填了课程再点「开始」：以前这里完全不看 body.course/courses，会跑全部课程。
  const r = await jpost('/action', { action: 'start', mode: 'web', course: '123456', courses: ['123456'] });
  eq(r.status, 200, '带课程的 start 200');
  ok(r.body && r.body.ok === true, 'start 返回 ok', r.body);
  ok(lastStartOpts && Array.isArray(lastStartOpts.courses) && lastStartOpts.courses[0] === '123456', 'autopilot.start 收到 courses=[123456]', lastStartOpts && lastStartOpts.courses);
  eq(lastStartOpts && lastStartOpts.resume, false, '指定课程时不续跑旧队列');
  ok(/123456|课程/.test(String(r.body && r.body.text)), '文案点名了课程', r.body && r.body.text);
}

console.log('\n[6] 同动作去重 + 串行');
{
  webStartCalls = 0; // [5b] 也调用过 start，这里重新计数
  const p1 = fetch(BASE + '/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'start', mode: 'web' }),
  }).then((r) => r.json().catch(() => null));
  await wait(120);
  const p2 = fetch(BASE + '/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'start', mode: 'web' }),
  }).then((r) => r.json().catch(() => null));
  const r2 = await p2;
  ok(r2 && r2.busy === true && r2.ok === false, '同动作在飞时第二次 → busy', r2);
  eq(webStartCalls, 1, '只真正调用了 1 次 autopilot.start');
  void p1;
}

console.log('\n[7] paths.mjs：日志批量落盘');
{
  const logFile = path.join(tmpDir, 'buffered.jsonl');
  pathsMod.appendLog(logFile, { ev: 'a', n: 1 });
  pathsMod.appendLog(logFile, { ev: 'b', n: 2 });
  const before = fs.existsSync(logFile) ? fs.readFileSync(logFile, utf8).trim() : '';
  eq(before, '', 'appendLog 后 250ms 内不落盘');
  pathsMod.flushLogsSync();
  const after = fs.readFileSync(logFile, utf8).trim().split('\n');
  eq(after.length, 2, 'flushLogsSync 落盘 2 行');
  ok(JSON.parse(after[0]).ev === 'a', '第一行内容正确');
}

console.log('\n[8] paths.mjs：状态档压缩 + 脏标记');
{
  const stateFile = path.join(tmpDir, 'state.json');
  const s = new pathsMod.Store(stateFile);
  s.set('accounts', { zzh: { name: 'zzh', a: 1 } });
  s.flush();
  const raw = fs.readFileSync(stateFile, utf8);
  ok(raw.length > 0 && raw.indexOf('\n') < 0, '状态档是单行紧凑 JSON（无缩进换行）');
  ok(!/^\s{2}"/m.test(raw), '状态档不再带 2 空格缩进');
  const mtime1 = fs.statSync(stateFile).mtimeMs;
  s.flush(); // 没改动 → 不应再写
  eq(fs.statSync(stateFile).mtimeMs, mtime1, '无改动时 flush 不重写文件');
  const s2 = new pathsMod.Store(stateFile);
  eq(s2.get('accounts').zzh.name, 'zzh', '压缩后的状态档仍可读回');
  s.dispose();
  s2.dispose();
}

console.log('\n[9] 同源路由（DSH webServer 注册）');
{
  // 假 webServer：只记下注册的路由，然后用假 req/res 直接打一次，验证前缀剥离与 CORS 放行
  const routes = [];
  const fakeWebServer = {
    register(route) {
      routes.push(route);
      return () => { routes.pop(); };
    },
  };
  const b2 = startUiBridge({
    deps,
    config: { uiPort: 9498, autoAccount: 'zzh', auto: { maxMinutes: 60 } },
    log: (o) => logs.push(o),
    webServer: fakeWebServer,
  });
  await new Promise((r) => setTimeout(r, 250));
  eq(routes.length, 1, '注册了 1 条同源路由');
  eq(routes[0] && routes[0].kind, 'prefix', 'kind=prefix');
  eq(routes[0] && routes[0].path, '/chaoxing', 'path=/chaoxing');

  const callRoute = (url, headers = {}) =>
    new Promise((resolve) => {
      const req = { method: 'GET', url, headers, setTimeout() {} };
      const chunks = [];
      const res = {
        writableEnded: false,
        destroyed: false,
        statusCode: 0,
        headers: {},
        on() {},
        writeHead(code, h) { this.statusCode = code; this.headers = h || {}; },
        end(body) { this.writableEnded = true; chunks.push(body || ''); resolve({ status: this.statusCode, headers: this.headers, body: chunks.join('') }); },
      };
      try {
        routes[0].handler(req, res);
      } catch (e) {
        resolve({ status: 0, headers: {}, body: 'handler-threw:' + String((e && e.message) || e) });
      }
    });

  const snap = await callRoute('/chaoxing/snapshot?mode=web', { origin: 'dsh-app://app' });
  eq(snap.status, 200, '/chaoxing/snapshot → 200（前缀被剥离）');
  ok(snap.body.includes('"ok":true'), '返回快照 JSON');
  eq(snap.headers['Access-Control-Allow-Origin'], 'dsh-app://app', '同源路由也回显 dsh-app Origin');

  const health = await callRoute('/chaoxing/health');
  eq(health.status, 200, '/chaoxing/health → 200');

  // 同源路由的 CSRF 回归：只有「Origin 与 Host 完全一致」或 dsh-app 才放行
  const same = await callRoute('/chaoxing/state', { origin: 'http://127.0.0.1:57047', host: '127.0.0.1:57047' });
  eq(same.status, 200, '与 Host 同源的 Origin → 200');
  eq(same.headers['Access-Control-Allow-Origin'], 'http://127.0.0.1:57047', '同源也回显 ACAO');

  const cross = await callRoute('/chaoxing/state', { origin: 'http://evil.example.com', host: '127.0.0.1:57047' });
  eq(cross.status, 403, '跨源 Origin 打同源路由 → 403');

  const routeNull = await callRoute('/chaoxing/state', { origin: 'null', host: '127.0.0.1:57047' });
  eq(routeNull.status, 403, 'null 打同源路由 → 403');

  const rebind = await callRoute('/chaoxing/state', { origin: 'http://evil.example.com:57047', host: 'evil.example.com:57047' });
  eq(rebind.status, 403, '同源路由上的 DNS rebinding → 403');

  const notFound = await callRoute('/chaoxing/nope');
  eq(notFound.status, 404, '/chaoxing/nope → 404');

  await b2.close();
  eq(routes.length, 0, 'close() 后同源路由被注销');
}

console.log('\n[10] 关闭清理');
{
  await bridge.close();
  let dead = false;
  try {
    await jget('/health');
  } catch {
    dead = true;
  }
  ok(dead, 'close() 后端口不再响应');
}

console.log('\n结果：' + pass + ' 通过 / ' + failCount + ' 失败');
try {
  fs.rmSync(tmpDir, { recursive: true, force: true });
} catch {
  /* ignore */
}
process.exit(failCount ? 1 : 0);
