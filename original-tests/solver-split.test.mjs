// 求解器「整组解析失败就拆半重问」的离线测试（mock 大模型，不需要 Edge / 网络）。
// 背景：2026-12-02 的监视报告里，节点 1.5 的 4 题测验连续两次 truncation-retry、
// 两轮 missing 补答都失败，整卷被跳过（quizzesSkipped=1），课程却继续推进并记 node-done。
// 修复：一组题一条答案都没解析出来时，把题量对半拆开重问，最多拆 2 层。
import { solveQuiz } from '../lib/solver.mjs';

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};

// 从提示词里取出这一组的题目（题目数据是单独一行 JSON 数组）
const payloadOf = (user) => {
  const line = String(user || '')
    .split('\n')
    .map((s) => s.trim())
    .find((s) => s.startsWith('[{') && s.includes('"i"'));
  if (!line) return [];
  try {
    const arr = JSON.parse(line);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
};

const mkItems = (ids) =>
  ids.map((i) => ({
    i,
    type: 'single',
    stem: '第' + i + '题的题干',
    opts: [
      { letter: 'A', text: '选项甲' },
      { letter: 'B', text: '选项乙' },
    ],
  }));

// 题量 >2 的组一律返回无法解析的文本；题量 <=2 的组返回每个题号各一条合法答案。
const mockLlm = (limit, calls) => ({
  text: async ({ user }) => {
    const items = payloadOf(user);
    calls.push(items.map((x) => x.i));
    if (items.length > limit || !items.length) {
      return { text: '抱歉，这次我没办法只输出 JSON。', model: 'mock', usage: { inputTokens: 10, outputTokens: 12, totalTokens: 22 } };
    }
    const answers = items.map((it) => ({
      i: it.i,
      type: 'single',
      letters: [it.options[0].letter],
      text: '',
      confidence: 0.9,
      reason: 'mock',
    }));
    return { text: JSON.stringify({ answers, notes: '' }), model: 'mock', usage: { inputTokens: 20, outputTokens: 40, totalTokens: 60 } };
  },
});

// [1] 4 题的组：第一轮整组失败 → 拆成 2+2 → 各答一半，4 题都拿到答案
const log = [];
const calls = [];
const res = await solveQuiz({ llm: mockLlm(2, calls), log: (o) => log.push(o), course: { title: '测试课' }, kid: 1, items: mkItems([1, 2, 3, 4]) });
ok(res.ok === true, '拆半后整卷可作答', res.error);
ok(res.plan.length === 4, '最终 4 题都有作答计划', res.plan.length);
ok(res.answers.length === 4, '最终 4 题都有答案记录', res.answers.length);
ok(
  [1, 2, 3, 4].every((i) => res.plan.some((p) => Number(p.i) === i)),
  '1..4 题号齐全',
  res.plan.map((p) => p.i),
);
ok(res.split === 1, '拆分计数为 1', res.split);
const splitLogs = log.filter((l) => l.ev === 'solve-quiz-split');
ok(splitLogs.length === 1, '日志里有一条 solve-quiz-split', splitLogs.length);
ok(!!splitLogs[0] && splitLogs[0].questions === 4, '拆分日志记录了原题量 4', splitLogs[0]);
ok(calls.some((ids) => ids.length === 4), '确实先按 4 题整组问过一次', calls);
ok(calls.filter((ids) => ids.length === 2).length >= 2, '拆出的两个 2 题组都被问过', calls);
ok(res.chunks === 3, '最终处理了 3 个分组（1 次失败 + 2 个半组）', res.chunks);

// [2] 单题失败不拆分（避免无限递归），结果明确失败
const log2 = [];
const res2 = await solveQuiz({ llm: mockLlm(0, []), log: (o) => log2.push(o), course: { title: '测试课' }, kid: 2, items: mkItems([9]) });
ok(res2.ok === false, '单题全失败 → 整卷失败（不静默成功）', res2.ok);
ok(res2.split === 0, '单题不拆分', res2.split);
ok(!log2.some((l) => l.ev === 'solve-quiz-split'), '单题没有拆分日志');

// [3] 空文本不触发拆分（没东西可拆，直接留给上层判失败）
const log3 = [];
const emptyLlm = { text: async () => ({ text: '', model: 'mock', usage: { inputTokens: 1, outputTokens: 0, totalTokens: 1 } }) };
const res3 = await solveQuiz({ llm: emptyLlm, log: (o) => log3.push(o), course: { title: '测试课' }, kid: 3, items: mkItems([1, 2]) });
ok(res3.ok === false, '空回复 → 失败', res3.ok);
ok(res3.split === 0, '空回复不拆分', res3.split);

console.log(fails ? `\nsolver-split: ${fails} 项失败` : '\nsolver-split: 全部通过');
process.exit(fails ? 1 : 0);
