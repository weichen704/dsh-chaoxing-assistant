// 插件加载冒烟：不启动浏览器、不跑任务，只验证 apply 能装配好工具/面板并在 uiPort 上监听。
// 用法：node test/smoke.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-smoke-'));
process.env.CHAOXING_DATA_DIR = path.join(root, 'data');
process.env.CHAOXING_WORKDIR = path.join(root, 'work');
const port = 9599;

const { apply } = await import('../index.js');

const tools = [];
const effects = [];
const ctx = {
  get: () => null,
  tools: {
    register: (tool) => {
      tools.push(tool);
      return () => {};
    },
  },
  effect: (fn) => {
    effects.push(fn);
  },
};

let dispose;
try {
  dispose = apply(ctx, {
    dataDir: path.join(root, 'data'),
    uiPort: port,
    autoStart: false,
    autoAccount: 'zzh',
    cleanup: { enabled: true, ttlHours: 24, intervalMinutes: 30 },
  });
  assert.equal(typeof dispose, 'function', 'apply 应返回 dispose');
  assert.ok(tools.length >= 3, `应注册工具（实际 ${tools.length}）`);

  // 面板桥是异步 listen 的，给它一点时间
  await new Promise((r) => setTimeout(r, 400));
  const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) });
  assert.ok(res.status >= 200 && res.status < 500, `面板服务应监听（HTTP ${res.status}）`);

  dispose();
  dispose = null;
  await new Promise((r) => setTimeout(r, 50));

  // dispose 会 flush 日志；确认启动过程没有 bridge-fail / register-failed
  const logFile = path.join(root, 'data', 'logs', 'plugin.jsonl');
  const raw = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  assert.equal(/bridge-fail/.test(raw), false, `面板桥启动失败：\n${raw.split('\n').slice(-5).join('\n')}`);
  assert.equal(/register-failed/.test(raw), false, `命令注册失败：\n${raw.split('\n').slice(-5).join('\n')}`);
  console.log(JSON.stringify({ ok: true, tools: tools.length, port }, null, 2));
} catch (e) {
  try {
    dispose?.();
  } catch {
    /* ignore */
  }
  console.error('FAILED:', e && e.stack ? e.stack : e);
  console.error('temp dir kept for inspection:', root);
  throw e;
} finally {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
