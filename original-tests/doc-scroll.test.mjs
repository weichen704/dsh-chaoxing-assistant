// 文档滚动回归测试：长文档不能因为 wheel 太慢/预算太短而停在半路。
// 运行：node test/doc-scroll.test.mjs
import assert from 'node:assert/strict';
import { rollDoc } from '../lib/actions.mjs';

function makePage({ sh = 27894, ch = 800, st = 0, stepGain = 760, geo = true } = {}) {
  const state = { st, sh, ch };
  const calls = { wheel: 0, scroll: 0, metric: 0, geo: 0 };
  return {
    state,
    calls,
    async evaluate(expr) {
      const e = String(expr);
      if (e.includes('getBoundingClientRect')) {
        calls.geo++;
        return geo ? [400, 300] : null;
      }
      if (e.includes('got.se.scrollTop = target')) {
        calls.scroll++;
        const m = e.match(/Number\((\d+)\)/);
        const delta = m ? Number(m[1]) : 760;
        state.st = Math.min(state.sh, state.st + delta);
        return [state.st, state.sh, state.ch];
      }
      if (e.includes('return [got.st, got.sh, got.ch]')) {
        calls.metric++;
        return [state.st, state.sh, state.ch];
      }
      return null;
    },
    async wheel() {
      calls.wheel++;
      state.st = Math.min(state.sh, state.st + stepGain);
    },
  };
}

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('  ✓', name); }
  catch (e) { failed++; console.log('  ✗', name, '-', e.message); }
}

console.log('doc-scroll：长文档 JS 补滚');
{
  const page = makePage();
  const logs = [];
  const r = await rollDoc(page, 1, { maxMs: 20, gapMs: 0, settleMs: 1, jsGapMs: 0, log: (e) => logs.push(e) });
  check('长文档最终到页底', () => assert.ok(r.st + r.ch >= r.sh - 6, JSON.stringify(r)));
  check('标记 jsFast，不返回 timeout', () => { assert.equal(r.jsFast, true); assert.ok(!r.timeout); });
  check('记录了 js-finish 日志', () => assert.ok(logs.some((e) => e.k === 'js-finish'), JSON.stringify(logs)));
}

console.log('doc-scroll：已经到底不重复滚');
{
  const page = makePage({ st: 27094 });
  const r = await rollDoc(page, 1, { maxMs: 20, gapMs: 0, settleMs: 1, jsGapMs: 0 });
  check('返回 already', () => assert.equal(r.k, 'already'));
  check('没有 wheel', () => assert.equal(page.calls.wheel, 0));
}

console.log('doc-scroll：取不到几何时返回 nogeo');
{
  const page = makePage({ geo: false });
  const r = await rollDoc(page, 1, { maxMs: 20, gapMs: 0, settleMs: 1, jsGapMs: 0 });
  check('返回 nogeo', () => assert.equal(r.k, 'nogeo'));
}

process.exit(failed ? 1 : 0);
