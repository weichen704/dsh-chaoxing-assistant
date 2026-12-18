// 离线自测：作业回填「以为填了」的三个根因（qid 丢失 / 不复核 / 点反草稿已选项）。
// 纯假 DOM + 假 page，不启动 Edge、不联网。
import { fillWork } from '../lib/work.mjs';
import { workFillExpr, workCheckExpr, workOptionPointExpr, workItemStateExpr } from '../lib/extract.mjs';

let fails = 0;
function ok(cond, name, extra) {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
}

// ---------------- 迷你 DOM ----------------
class El {
  constructor(tag, attrs = {}) {
    this.tag = tag;
    this.attrs = Object.assign({}, attrs);
    this.children = [];
    this.parentElement = null;
    this.textContent = attrs.text || '';
    this.className = attrs.class || '';
    this.style = {};
    this.rect = { left: 0, top: 0, width: 0, height: 0 };
    this.onClick = null;
    this.syntheticDead = false;
    this.checked = false;
  }
  get id() { return this.attrs.id || ''; }
  get innerText() { return this.textContent; }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? String(this.attrs[k]) : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  hasClass(c) { return (' ' + this.className + ' ').includes(' ' + c + ' '); }
  append(c) { c.parentElement = this; this.children.push(c); return c; }
  getBoundingClientRect() { return this.rect; }
  scrollIntoView() {}
  dispatchEvent() { return true; }
  click() {
    // 合成点击：模拟「批量点击落在被重渲染替换掉的节点上」——不生效
    if (this.syntheticDead) return;
    if (this.onClick) this.onClick(this);
  }
  descendants() {
    const out = [];
    const walk = (n) => { for (const c of n.children) { out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  matches(sel) { return matchSel(this, sel); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    return this.descendants().filter((n) => matchSel(n, sel));
  }
}

function simpleMatch(el, part) {
  part = part.trim();
  if (!part) return false;
  const m = part.match(/^([a-zA-Z][a-zA-Z0-9]*)?((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/);
  if (!m) return false;
  const [, tag, classes, attrs] = m;
  if (tag && el.tag !== tag.toLowerCase()) return false;
  for (const c of classes.split('.').filter(Boolean)) if (!el.hasClass(c)) return false;
  const re = /\[([\w-]+)(?:(\^?=)"([^"]*)")?\]/g;
  let a;
  while ((a = re.exec(attrs || ''))) {
    const [, key, op, val] = a;
    const got = el.getAttribute(key);
    if (got === null) return false;
    if (!op) continue;
    if (op === '=' && got !== val) return false;
    if (op === '^=' && !got.startsWith(val)) return false;
  }
  return true;
}
function matchSel(el, sel) {
  return String(sel).split(',').some((part) => simpleMatch(el, part));
}

class Doc {
  constructor() { this.elements = []; this.body = new El('body'); }
  add(el) { this.elements.push(el); this.body.append(el); return el; }
  getElementById(id) { return this.body.descendants().find((e) => e.id === id) || null; }
  querySelectorAll(sel) { return this.body.querySelectorAll(sel); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

// 一道题：4 个选项，点一下写隐藏域（和平台行为一致：hidden#answer<qid> = 字母）
function makeQuestion(doc, qid, y, opts = {}) {
  const q = new El('div', { class: 'questionLi', data: qid });
  q.rect = { left: 0, top: y, width: 700, height: 180 };
  const hidden = doc.add(new El('input', { id: 'answer' + qid, type: 'hidden' }));
  hidden.value = opts.draft ? opts.draft : '';
  const letters = ['A', 'B', 'C', 'D'];
  letters.forEach((L, i) => {
    const box = new El('div', { class: 'answerBg' });
    box.rect = { left: 100, top: y + 30 + i * 34, width: 300, height: 30 };
    const num = new El('span', { class: 'num_option', data: 'false' });
    num.textContent = L;
    box.append(num);
    box.onClick = (self) => {
      const checked = self.getAttribute('aria-checked') === 'true';
      if (checked) { self.setAttribute('aria-checked', 'false'); self.className = 'answerBg'; hidden.value = ''; return; }
      for (const sib of q.querySelectorAll('div.answerBg')) {
        sib.setAttribute('aria-checked', 'false');
        sib.className = 'answerBg';
      }
      self.setAttribute('aria-checked', 'true');
      self.className = 'answerBg check_answer';
      hidden.value = L;
    };
    if (opts.deadLetter === L) box.syntheticDead = true;
    if (opts.draft === L) { box.setAttribute('aria-checked', 'true'); box.className = 'answerBg check_answer'; }
    q.append(box);
  });
  // 让 querySelector('div.answerBg') 能查到的同时，document.querySelectorAll('div.questionLi') 只返回题目
  doc.add(q);
  return { q, hidden };
}

function makePage(doc, clicks) {
  const win = { innerHeight: 900, scrollTo() {}, UE: undefined };
  return {
    clicks,
    async evaluate(expr) {
      // 表达式里用的是页面全局 document/window
      return new Function('document', 'window', 'location', 'return ' + expr)(doc, win, { href: 'https://mooc1.chaoxing.com/work' });
    },
    async click(x, y) {
      clicks.push([x, y]);
      // 真实鼠标：命中该坐标下的选项（即使合成点击是死的）
      const all = doc.querySelectorAll('div.answerBg');
      const hit = all.find((b) => {
        const r = b.rect;
        return x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height;
      });
      if (hit && hit.onClick) hit.onClick(hit);
      return true;
    },
  };
}

function buildScene({ deadLetterFor } = {}) {
  const doc = new Doc();
  // 注意顺序：页面渲染顺序和作答计划顺序不一致（页面重排），按 qid 定位才稳
  makeQuestion(doc, '333', 400, { deadLetter: deadLetterFor && deadLetterFor['333'] });
  const q111 = makeQuestion(doc, '111', 100, { draft: 'A' });
  makeQuestion(doc, '222', 700, { deadLetter: deadLetterFor && deadLetterFor['222'] });
  return { doc, q111 };
}

const plan = [
  { i: 0, qid: '111', letters: ['A'] },
  { i: 1, qid: '222', letters: ['B'] },
  { i: 2, qid: '333', letters: ['C'] },
];

// ---------------- 1) 表达式可编译 ----------------
{
  const bad = [];
  for (const [k, v] of Object.entries({
    workFillExpr: workFillExpr(plan),
    workCheckExpr: workCheckExpr(plan),
    workOptionPointExpr: workOptionPointExpr(plan[1]),
    workItemStateExpr: workItemStateExpr(plan[1]),
  })) {
    try { new Function('return ' + v); } catch (e) { bad.push(k + ': ' + e.message); }
  }
  ok(!bad.length, '4 个表达式可编译', bad);
}

// ---------------- 2) 按 qid 定位，不按下标 ----------------
{
  const { doc } = buildScene();
  const raw = new Function('document', 'window', 'return ' + workFillExpr(plan))(doc, { innerHeight: 900 });
  const got = {};
  for (const d of raw.details) got[d.qid] = d.answered;
  ok(raw.details.map((d) => d.qid).join(',') === '111,222,333', 'details 按计划里的 qid 返回', raw.details.map((d) => d.qid));
  ok(got['222'] === 'B' && got['333'] === 'C', '页面重排后仍写进正确的题', got);
}

// ---------------- 3) 草稿页已选项：跳过而不是点反 ----------------
{
  const { doc } = buildScene();
  const raw = new Function('document', 'window', 'return ' + workFillExpr(plan))(doc, { innerHeight: 900 });
  ok(raw.skipped === 1, '已选的题计入 skipped', { skipped: raw.skipped });
  ok(String(doc.getElementById('answer111').value) === 'A', '草稿里已选的 A 没被点掉', doc.getElementById('answer111').value);
  ok(raw.clicked === 2, '只点了没选过的两题', { clicked: raw.clicked });
}

// ---------------- 4) 合成点击失效 → 复核 → 真实鼠标补点 ----------------
{
  const { doc } = buildScene({ deadLetterFor: { 222: 'B' } });
  const clicks = [];
  const page = makePage(doc, clicks);
  // 先走一次合成点击：222 的 B 是死节点，隐藏域不会变
  await page.evaluate(workFillExpr(plan));
  const before = await page.evaluate(workCheckExpr(plan));
  ok(before.missing.includes(1), '复核发现 222 没写进去', before.missing);

  const filled = await fillWork(page, plan, {});
  ok(filled.expected === 3, 'expected = 3', filled.expected);
  ok(filled.answered === 3, '补点后三题全部有值', { answered: filled.answered, unverified: filled.unverified });
  ok(filled.retried === 1, '只补点了一轮', filled.retried);
  ok(filled.retriedFixed === 1, '补点修好 1 题', filled.retriedFixed);
  ok(clicks.length >= 1, '确实用了真实鼠标点击', clicks.length);
  ok(String(doc.getElementById('answer222').value) === 'B', '222 的隐藏域变成 B', doc.getElementById('answer222').value);
  ok(String(doc.getElementById('answer333').value) === 'C', '333 仍是 C', doc.getElementById('answer333').value);
  ok(String(doc.getElementById('answer111').value) === 'A', '111 的草稿答案没被碰', doc.getElementById('answer111').value);
}

// ---------------- 5) 取坐标：返回目标选项的中心点 ----------------
{
  const { doc } = buildScene({ deadLetterFor: { 222: 'B' } });
  const pt = new Function('document', 'window', 'return ' + workOptionPointExpr(plan[1]))(doc, { innerHeight: 900 });
  ok(pt.ok && pt.letter === 'B', '拿到待选项字母', pt);
  ok(pt.inView === true, '选项在视口内', pt);
  ok(pt.x > 0 && pt.y > 0, '中心点坐标有效', pt);
}

console.log(fails ? '\n作业回填：' + fails + ' 项失败' : '\n作业回填：全部通过');
process.exit(fails ? 1 : 0);
