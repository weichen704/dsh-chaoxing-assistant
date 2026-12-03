# 学习通助手 · dsh-chaoxing-assistant

给 [DeepSeek Harness](https://github.com/deepseek-ai) 用的学习通（超星）任务助手：在**真实 Edge 浏览器**（CDP 驱动）或**学习通 Windows 客户端**（UIA + OCR）里点播、翻页、答题——右侧栏一块面板、`/chaoxing` 命令、5 个模型可调用的工具。答案由宿主模型生成；不伪造进度、不调用平台后端接口，只做网页上看得见的操作。

- **两条通道**：网页版用你自己的 Edge 和登录态（不用扫码重登）；桌面版直接驱动学习通客户端，专治只有客户端能打开的小节点。
- **默认保守**：出现人脸/活体/实人认证立即停机且**零点击**；空题默认**不交卷**（只存草稿）；视频“放完”不算完，要等平台确认，连续几节没确认就停。
- **能答也认字**：章节测验字体反爬解码、LLM 分批作答 + 置信度门控、答案缓存、作业 fail-closed（数不清空题就存草稿）。
- **每一步可查**：动作写 `~/.dsh-chaoxing/logs/*.jsonl`，面板 2.5 秒快照，随时停止；25 个测试文件覆盖窗口标定、认页、作业导航、护栏、交卷判据等真实事故回归。

> ⚠️ **先读这段**：刷课、自动答题违反学习通用户协议与多数学校规定，平台有行为检测（`detect.chaoxing.com`），可能导致成绩作废、任务点清零或账号受限。模型答案会计入真实成绩。是否使用、如何使用以及后果，全部由使用者自己承担；作者不提供任何形式的成绩保证或合规背书。

## 安装

要求 **DeepSeek Harness ≥ 0.2.1**（用到 `@deepseek-ai/dsh-client-ui-conversation` 与 `dsh-client-ui-sidebar-right` 两个客户端注入点）。

**方式一：插件市场**
dsh 0.2.1 起，打开 **设置 → 插件 → 发现（Discover）→ 索引源**，添加

```
https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json
```

然后在市场里搜 `学习通` 或 `chaoxing`，一键安装。

**方式二：让 agent 装**
对 DSH 说「安装 npm 包 dsh-chaoxing-assistant」，它会调用 `plugin_manager`：

```
action=install_bundle
target=dsh-chaoxing-assistant
```

**方式三：直接从 GitHub 装（不需要 git，永远指向最新版）**

```
action=install_bundle
target=https://github.com/weichen704/dsh-chaoxing-assistant/releases/latest/download/dsh-chaoxing-assistant.tgz
```

资产名不带版本号，发新版本后这个地址自动指向新版；连不上 GitHub 时给它加镜像前缀 `https://gh-proxy.com/`。

> 不要用 `github:weichen704/dsh-chaoxing-assistant`：它需要本机装 git，且解析的是 main 分支 HEAD，不保证是最新发布版。

**首次做章节测验要联网一次**：字体解码和验证码识别要 `ddddocr` + `rapidocr_onnxruntime`（约 150MB），DSH 自带的 Python 里没有。插件第一次真要用到时，会在 `~/.dsh-chaoxing/py` 自动建独立 venv、从清华/阿里镜像装好（只装一次，不碰系统 Python），面板显示进度；装好之后识别离线可用。想自己管就设 `pythonDeps.autoInstall: false`，装好后用 `/chaoxing doctor` 自检。

**升级注意（装过旧版一定要看）**：直接重跑同一个 `releases/latest/download/...` 地址，pnpm 会按 URL 缓存回一句 `Already up to date`（实测：2.3.5 装完再装还是 2.3.5），版本根本不升。请改用带版本号的来源：

```
action=install_bundle
target=https://github.com/weichen704/dsh-chaoxing-assistant/releases/download/v2.4.5/dsh-chaoxing-assistant.tgz
```

或按版本号走 npm：`dsh plugin --profile <profile 名> add -w dsh-chaoxing-assistant@2.4.5`；也可以先删掉 profile 里的 `node_modules/dsh-chaoxing-assistant` 再重装。装完完整重启 DSH，面板页脚会显示版本号（`v2.4.5`）。

**方式四：本地目录**
把仓库下载/解压到固定位置（之后不能删或移动，link 安装指向它），然后在 **设置 → 插件 → 添加插件** 里选这个目录。

装好后新开一个会话：会话头部出现「📚 学习通」按钮，`/chaoxing` 命令与 `chaoxing_*` 工具可用。升级客户端 bundle 后需要**完整重启 DSH**，面板才会换成新版。

## 运行环境

| 需要 | 说明 |
| --- | --- |
| Windows | 面板的桌面模式依赖 Windows UIA + 系统 OCR；网页模式同理依赖本机 Edge |
| Microsoft Edge | 插件用真实 Edge，通过远程调试端口（默认 `9422`）驱动，不装浏览器驱动 |
| Python 3 + OCR 依赖 | 验证码 OCR（`python/captcha.py`）与反爬字体解码（`python/fontmap.py`）用。字体解码要 `rapidocr_onnxruntime`、验证码要 `ddddocr`（连带 `numpy`、`Pillow`，合计约 150MB），**DSH 自带的 Python 里没有**：首次真正用到时插件自动在 `~/.dsh-chaoxing/py` 建 venv 装好（一次，需联网，之后离线可用）；`pythonDeps.autoInstall: false` 可关，`CHAOXING_PYTHON` 可指定解释器。没装好时字体解不开，测验整卷跳过（`quiz-font-abort`），不会交乱码卷；`/chaoxing doctor` 自检 |
| 端口 `9483` | 面板与宿主之间的本地 HTTP 桥，只监听 `127.0.0.1` |

## 快速开始

1. 打开右侧栏面板，点「登录」，在弹出的 Edge 里扫码登录学习通；点「检查」确认登录态。
2. 课程输入框写课程名（例如 `高等数学`），也可以写 `courseid:clazzid:cpi` 或课程 URL；留空 = 所有课程。
3. 点「扫描」看待完成任务点，「刷课 / 作业 / 开始」任选一个。
4. 「停止」= 终止所有任务并清空队列，**不会自动恢复**（`autoResumeMinutes` / `autoRepeatMinutes` 默认 0）。

## 面板按钮

| 按钮 | 作用 |
| --- | --- |
| 刷新进度 | 拉一次多行实时进度（面板每 2.5 秒自动刷新，走本地 HTTP 桥，不写会话记录） |
| 登录 / 检查 | 打开/复用登录页；探测登录态 |
| 扫描 | 后台扫描当前课程的待完成任务点 |
| 刷课 | 只刷视频与文档任务点 |
| 作业 | 只做作业（模型作答 + 提交） |
| 开始 | 全自动：登录检测 → 扫描全部课程 → 刷课 → 章节测验/作业 |
| 停止 | 终止全部任务、清空队列，之后不再自动跑 |

课程输入框右侧的「确定」= 优先完成这门课（会中断当前队列）。

面板还提供两个入口：**网页版**（在插件驱动的 Edge 里打开学习通网页）与**桌面版**（启动本机学习通客户端 `cxstudy.exe`，用 UIA + OCR 在客户端里跑）。

## 工具（模型可调用）

| 工具 | 动作 |
| --- | --- |
| `chaoxing_account` | `list / add / start / login / wait_login / courses / stop / remove` |
| `chaoxing_tasks` | `scan / list / status / stop` |
| `chaoxing_run` | 启动后台跑课任务（`kinds`、`quizPolicy`、`solveWorks`、`dryRun`、`workLimit`、`maxBlanks`） |
| `chaoxing_exam` | `quiz_fetch / quiz_submit / work_list / work_fetch / work_submit / captcha` |
| `chaoxing_auto` | `start / stop / status / progress / llm` |

## 配置

插件没有导出 Config schema，所以**设置页没有表单**，参数在插件的 `cordis.patch.yml` 里（安装即生效的默认值）。要改有两种办法：

- 直接改插件目录里的 `cordis.patch.yml`（npm 装的在 profile 的 `node_modules/dsh-chaoxing-assistant/` 下），然后重启 DSH；
- 或在自己 profile 的 `cordis.patch.yml` 里按 id 覆盖（更推荐，升级插件不会丢）：

```yaml
- id: chaoxing-assistant
  config:
    autoStart: false
    autoAccount: default
    auto:
      minConfidence: 0.75
      autoSubmit: false
```

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `uiPort` | `9483` | 面板 HTTP 桥端口，只监听 127.0.0.1 |
| `autoStart` | `false` | 插件启用/DSH 启动时是否自动跑（默认不跑，必须手动点「开始」） |
| `autoAccount` | `default` | 默认账号别名 |
| `autoResumeMinutes` | `0` | 停止后自动恢复的等待分钟数，0 = 永不 |
| `autoRepeatMinutes` | `0` | 自动重扫间隔分钟数，0 = 永不 |
| `auto.concurrency` | `2` | 并发窗口数，1–4；≥5 容易触发验证码 |
| `auto.maxMinutes` | `180` | 单门课最长运行分钟数 |
| `auto.solveQuizzes` / `auto.solveWorks` | `true` | 是否自动做章节测验 / 作业 |
| `auto.minConfidence` | `0.75` | 模型作答置信度门限，低于它的题不提交 |
| `auto.autoSubmit` | `true` | 是否真的提交模型答案（`false` = 只填不交） |
| `auto.dryRun` | `false` | 演练：抓题 + 作答但不填不交 |
| `auto.taskWindow` | `false` | 每个任务页是否独立开窗口 |
| `auto.maxBlanks` | `0` | 允许提交的空白题上限；超了就存草稿不提交，避免低分卷 |
| `auto.videoNotConfirmedMax` | `3` | 连续几节「播放器放完但平台未确认完成」就停机，`0` = 不检查 |
| `auto.blankGuard` | `true` | 交卷前回读页面空题数；题数与抓到的题一致时以页面为准，否则退回答案计划 |
| `auto.humanGuard` | `true` | 出现人脸/活体/实人认证提示就停机，零点击、不尝试绕过 |
| `desktopPath` | 自动查找 | 学习通桌面客户端 `cxstudy.exe` 的路径 |
| `desktopInput` | `auto` | 桌面模式的输入通道：`auto` / `ps`（强制只用 PowerShell） |

环境变量：`CHAOXING_DATA_DIR`（数据目录）、`CHAOXING_PYTHON`（Python 解释器）、`CHAOXING_DESKTOP`（桌面客户端路径）。

## 工作原理

- **网页版**：启动一个独立的 Edge 用户目录 + CDP 调试端口，用真实鼠标键盘事件（`Input.dispatchMouseEvent` 等）点播放、翻文档、点选项，不靠 DOM 注入，平台侧看到的就是普通浏览器操作。
- **任务页**：每个节点在当前窗口开一个标签，已完成的任务点直接跳过；视频按播放器时间推进判断结束，再回读平台任务点确认「真的算完成」，连续几节没确认就停；文档用滚屏 + 像素稳定判断到底，没通过就重进卡片再翻（最多 2 次）。
- **答题**：抓题（含图片题干提示）→ 交给宿主模型 → 回填 → 低置信度题不提交；交卷前回读页面空题数，超 `maxBlanks` 只点「暂时保存/保存草稿」，点不到就放弃，绝不退化成提交。
- **验证码与人工核验**：遇到 9010 类验证码自动 OCR，失败会转人工并在任务状态里给出截图路径；看到人脸/活体/实人认证提示立即停机（`HUMAN_VERIFICATION`），不点、不绕。
- **桌面版**：调试端口被客户端拦截、改 asar 会被完整性自检拒绝，于是改用 Windows UIA + 系统 OCR + 键盘事件驱动；检测到宿主装了 `@copylee/dsh-computer-use` 时，点按与输入交给它执行，截图/OCR/像素哈希仍走本地 PowerShell 通道（不可用时自动降级）。

## 已知限制

- 桌面版会占用鼠标键盘（依赖聚焦窗口），运行期间不要抢焦点；每次「开始」会先重启客户端获得干净状态。
- 2026-09 之后的新版 pan-yz 阅读器不上报文档计点，插件会 `stale-stop` 止损而不是空转。
- 直播回放、空章节会跳过；`num=0` 的信息页会继续往后摸节点。
- 平台改版会让选择器/OCR 分区失配，这类问题只能跟着修（欢迎提 issue 时附日志）。

## 数据与隐私

- 所有数据在本机 `%USERPROFILE%\.dsh-chaoxing`（可用 `CHAOXING_DATA_DIR` 改）：`profiles/`（每个账号一个独立 Edge 用户目录，登录态在这里）、`logs/`、`fonts/`、`captchas/`、`shots/`、`state.json`（含答案缓存）。
- 除了宿主模型本身（答题走你配置的 provider），插件不向外发送任何数据；日志与截图都只落本地。
- 这个目录含登录态和答案缓存，**不要提交到仓库、不要分享给他人**。

## 更新日志

### v2.4.5（修：视频弹题被误判成「人脸验证」；长文档滚不到底）

- **误报人脸/活体验证**：视频 iframe 里的弹题选项「A、面部表情」同时命中旧规则的人脸词和验证语境，导致自动刷课在视频刚开始就停机。只改 `lib/guard.mjs` 的 frame 判定：新增 `FRAME_ACTION`，要求出现「正对摄像头 / 完成人脸识别 / 识别中请保持 / 失败请重试 / 请勿遮挡」等动作语境才命中；dialog、button、body 规则不变。真实视频 iframe 复现通过，新增 5 条回归断言（`test/guard.test.mjs`）。
- **长文档滚不到底**：真实滚轮 + 每次度量在 27894px 的文档上 90 秒只滚 7 次，旧 `rollDoc` 返回 timeout，平台不记点。现在保留前 3 次真实滚轮，之后对同源内层阅读器分块 `scrollTop` 补滚并派发 scroll 事件，超时前也会先尝试补滚；新增 3 组回归（`test/doc-scroll.test.mjs`）。**这一项的离线回归已通过，真实课程 4.15 文档节点复测尚未完成**，见 `docs/doc-scroll-js-fallback.md`。
- 自测：`node test/run-all.mjs` 25 个测试文件全部通过；没有删除、跳过测试或修改旧预期。
- 升级：`dsh plugin --profile <profile 名> add -w dsh-chaoxing-assistant@2.4.5`，或使用带版本号的 GitHub 直链；装完完整重启 DSH，面板页脚应显示 `v2.4.5`。

### v2.4.4（修：全自动「发现 0 门课」——课程页默认停在「我教的课」）

- 现象：`chaoxing_auto` 启动几秒就结束，`phase=done`、stats 全 0；日志连续三页 `course-page ... found=0 total=0`，随后 `nothing-todo`。手动逐门 `chaoxing_run` 不受影响。
- 根因：mooc2-ans 互动页现在默认显示教师视角的「我教的课」（无课就是「暂无课程」），学生课表必须点「我学的课」才会用 AJAX 加载；`discoverCourses` / `resolveCourse` 只扫默认页，于是永远是 0 门。
- 修法：新增 `PICK_MY_COURSES`（`#myLearn`，或文本恰为「我学的课」的 `.tab-item`）与 `COURSE_READY`（`.course` 计数）；`activateMyCoursesTab()` 在点击后每 400ms 轮询、最多等 8s，就绪即返回，已就绪则不点击。找不到标签或轮询超时都不抛错，只记 `course-tab` 日志（`picked`/`ready`/`found`/`waitedMs`），原有课程合并、补 cpi/enc 逻辑不变。
- 验证：真实 Edge（本机 CDP）上 `discoverCourses` 返回 14 门课，日志 `course-tab picked=clicked ready=true found=14 waitedMs=410`；不点标签的对照实验 `found=0`。
- 自测：`node test/run-all.mjs` 24 个文件全绿；新增 `test/course-discover.test.mjs`（37 项），覆盖已就绪/点击后加载/无标签/超时/求值异常、`discoverCourses` 集成与 `resolveCourse` 补 cpi、302 补 enc 兜底。
- 升级：`dsh plugin --profile <profile 名> add -w dsh-chaoxing-assistant@2.4.4`，或带版本号的 GitHub 直链；装完完整重启 DSH，面板页脚应显示 `v2.4.4`。

### v2.4.3（修：测验没交上也记完成、status 统计全零、小测验整卷放弃）

- 现象（12-02 另一台电脑 3 小时监视）：节点「性别文化与君臣之道」的章节测验没交上（日志 `solve-quiz-retry` → `solve-quiz-parsefail` / `solve-quiz-missing` → `quiz-solve-fail`），节点仍记 `node-done`，跳过数只留在内部 `quizzesSkipped=1`；同一场 `chaoxing_auto status` 的 `stats` 全程全零，只有 `chaoxing_tasks status` 的 `job.progress` 准确。
- 根因一（静默完成）：`lib/engine.mjs` 的 quiz-node 分支和卡片循环在作答后无条件置 `done` 并 `nodesDone++`，不检查 `results` 里有没有失败项；文档任务有 `doc-unconfirmed` 止损，测验没有对应机制。
- 修法一：新增 `lib/quizaudit.mjs` 纯函数判据（`quiz-skip`/`quiz-dry`/`quiz-reedit-dry` 属有意跳过，其余 `quiz*` 失败项都算漏交），`noteQuizGaps()` 按节点累加 `progress.nodesQuizUnconfirmed`、写 `job.unconfirmedQuizzes` 与 `quiz-unconfirmed` 日志；节点结束日志与停止原因带 `quizUnconfirmed`，`snapshot` 带最近 20 条漏交明细，面板累计行显示「测验漏交 N 节点」。
- 根因二（统计全零）：`autopilot.snapshot()` 直接返回 `{...this._stats}`，而 `_stats` 只在课程结束 `_record()` 时累加；面板层自己补了 `current.progress`，工具层透传快照，模型看到的就是零。
- 修法二：`snapshot()` 改走 `_liveStats()`，实时合并当前 job 的 `progress`（`_awaitJob` 先清 `_current` 再 `_record`，不双计），`live: true` 标记；面板去掉重复叠加，直接取 stats。
- 根因三（小卷整卷放弃）：`lib/solver.mjs` 截断只重试 1 次；missing 补答两轮后仍为空就 `break`，4 题的小卷容易整卷失败。
- 修法三：作答块改为带深度的队列，补答后仍无答案且块大于 1 题时对半拆分重问（最多 2 层，`solve-<kind>-split` 日志，结果带 `split`）。
- 自测：`node test/run-all.mjs` 23 个文件全绿；新增 `test/quiz-audit.test.mjs`、`test/engine-quizgap.test.mjs`、`test/autopilot-stats.test.mjs`、`test/solver-split.test.mjs`，覆盖漏交判据、节点记账、stats 合并与拆分兜底。
- 升级：`dsh plugin --profile <profile 名> add -w dsh-chaoxing-assistant@2.4.3`，装完完整重启 DSH，面板页脚应显示 `v2.4.3`。

### v2.4.2（修：别的电脑装完右侧栏没有入口——客户端模块 id 不是包名）

- 现象：「其他电脑安装学习通插件右侧边栏没有显示插件入口」，本机却一切正常；先排查了 DSH 版本、是否完整重启、装到哪个 profile、旧版槽位注册，都不是原因。
- 根因：发布包里的 `client.js` 开头是 `window.__ModuleLoader__.load({ id: '@local/chaoxing-assistant', ... })`，用的是开发目录的别名，而 npm / GitHub 上这个包的包名是 `dsh-chaoxing-assistant`。DSH 的客户端 boot graph 按**包名**建条目（`graphRow(packageName, …)`），加载 bundle 后要求它用同一个 id 注册：`arrive()` 里 `factories.has(id)` 不成立就抛 `client-modules: could not load "dsh-chaoxing-assistant": … loaded without registering "dsh-chaoxing-assistant" via __ModuleLoader__.load`，整条客户端插件不生效——右侧栏 tab、引导胶囊、面板全都不会出现。本机是 link 安装成 `@local/chaoxing-assistant`，id 恰好对得上，才一直看不出来。
- 修法：`prepare-public.mjs` 生成公开副本时把模块 `id` 和 `const DEF_ID` 一起改写成公开包名，并加硬校验（改不动直接构建失败）；`DEF_ID` 同步改成包名，避免同一 profile 里开发版与公开版撞 tab id。
- 升级：装过 2.4.1 及更早版本的电脑都要重装一次（`dsh plugin --profile <profile 名> add -w dsh-chaoxing-assistant@2.4.2`，或带版本号的 GitHub 直链），装完**完整重启** DSH，面板页脚应显示 `v2.4.2`。
### v2.4.1（修：作业回填「以为填了」——qid 定位被回退、填完不复核）

- 起因（另一台电脑 12-01 的作业排查报告）：3 份作业 67 / 70 / 36 题，回填后空题 59 / 58 / 25，全部因空题放弃提交、改存草稿。现场 CDP 探测第四章：`div.questionLi` 67 个、选项 181 个，但 `aria-checked=true` 只有 2 个、隐藏域 `answer+qid` 有值 **0** 个——插件“点过了”，页面根本没接收。
- 根因一（一直是死代码）：`lib/extract.mjs` 里早有 `byQid(q.qid) || containers[q.i]`，但调用方 `lib/work.mjs` 映射作答计划时只保留 `{i, letters, text}`，把 `qid` 丢了 —— `byQid` 永远拿不到值，实际一直按下标点。v1.6.7 的更新日志写的是「按 qid 定位」，但那次只改了表达式、没改调用方；核对过 1.9.5 的发布包，`fillWork` 同样丢 `qid`。所以不是这版才坏，而是「修复声明」从未真正生效。
- 根因二（不复核）：`fillWork` 合成点击后只 `sleep(1200)` 就打日志收工。页面重渲染把节点换掉时，批量点击全落在失效节点上，日志照样显示 `clicked=67`。
- 根因三（点反）：不判断选项是否已被选中。草稿页里已选的选项再点一次会**取消选择**，多轮跑就出现“越填越空”。
- 修法：`fillWork` 保留 `qid`；`workFillExpr` 先判断选中态（`aria-checked` / `input.checked` / `check_answer` 等类名），已选正确的跳过并计入 `skipped`；填完用新增的 `workCheckExpr` 逐题回读隐藏域/编辑器/选中态，对没写进去的题用新增 `workOptionPointExpr` 取目标选项的真实视口坐标、`page.click` 真实鼠标补点（最多 2 轮），每轮记 `work-fill-retry`；`fillWork` 返回 `{expected, answered, unverified, retried, retriedFixed}`，引擎侧新增 `work-fill-unverified` 记账（`progress.workUnverified`），不再只打一行含糊的 `work-fill`。
- 顺带修（同一批报告里的另外三处）：
  - **文档“翻完 ≠ 平台认”**：`doc-verify` 两轮都 `passed=false` 时，以前照样把节点标 done。现在记 `doc-unconfirmed` + `progress.nodesDocUnconfirmed` + `job.unconfirmedDocs`，跑完能看见哪些节点平台没记账，不再静默成功。
  - **文档滚动超时**：`rollDoc` 的滚轮打在嵌套 iframe 上时 `st` 不动，一路耗到 `maxMs`（那台机器 93 帧里 21 帧这样，白丢约 20 分钟）。现在连续 2 次「滚了但位置不动」就改走新增的 `pdfScrollExpr`，直接改最内层滚动容器的 `scrollTop`（三层 iframe 同源可访问，下钻逻辑与度量一致）。
  - **理论卡片 noarg**：`readCardArgs` 3 次重试各等约 40 秒（那台机器 5 个节点白等 10 分钟）。现在页面里既没有 `window.mArg` 也没有任何 iframe 时，等满 2 轮（约 5 秒）就提前退出并返回 `noarg-empty`，引擎按「跳过」计，不再算失败，也不再重复导航 3 次。
  - **测验空题复盘**：`quiz-blank-gate` 日志补上 `blankIds` / `probeTotal` / `itemsTotal`。以前只有空题个数，换台机器复盘时不知道是哪几道、也不知道页内题数和抓到的是否一致（题数不一致会直接 fail-closed 放弃提交）。
- 自测：新增 `test/expr-syntax.test.mjs`（5 个注入脚本可解析）、`test/fill-work.test.mjs`（假 DOM 18 项：qid 定位、页面重排、草稿已选不点反、合成点击失效后复核+真实鼠标补点）。

### v2.4.0（修：章节测验题干里的符号是图片——Ω/μ 被丢掉，题干缺值）

- 起因：5.5/5.6 的测验模型答不出来。抓题用 `innerText` 读题干，平台把单位做成小图片插在数字后面（`R = 125<img Ω>`、`C = 31.8<img μ>F`），`innerText` 直接跳过 `<img>`，模型看到的是 `R = 125,`、`C = 31.8F`——缺单位和数值，算出来的答案必然错；复杂公式图（如 `u = 311sin(314t)`）则整段消失。
- 抓题：`QUIZ_EXTRACT` 改成按节点遍历，文本节点照常累加，`<img>` 写成 `[[CXIMG:n]]` 占位并记录 `src/w/h`；题干和每个选项都带 `imgs`。
- 识别：新增 `python/stemimg.py` + `lib/stemimg.mjs`。透明 PNG 先合成白底，按尺寸分流：长条/多字符图走 RapidOCR，单字符（Ω、μ、° 等）走字体模板匹配（simsun/cambria/times 等 6 字体 × 11–22 号，IoU 阈值 0.78、margin 0.08），OCR 兜底；结果按图片 sha256 缓存在 `~/.dsh-chaoxing/stemimg/`，同一张图只识别一次。
- 防盲交：识别不出的图片保留 `【图片】`，并让整卷 `quiz-stem-img-abort`——不答题、不提交（`chaoxing_exam quiz_submit` 也会拒绝），日志给出未识别图片清单。宁可这卷不做，也不拿缺条件的题去蒙。
- 防公式误读：公式图 OCR 出来常是残式（实测 `1. =311sin(314+) 6`，score 0.74），这种文本按“无法识别”处理，不塞给模型。
- 缓存：答案缓存增加 `imgSig`（题干/选项图片与识别文本的签名），图片变了旧答案自动失效，不会拿旧卷答案套新卷。
- 自测：新增 `test/stemimg.test.mjs`（22 项），覆盖占位符合并、未识别、签名、缓存失配、抓题脚本含图片字段；真实页面验证 Ω/μ 识别与中文解码正常。

### v2.3.9（修：刷视频 0 完成率——后台标签播放器不加载 + 视频里的弹题没人答）

- **起因**（另一台电脑的跑课日志）：56 个任务点跑完，视频完成数是 **0**。19 个视频「时长一直是 0」，30~50 秒就被放弃；另外 19 个播到一半停住，连点 15 次播放也不动；两种结局严格交替。日志里能看到并发的两路里只有一路能播，而能播的那一路卡在视频中间弹出来的判断题上（「洞穴壁画的题材主要有……（ ）A.对 B.错」），没人选、没人提交，播放器就一直暂停。
- **修法一 · 后台标签**：视频改成串行播放，开播前把标签页推到真实前台（`Page.bringToFront` + 生命周期置为 active + 模拟焦点）；拿不到时长时先重载播放器再试（最多 2 次），不再 40 秒就放弃。文档、测验仍然并发，不牺牲整体速度。
- **修法二 · 视频内弹题**：每轮先探测 `.ans-videoquiz` 弹层，抓到题干/选项后交给模型作答（置信度门限沿用 `minConfidence`），真实鼠标点选项再点提交；答不掉就 JS 点一次，再不行只摘掉这一层遮罩，不让整节课卡死；模型没把握时选第一个选项并在日志里标 `guessed`。
- **日志**：新增 `video-front` / `video-wait` / `video-reload` / `video-quiz-hit` / `video-quiz-plan` / `video-quiz-fail` 事件，结束日志多 `videoQuizzes` / `videoQuizzesSolved` 两个字段。
- **自测**：新增 `test/video-popup.test.mjs`（24 项，纯离线假 DOM，不启动 Edge），覆盖弹题识别与坐标、作答与兜底、时长 0 重载、视频串行闸门。
- **顺带修**：`lib/cleanup.mjs` 解析真实路径改用 `fs.realpathSync.native`——Node 26 的 JS 版会把 Windows 目录联接（junction）当成普通目录原样返回，清理器因此可能顺着联接删到数据目录外面的文件（`test/cleanup.test.mjs` 的 junction 逃逸断言一直红，就是这个原因）。

### v2.3.8（文档：把「升级」和「首次要联网」写进安装步骤）

- 2.3.7 只改了开发用 README（`dsh-chaoxing/README.md`），而发给用户的公开 README 是人工维护、发布时不被覆盖的（`prepare-public.mjs` 的 KEEP 列表），于是包内安装说明还是旧的。本次把两条前置条件补进公开 README 的安装步骤和运行环境表。
- 升级请用带版本号地址，或 `dsh ... add -w dsh-chaoxing-assistant@2.3.8`：同一个 permalink 会被 pnpm 按 URL 缓存，重跑只会回 `Already up to date`。

### v2.3.6（修：别人电脑做不了章节测验——OCR 依赖按需自动安装 + doctor 自检）

- 起因：包内只有 `python/*.py` 脚本，`ddddocr` / `rapidocr_onnxruntime` / `onnxruntime`（约 150MB）不在 DSH 自带 Python 里；开发机能用是手工加了 `.pth` 指向开发机 venv，换台机器就 `ModuleNotFoundError`，表现为章节测验整卷跳过、9010 验证码识别失败（刷视频/文档不受影响）。
- 现在：首次真要用 OCR 时自动在 `~/.dsh-chaoxing/py` 建 `--system-site-packages` venv，pip 走清华→阿里→官方源回退，只装一次；面板橙色 chip 显示「OCR 依赖缺失 · 点击安装」或安装百分比；`/chaoxing doctor` 打印解释器路径、三包 import 结果、字体缓存张数、最近一次解码失败原因。
- 自测：移走 `.pth` 模拟干净电脑 → 自动装 39.5 秒 → 79/79 个反爬字符全部解对。

### v2.3.3（修复：章节测验「假提交」、逐字乱码，字体解不开就不交卷）

- **起因**：另一台机器的日志里章节测验连续 12 次 `ok:true`，真正的 `submitted` 一次都没有，面板却记了 12 份「已完成」；同期 `fonts` 目录 39 个 `.ttf`、0 个 `.json`，题干逐字乱码，模型只能给出 0.2~0.35 的置信度。
- **确认框点错按钮**：`QUIZ_CONFIRM` 的文本兜底含「提交」，而二次确认弹窗要 2~3.5 秒才出现，于是它点的还是主提交按钮，真正的 `submitCheckTimes()` /「确定」从未被点。现在只认可见的 `#popok`、文案恰为 确定/确认/是 的 `submitCheckTimes` 链接和确认弹层按钮，**绝不点 提交/继续答题/关闭**；找不到就返回 `pending` 继续等（`submitQuiz` 轮询 24×500ms）。
- **完成判据假阳性**：`QUIZ_STATE` 用 `.Py_answer` 节点数当已判分题数，空占位也计数，`graded>=total` 恒真；`QUIZ_BLANK_COUNT` 同样「有 `.Py_answer` 就算已答」，空题守卫从未生效。现在逐题按「我的答案 / 正确答案 / 得分」文本判已答，`submitted` 只认「提交成功 / 已提交 / 待批阅 / 已批阅 / 本次成绩 / 您的成绩」；`/已完成/` 仅在页面上没有可见的提交按钮时才算；`submitQuiz` 的 `ok` 改为 `submitted || (total>0 && answered>=total)`。
- **字体映射写不进**：同目录 Node 能写 `.ttf`、Python 写 `.json` 却 `Permission denied`。改为 `fontmap.py --json-stdout` 把映射表打到 stdout、由 Node 落盘（解析失败才回退旧的 `--out`），不再依赖 Python 的目录写权限，也不需要 junction。
- **字体解不开就不交卷**：解码率按 `mapped/need` 算（`need` 是字体 cmap 真正覆盖到的字符数），低于 0.6 直接 `quiz-font-abort`：不读答案缓存、不答题、不交卷。答案缓存命中现在要求字体 md5 一致、当前页与缓存条目的解码率都达标、置信度门槛通过，不再伪造「高置信度」。
- **回填**：新版选项是 `<li>` 内嵌 `input` + `a.fl/a.after` 字母，改为点选项内部的 `input`，点不动时 `checked=true` 并派发 `change/input`；重做页的空字母不再让 `indexOf(letter)>=0` 恒真。
- **0 分测验课程不再被跳过**：`autopilot` 的 `quizPending` 去掉 `points>0`，只有章节测验、没有任务点的课程也会入队；`index.js` 把配置的 Python 注入 `deps.python`，手动 `chaoxing_exam` 不会再退化到没装 OCR 依赖的自带 runtime。
- **升级须知**：旧版本留下的答案缓存缺字体指纹会被自动作废（重新作答，不会把乱码答案提交）；字体解码率低于 0.6 的测验会整卷跳过并在日志里记 `quiz-font-abort`。
- **自测**：`node test/run-all.mjs` 17 个文件全绿（新增 `test/quiz-scripts.test.mjs` 检查页内脚本可编译与判据，`test/quiz-done.test.mjs` 增加字体缓存 11 项）。

### v2.3.2（修复：全自动跳过章节测验，测验一直没完成）

- **起因**：日志里「章节测验」标签页被打开 21 次，3 秒内全部按「已完成」跳过，整场没有一次抓题/作答；有的课程任务点显示 100%，测验却全挂着。
- **三个根因**：① 桌面端只看标签页头部的「任务点已完成」，但它在测验页反映的是条目/其他任务点的状态；② 网页端每道题都有空的 `.Py_answer` 占位，`alreadySubmitted` 因而恒真，新卷全被判成已交；③ mooc2 新版目录把章节测验排在点数 0 的行，旧解析按「名称/点数」把整行丢掉。
- **桌面版修复**：新增 `lib/quizstate.mjs` 判据（只认「本次成绩 / 得分：N / 已提交 / 待批阅 / 查看答案」为完成，「开始答题 / 未作答 / 题量」为未做）；测验标签页改走 `_quizPageState`，会自动点开「章节测验 · 第一章测试（题量：7）」这类清单行，交卷后回读成绩确认；任务点已 100% 的课程改为「只跑目录里带『测验』的条目」（`quiz-only-pass`），既不整门跳过，也不把视频/文档重刷一遍；`_doQuiz` 不再被「任务点已完成」提前跳过，且一题都没认出来时绝不点「提交」。
- **网页版修复**：`extract.mjs` / `quiz.mjs` 只有真读到「我的答案」或页面回显时才判已交；抓题改为逐层下钻 iframe（cards → modules/work → api/work → doHomeWorkNew）；`chaoxing.mjs` 兼容新版目录（未开始节点按 1 个待办计），`engine.mjs` 的队列与扫描把测验行单独纳入（`quizzesHandled` 防重复作答），`autopilot.mjs` 用 `quizPending` 决定是否进课。
- **自测**：`node test/run-all.mjs` 16 个文件全绿；新增 `test/quiz-done.test.mjs`，覆盖「任务点已完成 + 章节测验」必须判 pending、空 `.Py_answer` 不得判已交等真实事故回归。

### v2.3.0（护栏优先：宁可停，不可猜）

- **人工验证硬停**：新增文本级检测（强文案 + 「人脸/核验/摄像头」弱匹配），网页版播放循环、任务页就绪检查与桌面版读屏都会拦；命中即停且**零点击**，课程正文与目录标题（如「第 1 章 人脸识别概述」）不误停。
- **空题不交卷**：新增页内空题探针（认真题、已批阅的 `.Py_answer`、只加样式类的选项、contenteditable/iframe 编辑器），探针与抓到的题数一致才采信，否则退回答案计划；超 `maxBlanks`（默认 0）只存草稿，桌面版点「暂时保存」，找不到保存入口就放弃，**绝不退化成提交**。
- **播完要平台确认**：新增 `confirmVideoWatched`，按附件 `jobid`/名称回读 `passed` 或 `isUnFinishJob() === done`，最多等约 16 秒；连续 `videoNotConfirmedMax`（默认 3）节没确认就停 `VIDEO_NOT_CONFIRMED`，无法判定（`unk`）时不误停。
- **判据纯函数化**：新增 `lib/judge.mjs`（播放完成比例、空题统计、交卷闸门、未确认止损）与 `lib/guard.mjs`，配 20 + 15 项表驱动测试；`minConfidence` 在面板/命令/桌面/引擎统一为 0.75。
- **工程**：Edge 启动补 `CalculateNativeWinOcclusion` 反节流；面板与 autopilot 补传 `maxBlanks`/`videoNotConfirmedMax`/`humanGuard`/`blankGuard`；版本号与 `client.js` 对齐；移除打包里的 `.bak` 残留。

### v2.2.13

桌面版稳定性修复（按 `cxstudy.exe` 认窗口、作业列表就绪判据、`readWorks` 阈值）与网页版导航修复。

## 开发

```
index.js       宿主侧入口：注册 5 个工具
client.js      右侧栏面板（web 客户端 bundle）
lib/           网页引擎（CDP）、任务引擎、答题链路、桌面驱动、HTTP 桥
python/        验证码 OCR、反爬字体解码（仅标准库）
desktop/       PowerShell UIA 脚本 + OCR 辅助
cordis.patch.yml  安装即生效的默认配置
```

## License

MIT，见 [LICENSE](LICENSE)。软件按「现状」提供，不附带任何担保；使用风险自负。
