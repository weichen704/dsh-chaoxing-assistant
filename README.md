# 学习通助手（dsh-chaoxing-assistant）

> **因学习通桌面客户端限制过多，将暂停对学习通桌面端的优化及使用。**
> 面板顶部的「桌面版」已置灰暂停，原有配置、数据与登录态全部保留；日常请选「网页版」，功能完整。

DeepSeek Harness 的学习通（超星）自动化插件：右侧栏面板 + `/chaoxing` 命令 + 5 个可调用工具。
插件用**自带的真实 Edge 浏览器**（CDP 驱动、复用你的登录态）刷视频、读文档、做章节测验和作业；
答案由你已在 DSH 里配好的宿主模型给出——**不内置、也不需要任何 API key**。

**只做学习通 · 敢交卷 · 不用 key。**

![主面板：运行环境、目标课程与操作按钮](https://raw.githubusercontent.com/weichen704/dsh-chaoxing-assistant/main/assets/panel-home.png)

![扫描中：实时输出显示目标课程、任务点和检查进度](https://raw.githubusercontent.com/weichen704/dsh-chaoxing-assistant/main/assets/panel-scan.png)

![已停止：本轮统计（节点 / 得分 / 测验 / 失败）](https://raw.githubusercontent.com/weichen704/dsh-chaoxing-assistant/main/assets/panel-done.png)

## 它能做什么

- **刷视频 / 读文档**：视频真实点击播放（1x 播完才算），文档滚到底；播完先等平台确认，未确认才记账。
- **章节测验**：抓题 → 宿主模型作答 → 回填提交。选项只认纯单字母、题干与选项文字走乱码原文匹配，
  避免「1.5Ps」「S1 低于 S2」这类正文拉丁字母把答案带偏（修复后两卷实测 19/19、14/14 全中）。
- **作业**：抓题、作答、提交；交卷前逐题回读页面，空题超过 `maxBlanks`（默认 0）绝不提交，只存草稿。
- **任务记账诚实**：进度里的失败数来自真实的「平台未确认完成」，不再谎报 0。
- **遇到人工验证自动停机**：页面只要出现人脸 / 活体 / 实人认证就停，零点击、不绕过。
- **只做学习通**：不碰其他平台；网页版统一走插件自带的 Edge（CDP 驱动、复用登录态）。

## 快速开始

1. 装好插件并重启 DSH，右侧栏出现「📚 学习通」（安装方式见下）。
2. 点「登录」扫码，「检查」确认登录态。
3. 「目标课程」填课程名（如 `电工电子技术`），也可以写 `courseid:clazzid:cpi` 或课程 URL。
4. 「扫描」看还剩多少任务点；「刷课」「作业」按需跑；「开始」全自动（登录检测 → 扫描 → 刷课 → 测验 / 作业）。
5. 「停止」= 终止所有任务并清空队列，不会自动恢复；要再跑就点「开始」。

## 安装

要求 DeepSeek Harness ≥ 0.2.1。

- **插件市场（推荐）**：搜 `dsh-chaoxing-assistant` 一键装。
- **命令行**（直接装发布包）：

  `bash
  dsh plugin --profile <profile 名> add -w "https://github.com/weichen704/dsh-chaoxing-assistant/releases/latest/download/dsh-chaoxing-assistant.tgz"
  `

  装完重启 DSH，右侧栏出现「📚 学习通」。`<profile 名>` 是你在用的 profile（`dsh web` 一般是 `web`，桌面版一般是 `desktop`）。

**国内网络提示**：下载链路偶发 `ECONNRESET` / `ETIMEDOUT` / `fetch failed`，不是包的问题，原命令再执行一次通常就过。
想先确认最新版本号看 `https://registry.npmjs.org/dsh-chaoxing-assistant/latest`（主源），
市场目录的备用入口是 `https://awesome-dsh-plugin.com/index.json`（jsDelivr / unpkg 在国内基本连不上，别指望它们兜底）。

**首次做章节测验会自动装识别依赖**：字体解码和 9010 验证码识别要 `ddddocr` + `rapidocr_onnxruntime`，
DSH 自带 Python 里没有（约 150MB）。插件第一次真要用到时，会在 `~/.dsh-chaoxing/py` 建独立 venv，
从清华 / 阿里镜像装好，只装一次，不碰系统 Python；面板显示「OCR 依赖安装中 x%」。不想自动装就设
`pythonDeps.autoInstall: false`，自己 `pip install` 到 `python` 指定的解释器；装好后 `/chaoxing doctor`
可一条命令自检（解释器路径 / 三个包能否 import / 字体缓存数量 / 最近一次解码失败原因）。

**第一次用要联网**：上面那次安装要能上网（约 150MB，一次）；装好后识别是离线的，断网也能做测验。

**升级注意（装过旧版必看）**：别直接重跑上面那条 permalink——pnpm 按 URL 缓存，会回 `Already up to date`
而版本纹丝不动。升级二选一：

1. 按版本号装（走 npm，最省事）：`dsh plugin --profile <profile 名> add -w dsh-chaoxing-assistant@2.4.6`
2. 用带版本号的直链（不会命中旧缓存）：`dsh plugin --profile <profile 名> add -w "https://github.com/weichen704/dsh-chaoxing-assistant/releases/download/v2.4.6/dsh-chaoxing-assistant.tgz"`；
   或先删掉 profile 里的 `node_modules/dsh-chaoxing-assistant` 再重装。

装完重启 DSH，面板页脚会显示版本号（`v2.4.6`），`/chaoxing doctor` 第一段也能看到解释器路径与三个包的 import 结果。

## 面板

| 按钮 | 作用 |
| --- | --- |
| 刷新进度 | 拉一次多行实时进度（面板每 2.5 秒自动刷新，走 DSH 同源路由 `/chaoxing`，不写会话记录） |
| 登录 | 打开 / 复用登录页标签 |
| 检查 | 探测登录态 |
| 扫描 | 后台扫描当前课程的待完成任务点 |
| 刷课 | 只刷视频 / 文档任务点 |
| 作业 | 只做作业（自动作答 + 提交） |
| 开始 | 全自动：登录检测 → 扫描课程 → 刷课 → 做测验 / 作业（课程框填了就只跑这门） |
| 停止 | 终止全部任务、清空队列，之后不再自动跑 |

课程输入框右侧的「确定」= **优先完成这门课**：会中断当前队列只跑这一门；任务运行中换课再点
「开始 / 扫描 / 刷课 / 作业」，也会先停掉旧任务，不会再接着打开上一轮的课程。

面板行为：

- 顶部是运行环境分段控件，先选环境才出现课程框和开始按钮；「桌面版」当前置灰暂停（见文首说明），点它只提示暂停原因，不会切换。
- 自动刷新合并成单个 `GET /snapshot` 请求（2.5 秒一次）：断线按 2.5s → 5s → 10s → 20s 退避重连，右上角 ⟲ 可立即重试；「实时输出」右侧显示当前延迟。
- 长动作执行时只有被点的按钮转圈，「停止」始终可点，课程输入框不会被锁死；同类动作重复点击直接忽略。
- 日志区内容没变就不重渲染，`role="log"` 关闭读屏自动播报（不再每 2.5 秒刷屏）。

## 工具（模型可调用）

- `chaoxing_account`：`list / add / start / login / wait_login / courses / stop / remove`
- `chaoxing_tasks`：`scan / list / status / stop`
- `chaoxing_run`：启动后台跑课任务（`kinds`、`quizPolicy`、`solveWorks`、`dryRun`、`workLimit`、`maxBlanks`、`videoNotConfirmedMax`、`humanGuard`、`blankGuard`）
- `chaoxing_exam`：`quiz_fetch / quiz_submit / work_list / work_fetch / work_submit / captcha`
- `chaoxing_auto`：`start / stop / status / progress / llm`

## 验证状态

- 离线夹具：DOM 26/26、播放 / 滚动 9/9、命令 19/19、autopilot 231/231、进度 11/11、面板 14/14、solver 33/33，共 26 个测试文件全绿
- 真实计点：视频课程点数 2 → 0（《朋辈心理辅导2026春》，28 分钟，真实鼠标点击播放）
- 真实作业提交：《电工电子工艺实训》第十四章 36 题 → 平台显示「待批阅」
- 真实测验提交：《高电压技术》两卷章节测验（27 题 / 18 题）漏答修复后全量命中并成功提交，一卷已判分、一卷待批阅
- 已知限制：2026-09 新版 pan-yz 阅读器不上报文档计点（插件会 `stale-stop` 止损）；直播 / 录播回放已支持，空章节会跳过

## 合规提示

刷课 / 自动答题违反学习通用户协议与学校规定，平台有行为检测（`detect.chaoxing.com`），
可能导致成绩作废或账号受限；模型答案会影响真实成绩，可先 `dryRun` 看答案、用 `minConfidence` 控制。
是否使用及后果由使用者自行承担。

## 更新日志

历史版本要点见 [CHANGELOG.md](CHANGELOG.md)。
