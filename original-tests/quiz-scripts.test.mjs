// 章节测验注入脚本的回归检查（不启动浏览器）：
// 这些常量会被 page.evaluate 注入浏览器，语法错或判据退回旧逻辑都必须在这里报红。
import { QUIZ_STATE, QUIZ_BLANK_COUNT, QUIZ_CONFIRM, quizFillExpr, quizReeditFillExpr } from '../lib/extract.mjs';

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};
const compiles = (name, code) => {
  try {
    new Function('return ' + code);
    ok(true, name + ' 可编译');
  } catch (e) {
    ok(false, name + ' 可编译', String((e && e.message) || e));
  }
};

compiles('QUIZ_STATE', QUIZ_STATE);
compiles('QUIZ_BLANK_COUNT', QUIZ_BLANK_COUNT);
compiles('QUIZ_CONFIRM', QUIZ_CONFIRM);
compiles('quizFillExpr', quizFillExpr([{ i: 0, letters: ['A'], texts: ['选项文字'] }]));
compiles('quizReeditFillExpr', quizReeditFillExpr([{ i: 0, letters: ['A'] }]));

ok(QUIZ_STATE.includes('answered: answered'), 'QUIZ_STATE 返回真实作答数 answered');
ok(!QUIZ_STATE.includes("graded = target.querySelectorAll('.Py_answer').length"), 'QUIZ_STATE 不再用 .Py_answer 数量冒充已判分');
ok(QUIZ_BLANK_COUNT.includes('我的答案[：:]'), '空题统计按「我的答案」回显判断');
ok(!QUIZ_BLANK_COUNT.includes("if (n.querySelector('.Py_answer')) answered = true"), '空 .Py_answer 占位不再算已答');
ok(QUIZ_CONFIRM.includes('var yes = /^(确定|确认|是)$/;'), '确认按钮只认 确定/确认/是');
ok(QUIZ_CONFIRM.includes('pending: true'), '找不到确认框时返回 pending，调用方继续等');
ok(!QUIZ_CONFIRM.includes('|提交|'), '确认脚本的文本兜底不含「提交」');
ok(!QUIZ_CONFIRM.includes("'继续答题'"), '确认脚本不会把「继续答题」当确认按钮点击');
ok(quizFillExpr([]).includes('input[type=radio], input[type=checkbox]'), '回填会点选项内部的 input');
ok(quizFillExpr([]).includes("dispatchEvent(new Event('change'"), '点不动时兜底派发 change');
ok(quizReeditFillExpr([]).includes('wanted.indexOf(letter)'), '重做页按单字母数组匹配，空字母不再恒真');

if (fails) {
  console.log('\nquiz-scripts: ' + fails + ' 项失败');
  process.exit(1);
}
console.log('\nquiz-scripts: 全部通过');
