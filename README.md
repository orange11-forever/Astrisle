<img src="docs/assets/astrisle-logo.svg" alt="Astrisle 星岛工作室 Logo" width="96" height="96" />

# Astrisle · 星岛工作室

把真实项目交给伙伴，在一座可以走进的工作室里观察、决策和验收。

[![Electron](https://img.shields.io/badge/Electron-47848F?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-20232A?style=flat-square&logo=react&logoColor=61DAFB)](https://react.dev/)
[![Three.js](https://img.shields.io/badge/Three.js-000000?style=flat-square&logo=threedotjs&logoColor=white)](https://threejs.org/)
[![Node.js](https://img.shields.io/badge/Node.js-417E38?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![SQLite](https://img.shields.io/badge/SQLite-003B57?style=flat-square&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Python](https://img.shields.io/badge/Python-3776AB?style=flat-square&logo=python&logoColor=white)](https://www.python.org/)
[![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![pnpm](https://img.shields.io/badge/pnpm-4A4A4A?style=flat-square&logo=pnpm&logoColor=F69220)](https://pnpm.io/)
[![Vitest](https://img.shields.io/badge/Vitest-6E9F18?style=flat-square&logo=vitest&logoColor=white)](https://vitest.dev/)

Astrisle 是一个面向 Windows 的多 Agent 桌面工作台。伙伴可以从零创建项目、修改代码、撰写报告和演示稿，并通过分工、交接、复核与返工推进委托。3D 场景呈现协作关系，工作面板提供文件、证据、权限和进度。

**Windows 开发预览。** [下载 v0.1.0-dev.1](https://github.com/orange11-forever/Astrisle/releases/tag/v0.1.0-dev.1) 可体验星海工作台、内置蓝发女仆和 Office 文档转换。要使用 [26A 点名指派](#点名指派)，请按[本地启动](#本地启动)运行当前源码。已发布的预览包尚未包含点名功能及返工等待、源稿交接和同路径重复登记的修复。

[后续开发计划](#后续开发计划) · [第 23.5 阶段真实模型复验](docs/validation/2026-12-19-stage23-5-deepseek.md) · [配置伙伴技能](#配置伙伴技能) · [交付到 Git 分支](#交付到-git-分支) · [订阅新闻日报](#订阅新闻日报)

第二至第五阶段已由 [PR #2：任务续跑、运行时保护与星岛角色配置](https://github.com/orange11-forever/Astrisle/pull/2) 合并。第六、七阶段已由 [PR #3：Windows 进程监督、岛屿散步与验收庆祝](https://github.com/orange11-forever/Astrisle/pull/3) 合并。自由视角和角色休闲见[第八阶段](docs/development/stage-8.md)，模型实测与角色导入见[第九阶段](docs/development/stage-9.md)，Windows 原项目写回与恢复见[第十阶段](docs/development/stage-10.md)。

第十九阶段的公网验收用 `pptx` 找到 7 个候选仓库，从 `anthropics/skills` 下载并校验了 28,365 字节的技能指南。Git 分支交付另在隔离的本地裸仓库中实测，覆盖取消推送、重启后核查和重试。[第十九阶段验收记录](docs/development/stage-19.md) · [此前的日报实机验收](docs/validation/2026-11-24-deepseek-flash.md)

![主岛南岸的木栈桥通往潮池外岛与航标灯，蓝发伙伴在岛上活动](docs/development/screenshots/stage-17-coast.png)

三张图均取自实际 Electron 桌面，加载了本机配置的蓝发女仆模型。

| 温室育苗区 | 花港制帆巷与码头 |
|---|---|
| ![玻璃花房外的育苗露台和扦插床](docs/development/screenshots/stage-17-nursery.png) | ![制帆棚、晒帆架、木码头与系泊小艇](docs/development/screenshots/stage-17-harbor-lane.png) |

应用内置默认角色为蓝发女仆模型（`apps/client/public/models/default-maid.glb`），异常时自动回退至程序化角色；用户仍可在「工作室设置」中为每位伙伴导入自己的模型或随时恢复默认。

## 当前实现

| 模块 | 当前内容 |
|---|---|
| 桌面 | Electron 窗口与托盘、严格 CSP 策略、受限 preload 桥接、开发/打包资源路径解耦、独立 Node 运行时、系统加密的 API 密钥存储 |
| 工作空间 | 创建或导入项目、独立工作副本、文件基线、候选整合、导出到新目录；已验收新增/修改的 Windows 写回、备份、核查与恢复 |
| 委托与协作 | [点名负责人](#点名指派)或由工作室分工、按岛暂存草稿、提交防重、动态任务图、多输入整单原子交接、独立复核与返工、SQLite 持久化、动作回执与重启续接、运行时独占与调用代次校验 |
| 模型适配 | OpenAI-compatible Chat Completions、OpenAI Responses、Anthropic Messages、Gemini generateContent 四种协议 |
| 工作工具 | 文件检索/读取/写入/局部修改、明确授权的本机进程、Windows Job 进程树停止确认、联网检索和按域名授权且拦截私网解析的网页读取 |
| 成果审阅 | 历史版本、逐行差异、版本复核证据、定向返工和受影响成果重建 |
| 源稿发布 | Markdown 生成 Word 或 PowerPoint，CSV/TSV 生成 Excel。成品绑定源稿版本，支持结构回读与数据表独立数值核对 |
| 前端 | 全屏 3D 星岛与随昼夜呼应的悬浮磨砂 HUD、可拖拽调宽／宽屏切换工作面板、任务原地展开与结构化证据卡、多栏 2D 工作台、360° 环绕与平移、花园星岛、自动坐椅／喝茶／荡秋千、岛上天气与雨天避雨、散步与工位寻路、群岛管理、角色特写、主舞台底栏卡点一键直达、静态图元复用池、验收彩纸礼炮、按需渲染和减少动效 |
| 角色配置 | GLB／自包含 glTF、3MF、STL、OBJ、FBX 导入，伴随资源复制、独立解析检查、自动居中与尺寸归一化、四方向调整、跨岛屿保存与资源共享 |
| 伙伴对话 | 3D 姓名牌和 2D 工作面板入口、按委托及伙伴区分的追问记录、任务与确切成果版本及复核证据的引用 |
| 日报邮箱 | 每座岛独立订阅新闻，按本地时间自动收集 RSS／Atom 来源、整理与复核摘要，在邮箱按日期阅读和打开原文 |
| 运行预算 | 累计模型步数与活动时间、暂停后调整总额度、并发调用限额、预算恢复和返工续接 |

模型适配器已有协议测试，DeepSeek 的实际任务记录见第九阶段；这不代表所有厂商、模型和第三方兼容端点都已实测。兼容服务须支持工具调用，并填写其实际基础地址与模型名称。

## 本地启动

当前开发和验证环境是 Windows x64、Node.js 22.22、Python 3.12 和 pnpm 11.21。Node 至少需要 22.13，以提供本项目使用的 `node:sqlite`；Node 22 下出现 SQLite experimental 提示是已知现象。

Windows 进程监督和写回要求 Windows 10+ x64。测试和桌面构建会用系统 .NET Framework 4.x 的 C# 编译器生成 `dist/helpers/process-supervisor.exe` 和 `safe-apply.exe`；缺少编译器会使构建失败。原项目写回还要求本机固定 NTFS 磁盘，辅助程序缺失时保持不可用。

先准备 Node.js、Python、pnpm 和 Git，在 PowerShell 中执行：

```powershell
git clone https://github.com/orange11-forever/Astrisle.git
cd Astrisle

pnpm.cmd install --frozen-lockfile --ignore-scripts --store-dir .pnpm-store
node node_modules/esbuild/install.js
node node_modules/electron/install.js

python -m venv .venv
.venv\Scripts\python.exe -m pip install -r workers\office\requirements.txt

pnpm.cmd build
pnpm.cmd start
```

PowerShell 下使用 `.cmd`，避免系统禁用 `.ps1` 时无法启动 pnpm。依赖脚本在安装时关闭，再明确执行 esbuild 和 Electron 的安装器。项目 `.venv` 中的 Office 转换器已升级为纯 Python 渲染引擎（基于 `python-docx`、`python-pptx`、`openpyxl` 与 `Pillow`，无需 `pypandoc_binary` 或外部 Pandoc，嵌入式打包体积减少约 220 MB）。已有工作区更新到本阶段后，再运行一次上面的 `pip install -r workers\office\requirements.txt`，然后重启桌面应用；打包流程见[第二十二阶段打包与候选验收](docs/development/stage-22-packaging.md)。

Electron 下载较慢时，可仅在当前 PowerShell 会话设置镜像后重试安装器：

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
node node_modules/electron/install.js
```

开发模式：

```powershell
pnpm.cmd dev
```

此命令构建桌面进程、启动 Vite 和 Electron。前端支持热更新；修改桌面或运行时代码后需重启开发命令。单独访问 Vite 页面会标明“浏览器预览（内置角色）”。

**演示当前角色**时运行 `pnpm.cmd demo`。演示入口从正常桌面数据目录读取角色配置，只复制引用到的模型到临时演示空间。启动器核对模型文件哈希，等 Electron 画布实际绘制出配置中的角色后再显示窗口。日常使用 `pnpm.cmd start` 打开原工作区。

## 开始工作

1. 在设置中选择 API 协议，填写基础地址、模型名称和密钥，保存并测试连接。密钥不应写进项目文件或聊天。
2. 创建并命名岛屿，或导入已有项目。**一座岛屿对应一个工作空间**；可从 3D 群岛总览切换进入不同岛屿。创建岛屿不需要模型密钥，导入产生独立副本，原项目不会因此被修改。
3. 创建委托，选择[负责人或工作室分工](#点名指派)，填写目标、验收要求和授权范围。默认不授予本机程序执行和网络访问。
4. 从伙伴、任务与证据面板查看实际执行，回复必要的问题；遇到待回复事项、待验收成果或委托暂停时，也可从主舞台底部状态栏直接打开对应面板。查看具体产物后可分项接受和导出。
5. 导入项目的全部当前成果验收后，可在“成果与验收”预览写回。核对原目录和文件内容，再通过系统确认应用。中断时从“写回记录”核查并准备恢复；后续外部修改或无法判定的部分字节不会被备份自动覆盖。

**审阅和返工。** 在“成果与验收”展开一份成果的“版本历史”，选择“对比版本”查看增删行。需要调整时，在可返工的当前版本上填写要求。对已有关联源稿的成品，可直接回到源稿提出修改，再检查新版对应的独立复核记录。

复核伙伴退回初稿后，原作者需要重新发布被退回的文件，普通返工还可以补交遗漏文件。排队中的下游任务会等待返工结果，已经用过旧稿的下游工作会在新副本中重新执行。查看新版时，可沿版本历史回到初稿，核对两次复核各自对应的版本。

**文件归属与交接。** 计划可以把已知输出文件分给不同任务。源稿交给下游时，工作室会固定具体版本。下游沿用内容相同的已固定文件时，原作者和版本号不变。渲染者只需发布自己生成的成品。另一项任务尝试覆盖同一路径时，工作室会拦截冲突。

如果旧委托中同一路径已有多份当前成果，仍可查看各个版本。工作室会阻止验收或返工该路径以及导出整个项目，其他无冲突成果仍可单独验收。升级后会为符合条件、尚未开始的旧任务补齐源稿依赖，已执行过的任务保留原记录。

**生成交付文件。** 预览 `.md` 或 `.markdown` 成果，选择“生成 Word”或“生成 PPTX”。演示稿用 `##` 标题分隔幻灯片。同样地，预览 `.csv` 或 `.tsv` 后可选择“生成 XLSX”。保存窗口使用你刚选定的那一版，可直接从历史版本出一份副本。

右下角的视角选择器可以切换工作室全景、花港街景、制帆巷与码头、温室花园、温室育苗区、温室内景、潮池外岛、观星台或角色特写。各区支持环绕和缩放，“回到全景”恢复工作室视角。空闲伙伴会去温室照看幼苗，也会到潮池和码头停留；接到任务后沿可行走的路线返岗。工具说明在指向模型或使用键盘聚焦时显示，点击模型或触屏点按可直接打开面板。

全景支持拖动 360° 环绕、右键拖动平移和滚轮缩放；触屏使用单指环绕、双指平移缩放。可以从近俯视到接近水平观察，镜头保持在地面上方；平移目标限制在岛屿范围。“固定镜头”同时锁定旋转、平移和缩放，调整窗口大小不会重置已经选好的视角。

打开 **工作室设置 → 角色外观与名称 → 添加伙伴**，输入名字，点击 **创建伙伴**。伙伴会以默认外观加入各座岛屿。点击 **导入模型** 可以替换外观，随后可调整朝向。模型保存在应用自己的数据目录，移动原文件后仍可使用。

每份委托在提交时保存当时的伙伴名单。在 **伙伴与任务** 可看分工，在 **成果与验收** 可看每个版本的作者和复核人。改名或更换模型后，历史记录仍指向同一位伙伴。

当前接受 GLB、自包含 glTF 2、3MF、STL、OBJ 和 FBX，源文件及伴随资源合计须在 100 MB、模型在 200 万三角面以内。OBJ 的 MTL/贴图和 FBX 的外部贴图应放在模型目录或其子目录中；程序复制所需资源，缺失或不支持的材质会明确报错。GLB/glTF 的资源仍须内嵌，暂不支持 Draco、Meshopt、KTX2 等外部解码器。具体格式范围见[模型导入说明](docs/development/character-model-import.md)。

带有可用骨骼和动画的文件保留已有剪辑。STL 通常只有几何形状，OBJ/3MF 不提供角色动画；合适的静态直立双足模型会在显示时适配基础骨骼和步态，原始文件保持不变。复杂姿态和服饰不保证适配，这不是通用自动绑骨或制作级动画重定向。

伙伴空闲时会沿岛上步道散步，自动走向长椅、茶席和秋千，落座、活动、起身后继续散步。每处设施一次由一位角色使用；下一处被占用时继续散步等待，保证活动轮换。有任务或交接时优先结束休闲并返回工作位置。全部自动发生，无需手动选择动作。特写保持静止；减少动效会关闭自动移动和休闲循环，也会响应运行中的系统偏好变化。委托全部验收后自动放一次彩纸礼炮，也可点击“庆祝一下”重播；部分接受和取消不触发，减少动效与 2D 模式只显示完成提示。

默认角色和能适配程序化关节、定位手部的静态双足模型支持休闲动作。长裙模型采用保守的椅面接触与端杯姿态，不模拟布料折叠；外观及手部推断仍依赖模型比例、网格和材质。带原生骨骼／动画或无法适配的模型保留现有显示和剪辑，不强行套用落座姿态。

相同模型只解析一次并共享几何、材质和贴图。“工作室设置 → 岛屿与场景”可选择清晰或均衡画质。默认清晰档以 1.5 倍分辨率绘制，并提高斜向贴图采样质量；均衡档使用 1 倍分辨率。两档都将画布限制在约 400 万像素以内，避免大窗口过度增加绘制成本。

默认环境动画最多请求 30 帧/秒；减少动作时，静止场景不持续绘制；失焦或隐藏时停止环境帧调度，交互和业务状态更新仍可请求刷新。性能优化和后续画质对比见[第三阶段](docs/development/stage-3.md)和[第四阶段记录](docs/development/stage-4.md)。

内置默认角色模型为 `apps/client/public/models/default-maid.glb`（各角色共享 GPU 缓存），程序化角色 `apps/client/src/characters/blue-whale-girl.ts` 保留作为加载回退项；用户自行导入的模型保存在本机数据目录，不随源码仓库分发。

退出再打开应用后，运行时会读取已保存的动作记录和当前任务文件。尚未确认结果的写入保持待核查；保存明确的核查结论后才能继续，旧调用不会自动重放。普通输入或审批仍须单独回答。

同一数据目录只允许一个运行时持有占用权。两个实例同时启动时，最先在 `runtime-owner.sqlite` 取得写入权的实例继续启动，另一个在迁移或恢复项目状态前收到占用提示。读取锁库不会占用写入权。正常退出会等待已受理的命令和在途任务结束，进程异常退出后由系统释放锁。卡住但仍存活的进程不会因超时被抢占，须确认原进程已经停止再重新打开。升级前也应退出旧版本。`runtime-owner.sqlite` 是持久数据的一部分，不要通过删除它来解除占用。每次启动分配新的运行代次，旧代次或重复的调用结果不能覆盖已有回执。

“目标与计划 → 工作预算”显示已用步数、运行时间与返工次数。暂停后可调整总额度，再单独点击“继续”；保存预算不自动恢复工作，也不清除待答审批。规划和执行请求都计步，失败请求也消耗额度；暂停和离线时间不计入活动时间。活动时间每秒及状态变化时保存，异常退出可能丢失尚未保存的计时间隔；旧版本未记录的历史时间不能补算。预算限制新请求的派发，已经发出的请求可完成本轮动作并保存结果。

**本机程序执行属于可信宿主模式，不是安全沙箱。** 允许后，程序可能访问宿主文件和网络；文件工具、网页工具的作用域不能限制任意子程序。当前版本只适合明确授权的可信项目。

Windows 下，进程工具和源稿转换器从创建时就属于受监督的 Job。取消、超时、输出超限或主进程退出会清理剩余普通后代，活动进程数归零才确认停止。监督程序崩溃或回执丢失时保留未知结果。停止进程不会回滚已发生的文件或网络操作，也不限制外部服务代理的工作。

关闭窗口会进入托盘，工作运行时继续存在；从托盘选择“退出 Astrisle”才执行关闭流程。开发数据位于 `.astrisle-dev/`，其中包括项目副本、SQLite 状态、产物、加密配置、`characters.json` 和 `character-assets/`，已从 Git 忽略。不要把该目录当成可随意删除的构建缓存。

## 去观星台看夜空

在仓库根目录运行 `pnpm.cmd demo --observatory`，可直接打开观星台夜景。演示使用当前配置的角色，天色设置保存在临时演示工作区。关闭窗口即可退出。

选择「观星台」，或点主岛栈道尽头的望远镜，镜头会沿木栈道抵达平台。拖动视野可以抬头看星，也可以转身看岛。启用减少动效时会直接到达。

默认天色跟随电脑的本地时间。清晨和傍晚光线逐渐变化，入夜后亮起栈道灯，银河尘带和暗星浮现。想随时看夜景，可以在观星台标题下选择「夜晚」。「工作室设置 → 岛上天色」也能在白昼、黄昏、夜晚和自动之间切换。天色偏好保存在本机。

**岛上天气与避雨。** 在观星台标题下或「工作室设置 → 岛屿与场景 → 岛上天气」可在「晴朗」「自动天气」「阵雨」和「雨后放晴」之间切换，旁边提供「静音环境雨声」开关；天气与静音偏好均保存在本机。阵雨时云层增厚、星光隐入云幕、海面起伏加深并伴随轻柔环境雨声，空闲伙伴会自动走到玻璃花房与花港屋檐下避雨；一旦有新任务或交接到达，伙伴会立即结束避雨返回工位。开启减少动效后会关闭动态雨滴与自动避雨循环，保留静态天色与云雾氛围；2D 模式不加载 3D 雨景或环境雨声，仍可在设置中调整偏好。详见[岛上天气、阵雨氛围与伙伴避雨](docs/development/stage-21-weather.md)。

![在观星台抬头，望远镜上方可见星群和银河尘带](docs/development/screenshots/stage-16-observatory.png)

## 配置伙伴技能

1. 在「工作室设置 → 角色外观与名称」找到 Mori、Luma 或自定义伙伴，展开「伙伴技能」。可以手写名称、简介和指令，也可以导入 UTF-8 的 `SKILL.md`。保存后，新委托会记录当时的伙伴配置；修改设置不会改变已经提交的委托。
2. 想让伙伴自行选技能，开启 GitHub 自动发现，选择搜索热门公共仓库后保存。此模式无需填写仓库名。也可以将某位伙伴限定在指定仓库，例如 `anthropics/skills`。两种模式均要求仓库公开、未归档且至少有 100 个 stars。新建委托时，在「权限与工作预算」中允许联网并授权 `api.github.com`。
3. 例如给 Mori 一份制作演示稿的任务。伙伴可以用 `pptx` 等公开技术关键词在 GitHub 发现热门仓库，再查找和选择实际的 `SKILL.md`。候选按 stars 排序，下载前重新核实仓库资格、固定提交、文件路径和 Git blob。任务保存所用正文，重启后继续使用同一版。在「检查与证据」中可查看启用记录。

手工技能每位伙伴最多 6 份，单份上限 48 KiB，总正文最多 72 KiB。自动发现从符合所选范围的热门公共仓库读取 Markdown 指南，单个任务最多启用 2 份。启用后，该任务可在自己的工作副本中产出成果，并可回读已固定的来源。需要运行命令或安装依赖时，应将这些步骤分配给已获得进程授权且未启用外部指南的任务。

## 交付到 Git 分支

1. 导入一个普通 Git 仓库根目录，使用无内嵌凭据的 GitHub HTTPS `origin`。桌面端使用已安装的 Git 及本机 Git Credential Manager 的现有登录。新建委托时可勾选「全部验收后，在回信匣提醒我确认 Git 推送」。
2. 完成独立复核并接受全部当前成果。在「成果与验收 → Git 分支交付」选择「预览 Git 推送」，核对远端、默认分支的基线提交、拟创建的 `astrisle/` 分支和逐文件差异。确认前可展开文本补丁。二进制文件显示变更提示。
3. 在系统窗口确认后，工作室才会创建远端功能分支。提交来自已验收的不可变版本；原项目的暂存区、本地分支和未提交改动保留原状。网络中断时可先核查远端，再用同一交付编号重试。
4. 推送成功后点击「在 GitHub 创建或查看 PR」，在 GitHub 确认创建。返回工作室选择「查询 PR 与 CI」，可查询相同仓库、分支和提交的公开 PR 以及该提交的检查结果。合并检查和私有 PR 可在 GitHub 页面查看。

首批支持新增和修改普通文件。触及文件的远端内容若已偏离导入基线，请先更新并重新导入仓库。需要 Git LFS、其他内容过滤器或工作树编码转换的路径会在预览阶段给出原因。

## 订阅新闻日报

1. 在「工作室设置」配置支持工具调用的模型。打开岛上的「日报邮箱」，也可以从 2D 面板或侧栏进入。每座岛单独设置订阅。
2. 勾选「开启每日新闻」，选择本地投递时间，按需填写新闻主题、调整订阅源并保存。默认时间为 09:00，首次开启会立即收集今天的新闻。最多可填写 8 个 RSS 或 Atom 地址，采集时只跟随获准来源的原文。初始订阅源取自[联合国中文新闻](https://news.un.org/zh/rss-feeds)和 [NASA 订阅目录](https://www.nasa.gov/rss-feeds/)。
3. 回到邮箱查看「今日投递」，从「日报历史」打开某一天。每条保留原文发布日期、摘要和链接。没有符合条件的稿件时，邮箱会说明原因。来源或模型暂时不可用时可查看状态，失败后可重试。

开启订阅时，Astrisle 为当前 Windows 用户注册对应岛屿的计划任务。关掉窗口后可在托盘继续收集；从托盘完全退出后，只要这台电脑开机且该用户已登录，Windows 就会在约定时间启动后台收集，投递完毕自动退出。已经打开工作室时会复用现有进程。电脑关机或用户注销期间错过的日期，会在恢复运行后逐期补收；历史原文仍须可取得并核实日期。

关闭某座岛的订阅会停止后续收集并移除该岛的 Windows 计划任务，已经投递的日报仍可阅读。设置和日报保存在本机。原有「回信匣」继续处理委托输入和审批。

![重新打开工作室后，日报邮箱显示 11 月 24 日已投递的 4 条新闻及第一条的出处和摘要](docs/development/screenshots/stage-18-daily-news.png)

## 联网调研

在「新建委托」写下问题和验收条件。例如，目标可以是「根据项目官网的发布说明，查明这个版本新增了什么」，验收条件写「逐条列出变化、原文地址，由另一位伙伴核对」。

1. 展开「权限与工作预算」，勾选「允许访问网络」，填入允许读取的原文域名。多个域名用英文逗号分隔，子域名需要单列。
2. 填入可用的 SearXNG 检索接口，例如自建实例的 `https://search.example.org/search`。该实例需要启用 JSON 输出，会收到搜索词，也可能将查询交给它配置的搜索引擎。留空时仍可按指定网址读取获准域名。[SearXNG 接口说明](https://docs.searxng.org/dev/search_api.html)
3. 提交后，作者从候选网页读取原文，将出处随报告版本一同交付。复核伙伴打开这份报告，再按引用地址读取原文、核对结论。「成果与验收」里可按版本查看来源和当次读取记录，即使网页后来更新，也能查回当时读到的内容。

如果原文暂时无法访问，复核伙伴可以记录「无法核实」并暂停委托。网站恢复后点击「继续」，即可对仍是当前版本的报告重新核查。

## 点名指派

进入一座岛后，即使还没有委托，也可以点击 3D 姓名牌，或在 2D 的 **当前伙伴** 中选择一人，点击 **交给她做**。用键盘聚焦姓名牌后按 Enter 也能打开详情。普通 **新建委托** 的空白草稿默认选择 **工作室分工**。提交前可在 **负责人** 中改选伙伴或切回自动分工。同名伙伴带有可区分的短 ID，用户化身不接单。

例如，选中小满，填写「核对两份销售记录，生成差额表」，再写明验收条件。核对权限与预算后点击 **提交委托**。选定的负责人优先于目标里冲突的文字分工。默认先审计划，可在 **输入与审批** 核对负责人、文件分工与复核人，再决定是否批准。修订目标后，旧计划的审批随之失效。

负责人须亲自生成至少一个符合验收条件的当前文件，并由另一位伙伴复核通过。仅做复核或转交他人文件都不算完成。缺少这项成果时，委托暂停，可在 **目标与计划** 补充要求并修订。其他已核验的文件仍可分项接受。

每座岛在当前窗口保留一份草稿。关闭表单、切岛或前往配置模型都不会提交，重新打开 **新建委托** 可继续编辑。退出应用后草稿清空。岛上有未结束的委托时可查看该单，等它结束再提交。所选伙伴已离开时需重新选择。伙伴「在其他岛工作」时仍可点名，轮到她执行的任务会排队等候。

若提交后未收到回执，请点击 **重试原请求**，系统会用相同请求号和内容核对结果，避免重复创建。

## 与伙伴对话

先在桌面端选择一份委托，点击岛上伙伴的姓名牌并选择 **询问当前工作**，或打开 **伙伴与任务 → 与某位伙伴对话**。例如，问作者「你这次交付了哪份说明？」，或问复核人「第一版为什么要修改？」。点击回答下面的引用，可以打开委托目标、任务详情、当时的文件版本或具体复核记录，再返回对话继续追问。

要让伙伴执行新的工作，点击自己某条问题旁的 **转为委托**。草稿会填入该问题和对话伙伴，使用默认权限与预算。它不会带入其他对话或旧委托的授权。补充验收条件并确认提交后才会派单。

对话使用工作室已配置的模型服务。每次提问会发送当前问题、同一伙伴最近至多四轮问答及相关工作记录摘要。回答只用于解释已有工作。对话记录按委托与伙伴持久化保存在本机 SQLite 中（单对话保留最近 50 轮），重启后可继续查阅。运行时会逐个核对引用，缺少可引用的记录时会提示资料不足。

## 验证

```powershell
pnpm.cmd typecheck
pnpm.cmd format:check
pnpm.cmd test --maxWorkers=2
pnpm.cmd test:publishing
pnpm.cmd build
pnpm.cmd test:ui
```

26A 的 [Electron 点名验收](tests/e2e/lead-assignment-desktop.spec.ts)使用隔离工作区和本地脚本模型，从 3D 和 2D 分别点名两位同名伙伴。测试会核对提交回执、实际文件作者、独立复核的版本，以及改名重启后的记录。[浏览器用例](tests/e2e/lead-assignment.spec.ts)还覆盖回执丢失、失效选择、输入纠错和跨岛工作状态。

UI 测试当前使用 Microsoft Edge；桌面测试使用真实 Electron 和独立测试数据，验证工作区、预算、角色配置、模型副本的持久化及渲染进程权限。新增场景测试覆盖实际散步、任务打断、特写切换和验收礼炮；执行器测试使用真实子进程和 SQLite 核对停止回执与重启行为。

Windows 文件写回的并发、崩溃与恢复验收见[第十阶段](docs/development/stage-10.md)。历史记录：[第一阶段](docs/development/stage-1.md)、[第二阶段](docs/development/stage-2.md)、[第三阶段](docs/development/stage-3.md)、[第四阶段](docs/development/stage-4.md)、[第五阶段](docs/development/stage-5.md)、[第六阶段](docs/development/stage-6.md)、[第七阶段](docs/development/stage-7.md)、[第八阶段](docs/development/stage-8.md)、[第九阶段](docs/development/stage-9.md)。

运行时集成测试使用本地脚本化 HTTP 模型替身，文件和数据库操作是真实的。这类测试验证协议与状态转换，不能替代真实模型能力验收。

真实模型验收用 `pnpm.cmd acceptance --list` 查看内置场景，再按[配置步骤](docs/development/stage-9.md#使用)运行。密钥支持隐藏标准输入，结果保存在独立的 `.astrisle-acceptance/`。每期检查当前成果路径是否唯一。两期办公场景另行核对每份成品引用的上游版本，以及第一期五份原件的 SHA-256。用 `pnpm.cmd acceptance --scenario-file tests/acceptance/dual-input.json --key-stdin` 可验证伙伴分别汇总订单和退款后计算净收入的流程。

2026-11-24 的 DeepSeek Flash 实测覆盖编程、连续委托、Office、联网调研、对话返工、写回恢复和公网日报。Windows 完全退出后的定时投递另有实机记录。[逐项结果与 Office 复核问题](docs/validation/2026-11-24-deepseek-flash.md)

## 已知限制

- 写回仅支持已验收的新增/修改和本机固定 NTFS 普通文件；未复核删除、UNC、重解析路径、硬链接和被占用文件会拒绝。多文件更新不保证整体原子性；歧义中断字节或后续修改需人工核查，恢复后空目录、备份与记录保留。
- 已有真实模型编程与办公样例验证，样本数量和复杂度仍有限，不能据此承诺任意开放式委托都能成功。
- 文档发布的自动化检查覆盖结构回读和数值核对。本阶段已用 PowerPoint 和 Excel 打开合成样本，核对幻灯片与单元格。Word 原生版式、复杂模板和公式引擎重算仍待进一步验收。
- 当前任务隔离采用独立文件副本与基线清单，尚未采用内部 Git worktree。已实现本机运行时独占、调用代次校验与 Windows 普通后代进程树停止确认；逐任务 worker 租约、完整恢复及长期资源控制仍需完善。上述机制不替代不可信代码隔离，也不支持跨机器共享数据目录。
- 外部模型的外观取决于文件本身；静态模型的基础步态依靠保守轮廓推断，不能代替专业绑骨、服饰权重、布料模拟或跨骨骼重定向。默认程序化角色和场景仍为开发资产。
- 3D 绘制开销已经降低，但短时后台测量不等于完整桌面性能验收；启动包体、长期内存与不同硬件仍需后续检查。
- 目前提供源码和 Windows x64 开发预览包。干净环境试装、正式签名、自动更新服务和公开发行验收仍有待完成。

完整目标和后续工作保留在设计、计划中；本阶段的运行截图与测试通过不表示全部目标已经实现。

## 后续开发计划

当前源码已实现 **26A 点名指派**。第 26 阶段还剩三个工作包，计划按下列顺序交付。

| 工作包 | 要实现的体验 | 验收重点 |
| --- | --- | --- |
| 26B 本地生活 | 伙伴按本机时间安排活动，两人相约喝茶，遇雨避雨。 | 无密钥也能运行。接单者离席，另一位继续活动，工作无需等待动画。 |
| 26C 伙伴求助 | 工作中可向另一位伙伴提问，附上已读资料或确切文件版本。 | 能追溯提问、采纳、修改和独立复核。旧版本或迟到的答复不能影响当前工作。 |
| 26D 生活对话 | 按需开启日常短对话，设置用量上限，查看或删除共同回忆。 | 默认关闭。跨岛共享额度，生活对话不携带项目资料，删除的回忆不会因迟到的回答恢复。 |

第 26 阶段整体验收还需覆盖旁观、工作打断、费用、隔离和恢复。伙伴求助与纠错需要在获得授权后，另用真实模型验证一次完整流程。

**第 27–32 阶段**是后续规划，具体范围和交付时间待各阶段确认。

| 阶段 | 下一步计划 |
| --- | --- |
| 27 协作与技能 | 允许伙伴提出有依据的局部计划调整，只改未启动的任务。逐单选择项目笔记，建设技能中心，试接一个只读 MCP 服务。 |
| 28 精细建模 | 精修茶席、温室和花港，对照同一镜头检查手与道具的接触、穿模、近景材质和远景性能。 |
| 29 工作交互 | 从伙伴或待办追溯任务依赖、卡点、返工原因和确切文件版本。工作面板可按需展开和收起。 |
| 30 实用工具 | 按委托授权浏览器只读调研，接入首个外部服务。每次读取保留来源，拒绝授权后不执行外部操作。 |
| 31 岛屿扩展 | 增加室内空间、住所、社交活动和跨日观星约定。重启后可继续或结束约定，避免重复安排。 |
| 32 综合验证 | 统一验证多岛并发、长时间运行、模型费用、帧率和异常恢复，分别记录开发版和安装版结果。 |

## 工程结构

```text
apps/client/           React 面板、Three.js/R3F 场景和动作导演
apps/desktop/          Electron、凭据存储和进程桥接
packages/contracts/   共享接口
packages/runtime/     模型、任务循环、调度与控制
packages/domain/      任务图、依赖与版本规则
packages/persistence/ SQLite 状态、回执、事件与调用记录
packages/artifacts/   不可变产物与哈希核验
packages/executor/    文件、进程、网页读取和源稿发布工具
packages/workspace/   副本、基线、整合与导出
workers/office/       Markdown、CSV 和 TSV 的原生格式转换与结构回读
workers/process/      Windows Job Object 进程监督辅助程序
workers/winfs/        Windows NTFS 原项目独占写回与恢复辅助程序
tests/                集成与桌面端到端测试
docs/                 产品设计、概念图、计划和阶段记录
```

## 设计资料与开发流程

- [原始产品与技术设计](Astrisle-设计文档.md)
- [总体规划与系统设计](docs/superpowers/specs/2026-11-11-astrisle-system-design.md)
- [场景与角色动作设计](docs/superpowers/specs/2026-11-11-astrisle-spatial-design.md)
- [完整 v0.1 开发计划](docs/superpowers/plans/2026-11-11-astrisle-v0.1.md)
- [Windows 进程监督计划](docs/superpowers/plans/2026-11-14-process-supervision.md)
- [岛屿散步与角色动作设计](docs/superpowers/specs/2026-11-14-island-life-design.md)
- [概念图生成说明](docs/concepts/astrisle-star-island-prompt.md)
- [鲸鱼角色参考、署名与使用条件](docs/concepts/blue-whale-girl-references.md)：角色视觉资产保留上游 CC BY-NC-SA 4.0 的署名、非商业与相同方式共享条件，具体范围见该文档。
- [花港小镇与跨区行走](docs/development/stage-11.md)
- [成果版本、定向返工与源稿发布](docs/development/stage-12.md)
- [温室、潮池外岛与制帆巷](docs/development/stage-17.md)
- [自动日报、Windows 唤醒与 DeepSeek Flash 实测](docs/validation/2026-11-24-deepseek-flash.md)
- [伙伴技能发现与 Git 分支交付](docs/development/stage-19.md)
- [多输入原子交接、存储减负与打包安全加固](docs/development/stage-20.md)
- [全面安全加固、性能治理、包体瘦身与发行骨架](docs/development/stage-21-optimization.md)
- [岛上天气、阵雨氛围与伙伴避雨](docs/development/stage-21-weather.md)
- [Office 纯 Python 瘦身、打包就绪与 v0.1 候选追踪](docs/development/stage-22-packaging.md)
- [第 20–22 阶段开发计划](docs/superpowers/plans/2026-11-27-v01-candidate-roadmap.md)
- [自定义工作伙伴](docs/development/modern-features-backlog.md#自定义工作伙伴)
- [用户确认的后续现代化功能](docs/development/modern-features-backlog.md)
- README Logo 沿用软件现有标志，内侧星形使用 Lucide Sparkles；[许可说明](docs/assets/LICENSE-lucide.txt)。

从 `main` 创建功能分支，在分支内实现和验证，再通过 PR 审查。各阶段的实现与验收范围可从[开发记录](docs/development/modern-features-backlog.md)查阅。
