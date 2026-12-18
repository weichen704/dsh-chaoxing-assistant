// 完成/交卷判据的纯函数回归（表驱动）：这些决定"能不能算完成""要不要交卷"，改一处必须立刻被发现。
import { videoPlayedEnough, countMissingAnswers, submitGate, shouldStopUnconfirmed } from '../lib/judge.mjs';

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};

// [1] 视频看完判据
ok(videoPlayedEnough({ t: 100, d: 100 }), '播到 100% 算完成');
ok(videoPlayedEnough({ t: 98.5, d: 100 }), '98.5% 算完成');
ok(!videoPlayedEnough({ t: 98.4, d: 100 }), '98.4% 不算完成');
ok(videoPlayedEnough({ t: 1, d: 100, ended: true }), 'ended 优先');
ok(!videoPlayedEnough({ t: 50, d: 0 }), 'duration=0 不靠位置判定');
ok(!videoPlayedEnough({ t: 50, d: 100 }), '播一半不算完成');

// [2] 计划覆盖度
const items = [{ i: 0 }, { i: 1 }, { i: 2 }];
ok(countMissingAnswers(items, [{ i: 0 }, { i: 1 }, { i: 2 }]).blanks === 0, '三题全答');
const m = countMissingAnswers(items, [{ i: 0 }, { i: 2 }]);
ok(m.blanks === 1 && m.missing[0] === 1, '缺 1 道题', m);
ok(countMissingAnswers([], []).blanks === 0, '空卷不算空题');

// [3] 提交闸门：页面数得清时以页面为准
ok(submitGate({ items, plan: items, blanks: 0, countOk: true }).ok, '页面无空题 → 可交');
ok(!submitGate({ items, plan: items, blanks: 2, countOk: true }).ok, '页面有 2 空题 → 不交（计划满也不行）');
ok(submitGate({ items, plan: items, blanks: 2, countOk: true, maxBlanks: 2 }).ok, '允许 2 空题时放行');
ok(!submitGate({ items, plan: [{ i: 0 }], countOk: false }).ok, '数不清时退回计划覆盖度，缺题不交');
ok(submitGate({ items: [], plan: [], countOk: false }).ok, '无题目不拦');
const g = submitGate({ items, plan: [{ i: 0 }], blanks: null, countOk: false });
ok(g.source === 'plan' && /没有答案/.test(g.reason), 'reason 说明缺几题', g);

// [4] 未确认止损
ok(!shouldStopUnconfirmed(1, 3), '1 次不停');
ok(!shouldStopUnconfirmed(2, 3), '2 次不停');
ok(shouldStopUnconfirmed(3, 3), '3 次停');
ok(shouldStopUnconfirmed(5, 0) === false, 'max=0 = 关闭确认，永不停机');
ok(shouldStopUnconfirmed(9, -1) === false, '负数同样视为关闭');

console.log(fails ? `\n${fails} 项失败` : '\n全部通过');
process.exit(fails ? 1 : 0);
