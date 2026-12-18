// 测验「漏做」审计（lib/quizaudit.mjs）的回归测试（纯函数，不启动 Edge、不碰数据目录）。
// 背景：2026-12-02 的监视报告里，节点 1.5 的章节测验连续解析失败（quiz-solve-fail），
// 引擎只在 quizzesSkipped 记了 1，节点照样 done，面板/统计看不出哪一章有测验没做。
// 这里锁住“什么算漏做”，防止以后又静默吞掉。
import {
  isQuizGap,
  collectQuizGaps,
  quizGapKinds,
  noteQuizGaps,
  INTENTIONAL_SKIP_KINDS,
} from '../lib/quizaudit.mjs';

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};

// [1] 真的提交了 vs 提交失败
ok(!isQuizGap({ k: 'quiz', ok: true }), '提交成功（ok:true）不算漏做');
ok(isQuizGap({ k: 'quiz', ok: false }), '提交了但平台回执失败 → 漏做');
ok(isQuizGap({ k: 'quiz' }), '没有 ok 字段的 quiz（结果不明）→ 按漏做处理');

// [2] solveQuizNode 的各类失败返回码都要算漏做
for (const k of [
  'quiz-solve-fail',
  'quiz-fetch',
  'quiz-low-confidence',
  'quiz-no-answer',
  'quiz-no-llm',
  'quiz-blank-abort',
  'quiz-font-abort',
  'quiz-stem-img-abort',
  'quiz-already',
  'quiz-captcha',
  'quiz-reedit-blocked',
  'quiz-reedit-fail',
  'quiz-reedit-fetch-fail',
]) {
  ok(isQuizGap({ k }), k + ' → 漏做');
}

// [3] 故意的跳过（policy=skip / dryRun 演练）不算漏做
ok(INTENTIONAL_SKIP_KINDS.length === 3, '预期跳过名单固定 3 个', INTENTIONAL_SKIP_KINDS);
ok(!isQuizGap({ k: 'quiz-skip' }), 'quizPolicy=skip 主动跳过 → 不算漏做');
ok(!isQuizGap({ k: 'quiz-dry' }), 'dryRun 演练 → 不算漏做');
ok(!isQuizGap({ k: 'quiz-reedit-dry' }), '重做页 dryRun 演练 → 不算漏做');

// [4] 非测验结果不能误判
for (const r of [
  { k: 'doc-end' },
  { k: 'doc-unconfirmed' },
  { k: 'video-end' },
  { k: 'work-solved' },
  { k: 'nopdfframe' },
  {},
  null,
  undefined,
  'quiz-solve-fail',
]) {
  ok(!isQuizGap(r), '非测验结果不算漏做：' + JSON.stringify(r));
}

// [5] 以后新增的 quiz-* 返回码默认纳入（宁可多报，不可漏报）
ok(isQuizGap({ k: 'quiz-brand-new-failure' }), '未知的 quiz-* 返回码默认算漏做');

// [6] 从节点结果里筛选
const results = [
  { card: 0, k: 'doc-end' },
  { card: 0, frame: 0, k: 'quiz-solve-fail' },
  { card: 1, frame: 0, k: 'quiz', ok: true },
  { card: 1, frame: 1, k: 'quiz-skip' },
  { card: 2, frame: 0, k: 'quiz-blank-abort' },
];
const gaps = collectQuizGaps(results);
ok(gaps.length === 2, '混合结果里只挑出 2 条漏做', gaps);
ok(collectQuizGaps(null).length === 0, 'null 结果 → 空数组');
ok(quizGapKinds(gaps).join(',') === 'quiz-solve-fail,quiz-blank-abort', '返回码去重且保序', quizGapKinds(gaps));

// [7] 记账：节点计数 +1、明细逐卷保留
{
  const progress = { nodesQuizUnconfirmed: 2 };
  const bucket = [];
  const n = noteQuizGaps({
    progress,
    bucket,
    node: { kid: 1243536427, name: '1.5 性别文化与君臣之道' },
    gaps,
    at: '2026-12-02T08:02:07.000Z',
  });
  ok(n === 2, '返回记下的条目数 2', n);
  ok(progress.nodesQuizUnconfirmed === 3, '节点计数按节点 +1（不是按卷）', progress.nodesQuizUnconfirmed);
  ok(bucket.length === 2, '明细按卷写入 bucket', bucket);
  ok(bucket[0].kid === '1243536427', '明细保留 kid（字符串）', bucket[0]);
  ok(bucket[0].name === '1.5 性别文化与君臣之道', '明细保留节点名');
  ok(bucket[1].card === 2 && bucket[1].frame === 0, '明细保留卡片/框架序号', bucket[1]);
  ok(bucket[0].at === '2026-12-02T08:02:07.000Z', '明细带时间戳', bucket[0].at);
}
{
  const progress = {};
  const n = noteQuizGaps({ progress, bucket: null, node: null, gaps: [{ k: 'quiz-fetch' }] });
  ok(n === 1 && progress.nodesQuizUnconfirmed === 1, '没有计数时从 0 起算');
}
{
  const progress = { nodesQuizUnconfirmed: 5 };
  const bucket = [];
  const n = noteQuizGaps({ progress, bucket, node: { kid: 1 }, gaps: [] });
  ok(n === 0 && progress.nodesQuizUnconfirmed === 5 && bucket.length === 0, '没有漏做时什么都不改');
}

console.log(fails ? `\nquiz-audit: ${fails} 项失败` : '\nquiz-audit: 全部通过');
process.exit(fails ? 1 : 0);
