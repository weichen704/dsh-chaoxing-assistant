// 插件启动冒烟：真实执行 index.js 的 apply()，验证构造链路 + 面板桥 + dispose。
// 不启动 Edge、不跑任务、不碰真实数据目录（CHAOXING_DATA_DIR 指向临时目录）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-boot-'));
process.env.CHAOXING_DATA_DIR = path.join(root, 'data');

const { apply } = await import('../index.js');

const tools = [];
const commands = [];
const ctx = {
  get(name) {
    if (name === 'commands') return { register: (def) => (commands.push(def), () => {}) };
    if (name === 'slots') return { inject: () => () => {} };
    return null;
  },
  tools: { register: (def) => (tools.push(def), () => {}) },
};

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};
const PORT = 9487;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dispose = apply(ctx, { uiPort: PORT, autoStart: false, autoAccount: 'zzh', auto: {} });
ok(typeof dispose === 'function', 'apply 返回 dispose');
ok(tools.length === 7 && ['account','tasks','run','exam','auto','status','calculate'].every(id=>tools.some(t=>t.name==='chaoxing_'+id)), '保留原 5 个工具，新增状态和计算工具', tools.map((t) => t.name));
ok(tools.every((t) => t.name && t.parameters && t.description), '工具定义完整');
ok(commands.some((c) => c.name === 'chaoxing'), '注册 chaoxing 命令');

let health = null;
for (let i = 0; i < 40 && !health; i += 1) {
  try {
    const r = await fetch(BASE + '/health');
    health = await r.json();
  } catch {
    await sleep(100);
  }
}
ok(!!health && health.ok === true, '/health 在线', health);

const snapRes = await fetch(BASE + '/snapshot?mode=web');
const snap = await snapRes.json();
ok(snap.ok === true, '/snapshot ok');
ok(typeof snap.text === 'string' && /空闲|未开始|停止/.test(snap.text), '/snapshot 有中文进度文本', String(snap.text).slice(0, 60));
ok(snap.state && snap.state.ok === true, '/snapshot.state 存在');

const state = await (await fetch(BASE + '/state')).json();
ok(state.ok === true, '/state ok');
ok(!('desktop' in state)&&!('input' in state),'没有客户端状态和输入驱动');

// 未登录时动作失败也要给出 ok:false 而不是崩
const bad = await fetch(BASE + '/action', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'focus', course: '' }),
});
const badJson = await bad.json();
ok(badJson && badJson.ok === false, '空课程 focus 返回 ok:false', badJson);

// 未知动作 / 坏 JSON
const unknown = await fetch(BASE + '/action', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'no-such-action' }),
});
ok((await unknown.json()).ok === false, '未知动作返回 ok:false');
const broken = await fetch(BASE + '/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
ok((await broken.json()).ok === false, '坏 JSON 返回 ok:false');

dispose();
await sleep(600);
let down = false;
try {
  await fetch(BASE + '/health');
} catch {
  down = true;
}
ok(down, 'dispose 后端口关闭');

// 数据目录只有 state.json，没有跑出任何任务日志
const dataDir = path.join(root, 'data');
const files = fs.readdirSync(dataDir);
ok(!files.some((f) => /^job_/.test(f)), '没有产生任务日志', files);

console.log(fails ? '\n结果：' + fails + ' 失败' : '\n结果：全部通过');
// 清理临时目录
try {
  fs.rmSync(root, { recursive: true, force: true });
} catch {
  /* ignore */
}
process.exit(fails ? 1 : 0);
