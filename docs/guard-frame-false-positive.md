# 学习通“人脸/活体验证”误报修复（FRAME_ACTION）

日期：2026-12-03
范围：dsh-chaoxing 的判定层（仅改 lib/guard.mjs，未改动播放、作答、提交逻辑）

## 1. 现象

2026-12-03T00:54:22Z 的自动刷课在“大学生心理健康教育”第一段视频处停机：

~~~text
err: 视频播放中出现人工验证（frame：人脸/活体验证）：已停机且未做任何点击。
     请在客户端里自己完成验证，再点「开始」继续。
~~~

同一次运行的进度为 pointsFrom=68、pointsTo=68、nodesDone=0、nodesFailed=1。页面实际没有出现人脸/活体验证，只有视频弹题。

## 2. 复现

用只读探针打开课程 250248302 的知识点 952578924（4.3 情绪的组成要素），视频 iframe 文本为：

~~~text
单选题 “手舞足蹈”表现的是人的：
A、面部表情 B、姿态表情 C、语调表情 D、言语表情
提交 播放 播放速度 2x 当前时间 7:20 / 时长 10:16
~~~

旧判定把这个 240 字以内的 iframe 文本判成“人脸/活体验证”。课程正文“情绪的组成要素……包括面部表情、姿态表情和语调表情”也会触发同类共现。

## 3. 根因

旧代码在 lib/guard.mjs 的 frame 分支只要同时出现 FACE 和 VERIFY_CTX 就命中：

~~~js
const FACE = /(人脸|面部|刷脸|活体)/;
const VERIFY_CTX = /(验证|核验|认证|检测|采集|摄像头|面部|刷脸|正对|眨眼|张嘴)/;
if (where === 'frame' && s.length <= 240) {
  return { hit: true, label: '人脸/活体验证', where, url };
}
~~~

VERIFY_CTX 本身包含“面部”，所以“面部表情”同时满足 FACE 与 VERIFY_CTX，必然误报。视频弹题选项、课程正文都包含“面部表情”。

## 4. 修改

只改 lib/guard.mjs 的 frame 分支：新增 FRAME_ACTION，要求 iframe 文本出现“动作/祈使语境”才命中；dialog、button、body 规则保持不变。

修改前：

~~~js
if (where === 'frame' && s.length <= 240) {
  return { hit: true, label: '人脸/活体验证', where, url };
}
~~~

修改后：

~~~js
const FRAME_ACTION = /(请|需要|需|须|立即|重新)[^。！？]{0,6}(正对|看向|面向|对准)[^。！？]{0,6}(摄像头|镜头|人脸|屏幕)|(请|需要|需|须|立即|重新|开始|进行)[^。！？]{0,8}(完成|进行|开始|通过)[^。！？]{0,8}(人脸|面部|刷脸|活体|实人)(识别|验证|核验|认证|检测)|(人脸|面部|刷脸|活体|实人)(识别|验证|核验|认证|检测)[^。！？]{0,6}(中|进行中)[^。！？]{0,6}(请|保持|不要|正对|看向)|(识别|验证|核验|认证|检测)(失败|未通过|超时)[^。！？]{0,12}(请|重试|重新|继续|再次)|请勿遮挡|光线充足|保持不动|不要遮挡/;

if (where === 'frame' && s.length <= 240 && FRAME_ACTION.test(s)) {
  return { hit: true, label: '人脸/活体验证', where, url };
}
~~~

覆盖的真实提示包括：

- 请正对摄像头 / 请看向屏幕 / 请对准镜头
- 请完成人脸识别 / 进行活体检测 / 开始实人认证
- 人脸识别中，请保持不动 / 活体检测中，请不要遮挡
- 识别失败，请重试 / 验证未通过，请重新验证
- 请勿遮挡 / 光线充足 / 保持不动

## 5. 测试

新增 5 条回归断言（test/guard.test.mjs）：

1. 视频弹题原文在 where:'frame' 下不命中。
2. classifyHumanScan 同时含该 frame 与课程正文“面部表情、姿态表情和语调表情”时不命中。
3. “人脸识别中，请保持不动”仍命中。
4. “活体检测失败，请重试”仍命中。
5. “本节介绍人脸识别技术在安防领域的应用。”在 frame 下不命中。

运行结果：

~~~text
node test/guard.test.mjs
→ 20 项断言全部通过

node test/run-all.mjs
→ 25 个测试文件全部通过，exit 0
~~~

没有删除测试、跳过测试或修改旧预期。

## 6. 运行验证

宿主进程没有 HMR，且没有安全的“只重载插件”入口；为了不在当前会话中重启 Host，使用独立 Node 进程加载修改后的代码跑同一门课：

- 脚本：独立 Node 验证脚本（加载本仓库 lib 模块，不经过宿主插件实例）
- 首次验证日志与续跑日志：~/.dsh-chaoxing/logs/job_*.jsonl。
- 首个节点 952578924：视频 616.2 秒，弹题被识别为 quiz，无 LLM 时按既有逻辑猜 A 并 dismiss，视频继续到 616.2 秒，video-confirmed via isUnFinishJob，node-done。
- 首次 job 与续跑 job 日志中均未出现 HUMAN_VERIFICATION、人脸、活体命中。

说明：这次验证证明“新判定不会再被视频弹题误停”，但不等于宿主中的旧实例已更新（见下）。

## 7. 未完成/限制

- **宿主运行实例尚未重载**：本机 profile 的 dsh.profile.bundles 没有 @deepseek-ai/dsh-hmr，plugin_manager.reload() 返回 restart-required/no-hmr；Electron 生产构建也没有重启 Host 的 IPC/菜单。宿主 UI（127.0.0.1:9483）仍显示旧的失败快照。只有重启 DSH 应用后，宿主才会加载本修复。
- **独立进程无 LLM**：本次验证用 llm:null，视频弹题按既有逻辑猜答案并 dismiss；没有做章节测验/作业（本课程 quizPending=0、worksPending=0，无待完成测验/作业）。宿主重启后应使用正常 LLM 路径重新验证弹题作答质量。
- 本次验证只覆盖首个视频节点；后续课程进度属于刷课任务，不属于本修复的发布验证。

## 8. 回滚

只回滚两处：

- lib/guard.mjs：删除 FRAME_ACTION，把 frame 分支恢复为 if (where === 'frame' && s.length <= 240) { ... }。
- test/guard.test.mjs：删除新增的 5 条 frame 回归断言，保留原有断言。

不要回滚 STRONG、dialog/button/body 规则；它们仍然用于真人脸/活体验证弹窗。
