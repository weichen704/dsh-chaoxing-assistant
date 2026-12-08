// 测验「漏做」审计：把 solveQuizNode 的返回码归成“这一卷其实没交上去/没做完”，
// 让引擎在节点仍然 done 的时候单独记账 —— 口径对齐文档的 doc-unconfirmed
// （lib/engine.mjs：「平台没认就绝不算成功，不许静默 done」）。
//
// 背景：2026-12-02 的监视报告里，节点 1.5 的章节测验连续解析失败
// （solve-quiz-parsefail → quiz-solve-fail），引擎只在 quizzesSkipped 里 +1，
// 节点照样记 done，面板和统计完全看不出这个节点有测验没做。
//
// 本模块刻意保持纯函数（不碰浏览器 / CDP / 存储），便于离线单元测试。

/** 明确“故意不交”的返回码：quizPolicy=skip 或 dryRun 演练，属于预期行为，不算漏做 */
export const INTENTIONAL_SKIP_KINDS = Object.freeze(['quiz-skip', 'quiz-dry', 'quiz-reedit-dry']);

/**
 * 这一条 quiz 结果是不是“没做成”。
 * - 非 quiz 结果（视频 / 文档 / 作业）返回 false；
 * - k === 'quiz' 表示真的提交了，只有平台回执 ok !== true 才算失败；
 * - 其余 quiz-* 返回码默认都算漏做：以后新增的返回码也会自动纳入，宁可多报，不可漏报。
 */
export function isQuizGap(result) {
  if (!result || typeof result !== 'object') return false;
  const k = typeof result.k === 'string' ? result.k : '';
  if (!k) return false;
  if (k !== 'quiz' && !k.startsWith('quiz-')) return false;
  if (INTENTIONAL_SKIP_KINDS.includes(k)) return false;
  if (k === 'quiz') return result.ok !== true;
  return true;
}

/** 从一次节点处理的结果数组里筛出漏做的测验 */
export function collectQuizGaps(results) {
  const list = Array.isArray(results) ? results : [];
  return list.filter(isQuizGap);
}

/** 去重后的返回码列表，写日志用 */
export function quizGapKinds(gaps) {
  const out = [];
  for (const g of Array.isArray(gaps) ? gaps : []) {
    const k = g && typeof g.k === 'string' ? g.k : '';
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

/**
 * 把一次节点处理中的测验漏做写进 job（纯数据操作，不落盘）：
 * - progress.nodesQuizUnconfirmed：按“节点”计数，一个节点里漏几卷都只 +1（与 nodesDocUnconfirmed 对齐）；
 * - bucket（job.unconfirmedQuizzes）：逐卷保留明细，方便事后定位是哪一章哪一卷。
 * @returns {number} 记下的漏做条目数
 */
export function noteQuizGaps({ progress = null, bucket = null, node = null, gaps = [], at = '' } = {}) {
  const list = Array.isArray(gaps) ? gaps : [];
  if (!list.length) return 0;
  const kid = String((node && node.kid) || '');
  const name = String((node && node.name) || '');
  const stamp = at || new Date().toISOString();
  if (Array.isArray(bucket)) {
    for (const g of list) {
      bucket.push({
        kid,
        name,
        k: (g && g.k) || '',
        card: g && g.card != null ? g.card : null,
        frame: g && g.frame != null ? g.frame : null,
        at: stamp,
      });
    }
  }
  if (progress && typeof progress === 'object') {
    progress.nodesQuizUnconfirmed = (Number(progress.nodesQuizUnconfirmed) || 0) + 1;
  }
  return list.length;
}

/**
 * 撤销某节点的测验漏做痕迹（明细移除、计数 -1）。
 * 限次重试成功后调用：漏做是「过程事实」，补做成功就不再是漏做，终态报告才与事实一致。
 * @returns {boolean} 是否真的撤销了（bucket 里有该节点的条目）
 */
export function clearQuizGaps({ progress = null, bucket = null, kid = '' } = {}) {
  const id = String(kid || '');
  if (!id) return false;
  let changed = false;
  if (Array.isArray(bucket)) {
    const next = bucket.filter((u) => String((u && u.kid) || '') !== id);
    if (next.length !== bucket.length) {
      bucket.length = 0;
      bucket.push(...next);
      changed = true;
    }
  }
  if (changed && progress && typeof progress === 'object') {
    progress.nodesQuizUnconfirmed = Math.max(0, (Number(progress.nodesQuizUnconfirmed) || 0) - 1);
  }
  return changed;
}
