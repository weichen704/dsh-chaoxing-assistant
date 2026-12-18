// 2026-12-08 回填修复的回归测试（纯函数 + 源码接线，不启动 Edge、不碰数据目录）。
// 背景：高电压技术两卷章节测验各漏 1 题（9471 第 7 题 / 7366 第 4 题）：
//   1) 回填把选项正文里的拉丁字母当成了选项字母（S1低于S2→S、払戻于Z→Z）；
//   2) 文字匹配用解码文字对页面乱码，永远对不上；
//   3) 漏题后引擎不重试、节点照样 done、任务结束报 failed=0（谎报）。
// 修复：字母只认「纯单字母」元素；提取存 raw、回填按 raw↔raw 匹配；
//       引擎对漏做测验限次重试并撤销/保留诚实记账。这里锁住这些行为。
import fs from 'node:fs';
import { normalizeRunKinds } from '../lib/engine.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachRawTexts, normalizePlan } from '../lib/quiz.mjs';
import { clearQuizGaps } from '../lib/quizaudit.mjs';

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};

const here = path.dirname(fileURLToPath(import.meta.url));
const srcExtract = fs.readFileSync(path.join(here, '..', 'lib', 'extract.mjs'), 'utf8');
const srcEngine = fs.readFileSync(path.join(here, '..', 'lib', 'engine.mjs'), 'utf8');
const srcTools = fs.readFileSync(path.join(here, '..', 'lib', 'tools.mjs'), 'utf8');

// [1] attachRawTexts：按答案字母 → 提取侧选项字母，附上原始乱码文本
{
  const answers = [{ i: 6, letters: ['B'], texts: ['B S1低于S2'] }];
  const items = [{ i: 6, opts: [
    { letter: 'A', text: 'A S1低于S2', raw: 'A S1泹于S2' },
    { letter: 'B', text: 'B S1低于S2', raw: 'B S1攩于S2' },
  ] }];
  const out = attachRawTexts(answers, items);
  ok(out !== answers && out[0] !== answers[0], '有匹配时浅拷贝，不改原对象');
  ok(out[0].rawTexts[0] === 'B S1攩于S2', '字母 B 取到对应选项的 raw', out[0].rawTexts);
  ok(answers[0].rawTexts === undefined, '原缓存对象未被污染');
}
{
  const answers = [{ i: 6, letters: ['B'] }];
  const items = [{ i: 6, opts: [{ letter: 'A', raw: 'A S1泹于S2' }] }];
  ok(attachRawTexts(answers, items)[0] === answers[0], '选项字母不匹配 → 原对象引用保留（回退旧逻辑）');
}
{
  const a0 = { i: 3, letters: ['A'], texts: ['A 不等于Z'] };
  ok(attachRawTexts([a0], [])[0] === a0, 'items 为空 → 原数组引用返回');
  ok(attachRawTexts([a0], [{ i: 3, opts: [] }])[0] === a0, '无 opts → 原对象引用返回');
  const t0 = { i: 19, text: '每雷暴日每平方公里地面上的平均落雷次数' };
  ok(attachRawTexts([t0], [{ i: 19, opts: [{ letter: 'A', raw: 'x' }] }])[0] === t0, '文本题（无 letters）不附加 rawTexts');
}
{
  // 旧缓存已带 rawTexts、且本次无法匹配时，原样保留
  const a0 = { i: 0, letters: ['A'], rawTexts: ['A 非线性'] };
  ok(attachRawTexts([a0], [{ i: 0, opts: [{ letter: 'B', raw: 'B x' }] }])[0] === a0, '无法匹配时保留已有 rawTexts');
}

// [2] clearQuizGaps：重试成功后撤销漏做痕迹
{
  const progress = { nodesQuizUnconfirmed: 2 };
  const bucket = [
    { kid: '1295719471', k: 'quiz-blank-abort' },
    { kid: '1295719471', k: 'quiz-blank-abort' },
    { kid: '1295717366', k: 'quiz-blank-abort' },
  ];
  const changed = clearQuizGaps({ progress, bucket, kid: '1295719471' });
  ok(changed === true, '有痕迹 → 返回 true');
  ok(bucket.length === 1 && bucket[0].kid === '1295717366', '只撤本节点的明细', bucket);
  ok(progress.nodesQuizUnconfirmed === 1, '节点计数 -1（按节点，不是按卷）', progress.nodesQuizUnconfirmed);
}
{
  const progress = { nodesQuizUnconfirmed: 1 };
  const bucket = [{ kid: '9', k: 'quiz-fetch' }];
  ok(clearQuizGaps({ progress, bucket, kid: 'nope' }) === false, '没有痕迹 → false，什么都不动');
  ok(bucket.length === 1 && progress.nodesQuizUnconfirmed === 1, '无痕时计数与明细不变');
  ok(clearQuizGaps({ progress: null, bucket: null, kid: '9' }) === false, '空 progress/bucket 安全');
}

// [3] normalizePlan 透传 rawTexts（回填入口用它，丢了 raw 修复就失效）
{
  const p = normalizePlan([{ i: 0, letters: ['B'], rawTexts: ['S1攩于S2'], texts: ['S1低于S2'] }]);
  ok(p[0].rawTexts[0] === 'S1攩于S2', 'normalizePlan 保留 rawTexts', p[0]);
}

// [4] 源码接线：字母只认纯单字母、raw↔raw 优先
ok(/\/\^\[A-Za-z\]\$\//.test(srcExtract), '回填字母兜底只认纯单字母（^[A-Za-z]$）');
ok(/raw: body\.replace/.test(srcExtract), '提取侧存原始乱码文本 raw');
ok(/q\.rawTexts && q\.rawTexts\[a\]/.test(srcExtract), '回填文字匹配优先 rawTexts');

// [5] 引擎接线：kinds 保留 quiz、限次重试、诚实快照
ok(normalizeRunKinds(['quiz'], 'auto').join() === 'quiz', '允许仅处理章节测验');
ok(normalizeRunKinds(['video','quiz','quiz'], 'cached').join() === 'video,quiz', '缓存测验与视频同时保留且去重');
ok(normalizeRunKinds(['document'], 'auto').join() === 'document,quiz', '按策略补入零任务点的测验');
ok(normalizeRunKinds(['video','quiz'], 'skip').join() === 'video', '关闭测验后仅保留已选任务');
ok(normalizeRunKinds([], 'auto').length === 0, '仅作业时不扩大范围');
ok(/quizRetryKids: new Set\(\)/.test(srcEngine), '任务初始化 quizRetryKids');
ok(/ev: 'node-retry'/.test(srcEngine) && /state\.attempts < 2/.test(srcEngine), '漏做测验 → 节点限次重试');
ok(/quizRetryOnly/.test(srcEngine), '重试队列豁免 stale 止损');
ok(/quizUnconfirmed: job\.progress\.nodesQuizUnconfirmed \|\| 0/.test(srcEngine), 'snapshot 暴露诚实口径 quizUnconfirmed');
ok(/attachRawTexts\(solved\.plan, data\.items/.test(srcEngine), 'reedit 路径附加 rawTexts');
ok(/attachRawTexts\(solved\.plan \|\| solved\.answers \|\| \[\], q\.items/.test(srcEngine), 'auto 路径附加 rawTexts');
ok(/attachRawTexts\(cached\.answers, q\.items \|\| \[\]\)/.test(srcEngine), 'cached 策略路径附加 rawTexts');
ok(/ev: 'quiz-recovered'/.test(srcEngine), '重试成功写 quiz-recovered 并撤销痕迹');
  ok(/quizPolicy !== 'skip' \? \['quiz'\] : \[\]/.test(srcTools), 'tools 层 kinds 补 quiz（quizPolicy 非 skip）');

if (fails) {
  console.log(`\nquiz-rawfix: ${fails} 项失败`);
  process.exit(1);
}
console.log('\nquiz-rawfix: 全部通过');
