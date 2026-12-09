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
      const key = courseid + ':' + clazzid;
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
    out.push([id, points, name, done ? 1 : 0, quiz]);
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
export const CARD_ARGS = `(function () {
  try {
    if (!window.mArg) return null;
    var a = window.mArg.attachments || [];
    return {
      count: a.length,
      list: a.map(function (x) {
        return {
          type: x.type || '',
          jobid: (x.property && x.property._jobid) || '',
          passed: x.isPassed ? 1 : 0,
          duration: Math.round(x.attDuration || 0),
          name: (x.property && (x.property.name || x.property.title)) || '',
        };
      }),
    };
  } catch (e) { return null; }
})()`;

// 当前页面各子框架概况（类型 + 下标）
export const FRAMES = `(function () {
  var f = document.querySelectorAll('iframe');
  var vid = [], pdf = [], work = [];
  for (var i = 0; i < f.length; i++) {
    var u = String(f[i].src || '');
    if (u.indexOf('modules/video') >= 0) vid.push(i);
    else if (u.indexOf('modules/pdf') >= 0) pdf.push(i);
    else if (u.indexOf('modules/work') >= 0) work.push(i);
  }
  return { total: f.length, vid: vid, pdf: pdf, work: work };
})()`;

export function vidNeedExpr(idx) {
  return `(function () {
    try {
      var f = document.querySelectorAll('iframe'); var a = [];
      for (var i = 0; i < f.length; i++) if ((f[i].src || '').indexOf('modules/video') >= 0) a.push(f[i]);
      var el = a[${idx}]; if (!el) return 'nof';
      var w = el.contentWindow;
      if (w && typeof w.isUnFinishJob === 'function') { try { return w.isUnFinishJob() ? 'need' : 'done'; } catch (e) {} }
      return 'unk';
    } catch (e) { return 'err'; }
  })()`;
}

export function vidGeoExpr(idx) {
  return `(function () {
    var f = document.querySelectorAll('iframe'); var a = [];
    for (var i = 0; i < f.length; i++) if ((f[i].src || '').indexOf('modules/video') >= 0) a.push(f[i]);
    var el = a[${idx}]; if (!el) return null;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
    var r = el.getBoundingClientRect();
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  })()`;
}

export function vstateExpr(idx) {
  return `(function () {
    try {
      var f = document.querySelectorAll('iframe'); var a = [];
      for (var i = 0; i < f.length; i++) if ((f[i].src || '').indexOf('modules/video') >= 0) a.push(f[i]);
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
      opts.push({ letter: vqLetter(i), text: vqStrip(n.textContent).slice(0, 120), x: pt.x, y: pt.y });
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
      var f = document.querySelectorAll('iframe'); var a = [];
      for (var i = 0; i < f.length; i++) if ((f[i].src || '').indexOf('modules/video') >= 0) a.push(f[i]);
      var el = a[${idx}];
      if (el) {
        try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
        var ir = null;
        try { ir = el.getBoundingClientRect(); } catch (e) {}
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
      var f = document.querySelectorAll('iframe'); var a = [];
      for (var i = 0; i < f.length; i++) if ((f[i].src || '').indexOf('modules/video') >= 0) a.push(f[i]);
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
      var f = document.querySelectorAll('iframe'); var a = [];
      for (var i = 0; i < f.length; i++) if ((f[i].src || '').indexOf('modules/video') >= 0) a.push(f[i]);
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
    var f = document.querySelectorAll('iframe'); var el = f[${idx}]; if (!el) return null;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
    var r = el.getBoundingClientRect();
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  })()`;
}

export function pdfMetricExpr(idx) {
  return `(function () {
    try {
      var f = document.querySelectorAll('iframe'); var el = f[${idx}]; if (!el) return null;
      var d = el.contentDocument; if (!d) return null;
      // 真实文档节点是三层嵌套：cards -> ananas/modules/pdf/index.html -> mooc-ans/screen/file（真正滚动的是最内层 HTML）
      // 逐层下钻，取滚动范围最大的那个文档；避免只取到第一层 0x0 的空壳 iframe。
      function best(doc, depth) {
        var se = doc.scrollingElement || doc.documentElement;
        var cur = se ? { st: Math.round(se.scrollTop || 0), sh: Math.round(se.scrollHeight || 0), ch: Math.round(se.clientHeight || 0) } : null;
        if (depth < 3) {
          var fs = [];
          try { fs = doc.querySelectorAll('iframe'); } catch (e) {}
          for (var i = 0; i < fs.length; i++) {
            var sub = null;
            try { sub = fs[i].contentDocument; } catch (e) {}
            if (!sub) continue;
            var got = best(sub, depth + 1);
            if (!got) continue;
            var curRange = cur ? (cur.sh - cur.ch) : -1;
            if ((got.sh - got.ch) > 60 && (got.sh - got.ch) > curRange) cur = got;
          }
        }
        return cur;
      }
      var got = best(d, 0);
      if (!got) return null;
      return [got.st, got.sh, got.ch];
    } catch (e) { return null; }
  })()`;
}

export function pdfScrollExpr(idx, delta) {
  return `(function () {
    var f = document.querySelectorAll('iframe'); var el = f[${idx}]; if (!el) return null;
    var d = null; try { d = el.contentDocument; } catch (e) {}
    if (!d) return null;
    function best(doc, depth) {
      var se = doc.scrollingElement || doc.documentElement;
      var cur = null;
      if (se) {
        cur = { st: Math.round(se.scrollTop || 0), sh: Math.round(se.scrollHeight || 0), ch: Math.round(se.clientHeight || 0), se: se, win: null };
        try { cur.win = doc.defaultView; } catch (e) {}
      }
      if (depth < 3) {
        var fs = [];
        try { fs = doc.querySelectorAll('iframe'); } catch (e) {}
        for (var i = 0; i < fs.length; i++) {
          var sub = null;
          try { sub = fs[i].contentDocument; } catch (e) {}
          if (!sub) continue;
          var got = best(sub, depth + 1);
          if (!got) continue;
          var curRange = cur ? (cur.sh - cur.ch) : -1;
          if ((got.sh - got.ch) > 60 && (got.sh - got.ch) > curRange) cur = got;
        }
      }
      return cur;
    }
    var got = best(d, 0);
    if (!got) return null;
    var target = Math.min(got.sh, got.st + (Number(${delta}) || 760));
    try { got.se.scrollTop = target; } catch (e) {}
    try { if (got.win) got.win.scrollTo(0, target); } catch (e) {}
    try { got.se.dispatchEvent(new Event('scroll', { bubbles: true })); } catch (e) {}
    try { if (got.win) got.win.dispatchEvent(new Event('scroll')); } catch (e) {}
    return [Math.round(got.se.scrollTop || 0), got.sh, got.ch];
  })()`;
}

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
      if (tag === 'IMG') {
        var src = String(node.currentSrc || node.src || node.getAttribute('src') || '');
        if (src) {
          var idx = out.imgs.length;
          out.imgs.push({ src: src, w: node.naturalWidth || node.width || 0, h: node.naturalHeight || node.height || 0 });
          out.text += '[[CXIMG:' + idx + ']]';
          return;
        }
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
    var ansTxt = txt(ans);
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
      opts.push({ letter: letter || String.fromCharCode(65 + opts.length), text: body, raw: body.replace(/\[\[CXIMG:\d+\]\]/g, ''), imgs: col.imgs });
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
    items.push({ i: i, stem: stem, imgs: stemCol.imgs, opts: opts, inputs: inputs, blanks: blanks, type: type, correct: correct, graded: isReview, answered: answered });
  }
  var bodyAll = txt(target.body || target.documentElement);
  // 只有真的回显了答案/分数/批阅状态才算「已作答」：空占位、裸「已完成」标题都不算
  var submitted = /(提交成功|已经提交|已提交|待批阅|已批阅|本次成绩|您的成绩)/.test(bodyAll);
  var attempted = submitted ||
    /(我的答案[：:]\\s*[^\\s]|正确答案[：:]|得分[：:]\\s*\\d|填空\\s*\\d+)/.test(bodyAll);
  return {
    ok: true,
    url: location.href,
    title: document.title,
    font: font,
    attempted: attempted,
    submitted: submitted,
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
    var pt = txt(pa);
    // 新版测验页未作答的题也有一个空的 .Py_answer 占位，存在 ≠ 已答：
    // 只有回显「我的答案/正确答案/得分」才算真答过。旧判据 graded=.Py_answer 数量因此恒等于题量。
    if (/我的答案[：:]\\s*[^\\s]/.test(pt) || /正确答案[：:]/.test(pt) || /得分[：:]\\s*\\d/.test(pt)) answered += 1;
  }
  var body = (target.body || target.documentElement).innerText || '';
  var hasSubmit = false;
  try {
    var btnAll = target.querySelectorAll('a,button,input[type=button]');
    for (var b = 0; b < btnAll.length; b++) {
      var bt = String(btnAll[b].innerText || btnAll[b].value || '').replace(/\\s+/g, '');
      if (/^(提交|提交答案|交卷)$/.test(bt) && btnAll[b].offsetParent) { hasSubmit = true; break; }
    }
  } catch (e) {}
  return {
    ok: true,
    total: total,
    graded: answered,
    answered: answered,
    // 「已完成」也可能是页面上的进度文案；只有看不到提交按钮时才认，避免新卷被误判为已交。
    submitted: /提交成功|已经提交|已提交|待批阅|已批阅|本次成绩|您的成绩/.test(body) || (/已完成/.test(body) && !hasSubmit),
    text: body.slice(0, 400),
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

export function quizFillExpr(plan) {
  return `(function () {
    var plan = ${JSON.stringify(plan)};
    var target = null;
    function walk(d, depth) {
      if (target || depth > 4) return;
      try { if (d.querySelectorAll('.TiMu').length) { target = d; return; } } catch (e) {}
      try { var fs = d.querySelectorAll('iframe'); for (var i = 0; i < fs.length; i++) { try { if (fs[i].contentDocument) walk(fs[i].contentDocument, depth + 1); } catch (e) {} } } catch (e) {}
    }
    walk(window.__cxRoot || document, 0);
    if (!target) return { ok: false, err: 'no-quiz' };
    var nodes = target.querySelectorAll('.TiMu');
    var out = { clicked: 0, filled: 0, missing: [] };
    for (var p = 0; p < plan.length; p++) {
      var q = plan[p];
      var n = nodes[q.i];
      if (!n) { out.missing.push(q.i); continue; }
      if (q.letters && q.letters.length) {
        var lis = n.querySelectorAll('ul.Zy_ulTop li, ul li');
        var ans = n.querySelector('.Py_answer');
        for (var li = 0; li < lis.length; li++) {
          if (ans && ans.contains(lis[li])) continue;
          var letterEl = lis[li].querySelector('i');
          var letter = letterEl ? String(letterEl.innerText || '').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1) : '';
          if (!letter) {
            // 老版页面把选项字母放在独立的 <a class="fl after">A</a> 上；新版页面的字母在
            // input.value / label 文本 / aria-label 里，<i> 可能只是空图标。
            // 这里只认「纯单字母」元素：选项正文里的拉丁字符（S1低于S2、2.6μs、FCD型、β=l）
            // 不是选项字母，取正文首字母会把整题 4 个选项算成同一个字母（2026-12 两卷各漏 1 题的根因）。
            var alts = lis[li].querySelectorAll('a.fl, a.after, span, em, b');
            for (var al = 0; al < alts.length; al++) {
              var t = String(alts[al].innerText || '').trim();
              if (/^[A-Za-z]$/.test(t)) { letter = t.toUpperCase(); break; }
            }
          }
          if (!letter) letter = String.fromCharCode(65 + li);
          var text = String(lis[li].innerText || '').replace(/\\s+/g, ' ').trim();
          for (var a = 0; a < q.letters.length; a++) {
            var want = String(q.letters[a]).toUpperCase();
            var matchByLetter = letter === want;
            // 文字匹配优先用「原始乱码」文本（提取与回填都在字体加密页面上，raw↔raw 必然一致）；
            // 旧缓存没有 rawTexts 时回退到解码文字（解码文字对不上页面乱码，聊胜于无）。
            var wantText = q.rawTexts && q.rawTexts[a] ? String(q.rawTexts[a]) : (q.texts && q.texts[a] ? String(q.texts[a]) : '');
            var matchByText = !!wantText && text.indexOf(wantText.slice(0, 12)) >= 0;
            if (matchByLetter || matchByText) {
              // 新版选项是 <li onclick=addcheck()><input type=checkbox>：只点 li 不一定勾上内部 input。
              // 直接点控件；仍未勾选时兜底设 checked 并派发 change/input，让站点同步隐藏答案字段。
              var inp = lis[li].querySelector('input[type=radio], input[type=checkbox]');
              if (inp) {
                try { inp.click(); } catch (e) {}
                if (!inp.checked) {
                  try { inp.checked = true; inp.dispatchEvent(new Event('change', { bubbles: true })); inp.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
                }
              } else {
                lis[li].click();
              }
              out.clicked++;
            }
          }
        }
      }
      var fillTexts = [];
      if (Array.isArray(q.texts) && q.texts.length) fillTexts = q.texts.map(function (x) { return String(x == null ? '' : x); });
      else if (q.text !== undefined && q.text !== null && String(q.text) !== '') fillTexts = String(q.text).split(/[；;\\n]+/);
      if (fillTexts.length && !(q.letters && q.letters.length)) {
        // 填空题：按空依次写；简答题：整段写进第一个输入框/编辑器
        var fields = [];
        var plain = n.querySelectorAll('input[type=text], textarea, [contenteditable=true]');
        for (var f = 0; f < plain.length; f++) fields.push(plain[f]);
        var ues = n.querySelectorAll('iframe');
        for (var u = 0; u < ues.length; u++) {
          try {
            var ed = ues[u].contentDocument && ues[u].contentDocument.querySelector('body[contenteditable], .edui-body-container');
            if (ed) fields.push(ed);
          } catch (e) {}
        }
        for (var k = 0; k < fields.length; k++) {
          var el = fields[k];
          var val = fillTexts[k] !== undefined ? fillTexts[k] : (fillTexts.length === 1 ? fillTexts[0] : '');
          if (!val) continue;
          try {
            if (el.getAttribute && el.getAttribute('contenteditable') === 'true') el.innerText = val;
            else el.value = val;
            ['input', 'change', 'blur'].forEach(function (t) { try { el.dispatchEvent(new Event(t, { bubbles: true })); } catch (e) {} });
            out.filled++;
          } catch (e) {}
        }
      }
    }
    return { ok: true, clicked: out.clicked, filled: out.filled, missing: out.missing };
  })()`;
}

// “修改答案”重做页（doHomeWorkNew?reEdit=2）：按 qid 找 window.answerEditor<qid>_<k> 编辑器填内容
export function quizReeditFillExpr(plan) {
  return `(function () {
    var plan = ${JSON.stringify(plan)};
    var out = { clicked: 0, filled: 0, missing: [], editors: 0 };
    var nodes = document.querySelectorAll('.TiMu');
    function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
    for (var p = 0; p < plan.length; p++) {
      var q = plan[p];
      var n = nodes[q.i];
      if (!n) { out.missing.push(q.i); continue; }
      var qid = String(n.getAttribute('data') || n.id || '').replace(/^question/, '');
      // 选择题：点选项 li
      if (q.letters && q.letters.length) {
        var lis = n.querySelectorAll('ul.Zy_ulTop li, ul.Zy_ulTk li');
        var wanted = q.letters.join('').toUpperCase().split('');
        for (var li = 0; li < lis.length; li++) {
          var letterEl = lis[li].querySelector('i');
          var letter = letterEl ? String(letterEl.innerText || '').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1) : '';
          if (!letter) {
            var alts = lis[li].querySelectorAll('a.fl, a.after, span, em, b');
            for (var al = 0; al < alts.length; al++) {
              var cand = String(alts[al].innerText || '').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1);
              if (cand) { letter = cand; break; }
            }
          }
          if (!letter) letter = String.fromCharCode(65 + li);
          if (wanted.indexOf(letter) < 0) continue;
          var inp = lis[li].querySelector('input[type=radio], input[type=checkbox]');
          if (inp) {
            try { inp.click(); } catch (e) {}
            if (!inp.checked) {
              try { inp.checked = true; inp.dispatchEvent(new Event('change', { bubbles: true })); inp.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
            }
          } else {
            lis[li].click();
          }
          out.clicked++;
        }
      }
      var texts = [];
      if (Array.isArray(q.texts) && q.texts.length) texts = q.texts.map(function (x) { return String(x == null ? '' : x); });
      else if (q.text != null && String(q.text) !== '') texts = String(q.text).split(/[；;\\n]+/);
      for (var k = 0; k < texts.length; k++) {
        var name = 'answerEditor' + qid + '_' + (k + 1);
        var ed = window[name];
        if (ed && typeof ed.setContent === 'function') {
          try {
            ed.setContent('<p>' + esc(texts[k]) + '</p>');
            if (typeof ed.sync === 'function') ed.sync();
            out.filled++; out.editors++;
            continue;
          } catch (e) {}
        }
        // 兜底：第 k 个 contenteditable / input
        var fields = n.querySelectorAll('input[type=text], textarea, [contenteditable=true]');
        if (fields[k]) {
          try {
            if (fields[k].getAttribute('contenteditable') === 'true') fields[k].innerText = texts[k];
            else fields[k].value = texts[k];
            ['input', 'change', 'blur'].forEach(function (t) { try { fields[k].dispatchEvent(new Event(t, { bubbles: true })); } catch (e) {} });
            out.filled++;
          } catch (e) {}
        }
      }
    }
    return { ok: true, clicked: out.clicked, filled: out.filled, missing: out.missing, editors: out.editors };
  })()`;
}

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
  var cands = target.querySelectorAll('a,button,input[type=button],div');
  for (var i = 0; i < cands.length; i++) {
    var el = cands[i];
    var oc = String(el.getAttribute('onclick') || '');
    var t = String(el.innerText || el.value || '').replace(/\\s+/g, '');
    if (oc.indexOf('btnBlueSubmit') >= 0 || /^(提交|提交答案|交卷)$/.test(t)) {
      if (!el.offsetParent) continue;
      el.click();
      return { ok: true, text: t.slice(0, 10), via: oc ? 'onclick' : 'text' };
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
  function hit(el, via) { try { el.click(); return { ok: true, via: via }; } catch (e) { return { ok: false, err: 'click-fail', msg: String((e && e.message) || e) }; } }
  var docs = [document];
  if (target && target !== document) docs.push(target);
  // 只认「确定/确认/是」这类确认按钮。绝不能按文本兜底点到「提交」——主提交按钮和弹窗在同一个
  // 页面里，弹窗还没渲染出来时会把主提交按钮再点一次；日志里 confirmed via:text "提交" 的假成功就是这么来的。
  for (var k = 0; k < docs.length; k++) {
    var d = docs[k];
    try {
      var pop = d.getElementById('popok');
      if (pop && visible(pop)) return hit(pop, 'popok');
    } catch (e) {}
    try {
      var sc = d.querySelectorAll('a[onclick*=submitCheckTimes]');
      for (var s = 0; s < sc.length; s++) {
        if (visible(sc[s]) && /^(确定|确认|是)$/.test(txt(sc[s]))) return hit(sc[s], 'submitCheckTimes');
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
      var cands = boxes[bi].querySelectorAll('a,button,input[type=button],span,div');
      for (var ci = 0; ci < cands.length; ci++) {
        if (visible(cands[ci]) && yes.test(txt(cands[ci]))) return hit(cands[ci], 'box-confirm');
      }
    } catch (e) {}
  }
  // 最后兜底：可见、文案恰好是「确定/确认/是」的按钮。不含「提交/继续答题/关闭」：
  // 「继续答题」在“还有未答题”的弹窗里是取消提交，点它等于放弃本次交卷。
  for (var k3 = 0; k3 < docs.length; k3++) {
    try {
      var all = docs[k3].querySelectorAll('a,button,input[type=button]');
      for (var i = 0; i < all.length; i++) {
        if (visible(all[i]) && yes.test(txt(all[i]))) return hit(all[i], 'text');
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

export const WORK_LIST = `(function () {
  function txt(el) { return el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() : ''; }
  var out = [];
  try {
    var lis = document.querySelectorAll('li[onclick*=goTask], li[onclick*=workTask], .work-list li, ul.ulDiv li, li[aria-label]');
    for (var i = 0; i < lis.length; i++) {
      var li = lis[i];
      var oc = String(li.getAttribute('onclick') || '');
      var url = String(li.getAttribute('data') || '').trim();
      if (!url) { var a = li.querySelector('a[href]'); if (a) url = String(a.getAttribute('href') || '').trim(); }
      if (oc.indexOf('goTask') < 0 && !/\\/work\\//.test(url)) continue;
      if (/^\\/[^\\/]/.test(url)) url = 'https://mooc1.chaoxing.com' + url;
      var t = txt(li);
      var aria = String(li.getAttribute('aria-label') || '').trim();
      var status = '';
      var sm = (aria + ' ' + t).match(/(未交|待批阅|已完成|已提交|已批改|已过期|未开始|未完成)/);
      if (sm) status = sm[1];
      var title = aria ? aria.split(';')[0].trim() : t.replace(/\\s*[;；]\\s*(未交|待批阅|已完成|已提交|已批改|已过期|未开始|未完成).*$/, '').trim();
      out.push({ i: out.length, url: url, title: title.slice(0, 100), status: status, onclick: oc.slice(0, 200), text: t.slice(0, 300) });
    }
  } catch (e) {}
  var body = document.body ? (document.body.innerText || '') : '';
  return { href: location.href, items: out, text: body.slice(0, 1800), frames: document.querySelectorAll('iframe').length };
})()`;

// 真实作答页（2026-11 实测）：题目容器是 div.questionLi（id="question<qid>" data="<qid>" typename="单选题|多选题|填空题|判断题|简答题"）；
// 注意 div#fanyaMarking 也带 TiMu class，是整个页面的外壳，必须排除。选项是 div.answerBg（点它会触发 addChoice/addMultipleChoice），
// 字母在 span.num_option（多选 span.num_option_dx）或 span[data="A"]。简答：textarea#answer<qid> 或 UEditor iframe#answerEditor<qid>1。
export const WORK_EXTRACT = `(function () {
  function txt(el) { return el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() : ''; }
  function letterOf(box, idx) {
    var el = box.querySelector('.num_option, .num_option_dx') || box.querySelector('i') || box.querySelector('span[data]');
    // 判断题的 span[data] 是 "true"/"false"，真正字母在 innerText（A/B）里，必须先看文字
    var label = el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, '') : '';
    if (/^[A-Za-z]$/.test(label)) return label.toUpperCase();
    var raw = el ? String(el.getAttribute ? (el.getAttribute('data') || '') : '') : '';
    raw = raw.replace(/\\s+/g, '');
    if (/^[A-Za-z]$/.test(raw)) return raw.toUpperCase();
    return String.fromCharCode(65 + idx);
  }
  var nodes = Array.prototype.slice.call(document.querySelectorAll('div.questionLi'));
  var viewMode = false;
  if (!nodes.length) { nodes = Array.prototype.slice.call(document.querySelectorAll('div.mark_item')); viewMode = true; }
  var out = [];
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (n.id === 'fanyaMarking') continue;
    var qid = String(n.getAttribute('data') || n.getAttribute('data-qid') || n.id || '').replace(/^question/, '');
    var typename = String(n.getAttribute('typename') || '').trim();
    var stemEl = n.querySelector('.mark_name, .Zy_TItle, h3, .questionTitle');
    var stem = txt(stemEl) || txt(n).slice(0, 300);
    var opts = [];
    var boxes = n.querySelectorAll('div.answerBg');
    for (var b = 0; b < boxes.length; b++) {
      var box = boxes[b];
      var l = letterOf(box, b);
      var body = box.querySelector('.answer_p, p') || box;
      var tx = txt(body) || txt(box);
      opts.push({ letter: l, text: tx.slice(0, 200) });
    }
    var tas = n.querySelectorAll('textarea');
    var ues = n.querySelectorAll('iframe[id*=ueditor], iframe');
    var type = 'unknown';
    if (typename.indexOf('多选') >= 0 || String(n.className || '').indexOf('multi') >= 0) type = 'multi';
    else if (typename) {
      if (typename.indexOf('填空') >= 0 || typename.indexOf('简答') >= 0 || typename.indexOf('论述') >= 0) type = 'text';
      else type = opts.length ? 'single' : 'text';
    } else {
      type = opts.length ? 'single' : ((tas.length || ues.length) ? 'text' : 'unknown');
    }
    var imgs = n.querySelectorAll('img').length;
    var short = '';
    try { var sn = n.querySelector('.Py_answer, .answer_p'); if (sn) short = txt(sn).slice(0, 120); } catch (e) {}
    out.push({ i: out.length, qid: qid, typename: typename, stem: stem, opts: opts, inputs: tas.length, editors: ues.length, imgs: imgs, type: type, view: viewMode, short: short });
  }
  return { ok: nodes.length > 0, url: location.href, count: nodes.length, items: out, bodyText: txt(document.body).slice(0, 700) };
})()`;

export function workFillExpr(plan) {
  return `(function () {
    var plan = ${JSON.stringify(plan)};
    var out = { ok: true, clicked: 0, filled: 0, skipped: 0, missing: [], details: [] };
    var containers = Array.prototype.slice.call(document.querySelectorAll('div.questionLi'));
    if (!containers.length) containers = Array.prototype.slice.call(document.querySelectorAll('div.mark_item'));
    function txt(el) { return el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() : ''; }
    function byQid(qid) {
      if (!qid) return null;
      return (
        document.querySelector('div.questionLi[data="' + qid + '"]') ||
        document.getElementById('question' + qid) ||
        document.querySelector('[id="question' + qid + '"]')
      );
    }
    function letterOf(box, b) {
      var el = box.querySelector('.num_option, .num_option_dx');
      if (!el) el = box.querySelector('i');
      var label = el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, '') : '';
      var raw = el ? String(el.getAttribute('data') == null ? '' : el.getAttribute('data')).trim() : '';
      // 判断题的 span[data] 是 "true"/"false"，真正字母在 innerText（A/B）里，必须先看文字
      if (/^[A-Za-z]$/.test(label)) return label.toUpperCase();
      if (/^[A-Za-z]$/.test(raw)) return raw.toUpperCase();
      return String.fromCharCode(65 + b);
    }
    // 草稿页里已选中的选项：再点一次会“取消选择”，必须在点之前判断
    function isPicked(box) {
      try {
        if (box.getAttribute('aria-checked') === 'true') return true;
        var cls = String(box.className || '');
        if (/(^| )(check_answer(_dx)?|select(ed)?|active|cur|checked|on)( |$)/.test(cls)) return true;
        var inp = box.querySelector('input[type=radio], input[type=checkbox]');
        if (inp && inp.checked) return true;
      } catch (e) {}
      return false;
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
      var scope = byQid(q.qid) || containers[q.i];
      if (!scope) { out.missing.push(q.i); continue; }
      var qid = String(scope.getAttribute('data') || scope.id || '').replace(/^question/, '');
      var hit = [];
      if (q.letters && q.letters.length) {
        var boxes = scope.querySelectorAll('div.answerBg');
        for (var b = 0; b < boxes.length; b++) {
          var letter = letterOf(boxes[b], b);
          if (q.letters.indexOf(letter) < 0) continue;
          if (isPicked(boxes[b])) { out.skipped++; hit.push(letter + '@pre'); continue; }
          var tag = String(boxes[b].getAttribute('onclick') || '') || 'none';
          try { boxes[b].click(); } catch (e) {}
          out.clicked++;
          hit.push(letter + '@' + (tag.indexOf('addMultipleChoice') >= 0 ? 'multi' : 'single'));
        }
      }
      if (q.text) {
        var ok = false;
        try {
          if (window.UE && qid) {
            var ed = UE.getEditor('answerEditor' + qid + '1') || UE.getEditor('answer' + qid);
            if (ed && ed.setContent) {
              ed.setContent('<p>' + String(q.text).replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</p>');
              try { ed.sync(); } catch (e) {}
              ok = true;
            }
          }
        } catch (e) {}
        if (!ok) {
          var ta = scope.querySelector('textarea[id^=answer], textarea');
          if (ta) {
            ta.value = String(q.text);
            ['input', 'change', 'blur'].forEach(function (t) { try { ta.dispatchEvent(new Event(t, { bubbles: true })); } catch (e) {} });
            ok = true;
          }
        }
        if (ok) out.filled++;
      }
      out.details.push({ i: q.i, qid: qid, hit: hit, text: !!q.text, answered: answeredOf(scope, qid) });
    }
    return out;
  })()`;
}

/** 回填后逐题回读：只有真正写进页面（隐藏域/编辑器/已选态）的才算数 */
export function workCheckExpr(plan) {
  return `(function () {
    var plan = ${JSON.stringify(plan)};
    var containers = Array.prototype.slice.call(document.querySelectorAll('div.questionLi'));
    if (!containers.length) containers = Array.prototype.slice.call(document.querySelectorAll('div.mark_item'));
    function byQid(qid) {
      if (!qid) return null;
      return (
        document.querySelector('div.questionLi[data="' + qid + '"]') ||
        document.getElementById('question' + qid) ||
        document.querySelector('[id="question' + qid + '"]')
      );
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
    var total = 0, answered = 0, missing = [], details = [];
    for (var p = 0; p < plan.length; p++) {
      var q = plan[p];
      var scope = byQid(q.qid) || containers[q.i];
      total++;
      if (!scope) { missing.push(q.i); details.push({ i: q.i, qid: q.qid || '', a: 'noscope' }); continue; }
      var qid = String(scope.getAttribute('data') || scope.id || '').replace(/^question/, '');
      var a = answeredOf(scope, qid);
      if (a) answered++; else missing.push(q.i);
      details.push({ i: q.i, qid: qid, a: a });
    }
    return { ok: true, total: total, answered: answered, missing: missing, details: details };
  })()`;
}

/** 取某题待选项的真实视口坐标（给 page.click 真实鼠标补点用） */
export function workOptionPointExpr(item) {
  return `(function () {
    var q = ${JSON.stringify(item)};
    var containers = Array.prototype.slice.call(document.querySelectorAll('div.questionLi'));
    if (!containers.length) containers = Array.prototype.slice.call(document.querySelectorAll('div.mark_item'));
    function byQid(qid) {
      if (!qid) return null;
      return (
        document.querySelector('div.questionLi[data="' + qid + '"]') ||
        document.getElementById('question' + qid) ||
        document.querySelector('[id="question' + qid + '"]')
      );
    }
    function letterOf(box, b) {
      var el = box.querySelector('.num_option, .num_option_dx');
      if (!el) el = box.querySelector('i');
      var label = el ? String(el.innerText || el.textContent || '').replace(/\\s+/g, '') : '';
      var raw = el ? String(el.getAttribute('data') == null ? '' : el.getAttribute('data')).trim() : '';
      if (/^[A-Za-z]$/.test(label)) return label.toUpperCase();
      if (/^[A-Za-z]$/.test(raw)) return raw.toUpperCase();
      return String.fromCharCode(65 + b);
    }
    function isPicked(box) {
      try {
        if (box.getAttribute('aria-checked') === 'true') return true;
        var cls = String(box.className || '');
        if (/(^| )(check_answer(_dx)?|select(ed)?|active|cur|checked|on)( |$)/.test(cls)) return true;
        var inp = box.querySelector('input[type=radio], input[type=checkbox]');
        if (inp && inp.checked) return true;
      } catch (e) {}
      return false;
    }
    var scope = byQid(q.qid) || containers[q.i];
    if (!scope) return { ok: false, why: 'noscope' };
    if (!q.letters || !q.letters.length) return { ok: false, why: 'notext' };
    var boxes = scope.querySelectorAll('div.answerBg');
    for (var b = 0; b < boxes.length; b++) {
      var letter = letterOf(boxes[b], b);
      if (q.letters.indexOf(letter) < 0) continue;
      if (isPicked(boxes[b])) continue;
      try { boxes[b].scrollIntoView({ block: 'center' }); } catch (e) { try { boxes[b].scrollIntoView(); } catch (e2) {} }
      var r = boxes[b].getBoundingClientRect();
      if (!r || r.width <= 0 || r.height <= 0) return { ok: false, why: 'zero-size', letter: letter };
      var vh = window.innerHeight || document.documentElement.clientHeight || 0;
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
    var containers = Array.prototype.slice.call(document.querySelectorAll('div.questionLi'));
    if (!containers.length) containers = Array.prototype.slice.call(document.querySelectorAll('div.mark_item'));
    function byQid(qid) {
      if (!qid) return null;
      return (
        document.querySelector('div.questionLi[data="' + qid + '"]') ||
        document.getElementById('question' + qid) ||
        document.querySelector('[id="question' + qid + '"]')
      );
    }
    var scope = byQid(q.qid) || containers[q.i];
    if (!scope) return { ok: false, answered: false, val: 'noscope' };
    var qid = String(scope.getAttribute('data') || scope.id || '').replace(/^question/, '');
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
  if (!el) return { ok: false, err: 'no-submit' };
  el.click();
  return { ok: true, text: String(el.innerText || el.value || '').replace(/\\s+/g, '').slice(0, 10), id: String(el.id || ''), cls: String(el.className || '').slice(0, 60) };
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
  return {
    href: href,
    success: href.indexOf('/work/prompt') >= 0 || /提交成功|等待教师批阅|作业已提交|已提交/.test(body),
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

// PPT/PDF 阅读器没有滚动条时：在嵌套 iframe 里找「下一页」按钮并点击，返回页码文本
export function pptPageExpr(idx) {
  return `(function () {
    try {
      var f = document.querySelectorAll('iframe'); var el = f[${idx}]; if (!el) return null;
      function deepest(doc) {
        try {
          var fs = doc.querySelectorAll('iframe');
          for (var i = 0; i < fs.length; i++) {
            try { if (fs[i].contentDocument) return deepest(fs[i].contentDocument); } catch (e) {}
          }
        } catch (e) {}
        return doc;
      }
      var d = el.contentDocument; if (!d) return null;
      d = deepest(d);
      var sel = [".next", ".next-btn", ".arrow-next", ".btn-next", ".swiper-button-next",
        '[class*="next"]', '[class*="arrow-right"]', '[class*="arrowRight"]',
        '[title*="下一页"]', '[aria-label*="下一页"]'];
      var btn = null;
      for (var s = 0; s < sel.length && !btn; s++) {
        try { btn = d.querySelector(sel[s]); } catch (e) {}
      }
      if (!btn) {
        var all = d.querySelectorAll("a,button,div,span");
        for (var i = 0; i < all.length; i++) {
          var t = (all[i].textContent || "").trim();
          if (t === "下一页" || t === "下页" || t === "继续") { btn = all[i]; break; }
        }
      }
      var pageText = "";
      try {
        var m = ((d.body && d.body.innerText) || "").match(/(\\d{1,3})\\s*[\/／]\\s*(\\d{1,3})/);
        if (m) pageText = m[1] + "/" + m[2];
      } catch (e) {}
      if (btn) {
        try { btn.scrollIntoView({ block: "center" }); } catch (e) {}
        try { btn.click(); return { ok: true, page: pageText, how: "click" }; } catch (e) {}
      }
      try {
        d.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", keyCode: 39, bubbles: true }));
        return { ok: true, page: pageText, how: "key" };
      } catch (e) {}
      return { ok: false, page: pageText };
    } catch (e) { return null; }
  })()`;
}
