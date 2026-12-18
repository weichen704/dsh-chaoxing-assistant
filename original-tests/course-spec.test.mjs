// 「指定课程」匹配回归测试（不打包进插件）：node test/course-spec.test.mjs
// 背景：v2.2.4 及以前，autopilot 只把 courses 当 courseid 处理，用户传课程名时
// 匹配不到任何课 → 队列为空 → 直接 done，面板看起来「开始成功」但一门课都没跑。
// 覆盖：课程名（带空格/标点/冒号）精确与包含匹配、courseid、courseid:clazzid、
// 歧义（多门同名）、0 命中、顺序保持与去重。
import assert from 'node:assert/strict';

const { normTitle, splitCourseSpec, matchesWanted, pickWanted } = await import('../lib/autopilot.mjs');

let n = 0;
const ok = (cond, name) => {
  assert.ok(cond, name);
  n += 1;
};
const eq = (actual, expect, name) => {
  assert.deepEqual(actual, expect, name);
  n += 1;
};

/* ---------------- 课程清单夹具 ---------------- */
const courses = [
  { courseid: '2301', clazzid: '501', cpi: '1', title: '电路与磁路' },
  { courseid: '2302', clazzid: '502', cpi: '2', title: '电工电子技术' },
  { courseid: '2303', clazzid: '503', cpi: '3', title: '大学英语 I（2024 秋）' },
  { courseid: '2304', clazzid: '504', cpi: '4', title: '大学英语 II（2024 秋）' },
];

/* ---------------- normTitle ---------------- */
console.log('\n[1] normTitle');
eq(normTitle(' 电路 与 磁路（2024） '), '电路与磁路2024', '去空格/括号');
eq(normTitle('大学英语 I'), '大学英语i', '小写');
eq(normTitle(null), '', 'null → 空串');
eq(normTitle('《形势与政策》'), '形势与政策', '书名号');
eq(normTitle('A-B_C'), 'abc', '连字符/下划线');

/* ---------------- splitCourseSpec ---------------- */
console.log('\n[2] splitCourseSpec');
{
  const name = splitCourseSpec('电路与磁路');
  eq(name.courseid, '', '课程名不当成 courseid');
  eq(name.title, '电路与磁路', '整串保留为标题');

  const dotted = splitCourseSpec('形势与政策：专题一');
  eq(dotted.courseid, '', '带冒号的课程名不按分隔符切碎');
  eq(dotted.title, '形势与政策：专题一', '带冒号的课程名整体保留');

  const id = splitCourseSpec('2301:501:1');
  eq(id.courseid, '2301', 'courseid');
  eq(id.clazzid, '501', 'clazzid');
  eq(id.cpi, '1', 'cpi');

  const bare = splitCourseSpec('2301');
  eq(bare.courseid, '2301', '纯数字 courseid');
  eq(bare.title, '', '纯数字不带标题');

  eq(splitCourseSpec('   '), null, '空白 → null');
  eq(splitCourseSpec(null), null, 'null → null');
}

/* ---------------- matchesWanted ---------------- */
console.log('\n[3] matchesWanted');
ok(matchesWanted(courses[0], ['电路与磁路']), '课程名全等');
ok(matchesWanted(courses[0], ['电路']), '课程名包含（spec 是子串）');
ok(matchesWanted(courses[0], ['电路 与 磁路']), '课程名带空格仍命中');
ok(matchesWanted(courses[0], ['2301']), 'courseid 命中');
ok(matchesWanted(courses[0], ['2301:501']), 'courseid:clazzid 命中');
ok(!matchesWanted(courses[0], ['2301:502']), 'clazzid 不一致不命中');
ok(!matchesWanted(courses[0], ['2302']), '别的 courseid 不命中');
ok(!matchesWanted(courses[0], ['']), '空 spec 不命中');
ok(!matchesWanted(courses[0], []), '空 wanted 不命中');

/* ---------------- pickWanted：选课 ---------------- */
console.log('\n[4] pickWanted 选课');
{
  // 回归重点：以前传课程名配合 filter(matchesWanted) 会得到 0 门
  const r1 = pickWanted(courses, ['电工电子技术']);
  eq(r1.picked.length, 1, '课程名命中 1 门（回归：以前是 0 门）');
  eq(r1.picked[0].courseid, '2302', '命中的是 2302');
  eq(r1.misses, [], '没有未命中');
  eq(r1.ambiguous, [], '没有歧义');

  const r2 = pickWanted(courses, ['2301']);
  eq(r2.picked.length, 1, 'courseid 命中 1 门');
  eq(r2.picked[0].title, '电路与磁路', 'courseid 对应标题正确');

  const r3 = pickWanted(courses, ['磁路']);
  eq(r3.picked.length, 1, '包含匹配命中 1 门');

  const r4 = pickWanted(courses, ['大学英语 I（2024 秋）']);
  eq(r4.picked.length, 1, '全名精确命中（不会因为包含关系歧义）');
  eq(r4.picked[0].courseid, '2303', '精确命中的是 2303');

  const r5 = pickWanted(courses, ['2301', '电工电子技术']);
  eq(r5.picked.map((c) => c.courseid), ['2301', '2302'], '保持用户给的顺序');

  const r6 = pickWanted(courses, ['电路与磁路', '2301']);
  eq(r6.picked.length, 1, '同一门课去重');
}

/* ---------------- pickWanted：歧义 / 未命中 ---------------- */
console.log('\n[5] pickWanted 歧义与未命中');
{
  const amb = pickWanted(courses, ['大学英语']);
  eq(amb.picked.length, 0, '歧义时先不选（交调用方报错）');
  eq(amb.ambiguous.length, 1, '记录一条歧义');
  eq(amb.ambiguous[0].options.length, 2, '歧义候选 2 门');

  const miss = pickWanted(courses, ['不存在的课']);
  eq(miss.picked.length, 0, '未命中不选');
  eq(miss.misses, ['不存在的课'], '记录未命中 spec');

  const mixed = pickWanted(courses, ['2302', '不存在的课']);
  eq(mixed.picked.map((c) => c.courseid), ['2302'], '部分命中时仍选中的课');
  eq(mixed.misses, ['不存在的课'], '未命中的那条单独记录');

  const empty = pickWanted(courses, []);
  eq(empty.picked.length, courses.length, 'wanted 为空 → 全部课程');
  eq(empty.misses, [], '空 wanted 无未命中');
}

console.log(`\n${n} 项通过 course-spec`);
