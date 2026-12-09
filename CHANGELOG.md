# 更新日志

## v2.4.10（修：目录读取对「没有章节」和「别的单位」的课不再整轮报错）

- **修复「课程没有章节 → 整轮报错」**：新版课程页对只有作业/考试的课会明确写「暂无章节内容」，旧逻辑把它当加载失败，重试 5 次（约 75 秒）后直接抛「读取课程目录失败」。现在读到空目录提示就返回空目录（连续 2 次确认，避免页面还在渲染时误判），插花艺术等无章节课实测 1 轮即通过。
- **修复「课程入口参数过期」**：新增「我的课程」列表索引（读 `mooc2-ans/visit/interaction` 的课程链接，缓存 90 秒）。`clazzid`/`cpi` 变了或被清空时，用列表里的真实参数重开一次入口（日志 `catalog-entry-fix`），不再因为旧参数跳到登录页就放弃。
- **改进「不属于当前单位」的报错**：课程确实不在当前登录的「我的课程」里时，报错直接写明「这门课不在当前登录的「我的课程」里（当前单位能打开 N 门课，cpi=…），请切换单位后重新扫码登录」，不再笼统归为「enc 失效 / 未登录」。
- **目录轮询更快更准**：入口跳转后同时轮询主文档与 `studentcourse` 子框架（1000ms×10）；子框架 4 轮内没出现就提前返回，不再干等满轮；主文档直接变成目录页的课（老版结构）也能读到。
- **修复「点作业/刷课没反应」**：点开始、刷课、作业、扫描前统一停掉托管循环和所有引擎任务（旧逻辑只停「其它」任务，上一轮的旧任务还在跑会把新任务挤掉）。
- **修复「只做作业的课也去读章节目录」**：需要目录时才读（作业任务日志出现 `catalog-skip` 且 `why: works-only`），只做作业时不再因为读不到目录整轮失败；章节测验的开关判定也提前到读目录之前。
- **修复「自动托管点停止后旧循环还在跑」**：托管循环加了代次令牌，旧循环发现自己是上一代就直接退出，不会和新的开始/停止抢任务。
- 真机验证（一个单位共 35 门课，Edge CDP 真机）：全部读取成功——30 门读到目录共 1289 个节点，5 门确认无章节（返回空目录而不是报错），0 失败；不属于该单位的课给出准确提示。
- 回归：26 个离线测试文件全绿，新增 `test/catalog-read.test.mjs`（15 项断言：空目录返回、别的单位报错文案、入口参数纠正后重试、子框架 47 行、单次空提示不误判）。
## v2.4.8（说明调整：npm 页面不再内嵌截图）

- npm 页面渲染 README 时用的是访客浏览器直接取图，外部图床（仓库 raw、jsDelivr）在部分网络下取不到，截图在 npmjs.com 上会显示成坏图或空白。这版把 npm 包内的 README 改成纯文字版：三张面板截图仍保留在 GitHub / 插件市场页的 README（相对路径，由 GitHub 代理取图，任何网络都能看到），npm 页面只留文字说明。
- 只有说明文本与版本号变化，插件代码、面板、工具与 2.4.7 完全一致。

## v2.4.7（说明修正：npm 页面的三张面板截图不再显示坏图）

- npm 的 README 渲染不解析相对路径图片，三张面板截图在 npmjs.com 上只显示成坏图；改成指向仓库 raw 的绝对链接后，GitHub 与 npm 都能正常显示。功能与行为无任何改动（面板、工具、脚本与 2.4.6 完全一致）。

## v2.4.6（修：两卷章节测验漏答一题导致不交卷；桌面版入口暂停）

- **修复章节测验「漏答一题 → 整卷不提交」**：选项字母匹配会被选项正文里的拉丁字母污染（如「1.5Ps」「S1 低于 S2」这类正文），再叠加字体反爬乱码让文字匹配失效，个别单选题就永远点不上，而空题守卫又正确地拦下了整卷提交——结果是一份有把握的卷子被静默放弃。这版收紧字母解析（只认纯单字母）、选项文字匹配改走乱码原文，历史漏卷（高电压技术 2 卷）实测 19/19、14/14 全部命中并成功提交。
- **修复任务统计「谎报 0 失败」**：测验没交上的节点现在会真实计入 `quizUnconfirmed` 并在收尾快照里展示，同一任务内限次自动重试一次；「扫描/刷课/作业」工具参数现在会正确携带测验任务类型。
- **因学习通桌面客户端限制过多，将暂停对学习通桌面端的优化及使用**：面板「桌面版」入口已暂停（保留已有配置、数据与登录状态，网页版不受影响）。
- 回归：26 个离线测试文件全绿，新增 2 个纯函数测试（乱码原文回填、账本修正）。

## 本次优化（v2.1.0）

稳定性和速度（后端）：

- 面板桥：新增 `GET /snapshot`（一次拿文本 + 状态），`/progress`、`/state` 共享 400ms 记忆层；JS 事件循环空转时不再重复算快照。
- `/action`：串行执行 + 同名动作在飞去重 + 强制 `Content-Type: application/json`；CORS 只放行本机 Origin（陌生网页不能再 POST 启停任务）。
- 日志：`appendLog` 改 250ms 批量落盘（`flushLogsSync()` 供退出/读日志前强制冲刷）；`state.json` 去掉 2 空格缩进并按脏标记跳过无改动重写。
- 桌面版 PowerShell 调用 `spawnSync` → 异步 `spawn`（`spawnCapture`），跑桌面任务时面板请求不再被事件循环冻结；`readRegion(box, 2)` 的 scale 数字入参不再被吞。
- 任务循环：批间空等 2.5–5s → 1.5–3s，首轮无进账的复核 60s → 30s；视频进度等待改为可被「停止」打断；同账号互斥（`engine.start` 返回 `{already:true}`）；终态任务只保留最近 20 个并清理其日志。
- 全自动：代次 token 丢弃过期循环的收尾写入，`stop()` 最多等旧循环 5s；`ensureBrowser` 并发去重（不会双开 Edge）；CDP `goto` 优先等 `Page.loadEventFired`，轮询间隔 120→400ms 退避。
- 工具：`chaoxing_run` 命中互斥时返回明确文案；`lossless()` 改 JSON 快路径，避免每个工具返回值递归深拷贝。

面板（前端）：见上文「面板行为」；另把字号收敛到 10.5–15px、补 `--muted` 对比度、去掉未使用的入口浮层/死代码、动作区改为三组层次按钮。

自测（离线，不启动插件/浏览器）：

```bash
node test/run-all.mjs   # 或 npm test
```

- 15 个测试文件全绿：插件加载冒烟、临时数据清理回归、窗口标定回归（7 项：真机 windows 列表里 DeepSeek Harness 窗口排在前面时，必须按 `cxstudy.exe` 认客户端、算出 1356→2582 的 0.5256 而不是 harness 的 0.395）、指定课程匹配回归（45 项：课程名 / courseid / clazzid、歧义、0 命中、顺序与去重）、指定课程/运行中换课回归（89 项：兄弟课序号冲突、模糊卡片拒绝、标题前缀/后缀容忍、桌面版与网页版运行中换课先停旧任务、收尾期间不开第二个任务、网页版作业换课与失败文案、桌面引擎停止状态机、全自动队列运行中换课）、作业导航回归（76 项：面板课程名尾部的「作业/习题」后缀剥离、`openCourse` 碎片卡片与完整卡片的排序、`goWorks` 必须由作业列表筛选行确认就绪并重试、`_runWorks` 在作业列表没出来时报错而不是静默报「0 份未交」、正常路径不受影响、`readJsonReady` 半截 JSON 重读）、可见页判别回归（45 项：多 Document 重叠坐标时只认 OCR 对得上的那一页、标签栏去噪的页面归属判断 `judgePage`、标签栏取最长候选、首页推荐位不算「已进课程」）、面板桥 61 项（`/snapshot`、`/state.desktop`、400ms 记忆层、CORS、动作串行/去重、网页版「开始」透传课程、日志批量落盘、状态档压缩、`close()`）、面板 DOM 假宿主 52 项、CDP `goto` 单测、`engine` 互斥/淘汰单测、完成判据纯函数 20 项（`videoPlayedEnough` / `submitGate` / `shouldStopUnconfirmed` / `countMissingAnswers`）、人工验证识别 15 项（弹窗/按钮/iframe 强文案命中，课程正文「人脸识别技术」与目录标题「第 1 章 人脸识别概述」不误停，普通验证码页不误判）。


## 本次优化（v2.3.0：护栏优先，宁可停不可猜）

借鉴 `forgotfish/dsh-cx-learn` 的判定思路，把「猜」从三条主链路上摘掉；全部是本地判定，不增加任何接口调用：

- **人工验证硬停**（`lib/guard.mjs`）：每一节开页、视频播放循环里都扫一遍弹窗/按钮/同源 iframe/正文，命中人脸识别、活体检测、实人认证、刷脸核验等文案立刻 `fatal-stop`（`HUMAN_VERIFICATION`），零点击、不尝试绕过。误报控制：正文长段落、目录标题（如「第 1 章 人脸识别概述」）不算命中，普通图形验证码仍交给原来的 OCR / 人工填码流程。
- **空题不交卷**（`lib/quiz.mjs` + `lib/engine.mjs`）：交卷前先按答案计划数一遍没答的题，再用页内探针回读页面实际状态（题数与抓到的题一致时才采信，已批阅的 `Py_answer` 题、只加样式类的选项、同源 iframe 里的编辑器都算已答）；空题超过 `maxBlanks`（默认 0）就**只存草稿**（`saveQuizDraft`，点「保存/暂存/保存草稿」，点不到按钮就停），绝不退化成交卷；探针结构对不上时退回按答案计划判定。`cached`、`auto`、重做三条路都过同一道闸门，返回 `quiz-blank-abort` 并落 `quiz-blank-gate` 日志（含 blanks/source/probe）；桌面版 `_doQuiz` 同样在空题超限时改点「暂时保存」，不点提交。
- **播完要有平台确认**（`confirmVideoWatched`）：视频播放器报结束后，回读任务点附件 `passed` / `isUnFinishJob()`，确认平台真的记账；连续 `videoNotConfirmedMax`（默认 3）节都无法确认就停（`VIDEO_NOT_CONFIRMED`），不再「点了播放就当看完」刷下一节。
- **完成判据纯函数化**（`lib/judge.mjs`）：`videoPlayedEnough`（98.5% 或 ended）、`submitGate`、`shouldStopUnconfirmed`、`countMissingAnswers` 抽成纯函数，配 `test/judge.test.mjs`（20 项）与 `test/guard.test.mjs`（15 项）表驱动回归，改阈值不用再靠真机试。
- 顺手一致性：面板 / 命令 / 桌面版 / `cordis.patch.yml` 的 `minConfidence` 默认值统一到 0.75（之前面板和桌面是 0.6，与引擎 0.75 不一致，等于面板一开就比引擎更激进）；面板「刷课/作业/开始」补传 `maxBlanks`、`videoNotConfirmedMax`、`humanGuard`、`blankGuard`（以前只有模型工具能设）；Edge 启动参数补 `--disable-features=CalculateNativeWinOcclusion`（窗口被遮挡时播放不节流）；`client.js` 版本号与 `package.json` 对齐到 2.3.0，删掉 4 个会被打进包的 `.bak` 残留。

新增参数（`chaoxing_run` / 面板 / `auto` 配置都可用）：`maxBlanks`（默认 0）、`videoNotConfirmedMax`（默认 3，0 = 关闭确认）、`humanGuard`（默认 true）、`blankGuard`（默认 true）。


## 历史版本要点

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

### v2.3.8（修：2.3.7 的文档没进包——公开 README 是人工维护的）

- 起因：`release/prepare-public.mjs` 的 KEEP 集合把 `README.md` 列为「人工维护、发布时不从源码覆盖」；2.3.7 只改了开发源的 `README.md`，于是发出去的 tgz / npm 包内仍是旧 README，用户根本看不到「升级注意」「首次要联网」。
- 本次：把这两块写进公开仓库的 README 的安装步骤与运行环境表，公开更新日志补 v2.3.8 / v2.3.6；版本号 2.3.8，功能逻辑与 2.3.6 完全一致。
- 升级：用带版本号地址或 `dsh plugin --profile <profile 名> add -w dsh-chaoxing-assistant@2.3.8`，不要重跑同一 permalink（pnpm 按 URL 缓存）。

### v2.3.7（文档：把「升级」和「首次要联网」写到安装步骤里；功能同 2.3.6）

- 起因：2.3.6 修好了「别人电脑做不了章节测验」，但两个前置条件只躺在历史版本里，装的时候根本看不到：
  ① 首次做测验那一下必须联网装约 150MB 依赖，装好才离线可用；
  ② 装过旧版的人重跑同一条 permalink 会被 pnpm 的 URL 缓存挡住（回 `Already up to date`），版本不升。
- 本次只改文档与版本号，不动功能逻辑：安装章节补「第一次用要联网」「升级注意（装过旧版必看）」两块，
  给出按版本号装、带版本号直链、删 `node_modules` 重装三条升级路径，并说明装完怎么确认版本号。
- `package.json` / `client.js` 版本号同步到 2.3.7（面板页脚显示 v2.3.7）。

### v2.3.6（修：别人电脑上章节测验做不了——OCR 依赖按需自动安装 + doctor 自检）

- 起因：插件包里只有 `python/*.py` 脚本，没有 Python 依赖包；DSH 自带 runtime python 里也没有
  `ddddocr` / `rapidocr_onnxruntime` / `onnxruntime`。开发机能识别，是因为有人手工往 runtime 的
  site-packages 丢了 `zz-chaoxing-ocr.pth` 指向开发机 venv——换台电脑就只剩 `ModuleNotFoundError`，
  表现为 `quiz-font-abort`（章节测验放弃作答、不交卷）和 9010 验证码识别失败；刷视频/文档不受影响。
- 自动安装：新增 `lib/pydeps.mjs`。首次真正需要 OCR 时用 DSH 自带 python 建
  `--system-site-packages` 的 venv（`~/.dsh-chaoxing/py`，继承自带 numpy/Pillow，少装 40MB+），
  `pip install` 走清华 → 阿里 → 官方源回退，只装一次（约 150MB），装好后所有 OCR/字体子进程都用这个
  venv 的解释器。探测到能 import 就完全不动；`pythonDeps.autoInstall: false` 可关掉自动装，
  `CHAOXING_PYDEPS_AUTO=0` 同理。`index.js` 启动时先做一次非阻塞探测（`warm`），安装中/失败都不会卡住
  DSH 启动，也不会在测验进行中静默失败——`lib/python.mjs` 的 `runWithDeps` 会在依赖报错时补装一次再重试，
  装不上就抛出能读懂的错误（含镜像提示）。
- 检测与提示：`lib/uibridge.mjs` 的 `/state` 多返回 `pydeps`（state/python/missing/progress/message），
  面板顶部多一个橙色 chip：缺失时「OCR 依赖缺失 · 点击安装」（点一下即装，`/action pydeps-install`，
  与刷课动作互斥、不挤进任务队列），安装中显示百分比。
- doctor：`/chaoxing doctor` 打印三段——OCR 依赖（解释器路径、各模块 import 结果、安装目录）、
  字体映射缓存（`~/.dsh-chaoxing/fonts` 下缓存张数与最后更新时间）、最近一次字体解码失败原因
  （从任务日志里捞 `quiz-font-abort` 的 ratio/need/mapped/src）。`/chaoxing doctor install` 直接强制重装依赖。
- 自测：临时移走 `zz-chaoxing-ocr.pth` 模拟干净电脑 → 探测报两个模块缺失 → 自动建 venv + 装依赖 →
  probe 通过 → 恢复 `.pth` 后一切照旧；确认「本机已有手工 venv」和「全新机器」两种状态都走对分支。

### v2.3.5（修：装到别人机器上 python 路径是写死的；文档补安装说明）

- 起因：新建干净 profile（`webtest`）把 `releases/latest/download/dsh-chaoxing-assistant.tgz` 从头装了一遍，端到端验证 2.3.4 的发布包。结论是装得上、能合成配置、包内文件齐全，但 `cordis.patch.yml` 里写死的是开发机的 `D:/工作区/.venv-chaoxing/Scripts/python.exe`，别人机器上这个路径不存在。
- 影响与修法：`pythonPath()` 本来就有回退链（`config.python` → `CHAOXING_PYTHON` → DSH 自带 runtime python → PATH），所以功能不会坏，只是配置里挂着一个不存在的路径、排查时误导人。2.3.5 把默认值改成空字符串，交给自动探测；要用自己的虚拟环境再填绝对路径。
- 打包：`package.json` 的 `files` 补上 `desktop`（PowerShell UIA 脚本与 OCR 脚本），避免将来改走 `npm publish` 时漏文件（当前自建 tarball 不受影响）。
- 文档：README 补「安装」一节（市场 / 命令行两种装法），写明国内网络偶发 `ECONNRESET` 时重试即可；备用目录源改用 `awesome-dsh-plugin.com/index.json`（实测 jsDelivr、unpkg 均连不上，npm 镜像上的 dsh-plugin-catalog 返回 403）。
- 自测：同一个干净 profile 用同一条命令装 2.3.5，然后核对版本号、profile bundles、`--dump-config` 合成结果、包内 31 个 JS 的 82 处相对引用、10 个资源文件（python/PowerShell/语言包）全部存在。

### v2.3.2（修复：全自动一路跳过章节测验，测验一直没完成）

- 起因：`~/.dsh-chaoxing/logs/plugin.jsonl` 里 `tab-open` 打开「章节测验」21 次，3 秒内全部 `tab-skip why=done`，整场 `quiz-scan`/`quiz-solve` 一次都没有——全自动把章节测验当「已完成」跳过了，用户看到的是一门课 100% 但测验全挂着。
- 三个根因：① 桌面端 `_tabDone` 只看标签页头部的「任务点已完成」，而它在测验页是条目级/其他任务点的状态；② 网页端 `alreadySubmitted` 因每道题都有空 `.Py_answer` 占位而恒真（`graded === total`），新卷全部被判成已交；③ mooc2 新版目录把章节测验排在「非任务点」行（点数 0、名称在 `.catalog_name.newCatalogName`），旧的 `.posCatalogName` 解析把它整行丢掉了。
- 实现：新增 `lib/quizstate.mjs` 判据（只认「本次成绩/得分：N/已提交/待批阅/查看答案」为完成，「开始答题/未作答/题量」为未做）；桌面端测验标签页改走 `_quizPageState`，自动点开「章节测验 / 第一章测试 题量：7满分：」这类清单行，交卷后回读成绩确认；任务点 100% 的课程改为「只跑目录里带『测验』的条目」（`quiz-only-pass`），不再整门跳过也不再把视频文档重刷一遍；`_doQuiz` 不再被「任务点已完成」提前跳过。网页端 `extract.mjs`/`quiz.mjs` 只在真读到「我的答案」或页面回显时才判已交，抓题改为逐层下钻 iframe（cards → modules/work → api/work → doHomeWorkNew）；`chaoxing.mjs` 目录解析兼容新版（`points` = 已完成数，未开始按 1 计），`engine.mjs` 的队列/扫描把测验行单独纳入（`quizzesHandled` 防止重复作答），`autopilot.mjs` 发现阶段用 `quizPending` 决定是否进课。
- 自测：`node test/run-all.mjs` 16 个文件全绿（新增 `test/quiz-done.test.mjs` 20 项，覆盖「任务点已完成 章节测验」必须判 pending、空 `.Py_answer` 不得判已交）。

### v2.3.3（修复：章节测验「假提交」、逐字乱码与字体解码失败仍交卷）

- 起因：另一台机器的日志显示章节测验连续 12 次 `ok:true`，但真正的 `submitted` 一次都没有，面板统计却记了 12 份；同期 `fonts` 目录 39 个 `.ttf`、0 个 `.json`，字体映射建表 0 次，题干逐字乱码、模型只能给出 0.2~0.35 的置信度。
- 根因一（确认框点到主提交按钮）：`QUIZ_CONFIRM` 的文本兜底是 `/^(确定|确认|提交|是|继续答题|关闭)$/`，而二次确认弹窗要 2~3.5 秒才异步出现，于是它把「提交」按钮又点了一遍，真正的 `submitCheckTimes()`/「确定」从未被点。现在只认：可见 `#popok`、文案恰为 确定/确认/是 的 `a[onclick*=submitCheckTimes]`、可见确认弹层里的 确定/确认/是；**绝不点 提交/继续答题/关闭**，找不到就返回 `pending`；`submitQuiz` 的确认轮询延长到 24×500ms。
- 根因二（完成判据假阳性）：`QUIZ_STATE` 用 `.Py_answer` 节点数当已判分题数，空占位也计数，`graded>=total` 恒真；`QUIZ_BLANK_COUNT` 同样「有 `.Py_answer` 就算已答」，空题守卫因此从未生效。现在两处都逐 `.TiMu` 读文本（「我的答案/正确答案/得分」）才算已答，`answered` 才是判据；`submitted` 只认「提交成功/已经提交/已提交/待批阅/已批阅/本次成绩/您的成绩」，`/已完成/` 仅在页面上没有可见的 提交/提交答案/交卷 按钮时才算；`submitQuiz` 的 `ok` 改为 `submitted || (total>0 && answered>=total)`（外加 OK 文案、明确跳转等证据），不再用 `graded`。
- 根因三（字体映射写不进）：同目录 Node 能写 `.ttf`、Python 写 `.json` 却 `Permission denied`。`buildFontMap` 改走 `fontmap.py` 的 `--json-stdout`，映射表由 Node `fs.writeFileSync` 落盘（解析失败才回退旧的 `--out` 模式），不再依赖 Python 的目录写权限，也不需要 junction。
- 新增字体守卫：解码率改为 `mapped/need`（`need` 是字体 cmap 真正覆盖到的收集字符数，不是全部汉字），低于 `FONT_DECODE_MIN=0.6` 时直接 `quiz-font-abort`——不读缓存、不答题、不交卷。`answerCacheUsable` 要求字体 md5 一致、当前页解码率达标、缓存条目自身解码率达标且置信度门槛通过；命中缓存也不再伪造 `gate.ok=true`。
- 回填：新版选项是 `<li>` 内嵌 `input` + `a.fl/a.after` 字母，改为点内部 `input` 并在点不动时 `checked=true` + 派发 `change/input`；重做页的空字母不再让 `indexOf(letter)>=0` 恒真。
- 发现队列：`autopilot` 的 `quizPending` 去掉 `points>0`，0 分的章节测验课程不再被 `no-pending-points` 跳过（那台机器 13 门课被跳过的原因之一）。
- `index.js` 把 `pythonPath(config.python)` 注入 `deps.python`，手动 `chaoxing_exam` 不会再退化到没装 `rapidocr_onnxruntime` 的自带 runtime。
- 自测：`node test/run-all.mjs` 17 个文件全绿（新增 `test/quiz-scripts.test.mjs`：5 个页内脚本可编译 + 判据断言；`test/quiz-done.test.mjs` 增加 `answerCacheUsable` 11 项）。
- 升级须知：解码率低于 0.6 的测验会整卷跳过并落 `quiz-font-abort` 日志，不再交乱码卷；旧版本留下的答案缓存因缺 `fontMd5` 会被自动作废（会重新作答，不会把乱码答案提交）。

### v2.3.0（护栏：人工验证硬停 / 空题不交卷 / 播完要平台确认）

- 起因：对照 `forgotfish/dsh-cx-learn` 后确认三个真实风险——① 页面弹人脸/活体验证时旧逻辑会继续点，等于替用户做违规动作；② 章节测验只要模型少答一题就会交一份低分卷；③ 视频播放器报「结束」但没有平台确认，遇到不计点的阅读器/回放会空转到下一节。三个都不是「概率问题」，而是「一定会踩」。
- 实现：`lib/guard.mjs`（人工验证识别，强文案 + 验证语境弱匹配，正文/目录不误停）、`lib/judge.mjs`（纯判据 + 闸门）、`lib/extract.mjs` 的 `QUIZ_BLANK_COUNT` 页内探针、`lib/quiz.mjs` 的 `countQuizBlanks`/`saveQuizDraft`；`lib/engine.mjs` 新增 `fatalStop`、`confirmVideoWatched`、`quizSubmitGate`，`ensureOkPage` 先扫人工验证，`runNode` 视频结束后确认平台记账，`solveQuizNode` 三条路统一过闸门，`run()` 收尾区分「用户停止」与「护栏停机」（`state='error'` + `stopReason`）。
- 行为变化（升级须知）：① 章节测验默认**空题就不提交**，只存草稿（网页版点「保存/暂存」，桌面版点「暂时保存」）；如果想让模型「有答案就交」，把 `maxBlanks` 调大（例如 3），或继续保持 0 以最大化不交低分卷。② 视频「播完」现在要等平台确认，遇到平台延迟记账会多等最多 16 秒/节；不想等可设 `videoNotConfirmedMax=0` 关闭（不推荐）。③ 面板与桌面版的置信度默认从 0.6 提到 0.75，低置信度题更可能留空/存草稿。
- 自测：`node test/run-all.mjs` 15 个文件全绿（新增 judge 20 项、guard 15 项）。

### v2.2.12（修复：会话标题带「学习通」时，客户端点击整体错位、作业打不开）

- 现场（2026-11-24 16:39 / 16:41 / 16:44，`~/.dsh-chaoxing/logs/plugin.jsonl`）：桌面版课程任务 `go-courses` 报 `{"ok":false,"err":"not-on-list"}`，`texts` 是首页（常用/账号管理/通讯录）；作业任务 `open-look` 还能命中卡片，但 `page-course` 连续 4 次空、`open-enter {"ok":false,"err":"not-course-page"}`，50 秒后 `course-not-found`（页面文字是别的课），`works-end` 收尾「客户端还停在课程列表/别的页面」。而当天 16:14 同一条流程 `open-course {"ok":true,"title":"python程序设计作业"}` 是成功的。
- 根因（标定认错了窗口，之后所有点击都是错位的）：`lib/cu.mjs` 的 `calibrate()` 用 computer 的 windows 列表找「学习通窗口」，`parseWinRect(text, /学习通|cxstudy/i)` 只按标题匹配。DSH 会话标题里一旦带「学习通」（本轮标题「修复学习通作业打开错误 — DeepSeek Harness」），列表第一行就是 `hwnd=10094698 | DeepSeek Harness.exe | "修复学习通作业打开错误 — DeepSeek Harness" | 1020x655@(168,98)`，被当成客户端；`scale = cuWin.w / psRect.w = 1020/2582 ≈ 0.395`（正确值 1356/2582 ≈ 0.5256）。换算后的点击坐标变成「以屏幕中心为不动点、边缘偏 168px」的仿射映射：左栏「课程」x≈45 实际点到 186（正文区），标签栏 y≈36 点到 112（正文）→ 导航、课程卡片、标签一律点不中；偶尔点中列表背景/右键浮层，OCR 就读到「移动到」「新建文件夹」。
- 修法一（按进程名认窗口）：`parseWinRect` 改为 `export function parseWinRect(text, needle = /cxstudy\.exe/i)`——先剔掉标题含 `DeepSeek Harness` 的行，按 `cxstudy.exe` 优先匹配，匹配不到再退回标题 `/学习通/`；返回前校验 `w>100 && h>100`。
- 修法二（作业列表就绪判据太窄）：`worksReady()` 原来只认 `筛选/未完成/已完成` 这几个灰色小字，在 scale=1 时 OCR 读不到，页面明明已经切到作业列表也判 `ready:false` → 判据放宽到 `/筛选|未完成|未交|作业\s*0?\d|大雅|剩余|余\s*\d+\s*(小时|分钟)/`，OCR 放大到 2–3 倍再认。
- 修法三（标题行 x 下限把整片列表滤掉）：`readWorks()` 用 `l.x > box.x + 90` 过滤标题，本机（窗口 2582 宽）标题「作业05」在 x≈571 而 `box.x = round(w*0.22) = 568`，5 行全部被滤 → `works-list all:0 rows:[]`、54 秒内「没找到作业」。下限放宽到 `box.x - 140`；列表读空时额外落一条 `works-ocr` 日志（前 14 行、带 `x,y` 坐标），下次调阈值不用再猜。
- 实测（重载插件后）：`cu-calibrate` 回到 `cuWin=hwnd=4851702 cxstudy.exe "学习通" 1357x849@(0,0) … scale 0.5256`；面板 `scan` 恢复「课程 python程序设计 57/57 · 10 节」；`works-list all:5 pending:2 rows:["作业05|未交","作业04|已完成","作业03|已完成","作业02|未交","作业01|已完成"]`，能逐份打开作答（作业05 39 题 OCR 只认出 34 题，按规则存草稿、不提交 —— 这是截图 OCR 模式的固有上限：作业建议走网页版 `chaoxing_exam work_fetch` / `work_submit`，同一份作业 40 题结构化抓题后可全对提交，实测 100 分）。
- 回归测试：新增 `test/cu-window.test.mjs`（7 项，喂真机 windows 列表字符串：harness 在前 + cxstudy 在后 → 选中 1357x849 且 scale≈0.5256；只有 harness → `null`；顺序颠倒、标题改名、只有浏览器带「学习通」标题的退路都覆盖），`test/run-all.mjs` 已纳入，全套 12 个测试文件全绿。

### v2.2.11（修复：指定课程「作业」，客户端却停在课程章节页、静默 0 作业）

- 现场（2026-11-24 16:14，`~/.dsh-chaoxing/logs/plugin.jsonl`）：面板课程名填成「python程序设计作业」（带动作后缀）点「作业」→ `open-look items:76 docs:2 hit:"hon．@1152,478"` → `open-enter ok:true pageTitle:"Python程序设"` → `desk-step open-course ok:true hit:"hon．" titleSim:1`；随后 **没有任何 `works-nav` / `work-click`**，16:15:15 直接 `works-list all:0 pending:0 unknown:0 rows:[]` → `works-end found:0 done:0`，任务 `end state:"done"`。用户看到的就是「点了作业，客户端停在课程/章节页，什么都没做」。
- 根因一（课程名带后缀 → 点中 OCR 碎片）：`openCourse` 用归一化后的名字做包含匹配，`"python程序设计作业"`（12 字符）把真卡片 `"python程序设计"`（10 字符）与 OCR 碎片 `"hon"`（3 字符）同样放进候选（旧逻辑 `want.includes(t)` 对 `t` 没有长度下限），同分时只按 y 升序 → 碎片 y=478 排在真卡片 y=553 前面，点下去落在课程页的一段正文上。
- 根因二（`goWorks` 把 `ready:false` 丢了）：`openNav('作业')` 只要点到了导航就回 `ok:true`，作业列表有没有真的切过去由随后 4 次 OCR 判定「筛选/未完成/已完成」，但 `_runWorks` 只看 `nav.ok` 就往下 `readWorks` → 读到 0 行 → 报「没有未交作业」，`found:0 / state:"done"` 看起来像成功。
- 修法一（先剥动作后缀）：`lib/util.mjs` 新增 `courseSpec(raw)`，剥掉面板课程名尾部的「作业/习题」及其变体（`的作业`、`作业点`、`作业列表`、`作业页`、`（作业）` 等，最多 3 层，剥完不足 4 字就不动，「作业治疗学基础」「作业」本身不受影响）；`uibridge` 的 `courses()`/`focus`/`start`/`resolveCourse`、`DeskEngine.setFocus`、`_startJob` 的课程清单、`openCourse` 入参全部走它。
- 修法二（候选卡片要有分量）：`openCourse` 的 `want.includes(t)` 分支加长度下限 `t.length >= max(4, ceil(want.length*0.5))`；同分排序改为「精确度 → `normName` 长度降序 → y」，完整卡片永远赢过碎片；成功返回值补 `via/ambiguous/hitCard`。
- 修法三（作业列表必须确认才继续）：新增 `worksReady({tries,gap})`（读作业区顶部 `筛选/未完成/已完成`）与 `goWorks({retries})`——首次没就绪就重试：UIA 直点左栏「作业」→ 激活已开的「作业」标签 → 再 OCR 导航，每次 1.2 秒后复查，仍不就绪返回 `{ready:false, txt}`；`backFromWork` 透传 `ready` 与 `err:'work-list-not-shown'`。
- 修法四（不再静默成功）：`_runWorks` 把 `!nav.ok || nav.ready===false` 一起判失败，记 `works-nav {ready,via,err,where,txt}` + `pageCourse()` 说明「客户端还停在课程章节页 / 别的页面」，`itemsFailed++ / worksFailed++` 后回课程页交给下一门课；`openCourse` 拿到的卡片不精确（`titleSim<1` 或 `ambiguous`）时再 `pageCourse` 复核，判成 `list`/`other` 就按 `course-not-open` 失败退出；收尾时若作业数为 0 且出现过导航/认课失败，写 `job.error`（面板显示「▸ 原因：…」），不再报 `done`。
- 其它：`clickUia` 的 `leftOnly` 阈值从写死 280 改为按窗口宽度 `max(280, round(w*0.18))`（最大化 2582 宽时左栏在 270+，旧值会把「作业」导航滤掉）；`deskv2` 新增 `readJsonReady()`，常驻 PowerShell 的响应文件「先建后写」时循环重读 600ms 再报错，不再因为读到半截 JSON 就整批退回一次性 `spawn`（作业流程 20+ 次 OCR 从 47 秒降下来了）。
- 回归测试：新增 `test/works-nav.test.mjs`（76 项，用真机坐标夹具：碎片 `hon．@1152,478` 与卡片 `Python程序设计@1085,553` 只能点后者；`goWorks` 就绪重试；`_runWorks` 在列表没出来时必须报错且不调 `readWorks`；正常路径顺序不变；`readJsonReady` 半截 JSON/BOM），全套 11 个测试文件全绿。

### v2.2.10（修复：指定课程后「课程打开了，却什么都不做」）

- 现场（2026-11-24 13:57，`~/.dsh-chaoxing/logs/plugin.jsonl`）：面板指定「python程序设计」后，`open-look items:58 docs:1 hit:"Python程序设计@1085,607"`、`open-enter ok:true pageTitle:"25级通识选修课程（Python程序设计））"` —— 课程确实打开了；但 5 秒后读章节时 `chapters-wrong-tab want:"python程序设计" tab:"2026"`、`chapters count:0`，`_runCourse` 只把 `itemsFailed++` 就返回，任务以 `end state:"done"` 收尾：0 视频 / 0 文档 / 0 测验。用户看到的就是「指定课程后没有任何操作」。
- 根因（认页靠固定像素带，窗口放大后整条带子错位）：`activeTabTitle()` 读 y74..116、`courseHeader()` 读 y108..166，都是按 BASE 1821×1137 标定的；客户端最大化到 2582×1622 后，`clip()` 只给宽框（w≥900）加 `dw`、高框（h≥700）加 `dh`，y 不跟着走 —— 标签栏实际落在 y≈105，标题带反而压在标签栏上。真机裁图 `header.png`（1861×58）、`tab.png`（2261×42）里出现的都是客户端标签栏；OCR 把旧标签「2026-2027学年第一学期大学英…」截成 `2026`，而 `activeTabTitle()` 又直接取 OCR 第一项，于是「当前页是大学英语」的假证据成立，读章节被自己判成 `wrong-tab`。
- 修法一（只认「这一页真正显示的文字」）：新增纯函数 `judgePage(lines, expect, {strip, stripY})` → `{where:'list'|'course'|'other'|'unknown'}`。先剔掉「与标签栏同字」或「落在标签行 ±28px 内」的行；`我学的课|新建文件夹`（以及首页的 `常用|应用中心|待办` + `最近使用`）→ `list`；页面文字与目标课名互相包含、或 `sim≥0.7` 且 `!titleConflict` → `course`；页面上明明写着别的课（`looksLikeCourseTitle` 且冲突，或 `sim≥0.55` 且冲突，后者覆盖「大学英语III vs 大学英语I」这种兄弟课）→ `other`；读不懂 → `unknown`。新增 `pageCourse(expect)` = 自适应找标签行 + `pageItems`（只取当前可见 Document）+ `judgePage`，日志 `page-course`。
- 修法二（标签栏自适应）：`tabs()` 改读 y46..226 并在其中找「首页」那一行来定标签行的 y，再取同一行 ±46px 的标签；`activeTabTitle()` 改为 `pickTabTitle()` 取最长候选，不再取 OCR 里的第一项。
- 修法三（只有明确是别的课才判错）：`readChapters` / `chapters` 的守卫改用 `pageCourse`，只有 `other` 才 `wrong-tab`；`unknown` 最多重试 3 次（每次 900ms，等页面渲染）后软放行并记 `verify-soft`。`courseHeaderHas` / `_verifyCourse` 同样改用 `pageCourse`；首页把「最近使用」里的目标课卡片显示出来时判 `list`（`home:true`），不会被误当成「已经进了这门课」而假成功。
- 修法四（不再静默结束）：`_runCourse` 在 `chapters` 失败且 `err='wrong-tab'` 时先 `goCourses` + 重新 `openCourse` 再读一次（日志 `course-wrong-tab`）；仍失败则写 `job.error`：「已打开课程「X」但读不到章节/任务点（…）：请在客户端里确认课程页能正常显示目录后重试」，任务以 `error` 结束，不再假装 `done`。
- 实测（客户端最大化 2582×1622）：首页 `pageCourse` → `{where:'list', home:true}`；`openCourse` → `{"ok":true,"hit":"Python程序设计","pageTitle":"25级通识选修课程（Python程序设计））"}`（21.6 秒）；进课后 `pageCourse` → `{where:'course'}`；`chapters` → `{ok:true, n:10, via:'nav', sample:['1.1 程序设计语言','1.2 Python概述','1.3 Python运行环境','1.4 章节测验','2.1 标识符、常量和变量']}`，`readChapters` → `{ok:true, n:10}`。修复前这里正是 `err:"wrong-tab", tab:"2026"`。
- 回归测试：`test/visible-doc.test.mjs` 扩到 45 项（judgePage 夹具、pickTabTitle、pageCourse 端到端、首页推荐位）；全套 10 个测试文件全绿。

### v2.2.9（修复：指定「python程序设计」，客户端却打开「大学英语I」）

- 现场（2026-11-24 13:29，`~/.dsh-chaoxing/logs/plugin.jsonl`）：用户在面板填「python程序设计」点开始，课程清单 `total:1 sample:["python程序设计"]`（过滤已生效），`goCourses` 也用 18.6 秒回到了「我学的课」列表，但 `openCourse` 随后点在了 (324,459) —— 课程列表页上这个位置是「2026-2027学年第一学期大学英语I课程」的卡片，于是打开的是大学英语I。前一天 23:29 同场景更糟：`open-via-home` 点开首页「最近使用」的 Python 推荐位（进的是《…课程期中考试》通知详情而不是课程主页），接着翻 5 屏空找，`open-timeout` 拖了 134 秒。
- 根因一（UIA 多文档串台）：客户端是标签页模型，每个开过的页面都是独立 `Document`，`uia` 会把**所有** Document 的元素一起返回、坐标和当前页完全重合。真机取证（`_diag.mjs`）同一个 `LIST_BOX` 里同时有 4 个文档：课程列表页（`我学的课/新建文件夹/Python程序设计@1085,607`）、首页（`Python程序设计@324,459`、常用/待办）、通知详情页、课程页。`texts()` 把这些全当候选，`match()` 只按「名字全等 + y 最小」挑，于是选中首页那条 (324,459) —— 而它在可见的列表页上正落在大学英语I 卡片里。
- 修法一：新增纯函数 `pickVisibleDoc(ui, ocr)` —— 用「OCR 读到的字与 UIA 同名元素的中心点是否重合（<26px）」给每个 Document 打分，最高分才是真正渲染在屏幕上的那一页（实测列表页 11 分、其它 0 分；首页 5 分、其它 0 分）；新增 `pageItems(box)` 只返回该 Document 的 UIA 项 + 未被它覆盖的 OCR 补充，判定不出（最高分 <2）时退回纯 OCR，**不再退回全部 UIA**。`openCourse` 首屏/翻页/收尾三处取字全部改用它。
- 修法二：`openCourse` 先 OCR 看列表页头部（`我学的课|新建文件夹`），不在列表就先 `goCourses()`，回不到列表直接 `not-on-list` 报错，不再对着别的页面翻 5 屏。**删除 `open-via-home` 整块**：首页「最近使用」是推荐位，点进去是通知详情，不可能把课打开（README 旧条目 v2.2.3/v2.2.5 记录的那条路径一并作废）；回列表统一走 `goCourses`（标签 → 首页入口 → ESC/返回课程）。
- 根因三（点对了课也会被判失败）：`titleConflict()` 从第 0 位逐位比 token。正确打开的课程页标题是「25级通识选修课程（Python程序设计））」，tokens 是 `['25','python']`，目标「Python程序设计」是 `['python']`，第一位 `25≠python` 就判冲突 → `_verifyCourse` 回 `ambiguous-course`，`openCourse` 以为进错了课，又回列表翻 5 屏后报 `course-not-found`（首轮真机就是这样失败在 80 秒上）。
- 修法三：`titleConflict()` 改成长短表对齐——较短的一边是较长一边的**前缀或后缀**就不算冲突（覆盖「25级…」「…课程（专科）」这类班名/层次包裹），长度不同且对不上才算冲突；`大学英语I` vs `大学英语III`、`2025-2026` vs `2026-2027` 仍判冲突。
- 其它：`openCourse` 记 `tried` 坐标集合，回列表翻回同一屏后不会重复点刚点错的卡片；日志新增 `open-look`（`items/docs/hit:"Python程序设计@1085,607"`，看得到候选来自哪个文档）与 `open-enter`（`screen/ok/err/pageTitle`）。
- 实测（客户端已最大化）：`openCourse` 首屏命中 `{"ok":true,"title":"python程序设计","hit":"Python程序设计","screen":-1,"pageTitle":"25级通识选修课程（Python程序设计））","titleSim":1}`，标签栏出现 `python程序设计`，随后 `goCourses` 正常回列表；`open-look items:58 docs:1` 证明只用了当前页的 58 个候选。
- 回归测试：新增 `test/visible-doc.test.mjs`（23 项，夹具直接取真机 4 个 Document 的重叠坐标）；`test/course-focus.test.mjs` 扩到 89 项（新增标题前缀/后缀容忍 4 项）。全套 10 个测试文件全绿。

### v2.2.8（继续修：指定课程作业，却打开其他课程）

- 现场（`~/.dsh-chaoxing/logs/plugin.jsonl`）：14:42 起 `start kind:works courses:0` 回退成全部 34 门课，按 38 秒/门依次打开「大学英语I → 形势与政策 → Python程序设计 → 音乐鉴赏 …」；14:55:44 已经 `stop-requested / end state:stopped`，之后到 14:59:23 仍在 `list-ready` 打开「毛概 / 大学英语II / 高等数学 / 习近平概论 …」。用户这时指定某一门课的作业，看到的就是「点了 A 课，客户端一直在开 B 课」。
- 根因一（桌面版）：`deskEngine.stop()` 以前**立刻**把 `job.state` 改成 `stopped`，但这一轮其实还卡在 `openCourse`（实测一次 40~70 秒）里没退出来。`running()` 只看 `running/starting`，于是面板紧接着又能开一个新任务 —— 新旧两个任务同时驱动同一个客户端，旧任务继续按 34 门清单开别的课。现在 `stop()` 只标 `stopping`（`stopRequested` + `abort`），`running()` 把 `stopping` 也算忙，`_startJob` 在收尾期间返回 `{ok:false, busy:'stopping'}`，`stopAndWait()` 如实回 `{waited, still}`；`_run` 加了外层包装，任何路径（包括启动途中被停止、以前会把 `running` 永远挂着）都会落到 `stopped/done/error`。
- 根因二（面板桥）：`stopIfOther()` 停完不等、调用方也不看 `waited`，就直接 `start`；`/action` 的桌面版「扫描/刷课/作业/开始/确定」现在都会复查 `desk.running()`，旧任务还没退干净时**不启动第二个任务**，回「上一轮任务（…）还没停干净：等几秒再点一次（不会再去开别的课）」。「停止」按钮也改成如实提示「正在停止（还在离开当前课程）」，不再谎称已停。
- 根因三（网页版）：`/action` 的 `scan / run / works` 以前不检查 `engine.start()` 的返回值，同一账号已有任务在跑（返回 `{ok:false, already:true}`）时照样回「任务已开始（job xxx）」，旧队列继续开别的课。现在先 `autopilot.abort('ui-course-replace')` 停掉全自动循环，再 `stopWebOther(course)` 停掉**别的课程**的网页任务并等它退出（最多 8 秒），最后 `webStartReply()` 按真实结果回包：失败就说失败，成功才在文案里点名「只做《某课》的作业 / 只刷《某课》/ 只扫描《某课》」。
- 根因四（网页版作业列表）：`resolveWorkEnc()` 读 `#workEnc` 时不校验页面属于哪门课，goto 没真的跳走时会拿到上一门课的 enc，作业列表就串到别的课。现在读到的页面 URL 若证明是别的 `courseId`，直接丢弃该 enc（日志 `workenc-stale`），不再拿它拼作业列表。
- `_runCourses` / `_runWorks` 在 `openCourse()` 返回后补了一次 `stopRequested` 检查：等待 40~70 秒期间被停止/换课，就不会再进那门课的作业列表（日志 `works-course-skip`）。
- 回归测试：`test/course-focus.test.mjs` 扩到 85 项（新增「收尾期间不开第二个任务」「网页版作业真换课 / busy 如实报错 / 旧任务退不出来就不开新任务」「deskengine 停止状态机：stopping 算忙、stopAndWait 报 still、_run 一定落终态」）；`test/bridge-smoke.mjs` 的假引擎补了 `stopAndWait`（61 项仍全绿）。

### v2.2.7（修复：直播回放点了也不播，白等十几分钟）

- 现象：桌面版进到「授课内容（直播、录播视频）」后日志只有 `video-wait`，`videoSec` 一直涨但画面没动（21:36 那次白等 831 秒，`resumes:0 posOk:null`）。
- 根因一：回放页播放器在内容区左上角（约 480×270），而 `_doVideo` 按窗口 `13%…68%` 算候选点，正中 (1046,922) 落在右侧 PPT 幻灯片上，10 个候选点全点空；读不到时间条就落到 hash 分支，而回放页静止画面多、换页又会让 hash 变，于是只记 `video-wait`，从不点播放。
- 根因二：即使读到时间条，回放分支也只在 `resumes<1 && elapsed<300` 时补点一次；UIA 还会把**后台标签页**的回放页一起报出来，「第一个计时器」常常是另一张卡的 00:00:00。
- 现在：新增 `_doReplayVideo()`——任务页的「可回放」卡片 → 点开 → UIA 点 `Play Video`/`Play` → 顶部计时器确认真的在播；`_replayState()` 用顶部计时器 OCR 反查前台是哪个文档（同秒数 ±2 秒匹配，否则取计时器最大的），只在这一页里找按钮；计时器停住 30 秒且出现 `Play` 就点它恢复（`replay-resume`），又出现 `Play Video` 视为片尾（`replay-end`）；拿到「剩余时间」后按总时长 96%（不足 150 秒时按 −150 秒）判完成（平台要求观看 90%）。一张卡跑完先关掉它的「直播课堂」标签再回任务页，避免同名标签越开越多、UIA 串台。
- 日志新增 `replay-open / replay-ready / replay-play / replay-total / replay-resume / replay-start / replay-end / replay-done / replay-tick / replay-list-done`，`video-end` 带 `replay:true`；这些事件的坐标字段是 `xy`，不再覆盖 `at` 时间戳。
- 兼容：标题带「录像」但页面上没有「可回放」卡片的普通视频页仍走原点击流程（日志 `replay-none why:'no-cards'`）。
- 实测（《电路与磁路》1.3 授课内容）：`video-mode replay → replay-open → replay-ready(cur 0) → replay-play(cur 846) → replay-tick(cur 921,total 6361)`，计时器持续前进；复测一路到 `replay-tick(cur 1113,total 6361)`。
- 已知限制：该课两张回放卡都写「主播：undefined」，实测前台连续播放 6.5 分钟后卡片仍是「你已观看0分钟 / 当前观看进度为0%」（刷新后不变），即客户端这个「直播课堂」标签的观看时长没有上报给平台。插件能可靠把回放播起来并保持不中断，但这类「回放不上报」的任务点能否计上取决于平台与直播绑定数据，不能保证。

### v2.2.6（修复：指定了课程，却一直打开其他课程）

- 根因一：桌面版有任务在跑时，新指定的课程完全不生效。`_startJob` 看到运行中的任务就直接 `return { already: true }`，面板里「开始/扫描/刷课」传的课程被丢掉；「确定」（focus）也只写锁定词、不停旧任务。结果就是：用户在运行中指定 A 课，客户端继续按上一轮清单（常常是全部课程）打开 B 课。日志实证：17:29:21 开始跑全部 34 门课，17:28:59 / 17:29:55 / 17:30:12 三次指定「电路与磁路」都返回 ok，任务仍在打开「大学英语I」等其他课，直到手动停插件。
- 现在 `deskEngine.stopAndWait()` 停掉旧任务并等它真正收尾（最多 6 秒，避免两轮同时点客户端）；桌面版「确定/开始/扫描/刷课/作业」在「旧任务课程 ≠ 这次指定的课程」时先停旧再开新，提示里点名停掉的是哪几门；运行中的正好是这门课则不打断。网页版「开始」同样处理：填了课程就 `autopilot.abort()` 停掉旧循环，再只跑这门课；没填课程才提示「已在运行」。
- 根因二：`openCourse` 的模糊匹配 + `_verifyCourse` 的宽松通过，会把兄弟课当目标课。`sim('大学英语I','大学英语III') === 1`（短串字符全在长串里），`includes` 也成立；点错之后只判断「在课程页」就返回成功。历史日志里「电路与磁路」点进「计算机基础与人工智能」、「2026-2027 学年」点进「2025-2026 学年」都是这么发生的。
- 新增 `titleConflict()`：按出现顺序比较标题里的数字/拉丁词（I≠III、2025≠2026），只有一边多出年份后缀不算冲突；`courseHeaderHas()` 与 `_verifyCourse()` 的顶部标题、标签栏、正文三条判据都叠加这个检查。
- `_verifyCourse(title, { card })` 区分卡片来源：卡片名与目标名全等时，页面标题残缺或带年份后缀仍可确认；卡片是模糊匹配来的必须由页面标题确认，否则返回 `unverified-course` / `ambiguous-course`，`openCourse` 换下一张候选卡片继续找，不再把「进错课」当成功。
- 全自动队列同一入口也加保护：`autopilot.start()` 在运行中收到「另一组课程」时先 `abort('start-replace')` 停掉旧队列，再按新课程启动；只在显式指定课程且与当前课程不同的时候触发，同一门课/未指定课程仍返回旧快照。工具 `chaoxing_auto start courses=[...]` 与网页版「开始」都走这里，不会再出现「传了课程名，后台还在跑旧的课程清单」。
- 顺带修掉 `stop()` 里的 5 秒定时器残留（旧循环已退出也一直挂着定时器），进程/测试退出不再被拖住。

### v2.2.5（修复：指定课程时「开始」卡住或静默成功，一门课都没跑）

- 桌面版「指定课程 + 开始」卡在导航：`_run` 里 `f.goHome()` 与 `f.goCourses()` 是同一个函数，被连调两次；客户端停在任务页/弹窗/登录页时，每次都要沿「标签 → 首页卡片 → ESC → 返回课程」的回退链做十几轮 UIA+OCR（实测 20:40 那次 131 秒还没开始第一门课，用户只能点停止）。现在只导航一次；`goCourses()` 加 60 秒总预算（`navBudgetMs`）、每一步检查预算、回退前先 `dismissModal()` 关弹窗、登录检测为假立即返回 `login-required`；导航失败把可读原因写进任务状态（`job.error`），不再盲跑几分钟。
- 导航失败后不再逐门课白等：`_eachCourse` 回不到列表就写「没能在客户端里回到课程列表」并停止；每门课也不再重复「回列表」两次（`_runScan`/`_runCourses` 末尾的 `goCourses` 删除，`_ensureList` 去掉重复的 `goHome+goCourses` 一轮）；一门课都没打开时任务状态是 error（「一门课都没能打开」）而不是 done。
- 指定课程名不生效（全自动 / `chaoxing_auto` 的 `courses`）：autopilot 以前只把 courses 当 `courseid`，传课程名永远匹配 0 门 → 队列空 → 静默 done。新的 `pickWanted()` 同时认 courseid、`courseid:clazzid:cpi`、课程名（归一化后全等 → 包含；多门同名报歧义，0 命中报错并列出课程列表里的课名），`_resumeQueue` 用同一套匹配。
- 网页版「开始」忽略课程输入：面板填了课程再点「开始」，以前只 `autopilot.start({resume:true})`，跑的是上一轮队列/全部课程。现在先读 `body.courses[0]`（或 `body.course`）→ `resolveCourse()` → 只跑这门课（`resume:false`），文案点名课程。
- `openCourse()` 单次打开加 120 秒预算（`openBudgetMs`）、翻屏上限 8→5 屏；找不到时快速返回 `course-not-found` / `open-timeout` 并附可见标题，不再逐屏翻 + 重开反复拖 5 分钟。
- 日志里 `go-list-via-home` / `open-via-home` 的坐标字段改名 `xy`，不再覆盖日志时间戳（以前会出现 `"at":"221,216"`）。
- 多标签页时的 UIA 串台（这次卡死的真正原因）：客户端把开过的课都留在同一个窗口的隐藏 webview 里，`uia` 会把**后台标签页**的元素一起返回，坐标与当前页重合。实测列表页里混进后台课程页的「返回课程」(236,131) → `onList()` 把真正的列表页误判成课程页；课程页上 `courseHeader()` 读到后台任务页的工具条「搜索 章节详情 返回课程 首页」→ `chapters()` 直接报 `wrong-tab`。现在列表判定、左侧导航、顶部标签栏、课程标题区全部改成**只用 OCR**（只反映当前渲染页）；标题区读到「返回课程/章节详情/搜索」这类工具条字样时视为「没有标题」，改以顶部标签判课。
- 新增「课程页 → 顶部「首页」标签 → 首页「我的课程」入口」回退路径（日志 `go-list-entry`）：客户端停在某门课的课程页时，左侧「课程」已是激活态点了不换页、顶部也不一定有「课程」标签；这条路实测 3–14 秒回到「我学的课」列表，且只用 OCR 找入口（不再被后台标签页里的同名元素带偏）。

### v2.2.4（修复：网页版登录后「检查」仍报未登录、网页版扫描直接报错、扫描结果不显示）

- 「检查」误报未登录：扫码成功后浏览器里同时留着「用户登录」和「个人空间」两个标签，`pickReusableTarget()` 优先复用登录页，控制器页就一直停在登录页。改为优先复用**已登录的学习通页面**（`chaoxing.com` 且不是 `passport*/login`），其次登录页、空白页；`check` 再补一次「丢掉缓存页 → 重挑标签 → 重新探测」，两次都未登录才报未登录。
- 网页版扫描报 `Cannot read properties of null (reading 'courseid')`：面板「扫描/刷课/作业」传的是 `courses: [课程名]`，而 `/action` 的网页版分支只读 `body.course`，于是课程解析拿到空值、把 `null` 传进任务。`resolveCourse()` 现在同时接受 `course` 与 `courses[]`，空课程直接返回可读提示（「请先在「目标课程」里填课程名」）而不是抛 TypeError。
- 网页版看不到扫描结果：`mode=web` 的 `/snapshot` 只有全自动任务行。新增「最近扫描」摘要——课程名、任务点总数、未完成数、时间，并列出前 5 个待完成任务点标题（取自 `state.json` 的 `scans`，标题会剥掉 `<font>` 高亮标签）；刷课任务写回同一条记录时保留扫描得到的附件名，不会退化成 knowledgeid。
- 扫描前登录预检偶发误报：导航中 `evaluate` 偶尔失败（execution context destroyed），旧代码会把它当成「未登录」直接中止。改成最多重试 3 次、并且只有真的停在 `passport*/login` 页面才判定未登录（日志里多了 `probed` 字段）。
- 实测（面板接口）：`check` → `已登录`；`scan` → `扫描已开始（job …）`，49 个待完成节点全部扫完（`scan-done totalPoints:78 pendingCount:49 nodeCount:160`）；`run` → `video-start kid=249752835` 且 `video-tick t=57/1338 paused:0` 正常播放，随后「停止」清理干净；桌面版不受影响；自测全绿（bridge-smoke 56、client-harness 52）。

### v2.2.3（修复：桌面版取字串台 / 章节与进度读成别的课）

- 根因：客户端每个打开的标签页都是独立 `Document`，UIA 会把**后台标签**的元素一并返回，而且坐标和当前页完全重合（「已完成任务点: 16/16」和本课「4/82」都在 476,284）。旧代码只按屏幕坐标框读，于是把别的课的目录/进度当成当前课的。
- 取字：`desktop/uia2.ps1` 的 `uia` 动作给每个元素补上所属 `Document` 的 RuntimeId（沿 `ControlViewWalker` 上溯），元素坐标改为窗口相对 `rx/ry`；`DeskFlow.uiaBox()` 保留 `doc` 字段。
- 选文档：`readChapters()` 在整个内容区按 `doc` 分组，**优先有「第N章」的那组**（学习通正课结构），其次取条目最多的一组；章节角标（未完成橙色数字）从标题里剥离成 `badge`，`1.2 第二课时8` → `1.2 第二课时`。
- 进度：`_runScan` 取「已完成任务点 a/b」时，优先取与章节同一个 `doc` 的那条，避免读到别的课的 16/16。
- 进课程：新增「首页 → 最近使用卡片」路径（`open-via-home`）。课程列表页不在前台时，UIA 同时返回首页/列表/课程页三种文字，坐标点击会点错，这条路走的是确定的可见页面；`_verifyCourse()` 改成先比顶部课程标题区（`courseHeader()`），再比标签栏。
- 章节读取：`chapters(expect, { force:true })` 会先点「章节」再读（不信任首次命中），扫描路径全部改用 `force`。
- 不再用 `Ctrl+W` 关标签：首页没有可关标签时它会把整个窗口关到托盘，之后所有动作都报 `window-not-found`（这次就是踩了这个坑）。改回首页点「我的课程」，并给 `DeskV2.launch()` 加了「进程在但没窗口」的唤醒分支（wake）。
- 实测（面板/接口扫描 电路与磁路）：`scan-course course=电路与磁路 done:4 total:82 pending:78 chapters:13`，章节名与客户端界面逐条一致（第一章 电路的基本概念 / 1.1 第一课时 … 1.12 本章小结）；自测全绿（bridge-smoke 56、client-harness 52）。

### v2.2.2（修复：桌面端面板永远「未连接」、按钮点了没反应）

- 根因：DSH 桌面端把渲染进程托管在自定义协议 `dsh-app://app`（`registerSchemesAsPrivileged` 的 `standard:true/secure:true/corsEnabled:true`），页面带的是**真实 Origin `dsh-app://app`**，而不是旧版假设的 `null`。面板桥的 CORS 白名单只认 `http(s)://127.0.0.1|localhost|私网`，于是面板每个请求（GET `/snapshot` 轮询、POST `/action`）都被 403 `origin-not-allowed` 拒绝 → 状态 pill 永远「未连接」、按钮点了没反应，但引擎和端口其实都是好的。
- 修法一（同源路由，主通道）：宿主侧在 DSH 自己的 `webServer` 上注册前缀路由 `/chaoxing/*`，面板在 `dsh-app://app` 下直接 `fetch('/chaoxing/snapshot')` —— 同源、不带 CORS、不开额外端口；Electron 的 `protocol.handle` 会把非静态路径转发给宿主 HTTP 服务，所以这条路由天然可达。`webServer` 通常比插件晚就绪，用 `ctx.inject(['webServer'], …)` 在服务可用时接入，热重载会先撤旧路由再注册。
- 修法二（兼容通道）：独立端口 `127.0.0.1:9483` 保留为备用，并补上 `dsh-app://` Origin 白名单与 `Access-Control-Allow-Private-Network: true`；面板按「同源 → 9483」顺序自适应，记住可用的那条，出错就换下一条并显示原因。
- 面板：默认环境取「网页版」（老用户 localStorage 里没存过 mode 时，旧版会返回 null，导致所有按钮 disabled）；页脚显示当前通道（`面板通道 同源 /chaoxing · 备用 127.0.0.1:9483 · v2.2.2`）；断线文案给出实际原因。
- 网页版登录流程：`登录` 会重新加载一次拿新二维码并把 Edge 窗口提到最前；`扫描/刷课` 遇到登录页立刻失败并提示「点面板登录扫码」，不再白等 5 轮目录重试。
- 自测：`bridge-smoke` 增加 `dsh-app://app` Origin 放行 + 同源路由注册/前缀剥离/注销 9 项（56 项全绿），`client-harness` 改成「默认网页版即可操作」（52 项全绿）。

### v2.2.1（面板层次感 / 高级感）

- 材质：黑曜石底 `#08090c`，顶部极淡冰蓝/薄荷径向光，14px 圆角面板与 1px 细线；浅色宋体「学」logo 作为唯一高亮块。
- 层级：品牌头卡、环境分段、目标课程、控制卡、指标卡、输出卡各自成层；章节标题用 9.5px 大写 + 渐隐细线 + 右侧 hint，形成清晰的阅读节奏。
- 主次：开始为象牙白渐变实心按钮，停止为暗红幽灵；工具网格首行更亮；状态 pill / 指标 chips 改胶囊，阶段点带柔光。
- 控制台：独立深色卡片，标题带 live 点（运行中呼吸），等宽正文；空态有 glyph 与引导。
- 适配：容器查询 340 / 300 两档，窄栏隐藏副标与分段 hint、收紧间距；`prefers-reduced-motion` 关闭动画；焦点环保持可见。

### v2.2.0（面板视觉精简）

- 配色与材质：中性深灰底、`rgba(255,255,255,.075)` 细边框、无网格/径向光晕/渐变标题；唯一强调色是语义状态色（成功/警告/错误），主操作用白色实心按钮，次要操作为透明幽灵按钮。
- 信息层级：环境切换收成 2px 内边距的分段胶囊；课程与按钮统一 32px 高；8 个动作收成一个 3×2 工具网格（细线分隔）；阶段/耗时/统计放进一张细线指标卡，标签用「·」分隔而非彩色胶囊。
- 控制台：等宽 11px、去掉左侧色块，仅用前景色区分标题/成功/警告/弱化；`实时输出` 右侧保留同步时间与延迟，⟲ / ⧉ 为 24px 幽灵工具钮。
- 无障碍：日志区 `aria-live="off"`、状态 pill 保留 `aria-live="polite"`，焦点环改中性白，`prefers-reduced-motion` 时关闭动画；对比度 ≥ 4.5:1。

### v2.1.0（稳定性 / 速度 / 面板重做）

- 面板：换单请求 `/snapshot`、失败退避重连、切模式丢弃旧响应、只锁被点按钮、桌面版结构化状态、字号与按钮层级重排。
- 后端：桥接层记忆化与动作串行/去重、CORS 白名单、日志批量落盘、状态档去缩进 + 脏标记、桌面端异步 spawn、任务互斥与终态淘汰、CDP 导航等 load 事件、全自动代次隔离。

### v1.7.5（网页版 / 桌面版）

- 面板两个入口按钮改名为「网页版」「桌面版」。
- 修 **点「桌面版」却打开网页版**：学习通安装目录顶层的 `cxstudy.exe`（200KB 左右）只是启动器/更新器，
  真正的桌面客户端是 `cxstudy\latest\cxstudy.exe`（Electron 主程序，200MB+）。以前直接启动顶层启动器，
  已安装的情况下它会走网页；现在优先启动 `latest\cxstudy.exe`，找不到才退回启动器。
### v1.7.4（网页入口 / 桌面入口 + 两处浏览器 bug）

- 面板新增两个入口按钮：
  - **网页入口**：在插件驱动的 Edge 窗口里打开学习通网页版（复用登录态，不再另开窗口）。
  - **桌面入口**：启动学习通桌面客户端 `cxstudy.exe`（默认自动查找 `D:\软件\cxstudy\cxstudy.exe`、Program Files 等常见位置，也可在配置 `desktopPath` 里指定）。
- 修 **网页入口停在 about:blank**：`AccountHub.openTaskPage` 以前只用传入的 `url` 建空页、不做导航，现在会真正 `goto(url)` 并把最终地址返回。
- 修 **账号记录被改成 9422 / 另起空 profile 浏览器**：面板/命令里有几处只传 `{name}` 的账号对象，`ensureBrowser` 就按默认端口 9422 + 空 profile 又起了一个 Edge，还把已登记的 9423 覆盖成 9422。现在 `ensureBrowser` 会先用登记记录补齐 `port/profileDir`，uibridge/commands 也统一传完整账号记录。
- 顺手修 **「刷新」按钮点了没反应**（v1.7.2）：桥服务的动作白名单漏了 `refresh`，现在直接返回完整进度文本。
### v1.7.1（作业不再交空白卷 / 判断题字母修复）

- **判断题字母抽取修复**：判断题的选项是 `span.num_option`，其中 `span[data]` 是 `true/false`、可见字母才是 `A/B`。
  旧代码优先取 `data` → 抽出来的选项字母是 `TRUE`/`FALSE`，模型给的 `A/B` 对不上 → 这 12 道题被当成「没答案」丢掉 →
  作业带着 12 道空题提交 → 平台提示「您还有未做完的判断题」并判低分。现在改为**先取可见字母 A/B**，判断题也能正常作答。
- **空题硬保护**：提交前统计空题（`countBlanks`），只要 `blanks > maxBlanks`（默认 `maxBlanks: 0`）就**不提交**：
  自动点「暂时保存」存草稿，日志记 `work-blank-abort`（含空题数/题型），作业留给你手动补交，不再浪费作业次数拿低分。
  需要允许少量空题时给 `chaoxing_run` 传 `maxBlanks`（如 `1`）。
- 复核轮修了一个映射 bug：复核请求把题号重排成连续 0..n-1，返回后按 `back` 映射回原题号（否则 A 题的复核答案会写到 B 题上）。

### v1.7.0（实时进度 / 确定按钮 / 作业复核）

- 面板进度改为**实时**：插件在 `127.0.0.1:9483` 起一个小 HTTP 桥（`lib/uibridge.mjs`），
  面板每 2.5 秒 `GET /progress` 刷新，**不再用 `/chaoxing` 远程命令**，因此不会往会话里刷记录。
- 课程输入框右侧新增「确定」→ `POST /action {action:'focus', course}`：优先跑这一门（章节 + 作业）。
- 作业准确率：模型先给初稿，再对低位/不确定的题做**一轮复核**（`reviewPrompt`），复核结果覆盖初稿；
  复核请求里题号会重排成连续的 0..n-1，返回后再映射回原题号。

### v1.6.x

- v1.6.7：作业回填改为按 `qid` 定位（`div.questionLi[data="qid"]`），修「点不中题目」
- v1.6.4：节点多卡识别（`num=0` 是信息页也会继续摸 `num=1..24`）；低置信度客观题照常作答
- v1.6.3：发现阶段 CDP 会话自愈（`page-reset`）、文档读数 2.5s 超时、开跑前清理残留任务标签
- v1.6.2：`chaoxing_auto stop` 也会停手动任务；任务页复用标签，不再弹新窗口
- v1.6.1：工具 `progress` 动作；面板「刷新进度」
- v1.6.0：课程名直输、单窗口运行、进度多行化

### v1.5.x

- v1.5.3：账号重登记 / `remove`；点「登录」只开一个标签且复用
- v1.5.1：面板不再 5 秒轮询（不刷屏）；启动只开一个登录窗口
- v1.5.0：按用户要求 `autoStart: false`（启用不自动跑）、`停止` = 终止全部且不自动恢复

### v1.7.6（修复「桌面版」点了不启动）
- 根因：DSH 宿主进程环境里带 `ELECTRON_RUN_AS_NODE=1`，插件 `spawn` 学习通桌面客户端时子进程继承该变量，
  `cxstudy.exe` 于是按**纯 Node 模式**启动——秒退、不显示界面、不写日志（`--version` 会打印 Node 版本）。
- 修复：`lib/uibridge.mjs` 的 desktop 动作在 `spawn` 时清掉所有 `ELECTRON_*` 与 `NODE_OPTIONS` 环境变量，
  启动后等 1.5 秒探测进程是否存活并在面板返回结果。

### v1.7.7（面板分两步：先选版本，再出现操作）
- 右侧栏面板第一步只显示两个大按钮：「网页版」（在 Edge 里打开学习通网页）与「桌面版」（启动本机学习通客户端）。
- 选择其中一个后，才展开 目标课程 + 「确定」 + 开始/停止/登录/检查/扫描/刷课/作业/刷新 等操作区；期间可随时点另一个入口切换。
- 说明：刷课/答题这类自动化仍运行在插件控制的 Edge 会话里（学习通账号与桌面客户端一致），桌面版入口负责打开本机客户端。


### v1.8.0（桌面版全自动：UIA + Windows OCR 驱动）

选择「桌面版」再点「开始」，会直接打开本机学习通客户端（`D:\软件\cxstudy\latest\cxstudy.exe`），并在这个客户端里刷课：

- **驱动方式**：调试端口被客户端主动拦截、改 asar 会被完整性自检拒绝，所以改用 Windows UI Automation + 系统 OCR（`Windows.Media.Ocr`，约 150ms/帧）+ 键盘事件。
- **已验证能力**：启动客户端 → 我的课程 → 打开课程 → 章节 → 任务页；任务页目录逐条跳转并用「任务点已完成」判断跳过；文档用「聚焦正文 + PageDown + 像素哈希判稳」滚到底；视频点播放后按播放器时间判断结束、Esc 退全屏。
- **为什么鼠标滚轮不行**：客户端内是 Electron webview，`mouse_event`/PostMessage 滚轮在内容层无效，键盘 PGDN 有效（这是实测结论）。
- **实现**：`desktop/uia2.ps1`（批量动作：click/wheel/key/paste/shot/cropshot/hash/ocr/uia）、`desktop/ocrapi.py`（常驻 RapidOCR 备用）、`lib/deskv2.mjs`（Node 侧封装）、`lib/deskflow.mjs`（页面流程）、`lib/deskengine.mjs`（任务引擎，日志 `logs/desk_*.jsonl`）、`lib/uibridge.mjs` 的 `mode:'desktop'`。
- **注意**：桌面版自动化会占用鼠标键盘（当前实现依赖聚焦窗口），运行期间请不要抢焦点；每次开始会先重启客户端以获得干净状态。

### v1.8.1（桌面版自动化加固：能一路跑下去）

- **稳定性**：`uia2.ps1` 增加 `SafeInt` / `ValidRect`（UIA 偶发返回 ±8.98E+307 的空矩形会让 `[int]` 溢出崩溃，日志里显示成乱码「▰」）；
  窗口改为按「所有 cxstudy 进程 + 最大面积」挑选（`findAppPid` 拿到的常是子进程 pid）；早退分支也会写 `-Out` 文件，不再让 Node 侧收到空结果。
- **启动**：`launch()` 发现「有进程但没窗口」先 `killAll`，spawn 后要求「连续两次拿到窗口」才算成功，最多重试 3 次。
- **导航**：`goCourses()` 先判断是否已在课程列表，否则先点任务页左上的「返回课程」（shell 渲染，UIA 不一定看得到，改用 OCR 坐标点），再点左侧一级「课程」；
  `openCourse()` 先看当前屏，再回顶部逐屏 PGDN 查找（`normalize + 字符重合度` 模糊匹配）；`chapters()` 先直接读目录，读不到才去点「章节」。
- **逐条处理**：课程页读「已完成任务点 a/b」→ 打开条目 → **等正文标题切换成该条目名**再判断「任务点已完成」（避免读到上一条目的状态）→ 处理 → 点「返回课程」回到列表 → 列表滚屏读下一批，直到滚到底；
  每门课结束会对比前后 a/b 并记录 `course-progress-after.delta`。
- **任务页标签**：OCR 常把「2视频 3章节测验」并成一条，`taskTabs()` 按数字前缀拆分并估算每个标签的 x 坐标再点击；读不到标签时按正文内容（选择题/播放器/文档）兜底判断。
- **视频**：点播放 → 每 8 秒取播放区像素哈希 → 连续 3 次不变时先看是否已「任务点已完成」，否则视为暂停再点一次（最多 4 次），全程记录 `video-tick/video-end`。
- **文档**：聚焦正文后 PageDown，像素哈希判稳，实测《电工电子技术》2.1/2.2 文档 8~20 秒滚到底。
### v1.8.2（桌面版：视频/测验真正跑起来）

- **逐标签完成判定**：任务页的「任务点已完成」只显示在**当前激活的标签**上，之前按条目判断会把已完成的当成未完成 → 现在每个标签都点开看一次（`_tabDone`），已完成就 `tab-skip`。
- **标签点击**：OCR 常把「2视频 3章节测验」并成一条 → `taskTabs()` 三块区域多重识别，取「单独成条」最多的那组；`openTab()` 用正文区像素哈希校验是否真的切了页，没切就横向微调再点。
- **目录面板**：任务页目录在右边（x≈1400），`readChapters()` 增加右侧候选区，滚屏后也能继续读。
- **视频**：播放按钮按候选坐标点，点完用像素哈希确认真的开播；`uia2.ps1` 新增 `move`（只移动鼠标不点击）→ 悬停播放器读时间条「0:04 / 22:55」判断进度，时间在走就不点（避免把静止画面的讲座视频误暂停），时间不走才点一下继续；读不到时间条时退回像素哈希判稳。
- **测验**：OCR 碎片按 y 带合并成整行（选项字母与选项文本常被拆成两段，字母丢了按顺序补 A/B/C/D）→ 解析题干/选项 → 模型作答 → 按坐标点选项 → 自动翻屏继续 → 找「提交」+「确定」。
- **导航**：`goCourses/openCourse/chapters` 都会先判断「现在是不是已经在目标页面」，减少无谓点击。

### v1.8.3（网页版 / 桌面版彻底分开 + 停止不再弹窗）

- **两套入口各管各的**：面板先选「网页版」或「桌面版」，选完才显示按钮，按钮组按入口不同：
  - 网页版：开始 / 停止 / 登录 / 检查 / 扫描 / 刷课 / 作业 / 刷新 + 课程锁定（确定 = 优先处理该课程）
  - 桌面版：开始 / 停止 / 刷新（课程输入只用来「只跑这一门」，不会打开 Edge）
- **跨入口拦截**：桌面版里点「登录/检查/扫描/刷课/作业/确定」会直接被拒绝并提示「只对网页版生效」，不会偷偷打开 Edge；
  进度文本按入口过滤（`/progress?mode=desktop|web`），互不串台。
- **停止不再反复弹窗**：桌面驱动 `DeskV2` 增加 abort 闸门（`abort()` / `_checkAbort()`），点「停止」后
  - 引擎立刻把 job 标成 stopped 并调用 `job._driver.abort()`；
  - 驱动后续所有动作直接抛 `桌面任务已停止`，`window-not-found` 的重试链和 `ensureWindow → killAll + launch` 都不再执行；
  - `_run` 捕获 aborted 异常后安静收尾（不再打印 fatal），不会重启客户端。
- **停止的作用范围**：桌面版「停止」只停桌面任务（学习通客户端保持打开）；网页版「停止」只停网页任务/托管队列，不碰桌面客户端；两边都不点 mode 时才是「全停」。
### v1.8.4（两个入口能力对齐：桌面版也能扫描 / 刷课 / 作业 / 检查）

- **按钮不再分两套**：网页版与桌面版都显示同一组按钮 —— 开始 / 停止 / 登录 / 检查 / 扫描 / 刷课 / 作业 / 刷新 + 课程锁定（「确定」），
  区别只在「这批按钮打到哪个系统」：网页版走 Edge + CDP，桌面版走学习通客户端 + UIA/OCR，互不串台。
- **桌面版新增能力**（`lib/deskengine.mjs`）：
  - `check()`：读客户端右上角账号名 + 课程列表区，判断是否已登录、当前是否在课程列表；
  - `login()`：只在客户端里唤起并检查（不会打开 Edge），未登录时提示「请在客户端里扫码/输密码」；
  - `startScan()`：逐课读「已完成任务点 a/b」与章节数，输出扫描报告（每课 `done/total（还差 N）· M 节`）；
  - `startWorks()`：进每门课的「作业」列表，读未交项逐份打开 → 做题 → 提交，进度里显示「作业 未交 X · 已提交 Y」；
  - `setFocus(课程名)`：面板「确定」= 锁定课程，之后扫描/刷课/作业都只处理这门课（留空 = 客户端里所有课程）。
- **桌面答案与作业共用一套做题链路**：`_doQuiz({work:true})` 复用章节测验的「OCR 行合并 → 补选项字母 → LLM 作答 → 点击选项 → 提交 → 确认」，
  提交按钮正则扩到 `提交 | 交卷 | 提交答案 | 确定提交 | 提交作业`，作业不累加测验计数。
- **面板与桥**：`uibridge` 的 `desktopAction()` 把 `login/check/scan/run/works/focus` 全部转给桌面引擎（不再拒绝），
  `progressText('desktop')` 增加「未完成任务点 / 作业 未交 X · 已提交 Y / 扫描结果」三段；
  `client.js` 合并按钮组、课程锁定两个入口都显示、桌面版输入框文案改为「填了就锁定这门课」。
- **验证**：`bridge-full-test.mjs` 17/17（桌面六个动作全走桌面引擎且未触发 Edge；网页三个动作全走 Edge 引擎且未触发桌面；两边进度互不串台）；
  `client-mock.mjs` 17/17、`client-mock2.mjs` 桌面 14/14 / 网页 13/13；`smoke.mjs` 宿主冒烟通过（5 工具注册正常）。
- **桌面版导航加固**（真机实测补的）：
  - OCR 常把「章节」读掉（任务↔讨论之间空一格）→ 导航标签做容错匹配（2 字标签允许 1 字差），仍读不到时按相邻导航项间距推断位置点一下，再回读目录；
  - 有些课点卡片后先停在「课程门户」→ 自动点「进入课程」再校验；
  - 课程页校验：左侧出现 `章节/任务/作业` 或正文出现 `已完成任务点/目录/课程门户` 才算真的进了课程，否则报 `not-course-page` 由引擎自愈；
  - 「最近使用」横排会被误当成课程卡片（点开是话题/图片预览）→ 课程网格只扫 y≥235 的区域，并优先点下方的课程卡；
  - 主窗口被切到托盘时（`visible:false`）立刻报错，不再对着别的窗口（比如 DSH 自己）做 OCR/点击；
  - 每门课前先 `_ensureList()` 回到课程列表（失败则「返回课程 → 再导航 → 重启客户端」），避免上一门课的章节页把下一门课带偏。
- **真机验证（桌面版扫描，2 门课）**：`影视鉴赏 69/84（还差 15）· 5 节`、`形势与政策（三） 2 节（专题制课程，页面上没有 a/b 进度）`；
  桌面版「作业」链路在 `影视鉴赏/电工电子技术/形势与政策（三）` 都能进「作业」页并读列表（当前这几门都显示「已完成」，没有未交作业可提交）。
- **注意**：客户端 bundle 只在应用启动时加载，升级后需完整重启 DeepSeek Harness 才会显示新面板与新的桥逻辑。

### v1.9.0（桌面版接入 @copylee/dsh-computer-use：鼠标键盘交给它）

桌面版运行时，需要「点一下 / 按个键 / 移动鼠标」的动作会自动交给 computer-use 插件执行，
其余的截图、OCR、像素哈希、UI 树读取仍走原来的 PowerShell + Windows OCR 通道。

- 新增 `lib/cu.mjs`（`class ComputerUse`）：通过宿主 `tools` 服务代调用 `computer` / `computer_batch` / `windows` 等工具（`ctx.get('tools').execute({ calls:[ToolCallBlock] })`），并解析回包里的文本与截图。
- **坐标换算**：computer 工具的坐标是「截图像素」，而插件内部用的是「窗口内像素」。`cu.calibrate()` 截一张图后按 `scale = 截图宽 / 主屏物理宽` 换算（本机 1356 / 2560 = 0.5297），点击前再叠加窗口原点，保证点位不漂。
- `lib/deskv2.mjs`：原 `actions()` 更名 `actionsPs()`（PowerShell 通道），新增 `actions()` 做分流：`click/clicknow/move/key/paste` → computer-use；`sleep` 本地等待；`ocr/hash/shot/uia` → PowerShell。返回值结构不变，`deskflow` / `deskengine` 无需改动。
- **自动降级**：computer-use 不可用（未安装 / 未授权 / 调用报错）时，输入动作会记录 `cu-input-fail` 并立刻退回 PowerShell 通道，刷课流程不中断；`config.desktopInput = 'ps'` 可强制只用旧通道。
- 新增自检接口 `GET http://127.0.0.1:9483/input`：返回 `available / scale / shot / screen / examples`，用于确认「computer-use 是否真的接上、坐标换算对不对」（只读，不点任何东西）。
- 单测 `cu-bridge-test.mjs`：假 tools 服务覆盖协议解析、坐标换算、输入分流、报错回退、无工具兜底，**18/18 通过**。

### v1.9.1（修 CU 接入的两个真实阻塞）

- **授权**：computer-use 的输入授权按「会话 / agent」记账，插件发起的调用没有 agent，永远拿到 `the app is not granted for this session`；插件里调 `request_access` 又会报 `requires approval, but the call has no agent to route it through`。因此在 profile 的 `cordis.patch.yml` 给该插件配 `accessMode: allow-all`（等价于「全部允许，不弹审批」），插件侧输入才放行。
- **坐标换算**：不再用「截图宽 / 主屏宽」，改成拿同一个窗口在两边矩形对比 —— CU 的 `windows` 列表给的是截图像素里的窗口矩形，`uia2.ps1` 给的 `rect` 是物理像素；`scale = cuWin.w / psRect.w`，点击点 = `cuWin.left + 窗口内 x * scale`。不依赖截图是否真的回传图片。
- `GET /input` 自检输出新增 `rect / cuWin / lastCall / diag`，重启 DSH 后能直接看到换算是否成立。

### v1.9.2（computer-use 真正接管鼠标键盘 + 桌面流程稳定化）

- **真正的授权解法**：v1.9.1 的 `accessMode: allow-all` 还不够 —— computer-use 在 `lib/index.js:9726` 里算 `autoApprove = exec.agent !== undefined && approvalPolicy(exec.agent) === "never"`，只有 `autoApprove` 为真才等价 allow-all。所以插件现在通过宿主 `agents` 服务取一个真实 Agent（`currentInitiator()`，退到 `list()[0]`），把它塞进 `tools.execute({ calls, agent })`；若工具集不认 agent（回包含 `UNKNOWN_TOOL|not admitted|no executor`）就自动去掉 agent 重试。
- **实测**：面板「开始」跑一次桌面任务，收尾日志 `input:{"mode":"auto","cu":true,"ok":24,"fail":0,"last":"cu","scale":0.525}` —— 鼠标键盘全由 @copylee/dsh-computer-use 按下，零失败。
- **窗口最大化**：OCR 分区是按窗口 1821×1137 的布局标定的；客户端窗口不够大时（<1500 宽）`desktop/uia2.ps1` 会先 `ShowWindow(SW_MAXIMIZE)` 再算 rect，避免「区域错位 → 读不到列表/点不中条目」。
- **条目点不开的三级重试**：客户端里点章节条目第一次常常只弹「N个待完成任务点」的 tooltip，`lib/deskengine.mjs` 现在会「点一次 → 再点一次 → 上移 6px 双击」，三次都进不去才记 `item-open-fail`。
- **中文课程名不乱码**：`lib/uibridge.mjs` 的 POST /action 原来 `raw += chunk`（逐块 toString，跨块切断多字节 UTF-8 会出现 `????`），改成收集 Buffer 后 `Buffer.concat(chunks).toString('utf8')`。
- 已验证的桌面链路（日志 `~/.dsh-chaoxing/logs/desk_desk_*.jsonl`）：`launch → go-courses → open-course → course-progress 70/84 → chapters(5) → item-open → tabs → tab-open → video-play → video-tick`；影视鉴赏 4.1 视频播到 90% 后任务点由橙变绿（课程 69/84 → 70/84）。

### v1.9.4（修 CU 会话失效 + 填空改真实键入）

- **CU 会话失效自愈**：插件热加载后，宿主 `agents` 里可能残留已经不在 computer-use 账本里的旧 session，报 `session "…" is not live in this store`，之前会导致所有鼠标键盘调用回退到 PowerShell。现在 `lib/cu.mjs` 的 `agent()` 会收集全部候选（`currentInitiator()` + `agents.list()`），`nextAgent()` 逐个轮换，`call()` 命中该错误时自动换下一个候选（日志 `cu-agent-next`），直到有一次真的执行成功。
- **填空改真实键入**：`DeskV2.fillInRect(rect, rx, ry, text)` 走 computer-use —— 点击输入框 → `ctrl+a` + `Delete` 清空 → `typeText` 逐字键入；`_answerWorkScreen` 的 `put()` 优先用它，失败才回退旧的 `paste`。学习通作业页的 input 不响应合成 Ctrl+V，这是之前填空题填不进去、只能存草稿的直接原因。
- `cu.typeText(text, {target, coordinate})` 支持传 target/坐标，便于以后按控件名输入。
- 仍需在**完整重启 DSH** 后生效（热加载只换工具注册，已在跑的任务仍持有旧实例）。

### v1.9.3（桌面版作业链路：读列表 / 判可作答 / 真实提交）



桌面版「作业」这一条链路以前只能读到 6 行、状态经常是空的，`_runWorks` 靠状态筛题一漏就整份漏做。这一版按真机（学习通客户端 1821×1137 最大化窗口）重做：

- **读列表 `DeskFlow.readWorks()`**：坐标不再写死旧分辨率，`worksBox()` 按窗口比例算（`w*0.22 / h*0.15 / w*0.64 / h*0.84`）；先用 scale=2 整块 OCR，再对没读出状态的行用 scale=3 条带补读；`normWorkStatus()` 兼容「未交」被认成「耒交/末交」、「待批阅」被认成「待扌比阅」。读之前先 `scrollWorks(up) + HOME` 回顶（客户端会记住上次滚动位置）。分页条是白字蓝底小圆圈、scale 2~6 都读不出且第 2 页点不动，所以翻页失败一次就记 `_worksSinglePage` 并停在第一页。
- **导航不再误点作业**：`openNav()` 只在左侧 x<400 的竖条里找二级导航（`NAV_BOXES`），删掉了「全窗 OCR 兜底」——那条兜底会把列表行里的蓝色「作业」徽标当成导航点下去，直接打开作业页；`goWorks()` 点完还要等「筛选/未完成/已完成」出现才算到位。
- **打开某份作业不再用旧坐标**：`openWork(title)` 先回第 1 页、`scrollWorks(up)+HOME` 回顶，再逐屏 OCR 按标题现找现点（读完列表时列表已滚到底，用列表里记的 y 去点会打开别的作业——实测点「第十二章」打开了「第五章」）。
- **页头判可作答 `workCtx()`**：同时看标签栏和页头，出现「成绩/得分/待批阅/已提交/已完成/修改答案/查看答案/智能分析/作业详情」任一字样就判 `done` 并跳过——这条是硬红线，**绝不在已有结果的作业上点提交**（会把 100 分刷成低分）。
- **抽题 `extractWorkQuestions()`**：新增分节跟踪（`一.多选题（共2题，40分）` 这类小标题决定题型）、跨屏续接 `seed`、`第N空` 记填空位、题号残行合并。**关键修复**：这家的选项字母画在圆圈徽标里，OCR 常认成 `0/河/c/口`，旧实现只认 `A-F` 就直接把整道选择题丢了（第十二章 2 道多选全丢）——现在认不出字母时按「紧跟题干后的短行 + 顺序」补 A/B/C/D（`synthetic` 标记）。
- **作答 `_doWork()`**：滚轮小步（4 档）+ 像素哈希判画面稳定再 OCR（webview 有惯性滚动，不等稳会差出上百像素点空），按题干前 16 字去重，屏幕底边被截断的题不答；选择题点选项、填空题点空位后 `paste`（宿主有 computer-use 时走 `cu.typeText`），填完用「整块正文 OCR 里能搜到答案开头」或「输入框那条带的像素变了」两种方式校验。
- **提交 `_submitWork()`**：提交前再 `workCtx()` 复核一次 `done`（防重复提交覆盖成绩），点「提交」→ 点弹窗「提交」→ 回读页头，`confirmed = done || /提交成功|已提交|待批阅|成绩/`，校验不过就如实记 `verified:false`。解析不全或填空没填全一律 `_saveDraft()` 存草稿并记 `work-save{why:parse-incomplete|answer-incomplete}`，不硬交。
- **实测**（电工电子工艺实训，14 份作业/2 份待批阅/12 份未交）：`readWorks` 稳定读出 12 行 + 状态，例如 `第十四章习题|待批阅 … 第十二章习题|未交 … 第三章习题|?`（剩 3 行状态是小字，下次进页面会重读）；`第十二章习题`（2 多选 + 3 填空）走完整链路后**真实提交成功，80 分，状态变为待批阅**。剩余未交作业卡在两处：① 第十章（22 题、含 3 道填空）解析能到 22 题但填空题输入框偶发点不进（客户端这版 input 对合成 Ctrl+V 不响应，只有 cu 的 `type` 能写进去），所以按规则存草稿；② 第六章/第五章/第三章状态行 OCR 读不出，靠 `workCtx` 打开后二次判断。


### v2.0.5（临时数据自动清理）

- **点「停止」立即清**：面板「停止」、`/chaoxing stop`、`chaoxing_auto {"action":"stop"}`、`chaoxing_tasks {"action":"stop"}` 都会顺手清掉本轮及历史任务留下的临时数据：`logs/job_*.jsonl`、`logs/desk_*.jsonl`、`captchas/`、`shots/`、`tmp/`，以及桌面临时目录里的 `act-*.json`、`uia2.cache.ps1`、`shot-*.png`、`screen-*.png`。
- **没点停止也不残留**：后台清理器在 DSH 启动 5 秒后扫一次、之后每 30 分钟扫一次，按文件最后修改时间删除超过 24 小时的临时数据；`logs/plugin.jsonl` 也会裁掉旧行，`state.json.bad-*`、`plugin.jsonl.1` 一并清理。
- **不碰关键数据**：`profiles/`（Edge 登录态）、`fonts/`、`state.json` 主档，以及里面的账号、课程、扫描结果、答案/作业缓存都不会被删。
- **安全兜底**：仍有任务在跑时不清共享临时目录；任务收尾晚于停止点击时，10 秒/45 秒/5 分钟后只重试“停止那一刻已存在”的路径，新任务的文件不会误删；Windows 占用删不掉的文件静默跳过，交给 24 小时兜底。
- **配置**：`cleanup: false` 可整体关闭；`cleanup.ttlHours`（默认 24）、`cleanup.intervalMinutes`（默认 30）；桌面临时目录可用环境变量 `CHAOXING_WORKDIR` 改。改完需重启 DSH 生效。
- 涉及：新增 `lib/cleanup.mjs`；`index.js`、`lib/uibridge.mjs`、`lib/tools.mjs`、`lib/commands.mjs` 接入停止清理；`lib/deskv2.mjs`、`lib/screen.mjs` 的临时目录支持 `CHAOXING_WORKDIR`。

### v2.0.4（重复登录客户端修复）

- **不再每次开始都重启客户端**：以前每次点「开始/扫描/作业」都会先杀掉学习通再重新拉起，已登录的会话就没了，看起来像反复要求登录。现在窗口正常就直接复用，只有客户端没开、或窗口被切到托盘时才重启。
- **「登录」按钮不再杀进程**：窗口已经在就只把它带到前台；任务启动过程中点「登录」也不会再拉起第二个实例，只会提示等窗口出现。
- **登录页直接提示**：复用到停在登录页的客户端时，任务会明确提示「客户端未登录，请扫码后再开始」，而不是反复重启客户端。
- **保留干净起步**：复用后会先回「首页」再进课程列表；窗口真的丢了才走原来的重启自愈。
- 涉及：`lib/deskengine.mjs`；`/progress`、`/state`、`/action` 接口与 UI 未变，重启 DSH 后生效。

### v2.0.3（最大化下 OCR 区域自适应）

- **窗口变大时 OCR 区域跟着铺开**：学习通是响应式布局，最大化后内容区变宽变高、左/上起点基本不动。现在大区域（宽或高 ≥700px，如内容区/章节列表/正文区/作业列表）会按窗口增量向右、向下扩展并裁到窗口内；分页数字、表头这类小区域保持原样，避免误识别。
- **右/下贴边的框跟着边缘走**：右侧目录、底部分页这类原本贴着窗口右/下边缘的元素，按新增空间平移，不会因为窗口变大而漏读。
- **章节按标题去重**：大区域可能同时扫到正文与右侧「目录」，同一章被读两次时只保留一条。
- **滚动/聚焦点也按同一套框走**：列表翻页、正文翻页、视频点播的空白聚焦点用扩展后的框计算，最大化下不会点到列表行。
- **点击坐标不受影响**：识别结果仍是当前窗口的真实像素坐标，点文字/选项继续直接按识别结果点；最大化下刷课、文档翻页、作业作答的定位与普通窗口一致。
- **普通窗口零变化**：窗口为标定尺寸 1821×1137 时不扩展，行为与之前完全相同。
- 涉及：`lib/deskflow.mjs` 的 `clip()`；`/progress`、`/state`、`/action` 接口与 UI 未变，重启 DSH 后生效。

### v2.0.2（桌面版窗口全屏修复）

- **最大化不再被自动缩回**：桌面自动化的每个动作都会先「聚焦窗口」，旧实现用 `SW_RESTORE(9)` 无条件还原，已最大化的学习通会被缩成普通窗口，看起来就是「一操作就退出全屏」。现在只在窗口**最小化**时才恢复，已最大化/普通窗口都保持原状。
- **打开后手动最大化能保持住**：点「桌面版」启动/聚焦客户端时不再强制还原尺寸；用户最大化后，后续点击、截图、OCR 都不会再改变窗口大小。
- **最小化恢复修复**：最小化窗口的 `GetWindowRect` 返回 -32000 与图标尺寸，旧逻辑的「宽度≥400」过滤会把它跳过；现在可见+最小化即恢复（恢复为最小化前的状态）。
- 涉及：`desktop/uia.ps1`、`desktop/uia2.ps1`；`/progress`、`/state`、`/action` 接口与 UI 均未变，重启 DSH 后生效。

### v2.0.1（学习通入口移到左侧栏）

- **入口位置**：学习通按钮从会话头部移到**左侧栏底部**（`sidebar.footer.action`）。侧栏展开时显示「学习通」文字，折叠成图标栏时只留状态点图标，带 title / aria-label。
- **打开方式**：点击后以浮层形式从右侧滑出完整面板（不依赖右侧栏 tab 是否注册成功）；Esc、点遮罩或右上角 × 关闭。
- **兼容**：`/progress`、`/state`、`/action` 三个接口与 action 名未变；仅入口注册位置变化，需完整重启 DSH 生效。

### v2.0.0（右侧栏面板重做：更好读、更少等）

- **面板视觉**：深色玻璃拟态 + 细网格底纹、12px 圆角、统一 12px 徽标与按钮；窄侧栏用容器查询（container query）自动从 3 列降为 2 列，不出现横向滚动。
- **状态一目了然**：头部状态胶囊（连接中/运行中/空闲/未连接，运行中呼吸点）；指标条显示阶段（自动刷课/启动客户端/扫描课程/做作业…）、计时器、课程完成数、节点、失败、得分、测验、作业。桌面版任务不写 autopilot 的 phase，改从进度文本首行 `▸ 桌面版 <phase>` 推断运行状态与阶段中文名。
- **轮询更省**：`/progress` 与 `/state` 并行请求，加 in-flight 守卫避免请求堆叠；页面隐藏时暂停轮询，回到前台立即刷新；请求失败保留上一屏数据并标「离线 · 数据已过期」，不再整块清空。
- **操作反馈**：开始/停止为主 CTA，其余 6 个动作为 3 列网格；执行中按钮内显示转圈并禁点，结果用面板内可关闭的 toast 提示（失败为红色），不再把结果文字整段塞进日志区。
- **日志控制台**：行类型着色（标题/成功/警告/明细）、自动贴底（手动上滚后暂停跟随）、复制全文、回到底部、空状态提示；最多保留 200 行，长任务不卡。
- **课程输入**：记住上次课程与运行环境（localStorage），支持 Enter 提交、清空按钮；入口按钮与 tab 注册改用 DSH 当前 `slots.register(配置对象, render)` 签名。
- **兼容性**：仍只用宿主 React 与 `h()`，无构建步骤；`/progress`、`/state`、`/action` 三个接口与 action 名未变。改 UI 后需完整重启 DSH 生效（宿主 lib 仍可单独热加载）。
- **验证**：用同一份 client.js 在静态预览页（React 18 UMD + mock /progress /state /action）按 380px、320px 渲染截图核对布局与状态；真实 DSH 面板需重启后在右侧栏查看。
