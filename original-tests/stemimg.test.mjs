// 测验题干/选项内嵌图片（Ω、μ、220…）的回归测试：纯函数 + 注入脚本字符串。
// 背景：innerText 抓题干会丢掉 <img>，模型看到 "R = 125," / "C = 31.8F" 缺单位就算错；
// 修复是 QUIZ_EXTRACT 保留 [[CXIMG:n]] 占位符，Node 侧识别后替换，识别不了就整卷不交。
import { QUIZ_EXTRACT } from '../lib/extract.mjs';
import { mergeQuizImageMarkers, quizImageSignature, resolveQuizImages } from '../lib/stemimg.mjs';
import { answerCacheUsable } from '../lib/quiz.mjs';

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};

// [1] 占位符替换
{
  const imgs = [{ src: 'a' }, { src: 'b' }];
  const text = { a: 'Ω', b: 'μ' };
  const got = mergeQuizImageMarkers('已知R = 125[[CXIMG:0]]，L = 0.8 H，C = 31.8[[CXIMG:1]]F', imgs, (im) => text[im.src]);
  ok(got === '已知R = 125Ω，L = 0.8 H，C = 31.8μF', '两个图片按位置替换成 Ω/μ', got);
  ok(mergeQuizImageMarkers('电压 220[[CXIMG:0]]V', [{ src: 'n' }], () => '') === '电压 220【图片】V', '识别不了 → 【图片】（保留占位，不静默丢图）');
  ok(mergeQuizImageMarkers('x[[CXIMG:0]]y[[CXIMG:0]]', [{ src: 'a' }], () => 'A') === 'xAyA', '同一图片出现两次都替换');
  ok(mergeQuizImageMarkers('无图题干', [], () => '') === '无图题干', '没有占位符 → 原样返回');
  ok(mergeQuizImageMarkers('坏下标[[CXIMG:9]]', [{ src: 'a' }], () => 'A') === '坏下标【图片】', '下标越界 → 【图片】');
  ok(mergeQuizImageMarkers('多余  空格[[CXIMG:0]]  ', [], () => '') === '多余 空格【图片】', '合并后的连续空格被压缩、首尾 trim', JSON.stringify(mergeQuizImageMarkers('多余  空格[[CXIMG:0]]  ', [], () => '')));
}

// [2] 图片签名：顺序无关、文字变化就变
{
  const a = [{ src: 'u1', text: 'Ω' }, { src: 'u2', text: 'μ' }];
  const b = [{ src: 'u2', text: 'μ' }, { src: 'u1', text: 'Ω' }];
  ok(quizImageSignature(a) === quizImageSignature(b), '签名与顺序无关');
  ok(quizImageSignature(a) !== quizImageSignature([{ src: 'u1', text: 'Ω' }, { src: 'u2', text: 'H' }]), '识别文字变了签名就变');
  ok(quizImageSignature([]) === quizImageSignature([]), '空图片集合签名稳定');
  ok(quizImageSignature([]).length === 64, '签名是 sha256 十六进制');
}

// [3] 图片集合变化 → 旧答案缓存不可复用
{
  const noFontQuiz = { md5: '', fontFound: false, decodeRatio: 0, imgSig: 'sig-a' };
  const cached = { answers: [{ i: 0, letters: ['A'] }], minConfidence: 0.75, fontMd5: '', imgSig: 'sig-b' };
  const r = answerCacheUsable(cached, noFontQuiz, 0.75);
  ok(!r.ok && r.why === 'img-mismatch', '图片识别结果变了 → img-mismatch', r);
  ok(answerCacheUsable({ ...cached, imgSig: 'sig-a' }, noFontQuiz, 0.75).ok, '图片签名一致 → 可复用');
  const noSig = { answers: [{ i: 0, letters: ['A'] }], minConfidence: 0.75, fontMd5: '' };
  ok(!answerCacheUsable(noSig, noFontQuiz, 0.75).ok, '旧缓存没有 imgSig → 遇到有图片签名的卷不复用（安全）');
}

// [4] 注入脚本必须保留图片位置
{
  ok(QUIZ_EXTRACT.includes('[[CXIMG:'), 'QUIZ_EXTRACT 写入图片占位符');
  ok(QUIZ_EXTRACT.includes('function collect'), 'QUIZ_EXTRACT 用 collect() 遍历文本节点与 <img>');
  ok(QUIZ_EXTRACT.includes('nodeType === 3'), 'collect() 处理文本节点');
  ok(QUIZ_EXTRACT.includes("tag === 'IMG'"), 'collect() 处理 <img>');
  ok(QUIZ_EXTRACT.includes('imgs: stemCol.imgs'), '题干图片随 item 返回');
  ok(QUIZ_EXTRACT.includes('imgs: col.imgs'), '选项图片随 option 返回');
  ok(QUIZ_EXTRACT.includes("replace(/\\s+/g, ' ')"), 'collect() 仍然压缩空白');
  try {
    new Function('return ' + QUIZ_EXTRACT);
    ok(true, 'QUIZ_EXTRACT 可编译');
  } catch (e) {
    ok(false, 'QUIZ_EXTRACT 可编译', String((e && e.message) || e));
  }
}

// [5] 没有图片时不碰文件系统/Python
{
  const r = await resolveQuizImages([{ stem: '纯文字', opts: [{ text: 'A' }] }], {});
  ok(r.imgTotal === 0 && r.imgResolved === 0 && r.imgUnresolved === 0, '无图测验直接返回 0，不下载不识别', r);
}

if (fails) {
  console.log('\nstemimg: ' + fails + ' 项失败');
  process.exit(1);
}
console.log('\nstemimg: 全部通过');
