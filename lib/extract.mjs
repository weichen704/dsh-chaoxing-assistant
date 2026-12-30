import {mathText,vectorText,questionImage} from './question-media.mjs'
import {cardExpression,treeExpression,rectExpression} from './card-view.mjs'
import {workOptions,workTypeHint} from './work-options.mjs'
import {workEditor,writeWorkText,workSlots,workFrames,workScopes} from './work-editor.mjs'
// 注入页面执行的脚本片段（已在旧版脚本里实测过的写法，尽量保持原样）。
// 约定：所有脚本都是自包含 IIFE，可由 Runtime.evaluate 直接执行；
// 需要参数的脚本通过字符串拼接/JSON 内联构造。

export const READY = `document.readyState`;

export const PAGE_PROBE = `(() => {
  let text = '';
  try { text = (document.body ? document.body.innerText : '') || ''; } catch (e) {}
  const links = [];
  try {
    document.querySelectorAll('a[href]').forEach((a) => {
      if (links.length < 60) links.push(String(a.getAttribute('href')).slice(0, 300));
    });
  } catch (e) {}
  return { href: location.href, title: document.title, text: text.slice(0, 2500), links, frames: document.querySelectorAll('iframe').length };
})()`;

// ---- 课程列表：从当前页（含同源 iframe）里扫出所有 courseid/clazzid/cpi ----
export const COURSE_SCAN = `(() => {
  const out = new Map();
  const put = (raw, name) => {
    try {
      const s = String(raw || '');
      const g = (re) => { const m = s.match(re); return m ? decodeURIComponent(m[1]) : ''; };
      const courseid = g(/[?&]courseid=(\\d+)/i);
      const clazzid = g(/[?&]clazzid=(\\d+)/i) || g(/[?&]classid=(\\d+)/i);
      if (!courseid || !clazzid) return;
      const cpi = g(/[?&]cpi=(\\d+)/i);
      const enc = g(/[?&]enc=([0-9a-fA-F]{16,40})/);
      const key = courseid + ':' + clazzid + ':' + cpi;
      const prev = out.get(key) || {};
      out.set(key, {
        courseid,
        clazzid,
        cpi: cpi || prev.cpi || '',
        enc: (enc || prev.enc || '').toLowerCase(),
        title: (name || '').replace(/\\s+/g, ' ').trim() || prev.title || '',
      });
    } catch (e) {}
  };
  const near = (el) => {
    try {
      let box = el;
      for (let i = 0; i < 6 && box; i++) {
        const t = (box.innerText || '').replace(/\\s+/g, ' ').trim();
        if (t && t.length >= 2 && t.length <= 60) return t;
        box = box.parentElement;
      }
    } catch (e) {}
    return '';
  };
  const docs = [document];
  try {
    document.querySelectorAll('iframe').forEach((f) => { try { if (f.contentDocument) docs.push(f.contentDocument); } catch (e) {} });
  } catch (e) {}
  for (const d of docs) {
    try {
      d.querySelectorAll('a[href], area[href]').forEach((a) => put(a.getAttribute('href'), near(a)));
      d.querySelectorAll('[onclick]').forEach((el) => put(el.getAttribute('onclick'), near(el)));
      d.querySelectorAll('[data-courseid], [data-clazzid]').forEach((el) => {
        const cid = el.getAttribute('data-courseid') || '';
        const zid = el.getAttribute('data-clazzid') || '';
        if (cid && zid) put('?courseid=' + cid + '&clazzid=' + zid + '&cpi=' + (el.getAttribute('data-cpi') || ''), near(el));
      });
      d.querySelectorAll('input[value*="courseid"], [data-url*="courseid"]').forEach((el) => {
        put(el.getAttribute('value') || el.getAttribute('data-url'), near(el));
      });
    } catch (e) {}
  }
  return { href: location.href, title: document.title, courses: Array.from(out.values()) };
})()`;

// ---- 目录页：读取每个节点的任务点数字 ----
// 兼容两代目录：
//   旧版（mooc1）：.posCatalog_name + .catalog_points_yi = 未完成任务点数（没有该 span 视为已完成）
//   新版（mooc2-ans）：.catalog_name.newCatalog_name > .clicktitle（名字带「1.4」序号），
//     任务状态在 .catalog_task > .catalog_state.icon_yiwanc 表示「已完成」；
//     .catalog_points_yi 在新版表示「已完成任务点数」，未开始的节点是 0 ——
//     旧逻辑把 0 当成没有任务点而整门课跳过，这是「章节测验/视频没做过却显示 0 任务点」的根因之一。
export const CATALOG = `(function () {
  var ns = document.querySelectorAll('.chapter_item');
  if (!ns.length) return null;
  var out = [];
  function txt(el) { return el ? String(el.innerText || el.textContent || '').replace(/[ \\t\\r\\n]+/g, ' ').trim() : ''; }
  for (var i = 0; i < ns.length; i++) {
    var n = ns[i];
    var id = String(n.id || '').replace('cur', '');
    if (!id) continue;
    var done = !!n.querySelector('.catalog_task .catalog_state.icon_yiwanc');
    var sp = n.querySelector('.catalog_points_yi');
    var num = sp ? parseInt(String(sp.textContent).replace(/[^0-9]/g, '')) || 0 : -1;
    var isOld = !!n.querySelector('.posCatalog_name');
    var points = 0;
    if (!done) {
      if (isOld) points = num > 0 ? num : 0;          // 旧版：span 即未完成数，没有 span = 已完成
      else points = Math.max(num, 1);                  // 新版：未完成节点至少算 1 个待办
      if (!points && n.querySelector('.catalog_task')) points = 1;
    }
    var nm = n.querySelector('.posCatalog_name') || n.querySelector('.catalog_name') || n.querySelector('.clicktitle');
    var name = txt(nm).slice(0, 80);
    var quiz = /章节测验|单元测验|单元测试|章节测试|测验/.test(name) ? 1 : 0;
    out.push([id, points, name, done ? 1 : 0, quiz, document.URL||'']);
  }
  return out;
})()`;

/** 新版课程页（/mycourse/stu）：点「章节」tab，把 studentcourse 子框架加载出来 */
export const CLICK_CHAPTER_TAB = `(function () {
  var els = Array.prototype.slice.call(document.querySelectorAll('span,a,li,div'));
  for (var i = 0; i < els.length; i++) {
    var e = els[i];
    if (e.children.length) continue;
    if (String(e.innerText || e.textContent || '').trim() !== '章节') continue;
    try { e.click(); } catch (err) {}
    return 1;
  }
  return 0;
})()`;

/** 课程目录框架是不是明确显示「暂无章节内容」（课程本身没有章节，不是加载失败） */
export const CATALOG_EMPTY = `(function () {
  try {
    var b = document.body ? String(document.body.innerText || document.body.textContent || '') : '';
    return b.indexOf('暂无章节内容') >= 0 || b.indexOf('暂无内容') >= 0 ? 1 : 0;
  } catch (e) { return 0; }
})()`;

// 目录页里隐藏的任务点总数（备用判断）
export const CATALOG_TOTAL = `(() => {
  const el = document.querySelector('input.knowledgeJobCount');
  return el ? Number(el.value) || 0 : 0;
})()`;

// ---- 卡片页：window.mArg.attachments ----
export const CARD_ARGS=cardExpression
export const FRAMES=treeExpression+'.info'

export function vidNeedExpr(idx) {
  return `(function () {
    try {
      var videoEntries = ${treeExpression}.videos; var a = videoEntries.map(x=>x.el);
      var el = a[${idx}]; if (!el) return 'nof';
      var w = el.contentWindow;
      if (w && typeof w.isUnFinishJob === 'function') { try { var pending=w.isUnFinishJob();return pending===true||pending===1?'need':pending===false||pending===0?'done':'unk'; } catch (e) {} }
      return 'unk';
    } catch (e) { return 'err'; }
  })()`;
}

export function vidGeoExpr(idx) {
  return `(function () {
    var videoEntries = ${treeExpression}.videos; var a = videoEntries.map(x=>x.el);
    var el = a[${idx}]; if (!el) return null;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
    var r = ${rectExpression}(videoEntries[${idx}]);
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  })()`;
}

export function vstateExpr(idx) {
  return `(function () {
    try {
      var videoEntries = ${treeExpression}.videos; var a = videoEntries.map(x=>x.el);
      var el = a[${idx}]; if (!el) return 'nof';
      var d = el.contentDocument; if (!d) return 'nod';
      var v = d.querySelector('video'); if (!v) return 'nov';
      return [Math.round(v.currentTime * 10) / 10, Math.round((v.duration || 0) * 10) / 10, v.paused ? 1 : 0, v.ended ? 1 : 0, v.playbackRate];
    } catch (e) { return 'err'; }
  })()`;
}

// 关掉视频弹题/继续观看之类的挡路层
export const KILL = `(function () {
  var ts = ['继续学习', '继续观看', '继续播放', '我知道了', '知道了', '确定', '关闭', '跳过'];
  var n = 0;
  function go(doc) {
    try {
      doc.querySelectorAll('a,button,span,div').forEach(function (e) {
        var t = (e.textContent || '').trim();
        if (t && t.length <= 6 && ts.indexOf(t) >= 0 && e.offsetParent) { e.click(); n++; }
      });
    } catch (e) {}
  }
  go(document);
  try { document.querySelectorAll('iframe').forEach(function (f) { try { if (f.contentDocument) go(f.contentDocument); } catch (e) {} }); } catch (e) {}
  return n;
})()`;

// ---------------------------------------------------------------------------
// 视频内弹题（.ans-videoquiz）：播到一半弹出来的判断题/选择题，不答完播放器会一直停住。
// DOM 依据 scriptcat #8529 用户脚本：容器 .ans-videoquiz、提交 #videoquiz-submit、
// 选项 .ans-videoquiz-opt（真正的点击目标是里面的 label）。
// 返回的坐标是顶层文档视口坐标，可直接喂给 Page.click（真实鼠标事件）。
// ---------------------------------------------------------------------------
const VIDEO_QUIZ_LIB = `
  function vqNorm(s) { return String(s == null ? '' : s).replace(/\\s+/g, ' ').trim(); }
  function vqLetter(i) { return 'ABCDEFGHIJ'.charAt(i); }
  function vqStrip(s) { return vqNorm(String(s || '').replace(/^[A-Ha-h][\\.、,．:：)）]\\s*/, '')); }
  function vqStem(box) {
    var parts = [];
    try {
      var doc = box.ownerDocument || document;
      var tw = doc.createTreeWalker(box, 4, null);
      var n = null;
      while ((n = tw.nextNode())) {
        var p = n.parentElement;
        if (!p) continue;
        var skip = false;
        try { skip = !!p.closest('.ans-videoquiz-opt,#videoquiz-submit,button,input,textarea,select'); } catch (e) {}
        if (skip) continue;
        var t = vqNorm(n.nodeValue);
        if (t) parts.push(t);
      }
    } catch (e) {}
    var s = vqNorm(parts.join(' '));
    if (!s) {
      s = vqNorm(box.textContent);
      var os = box.querySelectorAll('.ans-videoquiz-opt');
      for (var i = 0; i < os.length; i++) { var ot = vqNorm(os[i].textContent); if (ot) s = s.replace(ot, ' '); }
      s = vqNorm(s);
    }
    return s.slice(0, 300);
  }
  function vqBox(doc) {
    if (!doc) return null;
    try {
      var b = doc.querySelector('.ans-videoquiz');
      if (b) return b;
      var s = doc.querySelector('#videoquiz-submit');
      if (s) {
        var p = s.parentElement;
        for (var i = 0; p && i < 4; i++) {
          if (String(p.className || '').indexOf('videoquiz') >= 0) return p;
          p = p.parentElement;
        }
        return s.parentElement;
      }
    } catch (e) {}
    return null;
  }
  function vqCenter(node, ox, oy) {
    var r = null;
    try { r = node.getBoundingClientRect(); } catch (e) {}
    if (!r || !(r.width > 0) || !(r.height > 0)) return null;
    return { x: Math.round(ox + r.left + r.width / 2), y: Math.round(oy + r.top + r.height / 2) };
  }
  function vqRead(doc, ox, oy, where) {
    var box = vqBox(doc);
    if (!box) return null;
    // 隐藏/没渲染出来的容器不算：否则同一个残留 DOM 会让我们反复「答题」直到超时
    var br = null;
    try { br = box.getBoundingClientRect(); } catch (e) {}
    if (!br || !(br.width > 1) || !(br.height > 1)) return null;
    var opts = [];
    var list = [];
    try { list = box.querySelectorAll('.ans-videoquiz-opt'); } catch (e) {}
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      var hit = null;
      try { hit = n.querySelector('label') || n; } catch (e) { hit = n; }
      var pt = vqCenter(hit, ox, oy) || vqCenter(n, ox, oy);
      if (!pt) continue;
      var selected=false;
      try { selected=!!(n.querySelector('input:checked,[aria-checked=true]') || n.matches('[aria-checked=true],.checked,.selected,.active')); } catch (e) {}
      opts.push({ letter: vqLetter(i), text: vqStrip(n.textContent).slice(0, 120), x: pt.x, y: pt.y, selected:selected });
    }
    var sub = null;
    try { sub = box.querySelector('#videoquiz-submit'); } catch (e) {}
    if (!sub) {
      var cs = [];
      try { cs = box.querySelectorAll('a,button,span,div'); } catch (e) {}
      for (var j = 0; j < cs.length; j++) {
        var t = vqNorm(cs[j].textContent);
        if (t === '提交' || t === '确定' || t === '下一题') { sub = cs[j]; break; }
      }
    }
    var inputs = [];
    try {
      var ins = box.querySelectorAll('input[type=text],input:not([type]),textarea');
      for (var k = 0; k < ins.length; k++) { var ip = vqCenter(ins[k], ox, oy); if (ip) inputs.push(ip); }
    } catch (e) {}
    var kind = opts.length ? 'choice' : inputs.length ? 'fill' : 'unknown';
    return { where: where, kind: kind, stem: vqStem(box), opts: opts, submit: sub ? vqCenter(sub, ox, oy) : null, inputs: inputs, text: vqNorm(box.textContent).slice(0, 300) };
  }
`;

/** 探测视频内弹题；没有就返回 null */
export function videoQuizExpr(idx) {
  return `(function () {
    ${VIDEO_QUIZ_LIB}
    try {
      var videoEntries = ${treeExpression}.videos; var a = videoEntries.map(x=>x.el);
      var el = a[${idx}];
      if (el) {
        try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
        var ir = null;
        try { ir = ${rectExpression}(videoEntries[${idx}]); } catch (e) {}
        var d = null;
        try { d = el.contentDocument; } catch (e) {}
        if (d && ir) {
          var got = vqRead(d, ir.left, ir.top, 'video');
          if (got) { got.frame = ${idx}; return got; }
        }
      }
      return vqRead(document, 0, 0, 'page');
    } catch (e) { return null; }
  })()`;
}

/** 真鼠标点不到时用 JS 点击选项 + 提交（letters 为空就点第一个） */
export function videoQuizClickExpr(letters) {
  const ls = Array.isArray(letters) ? letters.map((x) => String(x).toUpperCase()) : [];
  return `(function () {
    ${VIDEO_QUIZ_LIB}
    var picked = ${JSON.stringify(ls)};
    var n = 0;
    function go(doc) {
      var box = vqBox(doc);
      if (!box) return;
      var list = [];
      try { list = box.querySelectorAll('.ans-videoquiz-opt'); } catch (e) {}
      var want = picked.length ? picked : ['A'];
      for (var i = 0; i < list.length; i++) {
        var l = vqLetter(i);
        if (want.indexOf(l) < 0) continue;
        var hit = null;
        try { hit = list[i].querySelector('label') || list[i]; } catch (e) { hit = list[i]; }
        try { hit.click(); n++; } catch (e) {}
      }
      var sub = null;
      try { sub = box.querySelector('#videoquiz-submit'); } catch (e) {}
      if (!sub) {
        var cs = [];
        try { cs = box.querySelectorAll('a,button,span,div'); } catch (e) {}
        for (var j = 0; j < cs.length; j++) {
          var t = vqNorm(cs[j].textContent);
          if (t === '提交' || t === '确定' || t === '下一题') { sub = cs[j]; break; }
        }
      }
      if (sub) { try { sub.click(); n++; } catch (e) {} }
    }
    go(document);
    try { document.querySelectorAll('iframe').forEach(function (f) { try { if (f.contentDocument) go(f.contentDocument); } catch (e) {} }); } catch (e) {}
    return n;
  })()`;
}

/** 兜底：直接把弹层从 DOM 里摘掉（只动它自己的遮罩，别碰播放器其它浮层） */
export const VIDEO_QUIZ_DISMISS = `(function () {
  var n = 0;
  function go(doc) {
    var list = [];
    try { list = doc.querySelectorAll('.ans-videoquiz'); } catch (e) {}
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      n++;
      var wrap = null;
      try { wrap = el.closest ? el.closest('.x-component-default') : null; } catch (e) {}
      if (wrap) { try { wrap.style.display = 'none'; wrap.style.pointerEvents = 'none'; } catch (e) {} }
      try { el.remove(); } catch (e) {}
    }
  }
  go(document);
  try { document.querySelectorAll('iframe').forEach(function (f) { try { if (f.contentDocument) go(f.contentDocument); } catch (e) {} }); } catch (e) {}
  return n;
})()`;

/** 重载视频播放器：后台标签里播放器没初始化时（duration 一直 0），重载一次通常就活了 */
export function videoReloadExpr(idx) {
  return `(function () {
    try {
      var videoEntries = ${treeExpression}.videos; var a = videoEntries.map(x=>x.el);
      var el = a[${idx}]; if (!el) return 'nof';
      var d = null;
      try { d = el.contentDocument; } catch (e) {}
      var v = d && d.querySelector('video');
      if (v) { try { v.load(); return 'load'; } catch (e) {} }
      try { el.src = el.src; return 'resrc'; } catch (e) {}
      return 'none';
    } catch (e) { return 'err'; }
  })()`;
}

/** 真实点击推不动时直接调 video.play()（与用户脚本同款兜底） */
export function videoReviveExpr(idx) {
  return `(function () {
    var out = { play: 'none', click: 0 };
    try {
      var videoEntries = ${treeExpression}.videos; var a = videoEntries.map(x=>x.el);
      var el = a[${idx}]; if (!el) return out;
      var d = null;
      try { d = el.contentDocument; } catch (e) {}
      if (!d) return out;
      var v = d.querySelector('video');
      if (v) {
        try {
          if (v.paused) { var p = v.play(); if (p && p.catch) p.catch(function () {}); out.play = 'called'; }
          else { out.play = 'playing'; }
        } catch (e) { out.play = 'err'; }
      }
      var ts = ['继续学习', '继续观看', '继续播放', '继续', '播放'];
      var cs = [];
      try { cs = d.querySelectorAll('a,button,span,div'); } catch (e) {}
      for (var j = 0; j < cs.length; j++) {
        var t = String(cs[j].textContent || '').trim();
        if (t && t.length <= 4 && ts.indexOf(t) >= 0) { try { cs[j].click(); out.click++; } catch (e) {} if (out.click >= 2) break; }
      }
    } catch (e) {}
    return out;
  })()`;
}

export function pdfGeoExpr(idx) {
  return `(function () {
    var docEntry = ${treeExpression}.nodes[${idx}]; var el = docEntry?.el; if (!el) return null;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
    var r = ${rectExpression}(docEntry);
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  })()`;
}

export {readerMetricExpr as pdfMetricExpr,readerScrollExpr as pdfScrollExpr} from './reader.mjs'

// 元素几何（顶层视口坐标），用于通用点击
export function boundsExpr(selectorJson) {
  return `(function () {
    var el = document.querySelector(${JSON.stringify(selectorJson)});
    if (!el) return null;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  })()`;
}

// ---- 验证码（9010）----
export const CAPTCHA_STATE = `(function () {
  var u = location.href;
  var body = document.body ? (document.body.innerText || '') : '';
  var img = document.querySelector('#ccc') || document.querySelector('img[src*="processVerifyPng"]');
  return {
    inCaptcha: u.indexOf('antispider') >= 0 || body.indexOf('9010') >= 0 || !!img,
    href: u,
    hasInput: !!document.querySelector('#ucode'),
    hasImg: !!img,
    text: body.slice(0, 300),
  };
})()`;

// 用 canvas 把验证码图片画出来（同源，唯一可靠取图方式）
export const CAPTCHA_IMAGE = `(function () {
  try {
    var img = document.querySelector('#ccc') || document.querySelector('img[src*="processVerifyPng"]');
    if (!img) return { ok: false, err: 'no-img' };
    if (!img.complete || !img.naturalWidth) return { ok: false, err: 'img-not-loaded', w: img.naturalWidth || 0 };
    var c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    var ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return { ok: true, data: c.toDataURL('image/png'), w: c.width, h: c.height, src: img.getAttribute('src') || '' };
  } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
})()`;

export function captchaFillExpr(code) {
  return `(function () {
    try {
      var inp = document.querySelector('#ucode');
      if (!inp) return { ok: false, err: 'no-input' };
      inp.value = ${JSON.stringify(String(code))};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      var form = inp.form || document.querySelector('form');
      var btn = document.querySelector('input[type=submit], button[type=submit], #verifyBtn, .verify-btn');
      if (btn) { btn.click(); return { ok: true, via: 'button' }; }
      if (form) { form.submit(); return { ok: true, via: 'form' }; }
      return { ok: false, err: 'no-submit' };
    } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
  })()`;
}

// ---- 测验（chapter quiz）----
// 递归找到含 .TiMu 的 document（可能是多层 iframe）
export const FIND_QUIZ = `(function () {
  var found = null;
  function walk(d, depth) {
    if (found || depth > 4) return;
    try { if (d.querySelectorAll('.TiMu').length) { found = d; return; } } catch (e) {}
    try {
      var fs = d.querySelectorAll('iframe');
      for (var i = 0; i < fs.length; i++) { try { if (fs[i].contentDocument) walk(fs[i].contentDocument, depth + 1); } catch (e) {} }
    } catch (e) {}
  }
  walk(window.__cxRoot || document, 0);
  return !!found;
})()`;

// 从可见的状态区读取回执，排除题干、选项和编辑中的答案。
function receiptInfo(doc, questions) {
  const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects?.().length)) &&
    (!doc.defaultView || doc.defaultView.getComputedStyle(el).visibility!=='hidden')
  const body = doc.body || doc.documentElement
  // Ignore course prose and draft answers, even when an entire line says 已提交.
  let text = String(body?.innerText || '')
  if (body && doc.createTreeWalker) {
    const walker=doc.createTreeWalker(body,4)
    const lines=[]
    let node, block
    while ((node=walker.nextNode())) {
      const parent=node.parentElement
      if (!parent || parent.closest(questions+',script,style,textarea,[contenteditable=true],button,a') || !visible(parent)) continue
      const current = parent.closest('p,div,li,tr,td,section,article,header,footer,main,body') || parent
      if (current!==block) lines.push('')
      lines[lines.length-1]+=node.nodeValue
      block=current
    }
    text=lines.join('\n')
  }
  const controls=Array.from(doc.querySelectorAll('a,button,input[type=button],input[type=submit],[role=button],[onclick*=btnBlueSubmit],#submitFocus .completeBtn'))
  const hasSubmit=controls.some(el=>visible(el) && (/^(提交|提交答案|交卷|提交作业|提交试卷|确认提交)$/.test(String(el.innerText||el.value||'').replace(/\s+/g,'')) || el.matches?.('#submitFocus .completeBtn,[onclick*=btnBlueSubmit]')))
  const compact=text.replace(/\s+/g,'')
  // 未提交可在点击前就存在。真正的拒绝信号和普通状态分开记录。
  const failure = compact.match(/提交失败|无法提交|提交超时|未能提交|请重试|提交不成功|提交异常|提交未成功|提交出错|已截止|交卷失败|提交未完成|提交被拒绝|未成功提交|不能提交|不可提交|禁止提交/)?.[0] || ''
  const unsubmitted = /未提交/.test(compact)
  const positive = /(?:^|[\n\r。！!])\s*(?:恭喜[，, ]*)?(?:您[的]?)?(?:作业|测验|试卷|答案)?(?:提交成功|已成功提交|已经提交|提交完成|已提交|等待(?:老师|教师)批阅|待批阅|已批阅|本次得分|本次成绩|您的成绩)(?:[，,。！!：:\s]|$)/.test(text)
  const busy=/正在提交|提交中|正在交卷|请勿重复提交|请先验证/.test(compact)
  const pending=busy || /等待提交|待提交/.test(compact)
  const failed=unsubmitted || !!failure
  const success=!hasSubmit && !failed && !pending && positive
  return {hasSubmit,failed,failure,unsubmitted,positive,busy,pending,success,text:text.slice(0,500)}
}

function confirmationAllowed(text) {
  const msg=String(text||'').replace(/\s+/g,'')
  if (/验证|认证|识别|未答|未做|未作答|未完成|未填|未选|还没|没有作答|空白|空题|漏答|放弃|撤销|取消提交|取消交卷|失败|异常|重试|超时|已截止|禁止|不能提交|不可提交|无法提交|已提交|提交成功/.test(msg)) return false
  return /(?:确认|确定|是否|继续|现在|立即|真的要|准备好|要)(?:要|继续|立即|现在)?(?:提交|交卷)|(?:提交|交卷)(?:吗|么|？|\?)/.test(msg)
}

export const QUIZ_RECEIPT_PROBE = `(function(){
  // 只跟随点击时的 iframe 元素。框架被移除或替换时保留未确认状态。
  var frame = window.__cxSubmitFrame;
  var doc = frame ? frame.contentDocument : document;
  if (!doc || (frame && (!frame.isConnected || !frame.ownerDocument.defaultView)))
    return {blocked:true};
  var status = (${receiptInfo})(doc,'.TiMu,div.questionLi');
  return Object.assign({url:doc.URL,scoped:!!frame,hasQuestions:!!doc.querySelector('.TiMu')},status);
})()`;

export const QUIZ_EXTRACT = `(function () {
  var target = null;
  function walk(d, depth) {
    if (target || depth > 4) return;
    try { if (d.querySelectorAll('.TiMu').length) { target = d; return; } } catch (e) {}
    try {
      var fs = d.querySelectorAll('iframe');
      for (var i = 0; i < fs.length; i++) { try { if (fs[i].contentDocument) walk(fs[i].contentDocument, depth + 1); } catch (e) {} }
    } catch (e) {}
  }
  walk(window.__cxRoot || document, 0);
  if (!target) return { ok: false, err: 'no-quiz' };

  // 字体反爬：收集 @font-face 里的 base64 字体
  var font = '';
  try {
    for (var s = 0; s < target.styleSheets.length; s++) {
      var ss = target.styleSheets[s];
      var rules = null;
      try { rules = ss.cssRules; } catch (e) { rules = null; }
      if (!rules) continue;
      for (var r = 0; r < rules.length; r++) {
        var cssText = rules[r].cssText || '';
        if (cssText.indexOf('font-cxsecret') >= 0 || cssText.indexOf('base64,') >= 0) {
          var m = cssText.match(/base64,([A-Za-z0-9+\\/=]+)/);
          if (m) { font = m[1]; break; }
        }
      }
      if (font) break;
    }
  } catch (e) {}

  function txt(el) { return el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() : ''; }
  // 题干/选项里的图片：innerText 会丢掉 <img>，而 Ω、μ、220 这类单位/数值常以图片插在文字中间，
  // 只抓文字会让模型看到 "R = 125," / "C = 31.8F"（缺单位）从而算错。这里用 [[CXIMG:n]] 保留位置，
  // Node 侧识别后替换；n 是「本段文字内」的图片下标（stem 与每个选项各自从 0 开始）。
  function collect(el) {
    var out = { text: '', imgs: [] };
    if (!el) return out;
    var skip = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1 };
    function walkNode(node) {
      if (node.nodeType === 3) { out.text += node.nodeValue || ''; return; }
      if (node.nodeType !== 1) return;
      var tag = String(node.tagName || '').toUpperCase();
      if (skip[tag]) return;
      if(tag==='SUP'||tag==='SUB'){
        out.text+=tag==='SUP'?'^(':'_('
        for(var c=0;c<node.childNodes.length;c++)walkNode(node.childNodes[c])
        out.text+=')'
        return
      }
      if(['MATH','SVG','CANVAS','IMG'].includes(tag)){
        var value=tag==='MATH'?(${mathText})(node):tag==='SVG'?(${vectorText})(node):''
        if(value){out.text+=' '+value+' ';return}
        var src=tag === 'IMG'||tag==='SVG'||tag==='CANVAS'?(${questionImage})(node):''
        var idx=out.imgs.length
        out.imgs.push({src:src||'unresolved:'+tag+':'+idx,w:node.naturalWidth||node.clientWidth||0,h:node.naturalHeight||node.clientHeight||0})
        out.text+='[[CXIMG:'+idx+']]'
        return
      }
      if (tag === 'BR') { out.text += ' '; return; }
      for (var k = 0; k < node.childNodes.length; k++) walkNode(node.childNodes[k]);
    }
    walkNode(el);
    out.text = out.text.replace(/\\s+/g, ' ').trim();
    return out;
  }
  var items = [];
  var nodes = target.querySelectorAll('.TiMu');
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    var stemCol = collect(n.querySelector('.Zy_TItle') || n.querySelector('.mark_name'));
    var stem = stemCol.text;
    var ans = n.querySelector('.Py_answer');
    var ansTxt = ans && ans.getClientRects().length ? txt(ans) : '';
    // 未作答的测验页里 .Py_answer 是空占位节点（每道题都有，textContent 为空）。
    // 以前用 !!ans 判定「已作答」，导致新卷 39/39 题都被当成 graded，alreadySubmitted 恒真 → 全自动全部跳过。
    var isReview = !!ans && (
      /我的答案[：:]\\s*[^\\s]/.test(ansTxt) ||
      /正确答案[：:]/.test(ansTxt) ||
      /得分[：:]\\s*\\d/.test(ansTxt) ||
      /批阅|解析|再测|重做/.test(ansTxt)
    );
    // 真正的「我的答案」回显（不是模板里的空标签）：交过卷的阅卷页每题都会渲染它，
    // 未作答页只有空 .Py_answer 占位。quizAlreadySubmitted 用它做最后一道闸。
    var answered = !!ans && /我的答案[：:]\\s*[^\\s]/.test(ansTxt);
    var opts = [];
    var placeholder = /^(我的答案|正确答案|第[一二三四五六七八九十\\d]+空)[：:]/;
    var lis = n.querySelectorAll('ul.Zy_ulTop li, ul li');
    for (var j = 0; j < lis.length; j++) {
      var li = lis[j];
      if (ans && ans.contains(li)) continue;
      var letterEl = li.querySelector('i');
      var letter = letterEl ? String(letterEl.innerText || '').replace(/[^A-Za-z]/g, '') : '';
      var col = collect(li);
      var body = col.text;
      if (!body) continue;
      if (body === stem) continue;
      if (placeholder.test(body)) continue;
      // raw：字体加密页面的原始文字（去 IMG 占位）。提取与回填都在加密页面上，
      // 回填时按 raw↔raw 匹配必然一致；解码文字对不上页面乱码。
      opts.push({ letter: letter || String.fromCharCode(65 + opts.length), text: body, raw: body.replace(/\\[\\[CXIMG:\\d+\\]\\]/g, ''), imgs: col.imgs });
    }
    var inputs = n.querySelectorAll('input[type=text], textarea, [contenteditable=true]').length;
    var blanks = (String(stem || '').match(/____+/g) || []).length;
    var correct = [];
    if (ans) {
      var t = txt(ans);
      var mm = t.match(/正确答案[：:]\\s*([A-Za-z]+)/);
      if (mm) correct = mm[1].split('');
    }
    var type = 'single';
    if ((n.className || '').indexOf('multi') >= 0 || /多选题/.test(stem || '')) type = 'multi';
    else if (/【\\s*(填空题|填空|简答题|简答|论述题|名词解释|计算题|分析题)/.test(stem || '')) type = blanks > 0 ? 'fill' : 'text';
    else if (!opts.length) type = (inputs || blanks) ? 'fill' : 'text';
    items.push({ i: i, itemKey: String(n.getAttribute('data') || n.getAttribute('data-qid') || n.id || ''), stem: stem, imgs: stemCol.imgs, opts: opts, inputs: inputs, blanks: blanks, type: type, correct: correct, graded: isReview, answered: answered });
  }
  var bodyAll = txt(target.body || target.documentElement);
  // 只有真的回显了答案/分数/批阅状态才算「已作答」：空占位、裸「已完成」标题都不算
  var receipt = (${receiptInfo})(target,'.TiMu');
  var submitted = receipt.success;
  var attempted = submitted ||
    /(我的答案[：:]\\s*[^\\s]|正确答案[：:]|得分[：:]\\s*\\d|填空\\s*\\d+)/.test(bodyAll);
  return {
    ok: true,
    url: location.href,
    title: document.title,
    targetUrl: target.URL,
    font: font,
    attempted: attempted,
    submitted: submitted,
    editable: receipt.hasSubmit || receipt.failed || receipt.pending,
    chars: (function () {
      var set = {};
      var all = txt(target.body || target.documentElement);
      for (var i = 0; i < all.length; i++) { var c = all[i]; if (c >= '\\u4e00' && c <= '\\u9fff') set[c] = 1; }
      return Object.keys(set).join('');
    })(),
    items: items,
    bodyTextSample: txt(target.body || target.documentElement).slice(0, 600),
  };
})()`;

// 已作答/已判分状态
export const QUIZ_STATE = `(function () {
  var target = null;
  function walk(d, depth) {
    if (target || depth > 4) return;
    try { if (d.querySelectorAll('.TiMu').length) { target = d; return; } } catch (e) {}
    try { var fs = d.querySelectorAll('iframe'); for (var i = 0; i < fs.length; i++) { try { if (fs[i].contentDocument) walk(fs[i].contentDocument, depth + 1); } catch (e) {} } } catch (e) {}
  }
  walk(window.__cxRoot || document, 0);
  if (!target) return { ok: false, err: 'no-quiz' };
  function txt(el) { try { return String((el && (el.innerText || el.textContent)) || '').replace(/\\s+/g, ' ').trim(); } catch (e) { return ''; } }
  var nodes = target.querySelectorAll('.TiMu');
  var total = nodes.length;
  var answered = 0;
  for (var i = 0; i < nodes.length; i++) {
    var pa = null;
    try { pa = nodes[i].querySelector('.Py_answer'); } catch (e) {}
    var pt = pa && pa.getClientRects().length ? txt(pa) : '';
    // 新版测验页未作答的题也有一个空的 .Py_answer 占位，存在 ≠ 已答：
    // 只有回显「我的答案/正确答案/得分」才算真答过。旧判据 graded=.Py_answer 数量因此恒等于题量。
    if (/我的答案[：:]\\s*[^\\s]/.test(pt) || /正确答案[：:]/.test(pt) || /得分[：:]\\s*\\d/.test(pt)) answered += 1;
  }
  var receipt = (${receiptInfo})(target,'.TiMu');
  return {
    ok: true,
    scoped: !!window.__cxSubmitFrame && window.__cxSubmitFrame.contentDocument === target,
    total: total,
    graded: answered,
    answered: answered,
    hasSubmit: receipt.hasSubmit,
    failed: receipt.failed,
    submitted: receipt.success,
    pending: receipt.pending,
    text: receipt.text,
    buttons: (function () {
      var out = [];
      target.querySelectorAll('a,button,input[type=button]').forEach(function (el) {
        var t = String(el.innerText || el.value || '').replace(/\\s+/g, '');
        if (/提交|确认|继续/.test(t) && out.length < 12) out.push({ text: t.slice(0, 12), cls: String(el.className || '').slice(0, 40), visible: !!el.offsetParent });
      });
      return out;
    })(),
  };
})()`;

// 提交前数「还没作答的题」：以页面实际状态为准，不信任模型计划（计划满不代表填上了）
export const QUIZ_BLANK_COUNT = `(function () {
  var target = null;
  function walk(d, depth) {
    if (target || depth > 4) return;
    try { if (d.querySelectorAll('.TiMu').length) { target = d; return; } } catch (e) {}
    try { var fs = d.querySelectorAll('iframe'); for (var i = 0; i < fs.length; i++) { try { if (fs[i].contentDocument) walk(fs[i].contentDocument, depth + 1); } catch (e) {} } } catch (e) {}
  }
  walk(window.__cxRoot || document, 0);
  if (!target) return { ok: false, err: 'no-quiz' };
  function txt(el) { try { return String((el && (el.innerText || el.textContent)) || '').replace(/\\s+/g, ' ').trim(); } catch (e) { return ''; } }
  var nodes = target.querySelectorAll('.TiMu');
  var blanks = 0, ids = [];
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    var answered = false;
    // 已批阅/已公布的题会在 Py_answer 里回显「我的答案/正确答案/得分」；
    // 未作答的新卷每题也有一个空的 .Py_answer 占位，存在 ≠ 已答（旧逻辑因此永远数不出空题）。
    try {
      var pa0 = n.querySelector('.Py_answer');
      var pt0 = pa0 ? txt(pa0) : '';
      if (/我的答案[：:]\\s*[^\\s]/.test(pt0) || /正确答案[：:]/.test(pt0) || /得分[：:]\\s*\\d/.test(pt0)) answered = true;
    } catch (e) {}
    try {
      if (!answered && n.querySelectorAll('input[type=radio]:checked, input[type=checkbox]:checked').length) answered = true;
    } catch (e) {}
    if (!answered) {
      var fields = n.querySelectorAll('input[type=text], textarea');
      for (var f = 0; f < fields.length; f++) {
        if (String(fields[f].value || '').trim()) { answered = true; break; }
      }
    }
    if (!answered) {
      var ces = n.querySelectorAll('[contenteditable=true]');
      for (var c = 0; c < ces.length; c++) {
        if (txt(ces[c])) { answered = true; break; }
      }
    }
    if (!answered) {
      // 有些题型只给选项加样式类（check_answer / check_answer_dx），不写回 radio
      try {
        var marked = n.querySelectorAll('li.check_answer, li.check_answer_dx, li.cur, a.check_answer, a.check_answer_dx');
        for (var m = 0; m < marked.length; m++) {
          var pa = n.querySelector('.Py_answer');
          if (!pa || !pa.contains(marked[m])) { answered = true; break; }
        }
      } catch (e) {}
    }
    if (!answered) {
      var ifs = n.querySelectorAll('iframe');
      for (var k = 0; k < ifs.length; k++) {
        try {
          var d = ifs[k].contentDocument;
          var ed = d && d.querySelector('body[contenteditable], .edui-body-container');
          if (txt(ed || (d && d.body))) { answered = true; break; }
        } catch (e) {}
      }
    }
    if (!answered) {
      blanks += 1;
      if (ids.length < 10) ids.push(String(n.getAttribute('data') || n.id || i));
    }
  }
  return { ok: true, total: nodes.length, blanks: blanks, ids: ids };
})()`;

// 抓题、重做与普通测验都用同一套选项和编辑器判据。这里的函数在浏览器中执行。
// A blank textarea can have a live, nonempty rich editor behind it.
// Treat unreadable frames and image-only drafts as occupied.
function editorOccupied(scope) {
  const content = el => !!(el && (String(el.innerText || el.textContent || '').trim() ||
    el.querySelector?.('img,svg,video,audio,canvas,object,embed,math')))
  for (const el of scope.querySelectorAll?.('[contenteditable=true]') || []) if (content(el)) return true
  for (const f of scope.querySelectorAll?.('iframe') || []) {
    try {
      const doc=f.contentDocument
      if (!doc?.body || content(doc.body)) return true
    } catch { return true }
  }
  return false
}

function quizForm(plan, writing, reedit, occupied) {
  let target
  function walk(doc, depth) {
    if (!doc || target || depth > 4) return
    try {
      if (doc.querySelector('.TiMu')) { target = doc; return }
      for (const f of doc.querySelectorAll('iframe')) {
        try { walk(f.contentDocument, depth + 1) } catch {}
      }
    } catch {}
  }
  walk(window.__cxRoot || document, 0)
  if (!target || !Array.isArray(plan) || !plan.length) return {ok:false, verified:false, err:'no-quiz-or-plan'}
  const nodes = Array.from(target.querySelectorAll('.TiMu'))
  const out = {ok:true, verified:false, total:plan.length, answered:0, clicked:0, filled:0, editors:0, missing:[], mismatch:[]}
  const selected = li => !!(li.matches('.check_answer,.check_answer_dx,.cur,.selected,[aria-checked=true]') ||
    li.querySelector('a.check_answer, a.check_answer_dx, [aria-checked=true], input[type=checkbox]:checked, input[type=radio]:checked'))
  const textOf = el => String(el?.innerText || el?.textContent || '').replace(/\s+/g,' ').trim()
  const canonical = v => String(v ?? '').replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').trim()
  const used = new Set(), actions = []
  // Build the entire write set first. A conflict in the last question must not
  // change earlier answers, and matching old selections must not be toggled.
  for (const q of plan) {
    const n = nodes[q.i]
    if (!Number.isSafeInteger(q.i) || !n || used.has(q.i)) { out.mismatch.push(q.i); continue }
    used.add(q.i)
    const key = String(n.getAttribute('data') || n.getAttribute('data-qid') || n.id || '').replace(/^question/, '')
    if (q.qid && String(q.qid) !== key) { out.mismatch.push(q.i); continue }
    const answer = n.querySelector('.Py_answer')
    if (q.letters?.length) {
      const wanted = q.letters.map(x=>String(x).trim().toUpperCase())
      const lis = Array.from(n.querySelectorAll('ul.Zy_ulTop li, ul li')).filter(li=>!answer?.contains(li))
      const slots = new Map()
      let bad = new Set(wanted).size !== wanted.length || !!q.text
      if (wanted.length > 1 && (n.querySelector('input[type=radio]') ||
          !(n.querySelector('input[type=checkbox]') || /multi/.test(n.className) || /多选/.test(textOf(n.querySelector('.Zy_TItle,.mark_name')))))) bad = true
      for (const [idx,li] of lis.entries()) {
        const label = Array.from(li.querySelectorAll('i, a.fl, a.after, span, em, b')).map(textOf).find(t=>/^[A-Za-z]$/.test(t))
        const letter = (label || String.fromCharCode(65+idx)).toUpperCase()
        const input = li.querySelector('input[type=radio], input[type=checkbox]')
        if (slots.has(letter) || (selected(li) && wanted.indexOf(letter)<0)) bad = true
        if (input && selected(li) && !input.checked) bad = true
        slots.set(letter,{li,input})
      }
      let complete = true
      for (let a=0; a<wanted.length; a++) {
        const opt = slots.get(wanted[a])
        if (!opt || !/^[A-Z]$/.test(wanted[a])) { bad = true; continue }
        const {li,input} = opt
        const raw = q.rawTexts && q.rawTexts[a]
        const hint = String(raw || q.texts?.[a] || '').replace(/\s+/g,'')
        const actual = String(li.textContent || '').replace(/\s+/g,'')
        // Never select a second option because its prefix also matches.
        if (hint && !(raw ? actual === hint : actual.includes(hint.slice(0,12)))) bad = true
        if (selected(li)) continue
        complete = false
        if (input?.disabled || li.getAttribute('aria-disabled')==='true') bad = true
        actions.push(() => {
          if (li.isConnected && !selected(li)) { (input || li).click(); out.clicked++ }
        })
      }
      if (bad) out.mismatch.push(q.i)
      else if (complete) out.answered++
      else out.missing.push(q.i)
      continue
    }
    const fields = []
    const win = target.defaultView
    if (reedit && key) {
      for (let i=1; i<=100; i++) {
        const ed = win['answerEditor'+key+'_'+i]
        if (!ed || typeof ed.setContent!=='function') break
        if (typeof ed.getContentTxt!=='function' && typeof ed.getPlainTxt!=='function') { fields.push(null); break }
        fields.push({read:()=>ed.getContentTxt?.() ?? ed.getPlainTxt(),write:v=>{
          const p=target.createElement('p')
          p.textContent=v
          ed.setContent(p.outerHTML)
          ed.sync?.()
          out.editors++
        }})
      }
    }
    if (!fields.length) {
      const plain = Array.from(n.querySelectorAll('input[type=text], textarea, [contenteditable=true]')).filter(el=>!answer?.contains(el))
      const editors = Array.from(n.querySelectorAll('iframe')).map(f=>{
        try { return f.contentDocument?.querySelector('body[contenteditable=true],.edui-body-container') } catch { return null }
      }).filter(Boolean)
      const list = plain.filter(el=>!editors.length || el.getClientRects().length).concat(editors)
      for (const el of list) {
        const valueField = el.matches('input,textarea')
        fields.push({read:()=>valueField?el.value:el.innerText,write:v=>{
          if (el.disabled || el.readOnly || !el.isConnected) throw Error('unwritable')
          if (valueField) el.value=v
          else el.innerText=v
          el.dispatchEvent(new Event('input',{bubbles:true}))
          el.dispatchEvent(new Event('change',{bubbles:true}))
          el.dispatchEvent(new Event('blur',{bubbles:true}))
        }})
      }
    }
    const texts = q.texts?.length ? q.texts : fields.length>1 ? String(q.text||'').split(/[；;\n]+/) : [q.text]
    if (!fields.length || fields.length!==texts.length || texts.some(v=>!canonical(v)) || fields.includes(null)) {
      out.mismatch.push(q.i); continue
    }
    let bad=false, complete=true
    for (const [idx,field] of fields.entries()) {
      const existing=canonical(field.read()), value=canonical(texts[idx])
      if (existing && existing!==value) bad=true
      else if (!existing) {
        complete=false
        actions.push(()=>{field.write(value);out.filled++})
      }
    }
    if (bad) out.mismatch.push(q.i)
    else if (complete) out.answered++
    else out.missing.push(q.i)
  }
  for (const [i,n] of nodes.entries()) {
    if (!used.has(i) && (occupied(n) || n.querySelector('input:checked,li.check_answer,li.check_answer_dx,li.cur,li.selected,[aria-checked=true]') ||
        Array.from(n.querySelectorAll('input[type=text],textarea,[contenteditable=true]')).some(el=>canonical(el.value||el.innerText)))) out.mismatch.push(i)
  }
  if (out.mismatch.length) return {...out,ok:false,reason:'answer-conflict'}
  if (writing) {
    for (const act of actions) act()
    // Only the subsequent, independent read is allowed to mark this verified.
    out.missing=[]
  } else out.verified = out.answered===plan.length && !out.missing.length
  return out
}

function quizAction(plan, write, reedit) {
  return '(' + quizForm.toString() + ')(' + JSON.stringify(plan) + ',' + write + ',' + reedit + ',' + editorOccupied.toString() + ')'
}
export function quizFillExpr(plan) { return quizAction(plan, true, false) }
export function quizReeditFillExpr(plan) { return quizAction(plan, true, true) }
export function quizCheckExpr(plan, reedit=false) { return quizAction(plan, false, reedit) }

// 点“提交”按钮（章节测验：a.Btn_blue_1 / onclick 含 btnBlueSubmit）
export const QUIZ_SUBMIT = `(function () {
  var target = null;
  function walk(d, depth) {
    if (target || depth > 4) return;
    try { if (d.querySelectorAll('.TiMu').length) { target = d; return; } } catch (e) {}
    try { var fs = d.querySelectorAll('iframe'); for (var i = 0; i < fs.length; i++) { try { if (fs[i].contentDocument) walk(fs[i].contentDocument, depth + 1); } catch (e) {} } } catch (e) {}
  }
  walk(window.__cxRoot || document, 0);
  if (!target) return { ok: false, err: 'no-quiz' };
  var cands = target.querySelectorAll('a,button,input[type=button],input[type=submit],div[onclick],[role=button]');
  for (var i = 0; i < cands.length; i++) {
    var el = cands[i];
    var oc = String(el.getAttribute('onclick') || '');
    var t = String(el.innerText || el.value || '').replace(/\\s+/g, '');
    if (oc.indexOf('btnBlueSubmit') >= 0 || /^(提交|提交答案|交卷)$/.test(t)) {
      if (!(el.offsetParent || el.getClientRects().length) || el.disabled || el.getAttribute('aria-disabled') === 'true' ||
          el.closest('.TiMu,[role=dialog],#workpop,#confirmSubWin,.dialog,.popup,.layui-layer')) continue;
      var frame = target === document ? null : target.defaultView?.frameElement;
      if (target !== document && (!frame?.isConnected || frame.contentDocument !== target))
        return {ok:false,reason:'frame-changed'};
      window.__cxSubmitFrame = frame;
      el.click();
      return { ok: true, framed:!!frame, text: t.slice(0, 10), via: oc ? 'onclick' : 'text' };
    }
  }
  return { ok: false, err: 'no-submit-button' };
})()`;

// 提交后的二次确认（submitCheckTimes / popok / 确认弹层里的“确定”）
export const QUIZ_CONFIRM = `(function () {
  var target = null;
  function walk(d, depth) {
    if (target || depth > 4) return;
    try { if (d.querySelectorAll('.TiMu').length) { target = d; return; } } catch (e) {}
    try { var fs = d.querySelectorAll('iframe'); for (var i = 0; i < fs.length; i++) { try { if (fs[i].contentDocument) walk(fs[i].contentDocument, depth + 1); } catch (e) {} } } catch (e) {}
  }
  walk(window.__cxRoot || document, 0);
  function txt(el) { try { return String((el && (el.innerText || el.value || el.textContent)) || '').replace(/\\s+/g, '').trim(); } catch (e) { return ''; } }
  function visible(el) { try { return !!el && !!(el.offsetParent || el.getClientRects().length); } catch (e) { return false; } }
  var allowed = ${confirmationAllowed};
  function hit(el, via, message) { if (el.disabled || el.getAttribute('aria-disabled') === 'true' || !allowed(message)) return {ok:false,err:'unsafe-dialog'}; try { el.click(); return { ok: true, via: via }; } catch (e) { return { ok: false, err: 'click-fail', msg: String((e && e.message) || e) }; } }
  if (!target) return {ok:false,pending:true};
  if (window.__cxSubmitFrame && window.__cxSubmitFrame.contentDocument !== target)
    return {ok:false,err:'frame-changed'};
  var docs = [target];
  // 只认「确定/确认/是」这类确认按钮。绝不能按文本兜底点到「提交」——主提交按钮和弹窗在同一个
  // 页面里，弹窗还没渲染出来时会把主提交按钮再点一次；日志里 confirmed via:text "提交" 的假成功就是这么来的。
  for (var k = 0; k < docs.length; k++) {
    var d = docs[k];
    try {
      var pop = d.getElementById('popok');
      if (pop && visible(pop) && /^(提交|确定|确认|是)$/.test(txt(pop)) && /提交|交卷/.test(txt(d.getElementById('popcontent') || pop.parentElement))) return hit(pop, 'popok', txt(d.getElementById('popcontent') || pop.parentElement));
    } catch (e) {}
    try {
      var sc = d.querySelectorAll('a[onclick*=submitCheckTimes]');
      for (var s = 0; s < sc.length; s++) {
        if (visible(sc[s]) && /^(确定|确认|是)$/.test(txt(sc[s]))) return hit(sc[s], 'submitCheckTimes', txt(sc[s].closest('[role=dialog],#confirmSubWin,#workpop,.dialog') || sc[s].parentElement));
      }
    } catch (e) {}
  }
  // 只查可见的确认弹层；找不到就当弹窗还没出现（pending），让调用方继续轮询，
  // 而不是退回页面上随便找个按钮点。
  var yes = /^(确定|确认|是)$/;
  var boxes = [];
  for (var k2 = 0; k2 < docs.length; k2++) {
    var d2 = docs[k2];
    try {
      var bs = d2.querySelectorAll('#confirmSubWin, [id*=confirm], [class*=confirm], [class*=popWin], [class*=dialog], [role=dialog], .layui-layer');
      for (var b = 0; b < bs.length; b++) if (visible(bs[b])) boxes.push(bs[b]);
    } catch (e) {}
  }
  for (var bi = 0; bi < boxes.length; bi++) {
    try {
      if (!/提交|交卷/.test(txt(boxes[bi])) || /验证|识别|认证/.test(txt(boxes[bi]))) continue;
      var cands = boxes[bi].querySelectorAll('a,button,input[type=button],span,div');
      for (var ci = 0; ci < cands.length; ci++) {
        if (visible(cands[ci]) && yes.test(txt(cands[ci]))) return hit(cands[ci], 'box-confirm', txt(boxes[bi]));
      }
    } catch (e) {}
  }
  return { ok: false, pending: true, err: 'no-confirm' };
})()`;

// 通用：从当前页（含同源 iframe）收集 @font-face 内联字体 base64 与可见文字的汉字集合
export const FONT_HARVEST = `(function () {
  var font = '';
  var docs = [document];
  try { document.querySelectorAll('iframe').forEach(function (f) { try { if (f.contentDocument) docs.push(f.contentDocument); } catch (e) {} }); } catch (e) {}
  for (var k = 0; k < docs.length && !font; k++) {
    var d = docs[k];
    try {
      for (var s = 0; s < d.styleSheets.length; s++) {
        var rules = null;
        try { rules = d.styleSheets[s].cssRules; } catch (e) { rules = null; }
        if (!rules) continue;
        for (var r = 0; r < rules.length; r++) {
          var cssText = rules[r].cssText || '';
          if (cssText.indexOf('font-cxsecret') >= 0) {
            var m = cssText.match(/base64,([A-Za-z0-9+\\/=]+)/);
            if (m) { font = m[1]; break; }
          }
        }
        if (font) break;
      }
    } catch (e) {}
  }
  var set = {};
  for (var i = 0; i < docs.length; i++) {
    try {
      var all = (docs[i].body || docs[i].documentElement).innerText || '';
      for (var j = 0; j < all.length; j++) { var c = all[j]; if (c >= '\\u4e00' && c <= '\\u9fff') set[c] = 1; }
    } catch (e) {}
  }
  return { font: font, chars: Object.keys(set).join('') };
})()`;

// ---- 作业 ----
// 真实作业列表项（2026-11 实测）：<li onclick="goTask(this);" data="https://mooc1.../mooc2/work/task?...">
//   URL 在裸 data 属性里，li 内没有 <a href>；aria-label="标题 ; 未交"。
export const WORK_ENC = `(function () {
  var v = '';
  // 优先精确的 #workEnc（真实页面里它是作业列表专用 enc，和课程 enc 不同；顺序必须是精确优先，
  // 否则 input[id*=enc] 会先匹配到别的 enc，拼出来的作业列表会显示“无权限的操作！”）
  var exact = [document.querySelector('input#workEnc'), document.querySelector('input[name=workEnc]'), document.querySelector('#workEnc'), document.querySelector('input#enc'), document.querySelector('input[name=enc]')];
  for (var k = 0; k < exact.length; k++) {
    var el = exact[k];
    if (!el) continue;
    var val = String(el.value || el.getAttribute('value') || '');
    if (/^[0-9a-fA-F]{8,}$/.test(val)) { v = val; break; }
  }
  if (!v) {
    var cands = document.querySelectorAll('input[id*=enc], input[name*=enc]');
    for (var i = 0; i < cands.length; i++) {
      var v2 = String(cands[i].value || cands[i].getAttribute('value') || '');
      if (/^[0-9a-fA-F]{8,}$/.test(v2)) { v = v2; break; }
    }
  }
  if (!v) {
    var a = document.querySelector('a[href*="work/list"], a[href*="/work/"]');
    if (a) {
      var m = String(a.getAttribute('href') || '').match(/[?&]enc=([0-9a-fA-F]{8,})/);
      if (m) v = m[1];
    }
  }
  return { enc: v, href: location.href };
})()`;

// Keep title words out of status detection. A mismatch between independent
// labels vetoes automation even when one source reads "未交".
export function parseWorkLabel(aria='',text='',explicit=''){
  const clean=value=>String(value||'').replace(/\s+/g,' ').trim()
  aria=clean(aria);text=clean(text);explicit=clean(explicit)
  const marker=/(未提交|已提交|未完成|已完成|待批阅|待批改|已批改|已批阅|已过期|已截止|已结束|未开始|已交|未交|待完成|已到期|已关闭|不可提交|禁止提交|未开放|已逾期|提交失败|重做|退回)/g
  const split=Math.max(aria.lastIndexOf(';'),aria.lastIndexOf('；'))
  const base=split<0?'':aria.slice(0,split).trim()
  const suffix=split<0?'':aria.slice(split+1).trim()
  const label=base||aria
  const remainder=label&&text.startsWith(label)?text.slice(label.length).trim():''
  const tail=(text.match(/(?:^|[\s;；])(未交|待批阅|待批改|已完成|已提交|已批改|已批阅|已过期|已截止|已结束|未开始|未完成|已交|未提交|待完成|已到期|已关闭|不可提交|禁止提交|未开放|已逾期|提交失败|重做|退回)$/)||[])[1]||''
  const body=remainder||(!label||text!==label?tail:'')
  const signals=[explicit,suffix,body].flatMap(s=>s.match(marker)||[])
  const state=signals[0]||''
  const group=x=>/^(未交|未提交|未完成|待完成)$/.test(x)?1:/^(已交|已提交|已批阅|已批改|待批阅|待批改|已完成)$/.test(x)?2:3
  const conflict=signals.some(s=>group(s)!==group(state))
  const title=label||(tail?text.slice(0,text.lastIndexOf(tail)).replace(/[;；\s]+$/,''):text)
  return {status:conflict?'待核实':state,title:title.slice(0,100),statusText:[explicit,suffix,body].join(' ').slice(0,600),statusConflict:conflict}
}

export const WORK_LIST = `(function () {
  var parseLabel = (${parseWorkLabel.toString()});
  function txt(el) { return el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() : ''; }
  var out = [],incomplete=false;
  try {
    var lis = document.querySelectorAll('li[onclick*=goTask], li[onclick*=workTask], .work-list li, ul.ulDiv li, li[aria-label]');
    for (var i = 0; i < lis.length; i++) {
      var li = lis[i];
      var oc = String(li.getAttribute('onclick') || '');
      var url = String(li.getAttribute('data') || '').trim();
      if (!url) { var a = li.querySelector('a[href]'); if (a) url = String(a.getAttribute('href') || '').trim(); }
      if (oc.indexOf('goTask') < 0 && !/\\/work\\//.test(url)) {
        if(oc.indexOf('workTask')>=0||li.closest?.('.work-list,ul.ulDiv'))incomplete=true
        continue
      }
      if(!url)incomplete=true
      if (/^\\/[^\\/]/.test(url)) url = 'https://mooc1.chaoxing.com' + url;
      var t = txt(li);
      var aria = String(li.getAttribute('aria-label') || '').trim();
      var badge=li.querySelector?.('[data-work-status],.work-status,.workStatus,.status');
      var fields=parseLabel(aria,t,badge?.getAttribute?.('data-work-status')||txt(badge));
      if(!fields.status||fields.statusConflict)incomplete=true
      out.push({ i: out.length, url: url, ...fields, onclick: oc.slice(0,200), text:t.slice(0,300) });
    }
  } catch (e) { incomplete=true }
  var body = document.body ? (document.body.innerText || '') : '';
  var next=''
  try{
    var candidates=Array.from(document.querySelectorAll('.pagination a,.pager a,a[rel=next],.pagination button,.pager button,.pagination [data-page],.pager [data-page]'))
    var enabled=function(a){return !a.disabled && a.getAttribute('aria-disabled')!=='true' && !a.closest?.('.disabled,[aria-disabled=true]')}
    var isNext=function(a){return a.rel==='next'||/^(?:下一页|下页|next|[>›»])$/i.test(txt(a)||a.getAttribute('aria-label')||'')}
    var links=candidates.filter(function(a){return isNext(a)&&enabled(a)})
    var targets=Array.from(new Set(links.map(function(a){return a.getAttribute('href')||''})))
    if(targets.length===1&&targets[0])next=targets[0]
    else if(links.length)incomplete=true
    // Detect a pager without a usable next link. Do not guess a URL or
    // perform script-driven pagination, even for a visible page number.
    var current=Number(txt(document.querySelector?.('.pagination .active,.pager .active,[aria-current=page]')))
    var highest=Math.max(0,...candidates.map(a=>Number(txt(a))||0))
    if(!next&&highest>(current||1)&&!candidates.some(a=>isNext(a)&&!enabled(a)))incomplete=true
    if(document.querySelector?.('.pagination [rel=next]:not(a):not(.disabled):not([disabled]),[data-work-list-loading=true]'))incomplete=true
  }catch{incomplete=true}
  return { href: location.href, items: out, text: body.slice(0, 1800), frames: document.querySelectorAll('iframe').length,next:next,incomplete:incomplete };
})()`;

// 真实作答页（2026-11 实测）：题目容器是 div.questionLi（id="question<qid>" data="<qid>" typename="单选题|多选题|填空题|判断题|简答题"）；
// 注意 div#fanyaMarking 也带 TiMu class，是整个页面的外壳，必须排除。选项是 div.answerBg（点它会触发 addChoice/addMultipleChoice），
// 字母在 span.num_option（多选 span.num_option_dx）或 span[data="A"]。简答：textarea#answer<qid> 或 UEditor iframe#answerEditor<qid>1。
export const WORK_EXTRACT = `(function () {
  function txt(el) { return el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() : ''; }
  var nodes = (${workScopes})(document);
  var viewMode = false;
  if (!nodes.length) { nodes = Array.prototype.slice.call(document.querySelectorAll('div.mark_item')); viewMode = true; }
  var out = [];
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (n.id === 'fanyaMarking') continue;
    var qid = String(n.getAttribute('data') || n.getAttribute('data-qid') || n.id || '').replace(/^question/, '');
    var typename = String(n.getAttribute('typename') || '').trim() || (${workTypeHint})(n,qid);
    var stemEl = n.querySelector('.mark_name, .Zy_TItle, h3, .questionTitle');
    var stem = txt(stemEl);
    // Bind the common material into each child's fingerprint. A changed
    // parent invalidates all of its children, including cached drafts.
    var parents = [], parent = n.parentElement && n.parentElement.closest && n.parentElement.closest('div.questionLi');
    while(parent){
      var shared = parent.cloneNode(true);
      shared.querySelectorAll('div.questionLi,script,style,template,[hidden],[aria-hidden=true]').forEach(function(x){x.remove()});
      if(txt(shared))parents.unshift(txt(shared));
      parent=parent.parentElement && parent.parentElement.closest('div.questionLi');
    }
    var sharedUnsafe=false
    var ancestor=n.parentElement?.closest?.('div.questionLi')
    while(ancestor){
      if(Array.from(ancestor.querySelectorAll('img,svg,video,audio,canvas,object,embed,math')).some(el=>el.closest('div.questionLi')===ancestor))sharedUnsafe=true
      ancestor=ancestor.parentElement?.closest?.('div.questionLi')
    }
    var group=n.closest?.('[data-question-group],.question-group,.reading-group')
    if(group){
      var sharedGroup=Array.from(group.querySelectorAll('.common-stem,.shared-material,.reading-material,[data-common-stem]')).filter(el=>!el.closest('div.questionLi'))
      for(const el of sharedGroup){
        if(el.querySelector('img,svg,video,audio,canvas,object,embed,math')||!txt(el))sharedUnsafe=true
        else parents.unshift(txt(el))
      }
    }
    if(stem && parents.length)stem=parents.join('\\n')+'\\n'+stem;
    var opts = [];
    var choice = (${workOptions})(n);
    var boxes = choice.items.map(x=>x.box);
    for (var b = 0; b < boxes.length; b++) {
      var box = boxes[b];
      var l = choice.items[b].letter;
      var body = box.querySelector('.answer_p, p');
      var tx = txt(body);
      if (!tx) {
        // Keep code rendered outside the first paragraph. Never use the
        // option letter or a selected-state label as its only contents.
        var copy = box.cloneNode(true);
        copy.querySelectorAll('.num_option,.num_option_dx,script,style,template,[hidden],[aria-hidden=true]').forEach(function(e){e.remove()});
        var marker = copy.querySelector('i,span[data]');
        if (marker && txt(marker).toUpperCase()===l)marker.remove();
        tx = txt(copy);
        if (!tx) {
          var named = (body && body.getAttribute('aria-label')) || box.getAttribute('aria-label') || '';
          named = named.trim();
          if (named && !/^(?:选项\\s*)?[A-Za-z][.、．]?$|^(?:已选|未选|选择该项|选中|取消选择)$/.test(named)) tx=named;
        }
      }
      // A judgement control can expose a true/false data attribute and
      // no text. Require a complementary pair, never infer from order.
      if (!tx && /判断/.test(typename) && boxes.length===2){
        var pair = Array.from(boxes).map(function(b){
          var node = b.querySelector('.num_option,.num_option_dx') || b.querySelector('i') || b.querySelector('span[data]');
          return String(node && node.getAttribute('data') || '').trim().toLowerCase();
        });
        if(pair.slice().sort().join('/')==='false/true')tx=pair[b]==='true'?'正确':'错误';
      }
      opts.push({ letter: l, text: tx });
    }
    var tas = n.querySelectorAll('textarea');
    if (!tas.length && /填空/.test(typename))tas=n.querySelectorAll('input[type=text]');
    var ues = (${workFrames})(n);
    var type = 'unknown';
    if (typename.indexOf('多选') >= 0 || String(n.className || '').indexOf('multi') >= 0) type = 'multi';
    else if (typename) {
      if (typename.indexOf('填空') >= 0 || typename.indexOf('简答') >= 0 || typename.indexOf('论述') >= 0) type = 'text';
      else type = opts.length ? 'single' : 'text';
    } else {
      type = opts.length ? 'single' : ((tas.length || ues.length) ? 'text' : 'unknown');
    }
    if(n.querySelector('div.questionLi') || (/单选|多选|判断/.test(typename)&&!boxes.length) ||
       (type==='text' && !tas.length && !ues.length))type='unknown';
    var structure = type==='unknown' ? {
      hasType:!!n.querySelector('input[id^=answertype],input[name^=answertype]'),
      bodies:n.querySelectorAll('.answer_p').length,
      groups:n.querySelectorAll('.stem_answer').length,
      readers:n.querySelectorAll('[class*=readingItem]').length,
      fields:n.querySelectorAll('input:not([type=hidden]),[contenteditable=true]').length,
      nested:n.querySelectorAll('div.questionLi').length,
      submit:!!document.querySelector('#submitFocus a.completeBtn,a.completeBtn'),
      review:!!n.querySelector('.mark_answer,.Py_answer,.reference_answer')
    }:undefined;
    var media = Array.from(n.querySelectorAll('img,svg,canvas,video,audio')).filter(function(el) {
      return !el.closest('.Py_answer') && !el.matches('.icon,.avatar,[aria-hidden=true]');
    });
    var imgs = media.length;
    var mediaSlots=media.map(function(el,index){
      var opt=boxes.findIndex(b=>b.contains(el))
      var scope=opt>=0?boxes[opt]:(stemEl&&stemEl.contains(el)?stemEl:null)
      var src=scope?(${questionImage})(el):''
      if(!scope||!src)return {src:'',option:-2,index:index}
      return {src:src,option:opt,index:index}
    })
    function annotated(container,original,option){
      if(!container||!mediaSlots.some(s=>s.option===option))return original
      var copy=container.cloneNode(true)
      var originals=Array.from(container.querySelectorAll('img,svg,canvas,video,audio'))
      var parts=copy.querySelectorAll('img,svg,canvas,video,audio')
      for(var j=0;j<parts.length;j++){
        var seq=media.indexOf(originals[j])
        parts[j].replaceWith(seq>=0?'[[CXIMG:'+seq+']]':'')
      }
      copy.querySelectorAll('.num_option,.num_option_dx,script,style,template,[hidden],[aria-hidden=true]').forEach(e=>e.remove())
      return txt(copy)
    }
    if(imgs){
      if(mediaSlots.some(s=>s.option===-1))stem=(parents.length?parents.join('\\n')+'\\n':'')+annotated(stemEl,stem,-1)
      opts.forEach(function(o,i){o.text=annotated(boxes[i],o.text,i)})
    }
    var imageRefs=mediaSlots.map(s=>s.option+'|'+s.src)
    var short = '';
    try { var sn = n.querySelector('.Py_answer, .answer_p'); if (sn) short = txt(sn).slice(0, 120); } catch (e) {}
    // Wait for a declared editor host before freezing the paper fingerprint.
    var mounting = !!n.querySelector('[id^=answerEditor],.edui-editor-iframeholder,.edui-editor');
    var initializing = !viewMode && (mounting && !ues.length ||
      (type==='text' && mounting && Array.from(ues).some(function(frame){
        try{
          const ed=frame.contentWindow?.editor
          return !frame.contentDocument?.body||ed?.isReady===false||ed?.isReady===0
        }catch{return true}
      })) || n.getAttribute('aria-busy')==='true' || n.getAttribute('data-loading')==='true');
    out.push({ i: out.length, qid: qid, itemKey:sharedUnsafe?'shared-unsafe':choice.key, sharedUnsafe, choiceInvalid:!choice.valid, structure:structure, typename: typename, stem: stem, opts: opts, initializing: initializing, inputs: tas.length, editors: ues.length, imgs: imgs, imageRefs: imageRefs, mediaSlots:mediaSlots, type: type, view: viewMode, short: short });
  }
  var expected=[],loading=false,paged=false
  try{
    document.querySelectorAll('[data-question-count],[data-total-questions],input[name=questionCount],input#questionCount,.question-count,.work-question-count').forEach(function(el){
      if(el.closest('.questionLi'))return
      var t=el.getAttribute('data-question-count')||el.getAttribute('data-total-questions')||el.value||txt(el)
      var m=String(t).trim().match(/^(?:共\\s*)?(\\d{1,5})\\s*(?:道?题)?$/)
      if(m&&Number(m[1])>0)expected.push(Number(m[1]))
    })
    loading=!!document.querySelector('[data-paper-loading=true],.question-list[aria-busy=true],.questionLi[aria-busy=true],.work-questions[aria-busy=true]')
    paged=!!document.querySelector('.question-pagination a[rel=next]:not(.disabled):not([aria-disabled=true]),[data-more-questions=true]')
  }catch{}
  var expectedCount=expected[0]||0
  var incomplete=loading||paged||expected.some(n=>n!==out.length)
  return { ok: nodes.length > 0, url: location.href, count: out.length, expectedCount, incomplete, loading, paged, items: out, bodyText: txt(document.body).slice(0, 700) };
})()`;

export function workFillExpr(plan, prior=null) {
  return `(function () {
    var plan = ${JSON.stringify(plan)};
    var out = { ok: true, clicked: 0, filled: 0, skipped: 0, missing: [], details: [] };
    var targets = new Map();
    var review = (${workDraft})(plan,true,${editorOccupied},${JSON.stringify(prior)},${workEditor},${workSlots},${workFrames},${workScopes},${workOptions},targets);
    out.editors = review.editors;
    out.evidence = review.evidence;
    if (!review.ok) return Object.assign(out,review);
    var containers = (${workScopes})(document);
    if (!containers.length) containers = Array.prototype.slice.call(document.querySelectorAll('div.mark_item'));
    function txt(el) { return el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() : ''; }
    function byQid(qid) {
      return containers.find(function(el) {
        return String(el.getAttribute('data') || el.getAttribute('data-qid') || el.id || '').replace(/^question/, '') === String(qid);
      });
    }
    function answeredOf(scope, qid) {
      var hid = qid ? document.getElementById('answer' + qid) : null;
      var v = hid ? String(hid.value || '').trim() : '';
      if (v) return v.slice(0, 8);
      var ta = scope.querySelector('textarea[id^=answer]');
      if (ta && String(ta.value || '').trim()) return 'textarea';
      var any = scope.querySelector('input[type=radio]:checked, input[type=checkbox]:checked');
      if (any) return 'input';
      var sel = scope.querySelector('div.answerBg[aria-checked="true"], div.answerBg.check_answer, div.answerBg.selected');
      if (sel) return 'box';
      return '';
    }
    for (var p = 0; p < plan.length; p++) {
      var q = plan[p];
      var scope = q.qid ? byQid(q.qid) : containers[q.i];
      if (!scope) { out.missing.push(q.i); continue; }
      var qid = String(scope.getAttribute('data') || scope.getAttribute('data-qid') || scope.id || '').replace(/^question/, '');
      var hit = [];
      if (review.matches.includes(q.i)) {
        out.skipped++;
        out.details.push({ i:q.i, qid:qid, hit:hit, text:!!q.text, answered:q.text?true:answeredOf(scope,qid) });
        continue;
      }
      if (q.letters && q.letters.length) {
        var choices = (${workOptions})(scope);
        if(!choices.valid || choices.key!==review.evidence[q.i]?.key || choices.items.some(x=>x.picked||x.inconsistent) ||
          String(document.getElementById('answer'+qid)?.value||'').trim())
          return Object.assign(out,{ok:false,reason:'write-failed',mismatch:[q.i],issues:[{number:q.i+1,code:'choice'}]});
        var boxes=choices.items.map(x=>x.box);
        for (var b = 0; b < boxes.length; b++) {
          var letter = choices.names[b];
          if (q.letters.indexOf(letter) < 0) continue;
          if (choices.items[b].picked) continue;
          var tag = String(boxes[b].getAttribute('onclick') || '') || 'none';
          try { boxes[b].click(); } catch (e) {}
          out.clicked++;
          hit.push(letter + '@' + (tag.indexOf('addMultipleChoice') >= 0 ? 'multi' : 'single'));
        }
      }
      if (q.text) {
        var writes=targets.get(q.i)||[];
        if(!writes.length)return Object.assign(out,{ok:false,reason:'write-failed',mismatch:[q.i],issues:[{number:q.i+1,code:'controls'}]});
        for(var entry of writes){
          var target=entry.target;
          var code=target.scope===scope ? (${writeWorkText})(target,entry.text,${workFrames}) : 'editor-binding';
          if (code) return Object.assign(out,{ok:false,reason:'write-failed',mismatch:[q.i],issues:[{number:q.i+1,code:code,...(target.slot?{blank:target.slot.k+1}:{})}]});
          var report=out.editors.find(x=>x.number===q.i+1 && x.blank===target.info.blank);
          if(report)report.written=true;
        }
        out.filled++;
      }
      out.details.push({ i: q.i, qid: qid, hit: hit, text: !!q.text, answered: q.text?false:answeredOf(scope, qid) });
    }
    return out;
  })()`;
}

/** 检查旧草稿及写入后的真实值。只向调用方返回题号和匹配结果。 */
function workDraft(plan, before, occupied, prior, inspect, group, framesOf, scopes, optionsOf, targets) {
  const containers = scopes(document)
  const idOf = n=>String(n.getAttribute('data') || n.getAttribute('data-qid') || n.id || '').replace(/^question/, '')
  const clean = x=>String(x ?? '').replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').trim()
  const sorted = arr=>arr.slice().sort().join('')
  const out = {ok:true,verified:false,total:plan.length,answered:0,missing:[],mismatch:[],matches:[],details:[],issues:[],evidence:{},editors:[]}
  // Retain separators between paragraphs. Never flatten media, controls or
  // an unknown tag to an empty string and then accept the remaining text.
  const formatted = raw=>{
    const val=clean(raw)
    if(!/^<(p|div|br|span|strong|b|i|u|em|font)(\s|>|\/)/i.test(val))return null
    const tpl=document.createElement('template')
    tpl.innerHTML=val
    let text='',bad=false
    const visit=node=>{
      if(node.nodeType===3){text+=node.nodeValue;return}
      if(node.nodeType!==1||!/^(P|DIV|BR|SPAN|STRONG|B|I|U|EM|FONT)$/.test(node.tagName)){bad=true;return}
      if(node.hasAttribute('hidden')||/display\s*:\s*none|visibility\s*:\s*hidden/i.test(node.getAttribute('style')||'')){bad=true;return}
      if(node.tagName==='BR'){text+='\n';return}
      const block=/^(P|DIV)$/.test(node.tagName)
      if(block&&text&&!text.endsWith('\n'))text+='\n'
      for(const child of node.childNodes)visit(child)
      if(block&&!text.endsWith('\n'))text+='\n'
    }
    for(const child of tpl.content.childNodes)visit(child)
    return bad?null:clean(text)
  }
  const edge=x=>clean(x).replace(/^\u200b+|\u200b+$/g,'')
  // Some editors serialize the transport field on opening the dialog.
  // Permit a single reversible layer only with a matching live editor.
  const equivalent=(value,want,backed)=>{
    const val=clean(value)
    if(val===want)return true
    const html=formatted(val)
    if(html===want)return true
    if(!backed)return false
    if(edge(html??val)===want)return true
    let decoded
    if(/^&lt;(p|div|span|br|font|b|i|u|em|strong)(?:&gt;|\s|\/)/i.test(val)){
      const tpl=document.createElement('template')
      tpl.innerHTML=val
      if(tpl.content.querySelector('*'))return false
      decoded=tpl.content.textContent
    }else if(/^(%3c|%[89a-f][a-f0-9])/i.test(val)){
      try{decoded=decodeURIComponent(val)}catch{return false}
    }
    return decoded!=null && (clean(decoded)===want || formatted(decoded)===want)
  }
  const issue=(i,code,blank)=>out.issues.push({number:i+1,code,...(blank?{blank}:{})})
  const seen = new Set(), covered = new Set()
  for (const q of plan) {
    const scope = q.qid ? containers.find(el=>idOf(el)===String(q.qid)) : containers[q.i]
    if (!scope) { issue(q.i,'scope'); out.missing.push(q.i); if (before) out.ok=false; continue }
    const qid = idOf(scope)
    if (!Number.isSafeInteger(q.i) || q.i<0 || seen.has(q.i) || covered.has(scope) ||
        (qid && containers.filter(el=>idOf(el)===qid).length!==1)) { issue(q.i,'identity'); out.mismatch.push(q.i); continue }
    seen.add(q.i)
    covered.add(scope)
    const hid = qid ? document.getElementById('answer'+qid) : null
    const value = clean(hid?.value)
    const choices=optionsOf(scope)
    const boxes=choices.items
    let conflict=false, answered=false
    const previous=prior?.[q.i]
    if (q.letters?.length) {
      const want = sorted(q.letters)
      const {names,valid,permuted,key,decode}=choices
      const marked=boxes.filter(x=>x.picked).map(x=>x.letter)
      const wrongOwner=hid?.closest && (hid.closest('div.questionLi')!==scope ||
        document.querySelectorAll('[id="'+CSS.escape(hid.id)+'"]').length!==1)
      if(!valid || wrongOwner || (previous && previous.key!==key) || boxes.some(x=>x.inconsistent)){
        conflict=true;issue(q.i,'choice-map')
      }
      if(q.text || new Set(q.letters).size!==q.letters.length || !/^[A-Z]+$/.test(want) ||
          (boxes.length && q.letters.some(x=>!names.includes(x))) ||
          (q.letters.length>1 && /单选|判断/.test(scope.getAttribute('typename')||'')))conflict=true
      if(value){
        if(decode(value)!==want)conflict=true
        else answered=true
      }
      if(marked.length){
        if(sorted(marked)!==want || (hid && !value))conflict=true
        else answered=true
      }
      // Shuffled choices require the independent visible and transport
      // signals. A prior selection may not disappear at confirmation.
      if(permuted && (!hid || !!value!==!!marked.length))conflict=true
      if(previous?.marked && !marked.length)conflict=true
      if(before && !answered && !boxes.length)conflict=true
      if(previous?.value && !value){issue(q.i,'empty-field');conflict=true}
      else if((conflict||!answered)&&!out.issues.some(x=>x.number===q.i+1))issue(q.i,conflict?'choice':'missing')
      if(conflict && boxes.length){
        ;(out.choiceIssues??=[]).push({number:q.i+1,permuted,valid,fieldPresent:!!value,
          fieldMatch:!!value&&decode(value)===want,marked:marked.length,visibleMatch:sorted(marked)===want})
      }
      out.evidence[q.i]={value:!!value,marked:!!marked.length,key}
    } else if (clean(q.text)) {
      const parts=q.texts??[q.text]
      const multi=Array.isArray(parts)&&parts.length>1
      const layout=multi?group(scope,qid,hid,parts,framesOf):{slots:[null]}
      if(!layout || !Array.isArray(parts) || parts.join('；')!==q.text ||
         !parts.every(s=>typeof s==='string' && s.replace(/[\s\u200b-\u200d\ufeff]/gu,''))){
        conflict=true
        issue(q.i,'controls')
      }else{
        const stored=previous, single=hid, writes=[], witnesses=[]
        let matched=0
        for(const [index,slot] of layout.slots.entries()){
          const want=clean(parts[index])
          const previous=multi?stored?.slots?.[index]:stored
          const hid=multi?(slot.hid||null):single
          const value=clean(hid?.value)
          const fail=code=>{conflict=true;issue(q.i,code,multi?index+1:undefined)}
          const t=inspect(scope,qid,hid,slot,framesOf)
          const {body,frame,field,locked,info,transport}=t
          const other=clean(field?.value), extra=clean(transport?.value), named=clean(t.named?.value)
          if(boxes.length)fail('controls')
          let live=''
          if(body){
            if(body.querySelector('img,svg,video,audio,canvas,object,embed,math,iframe,input,textarea,script,style'))fail('media')
            live=clean(body.innerText)
          }
          const corroborated=!!previous?.live && live===want
          const api=clean(t.html??t.apiText)
          const hasAPI=t.html!==undefined || t.apiText!==undefined
          const apiValue=t.html!==undefined ? (formatted(api)??api) : api
          const present=!!(value||other||extra||named||edge(live)||edge(apiValue))
          // Never turn a mismatch into a write. In particular, a populated
          // backing field with an empty iframe blocks even the first preflight.
          if(!edge(live) && (previous?.live || (frame && present)))fail('empty-editor')
          if((previous?.value&&!value)||(previous?.other&&!other)||(previous?.extra&&!extra)||(previous?.named&&!named)||
             ((frame||slot) && present && ((hid&&!t.wrapper&&!value)||(field&&!other)||(transport&&!extra)||(t.named&&!named))))fail('empty-field')
          if(live && live!==want && !(previous?.live && edge(live)===want && [value,other].some(v=>v&&equivalent(v,want,false))))fail('editor-text')
          if(value&&!equivalent(value,want,corroborated))fail('answer-field')
          if(other&&!equivalent(other,want,corroborated))fail('text-field')
          if(named&&!equivalent(named,want,corroborated))fail('answer-field')
          if(extra&&!equivalent(extra,want,corroborated))fail('sync-field')
          if(hasAPI && edge(apiValue) && apiValue!==want)fail('editor-api')
          if((previous?.api || (hasAPI && live)) && !edge(apiValue))fail('empty-api')
          if(locked && !(corroborated && (value||other||named)))fail('editor-unavailable')
          if(t.error)fail(t.error)
          if(frame && (!hid||t.wrapper) && !field && !transport && !t.named && !hasAPI)fail('controls')
          if(live||value||other||named)matched++
          else if(!conflict){
            if(slot ? clean(body?.textContent) : occupied(scope))fail('unreadable')
            else {
              issue(q.i,'missing',multi?index+1:undefined)
              writes.push({target:{...t,scope,qid,hid},text:parts[index]})
            }
          }
          const evidence={value:!!value,other:!!other,live:!!edge(live),api:!!edge(apiValue),extra:!!extra,named:!!named}
          witnesses.push(evidence)
          if(frame||slot||t.error)out.editors.push({number:q.i+1,...info,...evidence})
        }
        const aggregate=clean(layout.summary?.value)
        if(multi && (layout.summary || stored?.summary)){
          if(!aggregate){
            if(matched || stored?.summary){conflict=true;issue(q.i,'empty-field')}
          }else{
            let values
            if(aggregate.startsWith('[')){try{values=JSON.parse(aggregate)}catch{}}
            else values=aggregate.split('；')
            if(matched!==parts.length || !Array.isArray(values) || values.length!==parts.length ||
              values.some((v,i)=>typeof v!=='string'||!equivalent(v,clean(parts[i]),false))){
              conflict=true;issue(q.i,'answer-field')
            }
          }
        }
        answered=matched===parts.length
        if(writes.length&&!conflict)targets?.set(q.i,writes)
        out.evidence[q.i]=multi?{slots:witnesses,summary:!!aggregate}:witnesses[0]
      }
    } else {conflict=true;issue(q.i,'no-plan')}
    if (conflict) out.mismatch.push(q.i)
    else if (answered) { out.answered++; out.matches.push(q.i) }
    else out.missing.push(q.i)
    out.details.push({i:q.i,qid,matched:answered&&!conflict})
  }
  if (!out.ok) return out
  for (const [i,n] of containers.entries()) {
    if (covered.has(n)) continue
    if (occupied(n) || (idOf(n) && clean(document.getElementById('answer'+idOf(n))?.value)) ||
        n.querySelector?.('input:checked, .answerBg[aria-checked=true],.answerBg.check_answer,.answerBg.selected') ||
        Array.from(n.querySelectorAll?.('textarea, input[type=text]')||[]).some(el=>clean(el.value))) { out.mismatch.push(i); issue(i,'unplanned') }
  }
  if (out.mismatch.length || !plan.length) { out.ok=false; out.reason='answer-conflict' }
  out.verified = out.ok && out.answered===out.total && !out.missing.length
  return out
}
export function workCheckExpr(plan, before=false, prior=null) {
  return '(' + workDraft.toString() + ')(' + JSON.stringify(plan) + ',' + before + ',' + editorOccupied.toString() + ',' + JSON.stringify(prior) + ',' + workEditor.toString() + ',' + workSlots.toString() + ',' + workFrames.toString() + ',' + workScopes.toString() + ',' + workOptions.toString() + ')'
}

/** 取某题待选项的真实视口坐标（给 page.click 真实鼠标补点用） */
export function workOptionPointExpr(item) {
  return `(function () {
    var q = ${JSON.stringify(item)};
    var containers = (${workScopes})(document);
    if (!containers.length) containers = Array.prototype.slice.call(document.querySelectorAll('div.mark_item'));
    function byQid(qid) {
      return containers.find(function(el) {
        return String(el.getAttribute('data') || el.getAttribute('data-qid') || el.id || '').replace(/^question/, '') === String(qid);
      });
    }
    var scope = q.qid ? byQid(q.qid) : containers[q.i];
    if (!scope) return { ok: false, why: 'noscope' };
    if (!q.letters || !q.letters.length) return { ok: false, why: 'notext' };
    var choices=(${workOptions})(scope);
    if(!choices.valid||choices.items.some(x=>x.picked||x.inconsistent)||String(document.getElementById('answer'+q.qid)?.value||'').trim())return {ok:false,why:'changed'};
    var boxes=choices.items.map(x=>x.box);
    for (var b = 0; b < boxes.length; b++) {
      var letter = choices.names[b];
      if (q.letters.indexOf(letter) < 0) continue;
      if (choices.items[b].picked) continue;
      try { boxes[b].scrollIntoView({ block: 'center' }); } catch (e) { try { boxes[b].scrollIntoView(); } catch (e2) {} }
      var r = boxes[b].getBoundingClientRect();
      if (!r || r.width <= 0 || r.height <= 0) return { ok: false, why: 'zero-size', letter: letter };
      var vh = window.innerHeight || document.documentElement.clientHeight || 0;
      var cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
      if (document.elementFromPoint) {
        var over = document.elementFromPoint(cx,cy);
        if (!over || !boxes[b].contains(over)) return {ok:false,why:'obstructed'};
      }
      return {
        ok: true,
        letter: letter,
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
        inView: r.top >= 0 && r.top + r.height <= vh,
        vh: vh,
      };
    }
    return { ok: false, why: 'all-picked' };
  })()`;
}

/** 单题回读（真实鼠标点完一题后确认是否生效） */
export function workItemStateExpr(item) {
  return `(function () {
    var q = ${JSON.stringify(item)};
    var containers = (${workScopes})(document);
    if (!containers.length) containers = Array.prototype.slice.call(document.querySelectorAll('div.mark_item'));
    function byQid(qid) {
      return containers.find(function(el) {
        return String(el.getAttribute('data') || el.getAttribute('data-qid') || el.id || '').replace(/^question/, '') === String(qid);
      });
    }
    var scope = q.qid ? byQid(q.qid) : containers[q.i];
    if (!scope) return { ok: false, answered: false, val: 'noscope' };
    var qid = String(scope.getAttribute('data') || scope.getAttribute('data-qid') || scope.id || '').replace(/^question/, '');
    var hid = qid ? document.getElementById('answer' + qid) : null;
    var v = hid ? String(hid.value || '').trim() : '';
    if (v) return { ok: true, answered: true, val: v.slice(0, 8) };
    var sel = scope.querySelector('div.answerBg[aria-checked="true"], div.answerBg.check_answer, div.answerBg.selected');
    if (sel) return { ok: true, answered: true, val: 'box' };
    return { ok: true, answered: false, val: '' };
  })()`;
}
// 真实提交按钮：#submitFocus a.completeBtn（onclick="submitValidate();"），旁边是「暂时保存」(saveWork)。
// a.jb_btn 命中的全是隐藏弹层按钮（知道了/确定/取消），不能优先用。
export const WORK_SUBMIT = `(function () {
  function vis(el) { return !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length)); }
  var el = document.querySelector('#submitFocus a.completeBtn, a.completeBtn, a[onclick*=submitValidate]');
  if (!vis(el)) {
    el = null;
    var all = document.querySelectorAll('a,button,input[type=button]');
    for (var i = 0; i < all.length; i++) {
      var t = String(all[i].innerText || all[i].value || '').replace(/\\s+/g, '');
      if (/^(提交|提交作业)$/.test(t) && vis(all[i])) { el = all[i]; break; }
    }
  }
  if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true' ||
      el.closest('div.questionLi,[role=dialog],#workpop,#confirmSubWin,.dialog,.popup,.layui-layer')) return { ok: false, err: 'no-submit' };
  var before = (${receiptInfo})(document,'div.questionLi, div.mark_item');
  if (before.failure || before.busy || before.positive) return {ok:false,reason:'pre-existing-status',failure:before.failure};
  el.click();
  return {ok:true, text:'提交', unsubmitted:before.unsubmitted};
})()`;

// 提交后可能弹出图片验证码（#workVerifyImg，不是 9010）；也有提交次数提示 #addTimes。
export const WORK_STATE = `(function () {
  function vis(el) { return !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length)); }
  var body = document.body ? (document.body.innerText || '') : '';
  var img = document.querySelector('#workVerifyImg, img[id*=verify], img[src*=verifyCode]');
  var times = document.querySelector('#addTimes, .addTimes');
  var href = location.href;
  var pop = document.getElementById('workpop');
  var popstyle = pop ? window.getComputedStyle(pop) : null;
  var popok = document.getElementById('popok');
  var receipt = (${receiptInfo})(document,'div.questionLi, div.mark_item');
  return {
    href: href,
    failed: receipt.failed,
    failure: receipt.failure,
    unsubmitted: receipt.unsubmitted,
    success: receipt.success && !vis(pop) && !vis(document.querySelector('#submitFocus a.completeBtn')),
    pending: receipt.pending,
    hasSubmit: receipt.hasSubmit,
    verify: !!(img && (img.offsetWidth || img.offsetHeight)),
    verifyNeed: /请输入验证码|验证码/.test(body) && !!(img && (img.offsetWidth || img.offsetHeight)),
    pop: {
      visible: !!(pop && popstyle && popstyle.display !== 'none' && (pop.offsetWidth || pop.offsetHeight)),
      text: pop ? String((document.getElementById('popcontent') || {}).innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 160) : '',
      okText: popok ? String(popok.innerText || '').trim().slice(0, 12) : '',
      okVisible: !!(popok && vis(popok)),
    },
    times: times ? String(times.innerText || times.value || '').trim() : '',
    text: body.slice(0, 500),
    buttons: (function () {
      var out = [];
      document.querySelectorAll('a,button').forEach(function (el) {
        if (/确定|知道了|关闭|返回|继续/.test(String(el.innerText || '')) && out.length < 8) out.push(String(el.innerText).replace(/\\s+/g, '').slice(0, 8));
      });
      return out;
    })(),
  };
})()`;

// 提交确认弹层：#workpop（提示文字 + #popok/#popno），ready2Submit 会用 workPop("确认提交？", "提交", "取消", cb)
// —— 确认按钮文字是「提交」不是「确定」，必须按 id 点，不能按文字匹配。
export const WORK_POP = `(function () {
  function vis(el) { return !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length)); }
  var pop = document.getElementById('workpop');
  var ok = document.getElementById('popok');
  var no = document.getElementById('popno');
  var style = pop ? window.getComputedStyle(pop) : null;
  var visible = !!(pop && style && style.display !== 'none' && (pop.offsetWidth || pop.offsetHeight || pop.getClientRects().length));
  return {
    visible: visible,
    text: pop ? String((document.getElementById('popcontent') || {}).innerText || pop.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 160) : '',
    okText: ok ? String(ok.innerText || '').trim().slice(0, 12) : '',
    okVisible: !!(ok && vis(ok)),
    noText: no ? String(no.innerText || '').trim().slice(0, 12) : '',
  };
})()`;

export function workPopConfirmExpr() {
  return `(function () {
    var ok = document.getElementById('popok');
    if (!ok) return { ok: false, reason: 'no-popok' };
    var t = String(ok.innerText || '').trim();
    var message = String((document.getElementById('popcontent') || {}).innerText || '');
    if (!/^(提交|确定|确认|确认提交)$/.test(t) || !(${confirmationAllowed})(message) || ok.disabled || ok.getAttribute('aria-disabled') === 'true' || !document.getElementById('workpop')?.contains(ok) || !(ok.offsetWidth || ok.offsetHeight)) return {ok:false,reason:'unexpected-dialog'};
    ok.click();
    return { ok: true, text: t };
  })()`;
}

export const WORK_CAPTCHA_IMAGE = `(function () {
  var img = document.querySelector('#workVerifyImg, img[id*=verify], img[src*=verifyCode]');
  if (!img) return { ok: false, reason: 'no-image' };
  try {
    var w = img.naturalWidth || img.width || 120, h = img.naturalHeight || img.height || 40;
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    return { ok: true, data: c.toDataURL('image/png'), src: String(img.getAttribute('src') || '') };
  } catch (e) {
    return { ok: false, reason: 'canvas', err: String(e && e.message), src: String(img.getAttribute('src') || '') };
  }
})()`;

export function workVerifyFillExpr(code) {
  return `(function () {
    var code = ${JSON.stringify(String(code || ''))};
    function vis(el) { return !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length)); }
    var cands = document.querySelectorAll('#workVerifyCode, input[name*=verify], input[id*=verify], input[name*=code], input[id*=code], input[maxlength="4"], input[maxlength="6"]');
    var el = null;
    for (var i = 0; i < cands.length; i++) {
      if (vis(cands[i]) && String(cands[i].type || '').toLowerCase() !== 'hidden') { el = cands[i]; break; }
    }
    if (!el) return { ok: false, reason: 'no-input' };
    el.value = code;
    ['input', 'change', 'blur'].forEach(function (t) { try { el.dispatchEvent(new Event(t, { bubbles: true })); } catch (e) {} });
    var btn = null;
    var all = document.querySelectorAll('a,button,input[type=button]');
    for (var j = 0; j < all.length; j++) {
      var tx = String(all[j].innerText || all[j].value || '').replace(/\\s+/g, '');
      if (/^(确定|确认|提交|提交作业)$/.test(tx) && vis(all[j])) { btn = all[j]; break; }
    }
    if (btn) { btn.click(); return { ok: true, id: String(el.id || el.name || ''), submitted: true, btn: String(btn.innerText || btn.value || '').slice(0, 8) }; }
    return { ok: true, id: String(el.id || el.name || ''), submitted: false };
  })()`;
}

// Page turns require a current/total position verified before clicking.
export {readerTurnExpr as pptPageExpr} from './reader.mjs'
