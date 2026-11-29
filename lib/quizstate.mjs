// 学习通测验页「做完没有」的判据（纯函数）：桌面客户端和网页版共用同一把尺子，
// 也方便回归测试。原则：只认成绩/提交/批阅这类硬证据；
// 「任务点已完成」「已完成」在测验页上常常是条目级/视频等其他任务点的状态，
// 2026-11 全自动刷课把 21 个章节测验全当成已完成跳过，就是被它误导的。

// 目录里的测验节点名（新版目录里章节测验往往不计任务点，只能靠名字识别）
export const QUIZ_NAME_RE = /章节测验|单元测验|单元测试|章节测试/;

// 一定还没答：进入/继续答题、未作答、待完成、未提交
export const QUIZ_PENDING_STRONG_RE = /开始答题|去答题|立即答题|继续答题|未作答|待完成|待提交|未提交/;

// 已经交过：成绩/提交/批阅/答案回显
export const QUIZ_DONE_RE = /本次成绩|本次得分|得分[：:]\s*\d|已提交|待批阅|已批阅|查看答案|查看解析|提交成功|已经提交/;

// 题目区/交卷按钮：有内容但还没交
export const QUIZ_PENDING_RE = /交卷|提交答案|单选题|多选题|判断题|填空题|章节测验|本章测验|单元测验|答题/;

// 要点进去才开始的入口按钮
export const QUIZ_START_RE = /^(开始答题|去答题|立即答题|继续答题|进入答题|答题|进入测验)$/;

/**
 * 单段页面文本的测验状态：'done' | 'pending' | 'unknown'
 * 排序很重要：先看「开始答题/未作答」这类强未答信号，再看成绩回显，
 * 最后才看题目/提交按钮；单独一个「已完成」绝不会判成 done。
 */
export function quizPageVerdict(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!s) return 'unknown';
  if (QUIZ_PENDING_STRONG_RE.test(s)) return 'pending';
  if (QUIZ_DONE_RE.test(s)) return 'done';
  if (QUIZ_PENDING_RE.test(s)) return 'pending';
  return 'unknown';
}
