// 章节测验「做完没有」的回归测试（纯函数）。
// 背景：全自动刷课曾把 21 个章节测验整批当成「已完成」跳过；根因是
//   (1) 桌面端看到条目级的「任务点已完成」就当测验做完了；
//   (2) 网页端看到每题都有空的 .Py_answer 占位就把整卷判成「已提交」。
// 这两个判据一旦再被改坏，这里必须立刻报红。
import { quizPageVerdict, QUIZ_NAME_RE } from '../lib/quizstate.mjs';
import { quizAlreadySubmitted, answerCacheUsable } from '../lib/quiz.mjs';

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};

// [1] 网页端：是否已经交过卷
ok(!quizAlreadySubmitted({ submitted: false, attempted: false, graded: 0, total: 0 }), '空卷不算已交');
ok(!quizAlreadySubmitted({ submitted: false, attempted: true, graded: 39, total: 39, answered: 0 }), '每题都有空占位不算已交（本次修复的核心）');
ok(!quizAlreadySubmitted({ submitted: false, attempted: false, graded: 39, total: 39, answered: 0 }), '没有回显、只是 graded=total 不算已交');
ok(quizAlreadySubmitted({ submitted: true, attempted: true, graded: 39, total: 39, answered: 0 }), '页面回显提交成功 → 已交');
ok(!quizAlreadySubmitted({ submitted: false, attempted: true, graded: 2, total: 3, answered: 2 }), '只有部分题带我的答案 → 未交');
ok(quizAlreadySubmitted({ submitted: false, attempted: true, graded: 3, total: 3, answered: 3 }), '每题都有我的答案 → 已交');
ok(!quizAlreadySubmitted({ submitted: false, attempted: true, graded: 3, total: 3, answered: 1 }), '只有一题读出我的答案 → 未交');

// [2] 桌面端：测验标签页状态
ok(quizPageVerdict('任务点已完成 已完成 第一章 章节测验') === 'pending', '条目级「任务点已完成」不再冒充测验完成');
ok(quizPageVerdict('本次成绩 85 分 已提交') === 'done', '成绩回显 → done');
ok(quizPageVerdict('得分：92 查看答案') === 'done', '得分/查看答案 → done');
ok(quizPageVerdict('待批阅 已提交') === 'done', '待批阅 → done');
ok(quizPageVerdict('第一章 单元测验 开始答题') === 'pending', '开始答题 → pending');
ok(quizPageVerdict('单选题 1. 以下… A. B. C. D. 交卷') === 'pending', '题目+交卷 → pending');
ok(quizPageVerdict('未作答') === 'pending', '未作答 → pending');
ok(quizPageVerdict('') === 'unknown', '空文本 → unknown');
ok(quizPageVerdict('第一章 影视概说 视频 章节测验') === 'pending', '只有章节测验字样也 judge 成 pending（需进入看题）');
ok(quizPageVerdict('本次成绩 60 再测一次') === 'done', '已有成绩、可再测 → done（不再重做）');
// 2026-11 客户端真实 OCR 采样（logs/plugin.jsonl tab-fallback）：旧判据在这里返回「已完成」直接跳过
const realOcr =
  '；尔霍夫定律 !路中电位的 ，一章测试 《的分析方法 、章重难点 1个待完成任务点 0 一．早．氵则讠 ．任务点已完成 寻 章节测验 第一章测试 题量：7满分：';
ok(quizPageVerdict(realOcr) === 'pending', '真实客户端测验清单 OCR 采样 → pending');

// [3] 目录里识别测验节点
ok(QUIZ_NAME_RE.test('1.4 章节测验'), '1.4 章节测验 命中');
ok(QUIZ_NAME_RE.test('第五章 单元测试'), '第五章 单元测试 命中');
ok(!QUIZ_NAME_RE.test('1.1 影视概说'), '普通视频节点不命中');
ok(!QUIZ_NAME_RE.test('第一章测试题解析'), '题目解析不命中');

// [4] 答案缓存能不能复用（字体指纹 + 解码覆盖率）
{
  const fontQuiz = { md5: 'abc123', fontFound: true, decodeRatio: 0.95 };
  const noFontQuiz = { md5: '', fontFound: false, decodeRatio: 0 };
  const good = { answers: [{ i: 0, letters: ['A'] }], minConfidence: 0.75, fontMd5: 'abc123', decodeRatio: 0.95 };
  ok(answerCacheUsable(good, fontQuiz, 0.75).ok, '字体指纹一致 + 解码率高 → 可复用');
  ok(!answerCacheUsable(null, fontQuiz, 0.75).ok, '没有缓存 → 不复用');
  ok(!answerCacheUsable({ ...good, answers: [] }, fontQuiz, 0.75).ok, '空答案 → 不复用');
  ok(!answerCacheUsable({ ...good, fontMd5: undefined, decodeRatio: undefined }, fontQuiz, 0.75).ok, '旧缓存没有字体指纹 → 遇到带字体的卷不复用');
  ok(!answerCacheUsable({ ...good, fontMd5: 'other' }, fontQuiz, 0.75).ok, '字体换过（md5 不同）→ 不复用');
  ok(!answerCacheUsable({ ...good, decodeRatio: 0.2 }, fontQuiz, 0.75).ok, '当时只解出 20% 字形 → 不复用');
  ok(!answerCacheUsable({ ...good, decodeRatio: undefined }, fontQuiz, 0.75).ok, '缺解码率 → 不复用（宁可不交）');
  ok(!answerCacheUsable({ ...good, minConfidence: 0.4 }, fontQuiz, 0.75).ok, '这次门限更高 → 不复用');
  ok(!answerCacheUsable(good, { md5: 'abc123', fontFound: true, decodeRatio: 0.2 }, 0.75).ok, '当前这一页字体没解开（即使旧缓存当时是好的）→ 不复用');
  const legacyNoFont = { answers: [{ i: 0, letters: ['B'] }], minConfidence: 0.75 };
  ok(answerCacheUsable(legacyNoFont, noFontQuiz, 0.75).ok, '无字体卷的旧缓存（md5 都是空）→ 仍可复用');
}

if (fails) {
  console.log(`\nquiz-done: ${fails} 项失败`);
  process.exit(1);
}
console.log('\nquiz-done: 全部通过');
