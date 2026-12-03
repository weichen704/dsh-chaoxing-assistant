# 文档滚动超时修复：rollDoc 的 JS 分块补滚

日期：2026-12-03
范围：dsh-chaoxing 的文档滚动层（`lib/actions.mjs` 的 `rollDoc`）；未改动播放、作答、交卷逻辑。

## 1. 现象

真实课程 4.15 的文档节点 `sh=27894`：

- 90 秒预算内真实滚轮只滚了 7 次，滚动位置只推进到 1520px；
- `rollDoc` 返回 `timeout:true`；
- 引擎重试 2 次后 `doc-verify` 仍 `passed:false`，记 `doc-unconfirmed`，节点没有计点；
- 平台进度保持 65 点不变。

这不是平台把文档判为未读，而是插件自己的滚动预算被真实滚轮和每次度量耗光了。

## 2. 根因

- CDP 每次 `page.wheel` + 回读度量在长文档上要十几秒，90 秒预算只够 7 次（27894px 需要 30+ 次）。
- 阅读器常在三层同源 iframe 里，真实滚轮的指针不一定落在真正的滚动容器上；滚了但 `st` 不动时，旧代码只能继续等。
- 旧实现只有真实滚轮循环：到 `maxMs` 直接返回 timeout，没有对同源内层阅读器做 JS 补滚。

## 3. 修改

只改 `lib/actions.mjs` 的 `rollDoc`：

- 新增选项 `settleMs = 4500`、`jsGapMs = 200`。
- 新增 `finishByJs(budgetMs)`：对同源内层阅读器按最多 1600px 一步设置 `scrollTop`，同时 `win.scrollTo`，派发 `scroll` 事件，每步等待平台上报；`atBottom()` 命中即停，连续 4 次位置不前进也停。
- 触发条件：
  - 已经滚了至少 3 次、仍未到底、离底部超过 4000px 时，切到 `finishByJs(45000)`；
  - 总耗时到 `maxMs` 时，先尝试 `finishByJs`，成功则返回 `k:'rolled'`，不记 timeout；
  - 滚轮循环结束后仍未到底时，再补一次 `finishByJs(30000)`。
- 返回值新增 `jsFast`、`jsScrolls`；日志 `doc-rolled` 的 `k` 为 `js-finish` 表示 JS 补滚成功。
- 保留前 3 次真实滚轮，不是一次性跳到底；仍然等待 `settleMs` 让平台上报阅读进度。

修改前（签名与循环只依赖真实滚轮）：

~~~js
export async function rollDoc(page, idx, {
  log = () => {}, maxWheels = 52, step = 760,
  gapMs = 680, maxMs = 90000,
} = {}) {
  // ... 每次 page.wheel(...) 后重新度量
  // 到 maxMs 直接 return { k:'rolled', timeout:true }
}
~~~

修改后（新增 JS 补滚与切换点，节选）：

~~~js
export async function rollDoc(page, idx, {
  log = () => {}, maxWheels = 52, step = 760,
  gapMs = 680, maxMs = 90000,
  settleMs = 4500, jsGapMs = 200,
} = {}) {
  const atBottom = () => sh > 0 && sh > ch2 + 50 && st + ch2 >= sh - 6;

  const finishByJs = async (budgetMs = 45000) => {
    for (let i = 0; i < 80; i++) {
      if (Date.now() - t1 > budgetMs) break;
      if (atBottom()) return true;
      const remaining = sh > 0 ? Math.max(0, sh - ch2 - st) : 0;
      const delta = remaining > 0
        ? Math.min(remaining, Math.max(step, 1600))
        : Math.max(step, 1600);
      const got = await page.evaluate(pdfScrollExpr(idx, delta), { timeoutMs: 2500 });
      // ... 更新 st/sh/ch2，atBottom() 命中即返回
      await sleep(jsGapMs);
    }
    return false;
  };

  if (wheels >= 3 && !atBottom() && sh > ch2 + 4000) {
    if (await finishByJs(45000)) { jsFast = true; break; }
  }
}
~~~

## 4. 测试

新增 `test/doc-scroll.test.mjs`，3 组回归：

1. 长文档（`sh=27894`）在真实滚轮只走少量步数后，JS 补滚能到达页底并返回 `jsFast:true`。
2. 已经在页底时返回 `already`，不重复滚动。
3. 没有可读几何信息时返回 `nogeo`，不误报完成。

运行结果：

~~~text
node test/doc-scroll.test.mjs
→ 全部通过

node test/run-all.mjs
→ 25 个测试文件全部通过，exit 0
~~~

没有删除测试、跳过测试或修改旧预期。

## 5. 验证状态

- 已通过离线回归和全套测试。
- **未完成：真实课程 4.15 文档节点的复测**。本次修复加入时，正在运行的刷课进程仍在使用旧 `actions.mjs`，需要重启宿主或由独立进程重新跑到该节点，确认 `doc-verified` 且平台点数增加。发布说明中按此状态标注，不写成“已在平台验证”。

## 6. 回滚

- `lib/actions.mjs`：删除 `settleMs`/`jsGapMs` 选项、`finishByJs` 及三个调用点，恢复为只走真实滚轮的旧循环。
- `test/doc-scroll.test.mjs`：删除该新增测试，并从 `test/run-all.mjs` 的列表移除。
- 不要回滚 `pdfScrollExpr` 本身：它原本用于 PPT/PDF 翻页兜底，本次只是把它接到长文档补滚路径。