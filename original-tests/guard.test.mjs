// 人工验证识别的纯函数回归：误报（课程正文提到"人脸识别技术"）不能停，真弹窗必须停。
import { detectHumanVerificationText, classifyHumanScan } from '../lib/guard.mjs';

let fails = 0;
const ok = (cond, name, extra) => {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra)));
  if (!cond) fails += 1;
};

const U = 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1';

for (const t of [
  '请正对摄像头，眨眨眼完成验证',
  '请完成人脸识别后继续学习',
  '活体检测失败，请重试',
  '请进行实人认证',
  '人脸核验中，请勿遮挡面部',
]) {
  ok(detectHumanVerificationText(t, { where: 'dialog', url: U }).hit, `弹窗命中：${t.slice(0, 10)}`);
}
ok(detectHumanVerificationText('开始人脸识别', { where: 'button', url: U }).hit, '按钮命中');
ok(detectHumanVerificationText('请完成人脸识别', { where: 'frame', url: U }).hit, 'iframe 命中');
// 2026-12-03 回归：视频 iframe 的弹题选项含「面部表情」，曾被误判成真人脸验证
const videoQuiz =
  '单选题 “手舞足蹈”表现的是人的： A、面部表情 B、姿态表情 C、语调表情 D、言语表情 提交 播放';
ok(!detectHumanVerificationText(videoQuiz, { where: 'frame', url: U }).hit, 'iframe 视频弹题选项「面部表情」不误停');
ok(
  !classifyHumanScan({
    url: U,
    dialogs: [],
    buttons: [],
    frames: [videoQuiz],
    body: '情绪的组成要素有：面部表情、姿态表情和语调表情。',
  }).hit,
  '课程页 + 视频弹题整体扫描不误停',
);
ok(detectHumanVerificationText('人脸识别中，请保持不动', { where: 'frame', url: U }).hit, 'iframe 识别中提示仍命中');
ok(detectHumanVerificationText('活体检测失败，请重试', { where: 'frame', url: U }).hit, 'iframe 活体失败提示仍命中');
ok(!detectHumanVerificationText('本节介绍人脸识别技术在安防领域的应用。', { where: 'frame', url: U }).hit, 'iframe 课程正文不误停');

const article =
  '本节介绍人脸识别技术在安防领域的应用：人脸识别系统通常包括图像采集、特征提取与比对。' +
  '学生需要理解活体检测的基本原理，并完成课后作业。'.repeat(2);
ok(!detectHumanVerificationText(article, { where: 'body', url: U }).hit, '课程正文讲人脸识别不误停');
ok(!detectHumanVerificationText('第三章 面部识别与活体检测', { where: 'body', url: U }).hit, '目录标题不误停');
ok(!detectHumanVerificationText('请完成作业并提交', { where: 'body', url: U }).hit, '普通"请完成"不命中');
ok(!detectHumanVerificationText('', { where: 'body', url: U }).hit, '空文本不命中');

ok(
  classifyHumanScan({ url: U, dialogs: [], buttons: [], frames: [], body: '请输入验证码' }).hit === false,
  '普通验证码页不误判为人脸',
);
const r = classifyHumanScan({
  url: U,
  dialogs: ['请正对摄像头完成人脸识别'],
  buttons: [],
  frames: [],
  body: '课程内容',
});
ok(r.hit && r.where === 'dialog', '分类结果带 where', r);
ok(classifyHumanScan(null).hit === false, 'null 输入安全');
ok(classifyHumanScan({ url: U, dialogs: ['第 1 章 人脸识别概述'], body: '' }).hit === false, '目录弹层不误停');

console.log(fails ? `\n${fails} 项失败` : '\n全部通过');
process.exit(fails ? 1 : 0);
