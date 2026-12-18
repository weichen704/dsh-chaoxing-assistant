// 离线自测：视频内弹题（.ans-videoquiz）识别/作答 + 后台标签视频的「前台激活 + 重载」兜底。
// 纯假 DOM / 假 page，不启动 Edge、不联网、不碰真实数据目录。
import { playVideo, answerVideoQuiz, videoQuiz } from '../lib/actions.mjs';
import {
  videoQuizExpr,
  videoQuizClickExpr,
  VIDEO_QUIZ_DISMISS,
  videoReloadExpr,
  videoReviveExpr,
  vidGeoExpr,
  vstateExpr,
  KILL,
} from '../lib/extract.mjs';
import { Engine } from '../lib/engine.mjs';

let fails = 0;
function ok(cond, name, extra) {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 1) 表达式能否编译 ----------
{
  const list = {
    videoQuizExpr: videoQuizExpr(0),
    videoQuizClickExpr: videoQuizClickExpr(['A']),
    VIDEO_QUIZ_DISMISS,
    videoReloadExpr: videoReloadExpr(0),
    videoReviveExpr: videoReviveExpr(0),
    KILL,
  };
  let bad = [];
  for (const [k, v] of Object.entries(list)) {
    try {
      new Function('return ' + v);
    } catch (e) {
      bad.push(k + ': ' + e.message);
    }
  }
  ok(!bad.length, '全部表达式可编译', bad);
}

// ---------- 2) 假 DOM：弹题坐标要加上 iframe 的偏移 ----------
function rect(left, top, width, height) {
  return { left, top, width, height };
}
function fakeNode(o) {
  return Object.assign(
    {
      textContent: '',
      className: '',
      getBoundingClientRect: () => rect(0, 0, 0, 0),
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      parentElement: null,
    },
    o,
  );
}

function fakeQuizDom() {
  const labelA = fakeNode({ getBoundingClientRect: () => rect(10, 100, 200, 24) });
  const optA = fakeNode({ textContent: 'A. 对', getBoundingClientRect: () => rect(10, 100, 200, 24), querySelector: () => labelA });
  const labelB = fakeNode({ getBoundingClientRect: () => rect(10, 130, 200, 24) });
  const optB = fakeNode({ textContent: 'B. 错', getBoundingClientRect: () => rect(10, 130, 200, 24), querySelector: () => labelB });
  const submit = fakeNode({ textContent: '提交', getBoundingClientRect: () => rect(240, 300, 90, 30) });
  const stemText = fakeNode({ parentElement: fakeNode({ closest: () => null }) });
  stemText.nodeValue = '洞穴壁画的题材主要有牛马鹿、野牛和狮子等。（ ）';
  stemText.parentElement = fakeNode({ closest: () => null });
  const box = fakeNode({
    textContent: '洞穴壁画的题材主要有牛马鹿、野牛和狮子等。（ ） A. 对 B. 错 提交',
    getBoundingClientRect: () => rect(0, 50, 400, 320),
    querySelector: (sel) => (sel === '#videoquiz-submit' ? submit : null),
    querySelectorAll: (sel) => (sel === '.ans-videoquiz-opt' ? [optA, optB] : []),
  });
  box.ownerDocument = {
    createTreeWalker: () => {
      let n = 0;
      return { nextNode: () => (n++ === 0 ? stemText : null) };
    },
  };
  const innerDoc = {
    querySelector: (sel) => (sel === '.ans-videoquiz' ? box : null),
    querySelectorAll: () => [],
    createTreeWalker: box.ownerDocument.createTreeWalker,
    body: fakeNode({}),
  };
  return { box, optA, optB, submit, innerDoc };
}

{
  const dom = fakeQuizDom();
  const iframe = fakeNode({
    src: 'https://mooc1.chaoxing.com/ananas/modules/video/index.html?v=1',
    getBoundingClientRect: () => rect(100, 40, 800, 450),
    contentDocument: dom.innerDoc,
    scrollIntoView: () => {},
  });
  const document = {
    querySelectorAll: (sel) => (sel === 'iframe' ? [iframe] : []),
    querySelector: () => null,
  };
  const run = new Function('document', 'return ' + videoQuizExpr(0));
  const got = run(document);
  ok(!!got, '探测到视频内弹题', got);
  ok(got && got.kind === 'choice', '题型=choice', got && got.kind);
  ok(got && got.opts.length === 2, '两个选项', got && got.opts.length);
  ok(got && got.opts[0].letter === 'A' && got.opts[0].text === '对', '选项文字去掉字母前缀', got && got.opts[0]);
  ok(got && got.opts[0].x === 100 + 10 + 100 && got.opts[0].y === 40 + 100 + 12, '选项坐标 = iframe 偏移 + 元素中心', got && [got.opts[0].x, got.opts[0].y]);
  ok(got && got.submit && got.submit.x === 100 + 240 + 45 && got.submit.y === 40 + 300 + 15, '提交按钮坐标正确', got && got.submit);
  ok(got && /洞穴壁画/.test(got.stem), '题干抓到了', got && got.stem);
}

// ---------- 3) 假 page：answerVideoQuiz 真实鼠标点选项 + 提交 ----------
function fakePage({ states, quizSeq = [], clicks = [] } = {}) {
  let stI = 0;
  let qI = 0;
  const page = {
    clicks,
    activateCalls: 0,
    reloads: 0,
    evaluates: 0,
    async activate() {
      page.activateCalls += 1;
      return { front: true, lifecycle: true, focus: true };
    },
    async click(x, y) {
      clicks.push([x, y]);
    },
    async typeText() {},
    async evaluate(expr) {
      page.evaluates += 1;
      if (expr === vidGeoExpr(0)) return [500, 300];
      if (expr === vstateExpr(0)) {
        const s = states[Math.min(stI, states.length - 1)];
        stI += 1;
        return s;
      }
      if (expr === videoQuizExpr(0)) {
        const q = quizSeq.length ? quizSeq[Math.min(qI, quizSeq.length - 1)] : null;
        qI += 1;
        return q ? JSON.parse(JSON.stringify(q)) : null;
      }
      if (expr === videoReloadExpr(0)) {
        page.reloads += 1;
        return 'load';
      }
      if (expr === videoReviveExpr(0)) return { play: 'called', click: 0 };
      if (expr === KILL) return 0;
      if (expr === VIDEO_QUIZ_DISMISS) return 1;
      if (typeof expr === 'string' && expr.indexOf('var picked =') >= 0) return 2;
      return null;
    },
  };
  return page;
}

const QUIZ = {
  where: 'video',
  kind: 'choice',
  stem: '洞穴壁画的题材主要有牛马鹿、野牛和狮子等。（ ）',
  opts: [
    { letter: 'A', text: '对', x: 210, y: 152 },
    { letter: 'B', text: '错', x: 210, y: 182 },
  ],
  submit: { x: 385, y: 355 },
  inputs: [],
  text: 'xxx',
};

{
  // 先出现弹题，答完就消失；视频状态：暂停 → 播到结束
  const clicks = [];
  const page = fakePage({ states: [[0, 60, 1, 0], [60, 60, 0, 1]], quizSeq: [QUIZ, null], clicks });
  let activations = 0;
  const r = await playVideo(page, 0, 30, {
    onQuiz: async () => ({ letters: ['B'], confidence: 0.93 }),
    onActivate: async () => {
      activations += 1;
      return { front: true };
    },
  });
  ok(r.k === 'fin', '答完弹题后视频播完 → fin', r.k);
  ok(r.quizzes && r.quizzes.length === 1 && r.quizzes[0].ok && r.quizzes[0].letters[0] === 'B', '记录了一次成功作答', r.quizzes);
  ok(clicks.some((c) => c[0] === 210 && c[1] === 182), '真实点击落在 B 选项上', clicks);
  ok(clicks.some((c) => c[0] === 385 && c[1] === 355), '真实点击落在提交按钮上', clicks);
  ok(activations >= 1, '开播前做过前台激活', activations);
}

{
  // 模型没把握（返回 null）→ 兜底选第一个选项，日志标 guessed
  const page = fakePage({ states: [[0, 60, 1, 0], [60, 60, 0, 1]], quizSeq: [QUIZ, null] });
  const r = await playVideo(page, 0, 30, { onQuiz: async () => null, onActivate: async () => null });
  ok(r.k === 'fin', '兜底选答案后也能播完', r.k);
  ok(r.quizzes[0].guessed === true && r.quizzes[0].letters[0] === 'A', '没有答案时标 guessed 并选 A', r.quizzes[0]);
}

{
  // duration 一直是 0：应重载播放器两次后判 nof（而不是 40 秒就放弃）
  const page = fakePage({ states: [[0, 0, 1, 0]] });
  let activations = 0;
  const r = await playVideo(page, 0, 60, {
    onActivate: async () => {
      activations += 1;
      return { front: true };
    },
  });
  ok(r.k === 'nof', 'duration-0 → nof', r.k);
  ok(page.reloads === 2, '重载播放器两次后才放弃', page.reloads);
  ok(activations >= 2, '重载前重新推到前台', activations);
}

{
  // 弹题答不掉 → JS 点击 → 还是不行 → 直接摘掉弹层
  const page = fakePage({ states: [[0, 60, 1, 0]], quizSeq: [QUIZ] });
  const ans = await answerVideoQuiz(page, 0, QUIZ, { letters: ['A'] }, { log: () => {} });
  ok(ans.via === 'dismiss', '答不掉时走兜底摘弹层', ans.via);
  ok(ans.dismissed === 1, '摘掉了一个弹层', ans.dismissed);
}

// ---------- 4) 引擎：视频闸门必须串行 ----------
{
  const eng = Object.create(Engine.prototype);
  eng.logLine = () => {};
  const rel1 = await eng.acquireVideoSlot({}, { kid: 'a' }, 0);
  let second = false;
  const p2 = eng.acquireVideoSlot({}, { kid: 'b' }, 0).then((rel) => {
    second = true;
    return rel;
  });
  await sleep(60);
  ok(second === false, '第二个视频在第一个结束前不会开播', second);
  rel1();
  const rel2 = await p2;
  ok(second === true, '释放后第二个视频拿到槽位', second);
  rel2();
  rel2();
  ok(true, '重复释放不报错');
}

// ---------- 5) 引擎：没有模型时不瞎答，返回 null 让上层兜底 ----------
{
  const eng = Object.create(Engine.prototype);
  eng.llm = null;
  eng.logLine = () => {};
  const plan = await eng.answerVideoQuiz({ course: {} }, {}, { kid: 'k1' }, QUIZ);
  ok(plan === null, '没有模型 → 不返回答案', plan);
}

console.log(fails ? '\n' + fails + ' 项失败' : '\n全部通过');
process.exit(fails ? 1 : 0);
