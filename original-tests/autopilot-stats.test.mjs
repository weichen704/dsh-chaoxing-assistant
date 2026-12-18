// 全自动任务的实时统计（lib/autopilot.mjs 的 _liveStats / _record）回归测试。
// 背景：2026-12-02 的监视报告里，chaoxing_auto status 的 stats 全程全零 —— 因为
// snapshot() 只读 _stats，而 _stats 要等一门课结束进 _record() 才累加。
// 这里锁住：运行中读快照要带上当前课程的进度，且课程结束后不能重复计。
import { Autopilot } from '../lib/autopilot.mjs';

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};

function makeAutopilot() {
  const store = { get: (k, d) => d, set: () => {}, touch: () => {}, flush: () => {} };
  const hub = {};
  const engine = { snapshot: () => null, list: () => [] };
  return new Autopilot({ store, hub, engine, config: {} });
}

const ap = makeAutopilot();
ap._stats = {
  ...ap._emptyStats(),
  courses: 3,
  nodesDone: 2,
  nodesFailed: 1,
  quizzesSolved: 1,
  worksSolved: 4,
  pointsFrom: 100,
  pointsTo: 100,
};
ap._current = {
  courseid: 266998458,
  title: '中华诗词之美',
  state: 'running',
  progress: {
    nodesDone: 3,
    nodesFailed: 1,
    quizzesSolved: 7,
    quizzesSkipped: 1,
    nodesQuizUnconfirmed: 2,
    worksSolved: 0,
    pointsAtStart: 102,
    pointsNow: 104,
  },
};

const snap = ap.snapshot({ logLines: 0 });
ok(snap.stats.nodesDone === 5, '运行中：节点 = 已完成课程 2 + 当前课程 3', snap.stats.nodesDone);
ok(snap.stats.nodesFailed === 2, '运行中：失败数合并', snap.stats.nodesFailed);
ok(snap.stats.quizzesSolved === 8, '运行中：测验数合并', snap.stats.quizzesSolved);
ok(snap.stats.quizzesSkipped === 1, '运行中：漏做测验数来自当前课程', snap.stats.quizzesSkipped);
ok(snap.stats.nodesQuizUnconfirmed === 2, '运行中：测验漏交节点数透传', snap.stats.nodesQuizUnconfirmed);
ok(snap.stats.worksSolved === 4, '运行中：作业数合并', snap.stats.worksSolved);
ok(snap.stats.pointsFrom === 202 && snap.stats.pointsTo === 204, '运行中：点数 起点→当前 合并', snap.stats);
ok(snap.stats.gained === -2, '运行中：gained 按合并后的点数重算', snap.stats.gained);
ok(snap.stats.live === true, '运行中：stats.live = true（表示含实时进度）');
ok(snap.current && snap.current.courseid === 266998458, '当前课程信息仍然完整');
ok(ap._stats.nodesDone === 2, '读快照不会污染累计 _stats（避免下次重复累加）', ap._stats.nodesDone);

// 当前课程结束：_awaitJob 先清 _current，_record 再把结果并入 _stats
ap._current = null;
const idle = ap.snapshot({ logLines: 0 });
ok(idle.stats.live === false, '课程结束后：stats.live = false');
ok(idle.stats.nodesDone === 2, '课程结束后：不再算当前课程，等 _record 合并', idle.stats.nodesDone);

// _record 合并：新增的跳过/漏交计数也要进累计
ap._record(
  { key: 'c1', courseid: 266998458, title: '中华诗词之美' },
  {
    state: 'done',
    progress: { pointsAtStart: 102, pointsNow: 106, nodesDone: 8, nodesFailed: 0, quizzesSolved: 7, quizzesSkipped: 1, nodesQuizUnconfirmed: 1, worksSolved: 0 },
  },
);
ok(ap._stats.nodesDone === 10, '_record：节点数并入累计', ap._stats.nodesDone);
ok(ap._stats.quizzesSolved === 8, '_record：测验数并入累计', ap._stats.quizzesSolved);
ok(ap._stats.quizzesSkipped === 1, '_record：跳过的测验并入累计', ap._stats.quizzesSkipped);
ok(ap._stats.nodesQuizUnconfirmed === 1, '_record：测验漏交节点并入累计', ap._stats.nodesQuizUnconfirmed);
// 点数沿用手工相加的展示口径：历史累计 100 + 本门课 102→106
ok(ap._stats.pointsFrom === 202 && ap._stats.pointsTo === 206, '_record：点数按累计相加', [ap._stats.pointsFrom, ap._stats.pointsTo]);
ok(ap._stats.gained === -4, '_record：gained 按累计点数重算', ap._stats.gained);

// live 标记只出现在快照里，落盘的 _stats 里不该被写成 true
ok(ap._stats.live === false, '_stats 本身不保留 live=true', ap._stats.live);

console.log(fails ? `\nautopilot-stats: ${fails} 项失败` : '\nautopilot-stats: 全部通过');
process.exit(fails ? 1 : 0);
