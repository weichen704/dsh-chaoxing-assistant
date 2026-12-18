// 目录读取回归（2026-12-09「其他课程目录也要读取成功」修复）：
// 1) 课程本来没有章节（插花艺术 261195419）→ 页面写「暂无章节内容」时应返回 []（合法空目录），不是抛「读取课程目录失败」；
// 2) 课程属于另一个学习单位（Python程序设计 232221444）→ 入口 302 到登录页，要给出「不在我的课程列表里」的准确结论，而不是重试 5 轮；
// 3) state.json 里的 clazzid/cpi 过期 → 用「我的课程」列表纠正一次后重试成功；
// 4) 有章节的课程走新版课程页子框架，行数原样返回；
// 5) 「暂无章节内容」要连续两次命中才算数（第一次命中后目录出来了，仍要读出行）。
import { readCatalog } from '../lib/chaoxing.mjs';

const LOGIN = 'https://passport2.chaoxing.com/login?refer=x&fid=220375';
const MID = 'https://mooc1.chaoxing.com/visit/stucoursemiddle';
const STU = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu';
const CAT = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse';
const LIST = 'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/interaction';

let fails = 0;
function ok(cond, name, extra) {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
}

/** 表达式分类：测试替身靠它区分「求值的是哪段脚本」 */
function kind(expr) {
  const s = String(expr);
  if (s.includes('searchParams')) return 'index';
  if (s.includes('location.href')) return 'href';
  if (s.includes('knowledgeJobCount')) return 'total';
  if (s.includes('暂无章节内容')) return 'empty';
  if (s.includes('.chapter_item')) return 'catalog';
  return 'other';
}

/** 造一个假 Page：只实现 readCatalog 用到的方法，全部同步状态机 */
function makePage(impl) {
  const events = [];
  const page = {
    events,
    async goto(url) {
      events.push(['goto', String(url)]);
      return impl.goto ? impl.goto(String(url), page) : null;
    },
    async evaluate(expr) {
      const k = kind(expr);
      events.push(['eval', k]);
      return impl.evaluate ? impl.evaluate(k, expr, page) : null;
    },
    async evaluateInFrame(match, expr) {
      const k = kind(expr);
      events.push(['frame', k]);
      return impl.evaluateInFrame ? impl.evaluateInFrame(k, expr, page) : null;
    },
    async frameList() {
      return impl.frameList ? impl.frameList(page) : [];
    },
    async send() {
      return null;
    },
  };
  return page;
}

const FAST = { attempts: 1, polls: 2, pollMs: 200, framePolls: 2, framePollMs: 300, frameWaitMs: 2000, waitMs: 2000 };
const baseCourse = (extra) => Object.assign({ courseid: '261195419', clazzid: '152798439', cpi: '491134124', enc: '', name: '插花艺术' }, extra || {});

// ---------------- 1) 空目录课程：返回 []，并记一条 catalog-empty ----------------
{
  let href = '';
  const logs = [];
  const page = makePage({
    goto(url) {
      href = url.startsWith(MID) ? STU + '?courseid=261195419&clazzid=152798439&cpi=491134124' : url;
      return null;
    },
    evaluate(k) {
      if (k === 'href') return href;
      if (k === 'catalog') return null;
      // 新版课程页（stu）正文里没有「暂无章节内容」，老版目录页才有
      if (k === 'empty') return href.includes('/mycourse/stu?') ? 0 : 1;
      if (k === 'total') return 0;
      return null;
    },
    evaluateInFrame() {
      return null; // 没有「章节」子框架
    },
    frameList() {
      return [{ frameId: 'MAIN', url: href }];
    },
  });
  const rows = await readCatalog(page, baseCourse(), { log: (o) => logs.push(o) }, FAST);
  ok(Array.isArray(rows) && rows.length === 0, '空目录课程返回 []（不再抛读取失败）', rows);
  ok(logs.some((l) => l.ev === 'catalog-empty'), '记了 catalog-empty 日志', logs.map((l) => l.ev));
  ok(page.events.filter((e) => e[0] === 'goto').length >= 2, '新版课程页失败后回退老版目录页', page.events.filter((e) => e[0] === 'goto'));
}

// ---------------- 2) 别的学习单位的课：入口跳登录页且不在课程列表里 → 准确报错 ----------------
{
  const logs = [];
  const page = makePage({
    goto(url) {
      if (url.startsWith(MID)) return (globalThis.__href = LOGIN);
      if (url.startsWith(LIST)) return (globalThis.__href = LIST);
      return (globalThis.__href = LOGIN);
    },
    evaluate(k) {
      if (k === 'href') return globalThis.__href;
      if (k === 'index') return [
        ['254745984', '161449569', '491134124', '高电压技术'],
        ['261195419', '152798439', '491134124', '插花艺术'],
      ];
      if (k === 'total') return 0;
      return null;
    },
    evaluateInFrame() {
      return null;
    },
    frameList() {
      return [{ frameId: 'MAIN', url: LOGIN }];
    },
  });
  let err = null;
  try {
    await readCatalog(page, baseCourse({ courseid: '232221444', clazzid: '155505596', cpi: '491134173', name: 'Python程序设计' }), { log: (o) => logs.push(o) }, FAST);
  } catch (e) {
    err = e;
  }
  const msg = err ? String(err.message) : '';
  ok(!!err, '抛错（而不是静默返回空）');
  ok(msg.includes('不在当前登录的「我的课程」里'), '错误文案说明课程不在当前单位', msg);
  ok(msg.includes('232221444'), '错误文案带 courseid', msg);
  ok(logs.some((l) => l.ev === 'course-index'), '读过课程列表索引', logs.map((l) => l.ev));
  ok(logs.some((l) => l.ev === 'catalog-not-in-index'), '记了 catalog-not-in-index', logs.map((l) => l.ev));
}

// ---------------- 3) clazzid/cpi 过期：用课程列表纠正一次后重试成功 ----------------
{
  const logs = [];
  let href = '';
  const gotos = [];
  const page = makePage({
    goto(url) {
      gotos.push(url);
      if (url.startsWith(MID)) {
        // 旧参数直接 302 到登录页；纠正后的参数能进课程页
        href = url.includes('clazzid=152798439') ? STU + '?courseid=261195419&clazzid=152798439&cpi=491134124' : LOGIN;
      } else if (url.startsWith(LIST)) {
        href = LIST;
      } else {
        href = url;
      }
      return null;
    },
    evaluate(k) {
      if (k === 'href') return href;
      if (k === 'index') return [['261195419', '152798439', '491134124', '插花艺术']];
      if (k === 'catalog') return null;
      if (k === 'empty') return 0;
      if (k === 'total') return 0;
      return null;
    },
    evaluateInFrame(k) {
      if (k === 'catalog') return [['1001', 2, '1.1 绪论', 0, 0], ['1002', 1, '1.2 插花史', 1, 0]];
      return 0;
    },
    frameList() {
      return [{ frameId: 'MAIN', url: href }, { frameId: 'ZJ', url: CAT + '?courseid=261195419&clazzid=152798439' }];
    },
  });
  const rows = await readCatalog(page, baseCourse({ clazzid: '999999', cpi: '111' }), { log: (o) => logs.push(o) }, FAST);
  ok(Array.isArray(rows) && rows.length === 2, '纠正入口参数后读到 2 行', rows && rows.length);
  ok(logs.some((l) => l.ev === 'catalog-entry-fix'), '记了 catalog-entry-fix', logs.map((l) => l.ev));
  ok(gotos.some((u) => u.includes(MID) && u.includes('clazzid=152798439')), '用列表里的 clazzid 重新打开了课程入口', gotos);
  ok(rows && rows[0] && rows[0].total === 3, '行和 total 归一化正确', rows && rows[0]);
}

// ---------------- 4) 有章节的课：子框架行数原样返回 ----------------
{
  let href = '';
  const page = makePage({
    goto(url) {
      href = url.startsWith(MID) ? STU + '?courseid=254745984&clazzid=161449569&cpi=491134124' : url;
      return null;
    },
    evaluate(k) {
      if (k === 'href') return href;
      if (k === 'catalog') return null;
      if (k === 'empty') return 0;
      if (k === 'total') return 0;
      return null;
    },
    evaluateInFrame(k) {
      if (k === 'catalog') {
        const out = [];
        for (let i = 0; i < 47; i++) out.push(['k' + i, 1, '节点' + i, 0, 0]);
        return out;
      }
      return 0;
    },
    frameList() {
      return [{ frameId: 'MAIN', url: href }, { frameId: 'ZJ', url: CAT + '?courseid=254745984' }];
    },
  });
  const rows = await readCatalog(page, baseCourse({ courseid: '254745984', clazzid: '161449569', name: '高电压技术' }), { log: () => {} }, FAST);
  ok(rows && rows.length === 47, '新版课程页子框架 47 行全部读到', rows && rows.length);
}

// ---------------- 5) 「暂无章节内容」只命中一次不算空目录 ----------------
{
  const logs = [];
  let href = '';
  let empties = 0;
  let reads = 0;
  const page = makePage({
    goto(url) {
      // 直接跑到老版目录页（没有课程入口参数，A 路跳过）
      href = url;
      return null;
    },
    evaluate(k) {
      if (k === 'href') return href;
      if (k === 'catalog') {
        reads += 1;
        return reads >= 2 ? [['2001', 1, '2.1 章节', 0, 0]] : null;
      }
      if (k === 'empty') {
        empties += 1;
        return empties === 1 ? 1 : 0;
      }
      if (k === 'total') return 0;
      return null;
    },
    evaluateInFrame() {
      return null;
    },
    frameList() {
      return [];
    },
  });
  const rows = await readCatalog(page, baseCourse({ clazzid: '', cpi: '' }), { log: (o) => logs.push(o) }, { attempts: 1, polls: 3, pollMs: 200 });
  ok(rows && rows.length === 1, '空目录提示只出现一次时继续轮询并读到目录', rows && rows.length);
  ok(!logs.some((l) => l.ev === 'catalog-empty'), '没有误判成空目录', logs.map((l) => l.ev));
}

console.log(fails ? 'catalog-read: ' + fails + ' 项失败' : 'catalog-read: 全部通过');
process.exit(fails ? 1 : 0);
