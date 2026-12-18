// 一键跑全部离线自测：不启动 Edge、不跑真实任务、不碰真实数据目录。
// 用法：node original-tests/run-all.mjs
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// 从 MSYS/Git-Bash 启动时 process.execPath 可能是 "/d/node.exe"，Windows 子进程解析不了，
// 统一换回 D:\\node.exe，否则每个子测试都会 0ms 直接失败。
const NODE_EXE = (() => {
  const p = process.execPath;
  if (process.platform === 'win32' && /^\/[a-zA-Z]\//.test(p)) {
    return p.slice(1, 2).toUpperCase() + ':' + p.slice(2).replace(/\//g, '\\');
  }
  return p;
})();
const files = [
  'smoke.mjs',
  'cleanup.test.mjs',
  'course-spec.test.mjs',
  'course-focus.test.mjs',
  'works-nav.test.mjs',
  'fill-work.test.mjs',
  'doc-scroll.test.mjs',
  'expr-syntax.test.mjs',
  'bridge-smoke.mjs',
  'security.test.mjs',
  'client-harness.mjs',
  'cdp-goto-test.mjs',
  'engine-guard-test.mjs',
  'judge.test.mjs',
  'quiz-done.test.mjs',
  'quiz-scripts.test.mjs',
  'quiz-rawfix.test.mjs',
  'stemimg.test.mjs',
  'guard.test.mjs',
  'video-popup.test.mjs',
  'plugin-boot-test.mjs',
  // 2026-12-02 报告改造新增（测验漏做记账 / 运行中统计 / 求解器拆半重问）
  'quiz-audit.test.mjs',
  'engine-quizgap.test.mjs',
  'autopilot-stats.test.mjs',
  'solver-split.test.mjs',
  // 2026-12-02 课程发现修复（我学的课点击 + 就绪轮询）新增
  'course-discover.test.mjs',
  // 2026-12-09 面板「作业/开始」被上一轮任务顶住 + 多轮 loop 抢页面 修复
  'web-replace.test.mjs',
  // 2026-12-09 新版课程页目录读取（子框架 frameId 字段名 id + 空目录判定）修复
  'catalog-frame.test.mjs',
  // 2026-12-09 「其他课程目录也要读取成功」修复（空目录 / 别的学习单位 / 入口参数过期）
  'catalog-read.test.mjs'
];

let failed = 0;
for (const file of files) {
  const started = Date.now();
  const r = spawnSync(NODE_EXE, [path.join(here, file)], {
    encoding: 'utf8',
    timeout: 180000,
    env: { ...process.env }
  });
  const ms = Date.now() - started;
  const out = String(r.stdout || '') + String(r.stderr || '');
  const last = out.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || '';
  const ok = r.status === 0;
  if (!ok) failed += 1;
  console.log(`${ok ? '✓' : '✗'} ${file.padEnd(20)} ${String(ms).padStart(6)}ms  ${last.slice(0, 120)}`);
  if (!ok) {
    console.log(out.trim().split(/\r?\n/).slice(-15).join('\n'));
  }
}

console.log(failed ? `\n${failed} 个测试文件失败` : '\n全部自测通过');
process.exit(failed ? 1 : 0);
