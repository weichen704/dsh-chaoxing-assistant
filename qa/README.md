# 学习通网页版 3.0.0-rc.13 的隔离验收

从完整源码 ZIP 解压后的主目录运行。以下命令使用 PowerShell 7，目标宿主为 DeepSeek Harness 0.4.1-alpha.1。开发机使用 Node.js 26.13.1、npm 11.20.0、已安装的 Google Chrome 和宿主自带的 CLI。运行网页任务时使用 Edge。测试脚本不需要日用浏览器资料、学习通账号、OCR 或模型密钥。

## rc.13 全量验证顺序

以一份冻结源码为准。每次重试新建隔离目录，保留失败记录。下文命令为分项示例，完整验收还应执行本节全部入口。测试使用合成数据，模型接口使用本机替身。不要连接现有浏览器或真实课程。

1. 准备隔离目录后执行构建、`npm.cmd test`、`npm.cmd run test:original`、`npm.cmd run test:cache`。新增 `test/*-rc13.test.mjs` 覆盖调度、保护、状态竞争、检查点、测验、防重交与恢复。四个 `*-final-rc13.test.mjs` 集中验证章节异常、队列串联、作业回执与会话释放。
2. `npm.cmd run test:automation` 校验当前 13 项。用 `node --experimental-test-module-mocks qa/automation-rc13.mjs <rc.12.1 独立源码>` 重现旧版。卡片基准为 `npm.cmd run test:probe` 和 `node qa/card-benchmark.mjs <rc.11 独立源码>`。Python 入口见下文。
3. 分别设 `DSH_QA_EDGE=0` 和 `1`，每端在新目录对以下名称运行 `npm.cmd run test:<名称>`。依次为 dom、approval、confirm、browser、choices、editors、blanks、ueditor、vision、course、media、speed、incremental、targets。后两项覆盖分段加载、控件、分页和实际 CDP 标签释放。旧缓存对照见下文。浏览器脚本使用全新临时资料，工作目录和 TEMP 需可写。
4. 用 `npm.cmd pack --json --ignore-scripts` 输出安装清单。另起目录从源码 ZIP 解压，复制已核对的 npm 缓存到新目录，离线 ci、构建、测试、打包。比对所有源码、client.js、TGZ 字节与摘要。两端各安装到新的隔离 web 配置，执行 test:harness。
5. 用新的 PowerShell 7 进程调用 `qa/upgrade-rc13.ps1`。参数为 `-OldPackage`（rc.12.1 或 rc.11 正式包）、`-TargetPackage`（本次新 TGZ）、`-TargetSHA256`（独立核对的摘要）、`-HarnessRoot` 和 `-CaseDirectory`（未创建的绝对路径，末级匹配 qa-up13-[a-z0-9-]+）。附加 `-Edge` 使用 Edge。脚本仅在新建的 web 配置里创建合成 stopped、unknown 及未启用的旧清单。核实 applied、唯一活动实例、七工具、五状态键、冷加载、状态字节和安装文件集合。仅对测试前端刷新。rc.11 原页面可能留有额外监听。
6. 保存退出码、版本、摘要及脱敏日志。验收报告应说明浏览器、合成边界和未验证的真实场景。严禁分享授权地址、个人配置或任何状态正文。

## rc.12.1 的增补验收

在下文的独立 web 配置执行。新增的 test/sidebar-reload.test.mjs 覆盖宿主按 effect 释放、仅手动释放、重复释放、延迟注册、旧样式内容变更和摘要未完成时的退出。原有测试继续执行。测试在浏览器内只使用本地合成页面和临时资料。

在 0.4.1-alpha.1 下，test:harness 除原有断言外会切换并核对五个页面。host-session.mjs 使用本机宿主的 LlmRuntime、附件存储、内存会话和 JSONL 持久化服务，检查预览后才出现的引用与卸载后重读。host-transport.mjs 使用宿主自带的 DeepSeekAdapter，Files 接口与流式回复均由进程内模拟实现，核对附件引用、内嵌图像与截断。两个脚本都要求全新专用目录，由 dsh-live.cjs 派生，不能在日用配置执行。服务商连通性、费用与正确率不在本地验收范围内。

## 缓存测试的隔离

所有临时文件、测试主目录和宿主配置使用本次新建的临时目录。不要使用共享的项目目录或日用数据目录作为清理目标。直接调用 createCache 时应指定隔离 dataDir 或专用 taskDir。旧缓存路径只接受显式 workDir，低层函数不会自动导入进程目录、用户主目录或环境变量。未使用旧缓存时省略 workDir。宿主入口仍会按用户配置解析路径，因此隔离验收也要指定宿主的环境变量。

执行删除前核对目录真实路径、候选文件数量与字节数，超出预期就取消清单并保留记录。test/cache.test.mjs 在独立临时目录中使用 64 字节的合成目标和 18 字节的保留样本。大小用于验证范围，不代表知道任何历史文件的内容。

## 1. 准备独立目录

请新开 PowerShell，使用一个从未安装过插件的空白目录。安装开发依赖需要能命中锁文件的 npm 离线缓存。不要把缓存和宿主目录放进源码。若 npm 的默认缓存没有依赖，请预先准备好缓存并指定 NPM_CONFIG_CACHE。保留这个窗口用于第 3、4 节。

~~~powershell
$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$lab = Join-Path $env:TEMP ('cx-qa-' + [guid]::NewGuid().ToString('N'))
$env:DSH_QA_APP = 'D:\DeekSeek'  # 按实际安装目录设置
$cli = Join-Path $env:DSH_QA_APP 'resources\runtime\cli\bin\dsh.cmd'
$env:DSH_HOME = Join-Path $lab 'host'
$env:CHAOXING_DATA_DIR = Join-Path $lab '.dsh-chaoxing'
$env:CHAOXING_WORKDIR = Join-Path $lab '.dsh-chaoxing-tmp'
$env:CHAOXING_QA_PROOF = Join-Path $lab 'proof'
$env:CHAOXING_PYDEPS_AUTO = '0'
$env:NPM_CONFIG_OFFLINE = 'true'
$env:CI = '1'
$env:TEMP = $env:TMP = Join-Path $lab 'temp'
New-Item -ItemType Directory -Path $env:TEMP | Out-Null
$env:DSH_QA_PROFILE = 'web'
$env:PNPM_CONFIG_OFFLINE = 'true'
$stage = Join-Path $lab 'stage'
New-Item -ItemType Directory -Path $env:DSH_HOME,$env:CHAOXING_DATA_DIR,$env:CHAOXING_WORKDIR,$env:CHAOXING_QA_PROOF,$stage | Out-Null
Remove-Item Env:NODE_PATH -ErrorAction SilentlyContinue
& $cli --version
if ($LASTEXITCODE) { throw 'CLI 不可用' }
$before = (Get-FileHash .\client.js).Hash
npm.cmd ci --offline --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE) { throw '依赖安装失败' }
npm.cmd run build
if ($LASTEXITCODE) { throw '构建失败' }
if ((Get-FileHash .\client.js).Hash -ne $before) { throw '交付版前端与锁定依赖重建结果不同' }
~~~

## 2. 离线回归

在独立子进程里重定向 Node 测试的主目录。Chrome 需正常定位已安装的程序，回到父进程运行，它会创建临时浏览器资料。任何非零退出码均应停止验收，先调查失败原因。

~~~powershell
@'
$env:HOME = $env:USERPROFILE = Split-Path $env:DSH_HOME
$env:LOCALAPPDATA = Join-Path $env:HOME 'local'
$env:APPDATA = Join-Path $env:HOME 'roaming'
npm.cmd test
if ($LASTEXITCODE) { exit 1 }
npm.cmd run test:original
if ($LASTEXITCODE) { exit 1 }
npm.cmd run test:cache
exit $LASTEXITCODE
'@ | pwsh.exe -NoProfile -NonInteractive -Command -
if ($LASTEXITCODE) { throw '离线回归失败' }
npm.cmd run test:dom
if ($LASTEXITCODE) { throw '网页行为回归失败' }
npm.cmd run test:approval
if ($LASTEXITCODE) { throw '作业审核回归失败' }
npm.cmd run test:confirm
if ($LASTEXITCODE) { throw '作业弹窗与富文本复核失败' }
npm.cmd run test:editors
if ($LASTEXITCODE) { throw '编辑器专项回归失败' }
npm.cmd run test:browser
if ($LASTEXITCODE) { throw '面板回归失败' }
~~~

| 入口 | 核对内容 |
| --- | --- |
| npm test | test 下的 Node 单元测试。核对通过数、失败、取消及跳过，检查作答、队列、缓存、停止和路由 |
| test:original | original-tests/run-all.mjs 顺序执行 29 个继承的回归脚本，包含适配网页版和显式班级号后的断言 |
| test:cache | 独立生成 10,001 个可清理文件和 10,001 个未知文件。历史预览跨越 501 个已结束目录，核实仅删除目标文件。需要可写的临时目录和充足空间 |
| test:dom | work-dom.cjs 在 Chrome 载入本地 HTML。核对旧状态与延迟确认、83 题独立标签与超时恢复、列表冲突、页面关闭后的列表核实、作业、测验、重做、冲突草稿、换卷、回执、嵌套验证及网络拦截 |
| test:approval | 本地 Chrome 的网页作业审核、旧版签名、自动交卷和演练优先级。仅在虚构网页中模拟点击，程序拦截外部请求 |
| test:confirm | Chrome 本地模拟 83 道混合题、富文本格式变化、只读编辑器、同步空窗、改答、失联、人工验证和取消。页面不能发送外部请求 |
| test:browser | browser.cjs 模拟宿主和任务数据，覆盖 280、345、420、750 像素宽度及深浅主题的五页，另查 4 个矮窗口。核对逐题草稿筛选、交互和本地备份。此处的截图必须注明为模拟数据 |

### rc.12 附件、媒体与复核

1. 在隔离环境执行 npm.cmd test 和 npm.cmd run test:probe。无依赖的模拟时钟测试覆盖 39 个节点共 117 次访问。可用 node qa/card-benchmark.mjs <解压的独立rc.11根目录> 加入基线比较。不得传入日用目录。
2. npm.cmd run test:media 使用本地路由模拟嵌套框架、文件、没有类型的附件、延迟通过、MathML、SVG 和缺图。npm.cmd run test:speed 使用无音轨本地媒体测试常规速度、16× 和限制。设置 DSH_QA_EDGE=1 后用 Edge 重复这两项。test:browser 包含逐题和统计界面。test:harness 增加 16× 取消、确认、恢复验证。
3. 用已带 Pillow、NumPy 的 Python 执行 python -IB -X utf8 qa/recognition.py。需要 Windows Times New Roman 字体，测试内存渲染与临时目录，禁用实际 OCR 推理。未使用真实图片或凭据。
4. test:dom 的独立模拟试卷分别初始化内存中的测试记录。同一个冲突回执场景重开合成存储，验证三种模式均不会再打开作业。不要在真实状态上执行任何测试。

5. npm.cmd run test:course 对完整节点流程运行 8 个本地合成场景，设置 DSH_QA_EDGE=1 后再测 Edge。test:media 检查翻页、滚动与深层验证。qa/recognition.py 同时调用 qa/circuit-bridge.mjs 测试 PNG 到 Python 识别、题目还原、模拟复算、拒绝不一致结果和旧缓存。需要 Node，使用 Windows Cambria 与 Times New Roman 字体。测试使用临时存储，不安装 OCR。
6. test/evidence-rc12.test.mjs 核对任务标识、帧变化、回执归属、统计、停止、范围和防重复。test/course-rc10.test.mjs 的同卡夹具随新版同步返回当前框架和相应附件。断言保留。

7. npm.cmd run test:vision 在本地合成测验和作业中走图片识别流程。指定 CHAOXING_PYTHON 为已有 Pillow、NumPy 的 Python，CHAOXING_PYDEPS_AUTO=0。模型返回由模拟服务提供。设置 DSH_QA_EDGE=1 后在 Edge 重复。
8. test/vision-rc12.test.mjs 使用专用临时文件和模拟会话测试保护。test:harness 通过 qa/host-image.mjs 在隔离配置中调用实际安装的 LocalAttachmentStore 和本插件的图片适配器。测试不接入真实模型，独立生成原图与专用测试附件，验证取消后保留、确认后只删除专用副本。禁止使用日用配置。需搭配本机 DeepSeek Harness 0.4.1-alpha.1 的完整桌面运行时。

### rc.11 选项编码和视频倍速

运行 npm.cmd run test:choices 和 npm.cmd run test:speed。对照旧版时使用 node qa/choice-dom.cjs <隔离新版根目录> <rc.10 源码根目录>。合成 25 题中 7 道错位，核对旧版 18/25，新版 25/25 和精确缓存迁移。专项脚本使用离线网页，未加载实际作业。

倍速测试从浏览器内存中生成无音轨 WebM 测试片，实测媒体时钟和墙钟比值。另用模拟播放器菜单测试档位、停机、重置和禁用。设置 DSH_QA_EDGE=1 可选 Edge。宿主验收检查 1.5× 偏好落盘及空闲状态。test/work-rc11.test.mjs 另覆盖所有四选项排列和非空答案子集。

### rc.10 课程任务回归

test/course-rc10.test.mjs 使用合成卡片、模拟时钟与离线引擎覆盖状态字段、跨课拒绝、延迟回执、停止和人工验证、同节点去重、目录部分加载、停止统计恢复、首卡为空、已交记录和复杂图片拦截。纳入 npm test，不需要登录或打开课程。

### rc.10 多空与分段大题回归

运行 npm.cmd run test:blanks。覆盖 25 题混合卷、旧版中文分号、数组答案、延迟、错位与空正文，另测 8 种读取结果，含选项迟到、换卷及无法确认的空选项。复合卷有 12 道题、28 个作答位置，覆盖 3、5、8 空、多个独立大题、带公共题干的小题组和分段作答。所有点击都在本地合成页进行。

比较旧版本时，运行 node qa/blanks-dom.cjs <隔离新版根目录> <rc.9 源码根目录>。用 rc.9 构造 25 题完整建议却无法形成提交计划的记录，再用新版验证读取、缓存复用和逐空核验。设置 DSH_QA_EDGE=1 可在隔离 Edge 验收。test:ueditor 另测同题两个上游 UEditor 实例及提示层变化。

### rc.9 编辑器专项回归

- test:editors 在离线页面依次执行 4 组对照、36 个同步和保护场景、12 个完整引擎场景。对照旧版时单独运行 node qa/editor-repro.cjs <rc.8 根目录>，验证旧版的 0/1 和 80/83。真实用户数据不参与测试。
- qa/confirm-dom.cjs 的旧模拟对象只有 getEditor 方法。本版模拟页另行公开已存在实例与 iframe 的绑定，保留原 22 个场景和断言。未暴露绑定、指向其他题目或有多重绑定时，专项测试要求阻止写入。
- 可选的 test:ueditor 使用独立的上游 [UEditor 源码](https://github.com/fex-team/ueditor/tree/c7f916690c4a3cc427860bf4b49b415a6417a8e4)。将 UE_SOURCE 环境变量设为已解压的绝对目录，需有 _examples/editor_api.js、_src 与 lang/zh-cn/zh-cn.js，再执行 npm.cmd run test:ueditor。脚本按上游顺序从本地加载源码，关闭自动保存和外部请求。此组件仅供验收，未装入插件。DSH_QA_EDGE=1 可在 Edge 运行 editor-repro、editor-safety 和 editor-upstream。
- 使用 node qa/editor-cache.cjs <rc.8 根目录> <隔离新版根目录> 在离线浏览器 中生成 4 份合成的旧版记录，核对旧跳过记录不可直接提交、签名兼容、250 题全部复用且无二次请求。
- 使用额外的工作目录保存临时文件。进入验收前将 TEMP 和 TMP 指向本轮专用目录。DSH 端口只允许回环，保持默认关闭旧桥，勿复用浏览器资料。宿主测试只操作合成缓存。

## 3. 重新打包并核对安装内容

使用新目录和实际 npm 清单。若重复验收，从第 1 节另建目录。下列命令仅供隔离配置使用，请勿在日用配置创建验收标记。

~~~powershell
$ver = (Get-Content .\package.json -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($ver -ne '3.0.0-rc.13' -or (Get-ChildItem $env:DSH_HOME -Force)) { throw '请检查源码版本和空白宿主目录' }
& $cli --profile web --dump-default-config *> $null
if ($LASTEXITCODE) { throw 'Web 配置初始化失败' }
Set-Content (Join-Path $env:DSH_HOME '.chaoxing-qa-web') $ver -Encoding ascii
$raw = npm.cmd pack --json --ignore-scripts --pack-destination $stage
if ($LASTEXITCODE) { throw '打包失败' }
$pack = @(($raw -join [Environment]::NewLine) | ConvertFrom-Json)[0]
if ($pack.name -ne 'dsh-chaoxing-assistant' -or $pack.version -ne $ver -or 'lib/stop.mjs' -notin $pack.files.path) { throw '包清单错误' }
$tgz = Join-Path $stage $pack.filename
& $cli plugin --profile web add -w $tgz --offline --ignore-scripts
if ($LASTEXITCODE) { throw '安装失败' }
$installed = Join-Path $env:DSH_HOME 'profiles\web\node_modules\dsh-chaoxing-assistant'
foreach ($f in $pack.files) {
  if ((Get-FileHash (Join-Path $root $f.path)).Hash -ne (Get-FileHash (Join-Path $installed $f.path)).Hash) { throw $f.path }
}
if ((Get-ChildItem $installed -File -Recurse -Force).Count -ne $pack.entryCount) { throw '安装文件数不符' }
Get-FileHash $tgz
~~~

## 4. 隔离宿主和真实右栏

~~~powershell
npm.cmd run test:harness
if ($LASTEXITCODE) { throw '宿主验收失败' }
$env:CHAOXING_QA_PROOF
~~~

默认使用 web 验收配置和 Chrome。已有等价的独立 rc8verify 验收配置时，可以设置 DSH_QA_PROFILE=rc8verify 指定它。DSH_QA_EDGE=1 使用 Edge 和独立的临时浏览器目录。验收要求旧桥关闭且不加载任何诊断覆盖。测试检查旧地址 404、已认证的新版任务快照 200、未认证的新版快照 401，并核对真实右栏请求和刷新操作。不要把用户使用中的配置标记为验收目录。

dsh-live.cjs 要求绝对路径、专用标记、已安装版本和关键文件一致。它使用本机 Electron 和宿主 CLI，在回环随机端口启动 Web 配置。每次创建独立的 qa-case 目录，合成未完成队列和临时文件。检查认证接口、前后端版本、旧模式拒绝、默认空闲、恢复提示、八个任务按钮、模拟作业草稿按需读取、打开审核确认并取消、修改及读回隔离账号的提交设置、平台状态和此前任务分列、草稿筛选、刷新、离线结果 42、可发现服务、开关、取消与确认清理、停止落盘、错误数和服务退出。检查截图是否裁切或包含隐私信息。不要复制或分享启动授权地址。

宿主验收仅检查恢复提示和停止状态，真正的恢复执行由模拟引擎测试覆盖。服务列表只能说明可发现性。无真实课程、交卷、付费推理或 OCR 安装测试。未确认的作业、测验及视频文档进度均需在学习通核实。验收时不要点击登录、开始、确定、刷课、作业或安装依赖，不要复用日用配置。
