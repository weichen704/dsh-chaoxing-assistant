import { courseSpec } from '../lib/util.mjs'
let n = 0;
let fails = 0;
const rec = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  n += 1;
  if (!cond) fails += 1;
};
const ok = (cond, name, extra) => rec(!!cond, name, extra);
const eq = (actual, expect, name) => rec(JSON.stringify(actual) === JSON.stringify(expect), name, { actual, expect });

/* ---------------- [1] courseSpec：剥掉面板里的「作业」动作后缀 ---------------- */
console.log('\n[1] courseSpec');
eq(courseSpec('python程序设计作业'), 'python程序设计', '尾部「作业」');
eq(courseSpec('python程序设计 的作业'), 'python程序设计', '尾部「的作业」');
eq(courseSpec('python程序设计（作业）'), 'python程序设计', '括号包裹');
eq(courseSpec('大学英语I 作业列表'), '大学英语I', '尾部「作业列表」');
eq(courseSpec('电路与磁路 习题'), '电路与磁路', '尾部「习题」');
eq(courseSpec('  电工电子技术  '), '电工电子技术', '普通课程名原样（去空白）');
eq(courseSpec('作业'), '作业', '「作业」本身不动（剥完不足 4 字）');
eq(courseSpec('作业治疗学基础'), '作业治疗学基础', '名字中间的「作业」不动');
eq(courseSpec(''), '', '空串');

console.log(n+' 项课程名归一化测试，失败 '+fails);process.exitCode=fails?1:0;
