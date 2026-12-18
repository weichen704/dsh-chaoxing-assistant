// 客户端面板冒烟测试：用极简 React 渲染器 + 假 fetch 真正执行 client.js 的 Panel 逻辑。
// 不依赖 react/jsdom：验证「能渲染、按钮/禁用态正确、轮询走 /snapshot、切模式带 mode、
// 断线有兜底文案、长动作不锁死停止按钮」。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// CX_ROOT 可指向公开副本（D:\dsh-chaoxing-assistant 之类）跑同一套断言：
// 客户端模块 id 必须等于【安装包名】——公开包是 dsh-chaoxing-assistant，开发版才是 @local/chaoxing-assistant。
const ROOT = process.env.CX_ROOT
  ? path.resolve(process.env.CX_ROOT)
  : path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG_NAME = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).name;

let pass = 0;
let failCount = 0;
function ok(cond, name, extra) {
  if (cond) {
    pass += 1;
    console.log('  ✓ ' + name);
  } else {
    failCount += 1;
    console.log('  ✗ ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra).slice(0, 300) : ''));
  }
}
const eq = (a, b, name) => ok(a === b, name, { actual: a, expect: b });

/* ---------------- 极简 React ---------------- */
function createReact() {
  const instances = new Map();
  const effectQueue = [];
  let current = null;
  let hookIdx = 0;
  let roots = [];
  const rerenderers = new Set();
  let scheduled = false;
  const pendingEffects = [];

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      for (const r of roots) r.render();
      flushEffects();
    });
  }

  function flushEffects() {
    let guard = 0;
    while (pendingEffects.length && guard < 200) {
      guard += 1;
      const job = pendingEffects.shift();
      const inst = job.inst;
      const slot = inst.hooks[job.idx];
      if (slot && typeof slot.cleanup === 'function') {
        try {
          slot.cleanup();
        } catch {
          /* ignore */
        }
      }
      let cleanup = null;
      try {
        cleanup = job.fn();
      } catch (e) {
        console.log('  ! effect error: ' + (e && e.message));
      }
      if (inst.hooks[job.idx]) inst.hooks[job.idx].cleanup = typeof cleanup === 'function' ? cleanup : null;
    }
  }

  function useState(init) {
    const inst = current;
    const i = hookIdx++;
    if (!inst.hooks[i]) inst.hooks[i] = { v: typeof init === 'function' ? init() : init };
    const slot = inst.hooks[i];
    return [
      slot.v,
      (next) => {
        const v = typeof next === 'function' ? next(slot.v) : next;
        if (Object.is(v, slot.v)) return;
        slot.v = v;
        for (const r of roots) r.dirty = true;
        schedule();
      },
    ];
  }

  function useRef(init) {
    const inst = current;
    const i = hookIdx++;
    if (!inst.hooks[i]) inst.hooks[i] = { current: init };
    return inst.hooks[i];
  }

  function useMemo(fn, deps) {
    const inst = current;
    const i = hookIdx++;
    const slot = inst.hooks[i];
    const d = deps || [];
    if (!slot || !slot.deps || slot.deps.length !== d.length || slot.deps.some((x, k) => !Object.is(x, d[k]))) {
      inst.hooks[i] = { v: fn(), deps: d };
    }
    return inst.hooks[i].v;
  }

  function useEffect(fn, deps) {
    const inst = current;
    const i = hookIdx++;
    const slot = inst.hooks[i] || (inst.hooks[i] = { deps: undefined, cleanup: null });
    const d = deps || null;
    const same = d && slot.deps && slot.deps.length === d.length && slot.deps.every((x, k) => Object.is(x, d[k]));
    if (!same) {
      slot.deps = d ? d.slice() : null;
      pendingEffects.push({ inst, idx: i, fn });
    }
  }

  class Component {
    constructor(props) {
      this.props = props;
      this.state = {};
    }
    setState(next) {
      this.state = Object.assign({}, this.state, typeof next === 'function' ? next(this.state) : next);
      for (const r of roots) r.dirty = true;
      schedule();
    }
  }
  Component.prototype.isReactComponent = {};

  function createElement(type, props, ...children) {
    const p = Object.assign({}, props || {});
    if (children.length) p.children = children.length === 1 ? children[0] : children;
    return { type, props: p, key: p.key };
  }

  function flatten(node, out) {
    if (node == null || node === false || node === true) return;
    if (Array.isArray(node)) {
      for (const n of node) flatten(n, out);
      return;
    }
    out.push(node);
  }

  function renderNode(el, path, parent, out) {
    if (el == null || el === false || el === true) return null;
    if (typeof el === 'string' || typeof el === 'number') {
      out.push({ type: '#text', text: String(el) });
      return null;
    }
    const { type, props } = el;
    if (typeof type === 'function') {
      if (type.prototype && type.prototype.isReactComponent) {
        const key = path;
        let inst = instances.get(key);
        if (!inst) {
          inst = new type(props);
          inst.__path = key;
          instances.set(key, inst);
        } else {
          inst.props = props;
        }
        if (inst.state && inst.state.error) return null;
        const sub = { type: '#frag', props: {}, children: [] };
        const prev = current;
        current = inst;
        try {
          const child = inst.render();
          const kids = [];
          flatten(child, kids);
          for (let i = 0; i < kids.length; i += 1) renderNode(kids[i], path + '/' + i, inst, sub.children);
        } catch (e) {
          if (typeof type.getDerivedStateFromError === 'function') {
            inst.state = Object.assign({}, inst.state, type.getDerivedStateFromError(e));
            const kids = [];
            flatten(inst.render(), kids);
            for (let i = 0; i < kids.length; i += 1) renderNode(kids[i], path + '/e' + i, inst, sub.children);
          } else {
            throw e;
          }
        } finally {
          current = prev;
        }
        out.push(sub);
        return null;
      }
      const key = path;
      let inst = instances.get(key);
      if (!inst || inst.type !== type) {
        inst = { type, props, hooks: [], __path: key };
        instances.set(key, inst);
      } else {
        inst.props = props;
      }
      const prev = current;
      const prevHook = hookIdx;
      current = inst;
      hookIdx = 0;
      let rendered;
      try {
        rendered = type(props);
      } finally {
        current = prev;
        hookIdx = prevHook;
      }
      const node = { type: '#frag', props: {}, children: [] };
      const kids = [];
      flatten(rendered, kids);
      for (let i = 0; i < kids.length; i += 1) renderNode(kids[i], path + '.' + i, inst, node.children);
      out.push(node);
      return null;
    }
    // host element
    const node = { type, props, children: [] };
    if (props && props.ref && typeof props.ref === 'object') {
      props.ref.current = { scrollTop: 0, scrollHeight: 900, clientHeight: 320 };
    }
    const kids = [];
    flatten(props && props.children, kids);
    for (let i = 0; i < kids.length; i += 1) renderNode(kids[i], path + ':' + i, parent, node.children);
    out.push(node);
    return null;
  }

  function mount(Comp, props) {
    const root = {
      dirty: true,
      render() {
        this.dirty = false;
        const kids = [];
        renderNode(createElement(Comp, props), 'root', null, kids);
        this.tree = kids;
      },
    };
    roots.push(root);
    root.render();
    flushEffects();
    return root;
  }

  return { React: { createElement, Component, useState, useEffect, useRef, useMemo }, mount, resetInstances: () => { instances.clear(); } };
}

/* ---------------- 假 DOM / 浏览器环境 ---------------- */
const styleEls = [];
const doc = {
  hidden: false,
  head: { appendChild() {} },
  body: { appendChild() {}, removeChild() {} },
  documentElement: {},
  createElement: () => {
    const el = { dataset:{},id: '', textContent: '', style: {}, remove() {}, appendChild() {}, select() {} };
    styleEls.push(el);
    return el;
  },
  getElementById: () => null,
  addEventListener() {},
  removeEventListener() {},
  execCommand: () => true,
};

const store = new Map();
const localStorageStub = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

/* ---------------- 假后端 ---------------- */
const state = {
  mode: 'ok', // ok | fail
  snapshotCalls: [],
  posts: [],

  slowPost: null,
  // OCR 依赖状态：默认「缺失」，验证面板 chip（点一下即装）
  pydeps: { state: 'missing', python: '', missing: ['ddddocr', 'rapidocr_onnxruntime'], progress: 0, message: '章节测验的字体解码需要它' },
};

const snapText = () => '▸ 网页版 阶段 idle（空闲）\n▸ 累计 节点 2 完成 / 0 失败\n  · 测试线路';
const tick = async (ms) => new Promise((r) => setTimeout(r, ms));

const fetchStub = async (url, init) => {
  const u = String(url);
  const method = (init && init.method) || 'GET';
  if (u.endsWith('/status')) return {ok:true,json:async()=>({ok:true,providers:[],version:JSON.parse(fs.readFileSync(path.join(ROOT,'package.json'),'utf8')).version})};
  if (method === 'GET' && u.includes('/snapshot')) {
    state.snapshotCalls.push(u);
    if (state.mode === 'fail') throw new Error('connect ECONNREFUSED');
    const body = {
      ok: true,
      at: new Date().toISOString(),
      text: snapText(),
      state: {
        ok: true,
        phase: 'idle',
        running: false,
        stats: { nodesDone: 2, nodesFailed: 0 },
        jobs: [],

        pydeps: state.pydeps,
      },
    };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  }
  if (method === 'POST' && u.includes('/action')) {
    const body = JSON.parse(init.body);
    state.posts.push(body);
    if (state.slowPost && body.action === 'login') {
      await new Promise((r) => setTimeout(r, 500));
    }
    const out = { ok: true, text: '已执行「' + body.action + '」' };
    if (body.action === 'refresh') out.text = '▸ 网页版 阶段 idle（空闲）\n▸ 刷新过';
    return { ok: true, status: 200, json: async () => out, text: async () => JSON.stringify(out) };
  }
  throw new Error('unexpected ' + method + ' ' + u);
};

// client.js 里用到的浏览器全局都由 factory 参数注入（见下面的 new Function 调用），
// 这里只补 window 以便拿到 __ModuleLoader__。
global.window = {localStorage:localStorageStub,addEventListener(){},removeEventListener(){}, __ModuleLoader__: { load() {} } };

/* ---------------- 加载 client.js ---------------- */
const code = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8');
let captured = null;
global.window.__ModuleLoader__.load = (def) => {
  captured = def;
};
const ReactStub = createReact();
const factory = new Function('window', 'document', 'localStorage', 'fetch', 'navigator', 'performance', 'AbortController', code);
factory(global.window, doc, localStorageStub, fetchStub, global.navigator, global.performance, global.AbortController);
ok(!!captured && captured.id === PKG_NAME, '模块声明 id 等于包名（' + PKG_NAME + '）', captured && captured.id);
let tabType;
ok(captured && typeof captured.factory === 'function', '暴露 factory');

const plugin = captured.factory((name) => {
  if (name === 'react') return ReactStub.React;
  throw new Error('unknown require: ' + name);
});
ok(plugin && typeof plugin.apply === 'function', 'factory 返回 apply');
eq(JSON.stringify(plugin.inject), JSON.stringify(['slots']), 'inject 声明 slots');

/* ---------------- 挂载 ---------------- */
let registered = null;
const appStub = {
  slots: {
    register(spec, Comp) {
      if (!registered && spec && /sidebar\.right\.pane\.tab/.test(spec.name)) registered = Comp;
      return () => {};
    },
    inject(name, cb) {
      // 真实宿主：槽位就绪时回调；这里直接回调模拟槽位已存在
      if (typeof cb === 'function') cb();
      return () => {};
    },
  },
  get(name) {
    if(name==='sidebarRightTabs')return {register(spec){tabType=spec;return ()=>{}}};
    return null;
  },
};

localStorageStub.setItem('chaoxing.mode','desktop');
const dispose = plugin.apply(appStub);
ok(tabType?.kind===PKG_NAME&&tabType.id===PKG_NAME,'注册的标签 ID 和类型均与包名一致');
ok(typeof dispose === 'function', 'apply 返回 dispose');
ok(!!registered, '注册了 sidebar.right.pane.tab');
ok(styleEls.length >= 1 && String(styleEls[0].textContent).indexOf('.cx-root') >= 0, '注入了面板样式');

const root = ReactStub.mount(registered, {});

function walk(node, fn) {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const n of node) walk(n, fn);
    return;
  }
  fn(node);
  if (node.children) for (const c of node.children) walk(c, fn);
}
function allText() {
  const parts = [];
  const walkFn = (n) => {
    if (n.type === '#text') parts.push(n.text);
  };
  walk(root.tree, walkFn);
  return parts.join(' ');
}
function findByText(txt) {
  let hit = null;
  const walkFn = (n) => {
    if (hit || !n.children) return;
    const inner = [];
    const collect = (x) => {
      if (x.type === '#text') inner.push(x.text);
      if (x.children) for (const c of x.children) collect(c);
    };
    collect(n);
    if (n.type === 'button' && inner.join('').indexOf(txt) >= 0) hit = n;
  };
  walk(root.tree, walkFn);
  return hit;
}
function findByType(type) {
  let hit = null;
  walk(root.tree, (n) => {
    if (!hit && n.type === type) hit = n;
  });
  return hit;
}

await tick(30);

console.log('\n[1] 首屏渲染');
{
  const text = allText();
  ok(text.includes('学习通助手'), '标题');
  ok(text.includes('网页版')&&!text.includes('桌面版'),'只有网页版入口');
  ok(text.includes('实时输出'), 'console 标题');
  ok(text.includes('▸ 网页版'), '进度文本渲染到日志区');
  for (const label of ['开始', '停止', '扫描', '刷课', '作业', '登录', '检查', '刷新']) {
    ok(!!findByText(label), '按钮存在：' + label);
  }
  eq(state.snapshotCalls.length, 1, '首屏只发 1 个 /snapshot 请求');
  ok(state.snapshotCalls[0].includes('/snapshot'), '走合并端点 /snapshot');
  const logEl = root.tree ? (() => {
    let el = null;
    walk(root.tree, (n) => {
      if (!el && n.props && n.props.role === 'log') el = n;
    });
    return el;
  })() : null;
  ok(!!logEl, '存在 role=log 的日志区');
  eq(logEl && logEl.props['aria-live'], 'off', '日志区 aria-live=off（不刷屏读屏）');
  const foot = allText();
  ok(foot.includes('DSH 认证通道'), '页脚显示宿主认证通道');
}

console.log('\n[1b] OCR 依赖缺失：面板 chip + 点击即装');
{
  ok(allText().includes('OCR 依赖缺失'), '缺失时显示「OCR 依赖缺失」chip');
  let chip = null;
  walk(root.tree, (n) => {
    if (chip || n.type !== 'span' || !n.props || n.props.role !== 'button') return;
    const inner = [];
    const collect = (x) => {
      if (x.type === '#text') inner.push(x.text);
      if (x.children) for (const c of x.children) collect(c);
    };
    collect(n);
    if (inner.join('').includes('OCR 依赖')) chip = n;
  });
  ok(!!chip, 'chip 是可点击的 span（role=button）');
  ok(!!chip && typeof chip.props.onClick === 'function', 'chip 绑定了 onClick');
  ok(!!chip && String(chip.props.title || '').includes('/chaoxing doctor'), 'chip 的 title 指向 doctor 兜底');
  if (chip) chip.props.onClick();
  await tick(40);
  ok(state.posts.some((p) => p.action === 'pydeps-install'), '点 chip 发出 pydeps-install 动作');
  state.pydeps = { state: 'ready', python: 'C:/py/python.exe', missing: [], progress: 100, message: '' };
}

console.log('\n[2] 首次打开：默认网页版，控件可用（旧版这里是「点了没反应」）');
{
  ok(findByType('input') !== null, '没存过 mode → 默认网页版，课程输入框可见');
  const btn = findByText('确定');
  ok(!!btn, '默认网页版 → 确定按钮存在');
  eq(btn && btn.props.disabled, true, '课程为空 → 确定 disabled');
  eq(findByText('开始').props.disabled, false, '默认网页版 → 开始可点');
  findByText('⟲').props.onClick();
  await tick(80);
}

console.log('\n[3] 点动作按钮带 mode 和课程');
{
  const input = findByType('input');
  ok(!!input, '课程输入框存在');
  input.props.onChange({ target: { value: '电工电子技术' } });
  await tick(20);
  const btn = findByText('确定');
  eq(btn && btn.props.disabled, false, '填了课程 → 确定可点');
  const runBtn = findByText('刷课');
  runBtn.props.onClick();
  await tick(60);
  const post = state.posts[state.posts.length - 1];
  eq(post && post.action, 'run', 'POST action=run');
  eq(post && post.mode, 'web', '初始 mode=web（刚选的环境）');
  eq(post && post.course, '电工电子技术', '带上课程名');
  eq(JSON.stringify(post && post.courses), JSON.stringify(['电工电子技术']), '刷课带 courses');
}

ok(state.posts.every(p=>p.mode==='web'),'所有请求只使用网页模式');
console.log('\n[5] 长动作不锁死「停止」，只有被点按钮转圈');
{
  state.slowPost = true;
  const loginBtn = findByText('登录');
  const stopBtn = findByText('停止');
  loginBtn.props.onClick();
  await tick(40);
  ok(findByText('登录').props['aria-busy'] === 'true', '登录按钮 aria-busy');
  eq(findByText('停止').props.disabled, false, '停止按钮始终可点');
  eq(findByText('扫描').props.disabled, true, '其它动作暂时灰掉');
  const input = findByType('input');
  eq(!!input && !input.props.disabled, true, '课程输入框不会被禁用');
  await tick(600);
  ok(findByText('登录').props['aria-busy'] === 'false', '动作结束后恢复');
}

console.log('\n[6] 断线兜底文案');
{
  state.mode = 'fail';
  findByText('⟲').props.onClick(); // ⟲ 立即重连 → 触发一次会失败的 tick
  await tick(120);
  ok(allText().includes('未连接'), '断线时 pill 显示「未连接」');
  state.mode = 'ok';
  findByText('⟲').props.onClick();
  await tick(120);
  ok(!allText().includes('未连接'), '恢复后 pill 回到在线状态');
}

console.log('\n[7] refresh 用 action 返回的文本直接回填');
{
  state.mode = 'ok';
  const before = state.snapshotCalls.length;
  const refreshBtn = findByText('刷新');
  refreshBtn.props.onClick();
  await tick(80);
  ok(allText().includes('刷新过'), '日志区显示 refresh 返回的文本');
  const after = state.snapshotCalls.length;
  ok(after - before <= 1, 'refresh 不再额外多打一次快照', { before, after });
}

eq(localStorageStub.getItem('chaoxing.mode'),'web','自动修复旧环境选项');
console.log('结果：' + pass + ' 通过 / ' + failCount + ' 失败');
process.exit(failCount ? 1 : 0);
