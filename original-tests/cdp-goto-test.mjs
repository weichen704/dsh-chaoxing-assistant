// 只验证 goto 的等待逻辑：事件优先 + readyState 退化轮询。
import { Page } from '../lib/cdp.mjs';

const proto = Page.prototype;

function makePage({ evaluate, budget }) {
  const handlers = [];
  const page = Object.create(proto);
  page._closed = false;
  page._handlers = new Set();
  page.send = async () => ({ frameId: 'x' });
  page.evaluate = evaluate;
  page.on = (cb) => {
    handlers.push(cb);
    page._handlers.add(cb);
    return () => page._handlers.delete(cb);
  };
  return { page, handlers };
}

let fails = 0;
function ok(cond, name, extra) {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) readyState 很快到 complete：应只轮询 2 次左右
{
  let calls = 0;
  const { page } = makePage({
    evaluate: async () => {
      calls += 1;
      return calls === 1 ? 'interactive' : 'complete';
    },
  });
  const t0 = Date.now();
  const ready = await page.goto('https://example.com', { waitMs: 3000 });
  ok(ready === true, 'readyState=complete → ready', ready);
  ok(calls <= 2, 'complete 后不再轮询', { calls });
  ok(Date.now() - t0 < 1200, '未等满预算', Date.now() - t0);
}

// 2) readyState 一直抛错，但 loadEventFired 到达：事件唤醒应提前结束
{
  let calls = 0;
  const { page, handlers } = makePage({
    evaluate: async () => {
      calls += 1;
      throw new Error('Cannot find context');
    },
  });
  setTimeout(() => {
    for (const h of handlers) h('Page.loadEventFired', { timestamp: 1 });
  }, 260);
  const t0 = Date.now();
  const ready = await page.goto('https://example.com', { waitMs: 4000 });
  const dt = Date.now() - t0;
  ok(ready === true, '事件唤醒 → ready', ready);
  ok(dt < 900, '事件唤醒显著早于预算', { dt, calls });
}

// 3) 两者都不来：等到预算后返回 false，且不再残留监听器
{
  let calls = 0;
  const { page, handlers } = makePage({
    evaluate: async () => {
      calls += 1;
      return 'loading';
    },
  });
  const t0 = Date.now();
  const ready = await page.goto('https://example.com', { waitMs: 700 });
  const dt = Date.now() - t0;
  ok(ready === false, '超时返回 false', ready);
  ok(dt >= 650 && dt < 2500, '约按预算等待（含 300ms 首屏等待）', { dt });
  ok(handlers.every((h) => !page._handlers.has(h)), '退出后取消事件监听', { left: page._handlers.size });
  ok(calls >= 2, '退化轮询仍然生效', { calls });
}

console.log(fails ? '\n结果：' + fails + ' 失败' : '\n结果：全部通过');
process.exit(fails ? 1 : 0);
