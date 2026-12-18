// 引擎「测验漏做」记账的回归测试（不启动 Edge：只测 Engine.prototype.noteQuizGaps + 源码接线）。
// 背景：2026-12-02 的监视报告里，节点 1.5 的章节测验连续失败后仍被记成 node-done，
// 统计里只有一个 quizzesSkipped=1，看不出是哪一章没做。修复要求：
//   1) progress 里有 nodesQuizUnconfirmed 计数（与 nodesDocUnconfirmed 同口径）；
//   2) 两个节点完成点（quiz-node 分支 / 卡片循环）都要调用记账；
//   3) end 日志和 snapshot 都要能带出去。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine } from '../lib/engine.mjs';

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'lib', 'engine.mjs'), 'utf8');

// [1] 接线：两个节点完成点都在调用记账，少一个就会继续静默 done
const callSites = (src.match(/this\.noteQuizGaps\(job, node,/g) || []).length;
ok(callSites === 2, '两个节点完成点都接了 noteQuizGaps', callSites);
ok(/nodesQuizUnconfirmed: 0,/.test(src), 'progress 初始化里有 nodesQuizUnconfirmed');
ok(/quizUnconfirmed: job\.progress\.nodesQuizUnconfirmed/.test(src), 'end 日志带 quizUnconfirmed');
ok(/quizzesSkipped: job\.progress\.quizzesSkipped/.test(src), 'end 日志带 quizzesSkipped');
ok(/unconfirmedQuizzes: \(job\.unconfirmedQuizzes \|\| \[\]\)\.slice\(-20\)/.test(src), 'snapshot 暴露漏做明细');

// [2] 行为：把一次节点处理里的测验失败记进 job
const job = { progress: { nodesQuizUnconfirmed: 0 }, logs: [] };
const ctx = { logLine: (j, obj) => j.logs.push(obj) };
const results = [
  { card: 0, k: 'doc-end' },
  { card: 0, frame: 0, k: 'quiz-solve-fail' },
  { card: 0, frame: 1, k: 'quiz-solve-fail' },
  { card: 1, frame: 0, k: 'quiz', ok: true },
  { card: 1, frame: 1, k: 'quiz-skip' },
];
const n = Engine.prototype.noteQuizGaps.call(ctx, job, { kid: 1243536427, name: '1.5 性别文化与君臣之道' }, results);
ok(n === 2, '一次节点里漏 2 卷 → 返回 2', n);
ok(job.progress.nodesQuizUnconfirmed === 1, '按节点计数（不是按卷）', job.progress.nodesQuizUnconfirmed);
ok(Array.isArray(job.unconfirmedQuizzes) && job.unconfirmedQuizzes.length === 2, '明细逐卷保留', job.unconfirmedQuizzes);
ok(job.unconfirmedQuizzes[0].kid === '1243536427', '明细带 kid', job.unconfirmedQuizzes[0]);
ok(job.unconfirmedQuizzes[1].frame === 1, '明细带 frame', job.unconfirmedQuizzes[1]);
const log = job.logs.find((l) => l.ev === 'quiz-unconfirmed');
ok(!!log && log.n === 2, '写 quiz-unconfirmed 日志', log);
ok(!!log && Array.isArray(log.kinds) && log.kinds.join(',') === 'quiz-solve-fail', '日志带返回码种类', log && log.kinds);

// [3] 只有视频/文档的节点不产生任何记账
const job2 = { progress: { nodesQuizUnconfirmed: 0 }, logs: [] };
const n2 = Engine.prototype.noteQuizGaps.call(ctx, job2, { kid: 1, name: 'x' }, [
  { card: 0, k: 'doc-end' },
  { card: 0, k: 'video-end' },
]);
ok(n2 === 0, '没有测验失败 → 返回 0', n2);
ok(job2.progress.nodesQuizUnconfirmed === 0, '没有测验失败 → 计数不变');
ok(job2.unconfirmedQuizzes === undefined, '没有测验失败 → 不创建明细数组');
ok(job2.logs.length === 0, '没有测验失败 → 不写日志');

// [4] 再来一个节点：计数继续累加，明细不丢
Engine.prototype.noteQuizGaps.call(ctx, job, { kid: 2, name: 'y' }, [{ card: 0, k: 'quiz-fetch' }]);
ok(job.progress.nodesQuizUnconfirmed === 2, '第二个节点继续累加', job.progress.nodesQuizUnconfirmed);
ok(job.unconfirmedQuizzes.length === 3, '明细累积', job.unconfirmedQuizzes.length);

console.log(fails ? `\nengine-quizgap: ${fails} 项失败` : '\nengine-quizgap: 全部通过');
process.exit(fails ? 1 : 0);
