// 课程发现回归测试：课程页默认「我教的课」→ 点「我学的课」→ 等卡片就绪。
// 背景（2026-12）：mooc2-ans/visit/interaction 默认停「我教的课」，学生课表要点「我学的课」
// 才经 AJAX 加载；老代码只扫默认页 → 永远 0 门课，自动模式直接 done。
// 覆盖：catUrl 不再带未验证的 stuenc、activateMyCoursesTab 的 no-tab/already/clicked/超时/异常、
// discoverCourses 多页合并与就绪日志、resolveCourse 补齐 cpi/enc 与 stucoursemiddle 兜底。
// 用法：node test/course-discover.test.mjs
import assert from 'node:assert/strict';

const {
  PICK_MY_COURSES,
  COURSE_READY,
  COURSE_PAGES,
  catUrl,
  activateMyCoursesTab,
  discoverCourses,
  resolveCourse,
} = await import('../lib/chaoxing.mjs');
const { COURSE_SCAN } = await import('../lib/extract.mjs');

let n = 0;
const ok = (cond, name) => {
  assert.ok(cond, name);
  n += 1;
};
const eq = (a, b, name) => {
  assert.deepEqual(a, b, name);
  n += 1;
};

// 假 page：按 evaluate 的表达式身份返回脚本值；goto 只记录不导航。
function fakePage(opts = {}) {
  const st = {
    url: '',
    navs: [],
    pick: opts.pick === undefined ? 'clicked' : opts.pick,
    ready: opts.ready || [2],
    scan: opts.scan || [],
    href: opts.href || '',
    stats: { pick: 0, ready: 0, scan: 0 },
  };
  const page = {
    st,
    async goto(url) {
      st.url = url;
      st.navs.push(url);
    },
    async evaluate(expr) {
      if (expr === PICK_MY_COURSES) {
        st.stats.pick += 1;
        return typeof st.pick === 'function' ? st.pick(st.url) : st.pick;
      }
      if (expr === COURSE_READY) {
        const i = Math.min(st.stats.ready, st.ready.length - 1);
        st.stats.ready += 1;
        return st.ready[i];
      }
      if (expr === COURSE_SCAN) {
        st.stats.scan += 1;
        return { courses: typeof st.scan === 'function' ? st.scan(st.url) : st.scan };
      }
      if (expr === 'location.href') {
        return typeof st.href === 'function' ? st.href(st.url) : (st.href || st.url);
      }
      return { href: st.url, text: '', title: '' };
    },
  };
  return page;
}

/* ---------------- [1] catUrl：回退未验证的 stuenc ---------------- */
console.log('\n[1] catUrl 不再追加 stuenc');
{
  const enc = 'a'.repeat(32);
  const u = catUrl({ courseid: '268069226', clazzid: '157277670', cpi: '575853036', enc });
  ok(!u.includes('stuenc'), 'catUrl 不再追加 stuenc');
  ok(u.includes('studentcourse?courseid=268069226'), 'courseid 正确');
  ok(u.includes('&clazzid=157277670&cpi=575853036'), 'clazzid/cpi 正确');
  ok(u.includes('&enc=' + enc + '&pageHeader=1'), 'enc/pageHeader 正确');
  const bad = catUrl({ courseid: '1&clazzid=evil', clazzid: '2', cpi: '', enc: '' });
  ok(!bad.includes('&clazzid=evil'), 'courseid 参数注入被转义');
}

/* ---------------- [2] activateMyCoursesTab ---------------- */
console.log('\n[2] activateMyCoursesTab 的各分支');
{
  const p = fakePage({ pick: 'no-tab' });
  const r = await activateMyCoursesTab(p, { waitMs: 80, pollMs: 5 });
  eq(r.picked, 'no-tab', '无标签页 picked=no-tab');
  eq(r.ready, false, '无标签页 ready=false');
  eq(p.st.stats.ready, 0, '无标签页不做就绪轮询');
}
{
  const p = fakePage({ pick: 'already', ready: [3] });
  const r = await activateMyCoursesTab(p, { waitMs: 500, pollMs: 10 });
  eq(r.ready, true, 'already 也轮询到就绪');
  eq(r.found, 3, 'already 读到 3 张课程卡片');
}
{
  const p = fakePage({ pick: 'clicked', ready: [0, 0, 5] });
  const r = await activateMyCoursesTab(p, { waitMs: 800, pollMs: 10 });
  eq(r.ready, true, 'clicked 轮询后 ready');
  eq(r.found, 5, '第 3 次读到 5 张卡片');
  eq(p.st.stats.ready, 3, '共轮询 3 次');
}
{
  const p = fakePage({ pick: 'clicked', ready: [0] });
  const r = await activateMyCoursesTab(p, { waitMs: 60, pollMs: 15 });
  eq(r.ready, false, '超时 ready=false 且不抛错');
  ok(p.st.stats.ready >= 2, '超时前至少轮询 2 次');
}
{
  const p = fakePage();
  p.evaluate = async () => {
    throw new Error('Navigation interrupted');
  };
  const r = await activateMyCoursesTab(p, { waitMs: 50, pollMs: 5 });
  eq(r.picked, null, 'evaluate 失败 picked=null');
  eq(r.ready, false, 'evaluate 失败不抛出');
}

/* ---------------- [3] discoverCourses ---------------- */
console.log('\n[3] discoverCourses 点击后轮询就绪');
{
  const logs = [];
  const scan = [
    { courseid: '268069226', clazzid: '157277670', cpi: '575853036', enc: 'a'.repeat(32), title: '形势与政策' },
    { courseid: '268568327', clazzid: '158289321', cpi: '575853036', enc: 'c'.repeat(32), title: '就业指导2026' },
  ];
  const p = fakePage({ pick: 'clicked', ready: [0, 2], scan });
  const r = await discoverCourses(p, { log: (e) => logs.push(e) });
  eq(r.courses.length, 2, '发现 2 门课');
  eq(r.pagesTried.length, 1, '拿到 cpi 后不再翻页');
  eq(r.courses[0].cpi, '575853036', 'cpi 保留');
  eq(r.courses[0].enc, 'a'.repeat(32), '合法 enc 保留');
  const tab = logs.find((e) => e.ev === 'course-tab');
  ok(tab && tab.ready === true, 'course-tab 日志 ready=true');
  const pageLog = logs.find((e) => e.ev === 'course-page');
  ok(pageLog && pageLog.found === 2, 'course-page 日志 found=2');
  eq(r.login.loggedIn, true, '登录态探测仍正常');
}

console.log('\n[4] discoverCourses 多页合并');
{
  const p = fakePage({
    pick: (url) => (url === COURSE_PAGES[0] ? 'no-tab' : 'already'),
    ready: [1],
    scan: (url) => url === COURSE_PAGES[0]
      ? [{ courseid: '1', clazzid: '2', enc: '', title: 'A课' }]
      : [{ courseid: '1', clazzid: '2', cpi: '999', enc: '', title: 'A课' }],
  });
  const r = await discoverCourses(p, { log: () => {} });
  eq(r.pagesTried.length, 2, '第一页没 cpi，翻到第二页');
  eq(r.courses.length, 1, '同一门课按 courseid:clazzid 合并');
  eq(r.courses[0].cpi, '999', '第二页补上 cpi');
  eq(p.st.stats.pick, 2, '每页都探测一次课程标签');
}

/* ---------------- [5] resolveCourse ---------------- */
console.log('\n[5] resolveCourse 补齐 cpi/enc');
{
  const logs = [];
  const enc = 'd'.repeat(32);
  const p = fakePage({
    pick: 'clicked',
    ready: [0, 1],
    scan: [{ courseid: '11', clazzid: '22', cpi: '33', enc, title: '测试课' }],
  });
  const c = await resolveCourse(p, { courseid: '11', clazzid: '22' }, { log: (e) => logs.push(e) });
  eq(c.cpi, '33', 'cpi 已补齐');
  eq(c.enc, enc, 'enc 已补齐');
  eq(p.st.navs.length, 1, '补齐后不再走 stucoursemiddle');
  eq(p.st.navs[0], COURSE_PAGES[0], '先试第一个课程页');
}

console.log('\n[6] resolveCourse 走 stucoursemiddle 兜底');
{
  const logs = [];
  const enc = 'e'.repeat(32);
  const p = fakePage({
    pick: 'no-tab',
    scan: [],
    href: (url) => url.includes('stucoursemiddle')
      ? 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=44&clazzid=55&cpi=66&enc=' + enc
      : url,
  });
  const c = await resolveCourse(p, { courseid: '44', clazzid: '55' }, { log: (e) => logs.push(e) });
  eq(c.cpi, '66', '从 302 地址解析 cpi');
  eq(c.enc, enc, '从 302 地址解析 enc');
  ok(p.st.navs.some((u) => u.includes('stucoursemiddle')), '走了 stucoursemiddle');
  ok(p.st.navs.every((u) => !u.includes('stuenc=')), '兜底地址也不带 stuenc');
  const mid = logs.find((e) => e.ev === 'resolve-mid');
  ok(mid && mid.enc === 'yes', 'resolve-mid 记录 enc=yes');
}

console.log('\n结果：' + n + ' 项断言全部通过');
