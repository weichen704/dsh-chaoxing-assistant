// 目录读取器新增：frameList / evaluateInFrame 的回归测试。
// 只验证两个关键点：1) CDP Frame 的 frameId 字段名是 id（不是 frameId），frameList 必须取对；
// 2) evaluateInFrame 会用匹配到的 frameId 走 createIsolatedWorld + Runtime.evaluate。
// 2026-12-09 修复：曾写成 f.frame.frameId（undefined），导致 createIsolatedWorld 永远 Invalid parameters，
//          新版课程页的「章节」子框架读不到 → 目录读取全部回退老路径 / 空目录误判。
import { Page } from '../lib/cdp.mjs';

const proto = Page.prototype;
let fails = 0;
function ok(cond, name, extra) {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
}

function makePage() {
  const page = Object.create(proto);
  page._closed = false;
  page._handlers = new Set();
  page.on = (cb) => { page._handlers.add(cb); return () => page._handlers.delete(cb); };
  return page;
}

// 1) frameList：getFrameTree 返回的是 {frameTree:{frame:{id,url}, childFrames:[{frame:{...}}]}}
{
  const page = makePage();
  page.send = async (method, params) => {
    if (method === 'Page.getFrameTree') {
      return {
        frameTree: {
          frame: { id: 'MAIN', url: 'https://x/mycourse/stu' },
          childFrames: [
            { frame: { id: 'SUB1', url: 'https://x/mycourse/studentcourse?enc2=1' } },
            { frame: { id: 'SUB2', url: 'https://x/work/list' } },
          ],
        },
      };
    }
    throw new Error('unexpected ' + method);
  };
  const frames = await page.frameList({ timeoutMs: 1000 });
  ok(frames.length === 3, 'frameList 返回主框架 + 两个子框架', frames);
  const sub = frames.find((f) => String(f.url).includes('studentcourse'));
  ok(!!sub && sub.frameId === 'SUB1', 'studentcourse 子框架 frameId=id 字段', sub);
}

// 2) evaluateInFrame：用匹配 frame 的 id 去 createIsolatedWorld，并用返回的 contextId 求值
{
  const page = makePage();
  const seen = [];
  page.send = async (method, params) => {
    seen.push({ method, params });
    if (method === 'Page.getFrameTree') {
      return { frameTree: { frame: { id: 'MAIN', url: 'https://x/stu' }, childFrames: [{ frame: { id: 'SUB9', url: 'https://x/studentcourse?ut=s' } }] } };
    }
    if (method === 'Page.createIsolatedWorld') {
      if (params.frameId !== 'SUB9') throw new Error('frameId 不对: ' + params.frameId);
      return { executionContextId: 77 };
    }
    if (method === 'Runtime.evaluate') {
      if (params.contextId !== 77) throw new Error('contextId 不对: ' + params.contextId);
      return { result: { value: [['kid1', 2, '章名', 0, 0]] } };
    }
    throw new Error('unexpected ' + method);
  };
  const rows = await page.evaluateInFrame('studentcourse', 'CATALOG', { timeoutMs: 1000 });
  ok(Array.isArray(rows) && rows.length === 1, 'evaluateInFrame 求值成功', rows);
  const ciw = seen.find((s) => s.method === 'Page.createIsolatedWorld');
  ok(ciw && ciw.params.frameId === 'SUB9', 'createIsolatedWorld 用 SUB9 的 frameId', ciw && ciw.params);
}

// 3) evaluateInFrame 找不到匹配框架 → 返回 null（不抛）
{
  const page = makePage();
  page.send = async (method) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'MAIN', url: 'https://x/stu' }, childFrames: [] } };
    throw new Error('unexpected ' + method);
  };
  const r = await page.evaluateInFrame('studentcourse', 'CATALOG', { timeoutMs: 1000 });
  ok(r === null, '无匹配框架返回 null', r);
}

console.log(fails ? 'catalog-frame: ' + fails + ' 项失败' : 'catalog-frame: 全部通过');
process.exit(fails ? 1 : 0);
