# Astrisle 前端界面与交互体验全面升级设计

- **日期**：2026-12-05
- **范围**：`apps/client/src/`（视觉与样式体系、悬浮 HUD 壳层、工作面板交互、3D 工位发现性、2D 工作台、品牌标志 `docs/assets/astrisle-logo.svg`）
- **基线**：`main@1a2c179`（第 22 阶段）

---

## 1. 意图与背景

Astrisle 的后端运行时、安全边界与 3D 星岛世界已经演进至第 22 阶段，但前端 UI 仍保留早期原型形态，整体「AI 生成模板感」过重：

- 到处是默认浏览器原生控件（未修饰的 `<select>`、`<details>`、复选框、文件输入框）；
- 信息呈现偏向「表单说明书」（大段灰色提示文字、`<dl>` 键值表、原始 JSON `<pre>`、未翻译的英文枚举字段）；
- 实心不透明的顶栏、侧轨与固定 `354px` 窄抽屉像一套管理后台模板硬套在有昼夜星空与雨景的 3D 岛屿上；
- 存在真实交互摩擦（顶栏与左侧抽屉切岛逻辑不一致、浮层不支持 `Esc` 或点击画布收起、Toast 常驻且错误态无视觉区分、任务详情折叠在列表最底部、2D 模式仅为占位页）。

本次升级的目标是将 Astrisle 的前端重塑为 **「通透轻盈、随昼夜呼应的星海空间工作台」**：让 3D 星岛成为全屏主角，界面元素退化为随岛屿天色呼吸的磨砂悬浮胶囊与可展宽工作台，并把每一个面板、Diff、对话、通知与 2D 工作台打磨到成熟桌面产品的手作质感。

---

## 2. 目标、非目标与反目标

### 目标（Goals）
1. **全屏星海舞台 + 无框悬浮 HUD**：主舞台铺满视口（`100vw × 100dvh`），顶栏、左侧导航轨、左下委托底栏与右下视角胶囊全部转为轻量悬浮磨砂表面。
2. **随昼夜自适应的视觉材质系统**：HUD、面板与弹窗实时响应当前岛屿天色相位（`day` / `dusk` / `night`），白天呈温润雾白象牙玻璃质感，黄昏呈暮蓝暖金玻璃质感，夜晚呈深海星空琉璃质感；在 2D 模式下保持同源柔和背景，避免夜色中刺眼白块。
3. **消除「AI 默认控件」与表单堆砌感**：
   - 统一设计 Token，彻底拆分并重写 2,672 行单体 [styles.css](../../../apps/client/src/styles.css)；
   - 为所有保留的原生 `<select>` 打造定制磨砂胶囊外壳与自定义下拉箭头，设置自适应 `color-scheme`，并为「场景视角与角色特写」增加 `<optgroup>` 分组；
   - 将品牌标志 [astrisle-logo.svg](../../../docs/assets/astrisle-logo.svg) 从泛滥的 `Sparkles` 图标替换为极简几何「星环罗盘」标志；
   - 将暴露给用户的英文内部字段（任务类型、检查类型）翻译为易读中文（同步更新 [custom-partners.spec.ts](../../../tests/e2e/custom-partners.spec.ts#L132-L137) 中对应的任务类型断言），将 JSON 类型的检查证据格式化为人类可读摘要卡片（原始 JSON 收纳为二级折叠项）。
4. **工作区交互全面升级**：
   - 修复左侧抽屉切换工作空间未退出群岛总览的不一致行为；
   - 浮层支持 `Esc` 关闭、点击画布外部收起展开的导航抽屉，以及左右浮层协调管理；
   - 右侧工作面板默认展宽至 `400px`，支持 **标准 / 宽屏一键切换** 与 **左侧边缘拖拽调宽**（`340px–780px`，持久化至 `localStorage`）；
   - 全局 Toast（`.notice`）改为顶部居中悬浮（不与底栏冲突）、普通消息 4.5 秒自动消失（悬停/聚焦暂停计时）、错误态具备鲜明暖绯红视觉与图标且不自动消失；
   - 优化全局 `busy` 反馈，为正在执行的操作提供明确加载指示，同时不阻塞纯前端导航与面板切换；
   - `TasksPanel` 支持选中任务原地就近展开详情（或清晰主从联动 + 自动滚入视口）。
5. **3D 发现性与真正的 2D 工作台**：
   - 为 3D 场景中的 `StarTable`（星盘桌）与 `Desk`（伙伴工位）补齐悬浮标签与指针反馈，为需要关注的工位（如待审批回信匣、待验收交付港）提供轻柔视觉提示；
   - 将 2D 模式（`.flat-world`）重构为信息充实的多栏项目工作台（委托进度头、伙伴卡片与直达对话、任务摘要列表、待办/成果/日报入口及群岛卡片网格）。
6. **壳层代码解耦**：将 1,307 行的 [App.tsx](../../../apps/client/src/App.tsx) 拆分为清晰的偏好 Hook、天色同步 Hook 与独立壳层子组件，保持零新增第三方运行时依赖。

### 非目标（Non-Goals）
- 不修改 `HostAPI` 契约、Electron preload / main IPC 协议、运行时调度逻辑或 SQLite 数据库结构；
- 不重构 3D 地形、建筑、天气粒子、角色骨骼/步态渲染算法（仅增加 `StarTable`/`Desk`/`ToolStation` 的轻量发现性交互与天色相位读取）；
- 不引入 Tailwind、Radix、AntD 等外部 UI 依赖库，保持纯 React 19 + Lucide 图标 + 原生现代 CSS。

### 反目标（Anti-Goals）
- **禁止做成常见 AI 紫蓝渐变暗黑 SaaS 仪表盘**——Astrisle 的视觉根基是海风青、象牙纸、松烟绿、黄铜与深海星空，必须克制、温润、有手工感；
- **禁止在收起面板时用厚重实心边框或多余小组件遮挡 3D 岛屿**；
- **禁止破坏既有 27 个 Playwright E2E 测试的无障碍契约与窄屏响应要求**（仅允许同步更新本次有意中文化文案对应的断言，即 [custom-partners.spec.ts](../../../tests/e2e/custom-partners.spec.ts#L132-L137) 中任务类型的 `implement`/`review` 文案）。

---

## 3. 架构方案对比与选型

前期对比了三种升级路线：

| 方案 | 特点 | 取舍 |
| --- | --- | --- |
| **方案 A：海港制图室 · 无框悬浮空间工作台（已选）** | 3D 全屏铺满，顶栏/侧轨/底栏/面板转为随昼夜自适应的轻盈悬浮磨砂胶囊与可调宽工作台；全面重写 CSS 与 2D 工作台。 | 对壳层与样式改动面最大，需严格守住 E2E ARIA 契约，但去 AI 味最彻底，最契合「星岛即工作台」。 |
| **方案 B：暖纸手账 · 经典三区精致化** | 保留实心顶栏与左侧固定栏骨架，仅全面重做视觉质感与组件样式。 | 改动风险最低，但 3D 仍被框在后台壳层内，空间通透感不足。 |
| **方案 C：星图深色工坊 · Dark-first 专业 IDE** | 全面深色冷峻高密度排版 + 命令面板。 | 专业感强，但白昼海风岛屿下显冷硬，削弱星岛温暖治愈气质。 |

用户明确选定 **方案 A（通透轻盈、随昼夜呼应的星海工作台）**。

---

## 4. 硬性约束与 E2E 契约清单

仓库现有 27 个 Playwright 端到端测试（`tests/e2e/*.spec.ts`），升级实现**必须保持以下所有可访问性与 DOM 契约不变**：

1. **地标与关键容器**：
   - 顶栏须保留 `<header className="topbar">`（`role="banner"`），且包含 `打开工作面板` / `收起工作面板` 按钮、`切换岛屿` `<select>`、`群岛总览` 按钮、`新建岛屿` 按钮、`工作室设置` 按钮及连接状态文案（`桌面已连接` / `浏览器预览（内置角色）`）。
   - 右侧面板须保留 `<aside className="inspector" aria-hidden={!inspectorOpen} inert={!inspectorOpen} aria-label={panelTitle}>`（`role="complementary"`），收起时确保对 Playwright `toBeHidden()` 为隐藏，面板内保留 `aria-label="收起工作面板"` 关闭按钮。
   - 主舞台须保留 `<main className="stage" data-testid="island-stage">`，桌面端（1440×960）面积占比 `> 80%`（全屏后接近 `100%`）。
   - 3D 容器保持 `.studio-canvas` 与 `.archipelago-canvas`，以及 `data-island-theme`、`data-light-phase`、`data-weather-phase` 属性。
2. **保留全部被 `selectOption()` 测试的原生 `<select>` 及其精确标签**：
   - `切换岛屿`（顶栏）
   - `选择工作空间`（左侧展开抽屉内；修复切换时同步退出群岛总览）
   - `场景视角与角色特写`（须同时满足 `getByLabel('角色特写')` 子串匹配与 `select:has(option[value="observatory"])`）
   - `观星台天色`、`观星台天气`
   - `岛上天色`、`岛上天气`、`岛屿主题`、`场景画质`
   - `API 协议`、`${profile.displayName} 的模型朝向`、`GitHub 技能查找范围`
   - `基准版本`、`对比版本`（`ArtifactReview`）
3. **保留关键按钮与区域无障碍名称**：
   - `展开项目与委托`、`查看群岛`、`回到全景`、`固定镜头`、`2D 模式` / `3D 场景`、`新委托`、`进入岛屿`、`关闭对话框`、`庆祝一下` 等。
   - 导航按钮标题与面板标题映射（`目标与计划`、`伙伴与任务`、`输入与审批`、`日报邮箱`、`成果与验收`、`检查与证据`、`工作室设置`、`与${name}对话`）。
4. **响应式与无障碍**：
   - `390×844` 窄视口下 `document.documentElement.scrollWidth <= window.innerWidth`（零横向溢出），无控件重叠；
   - 完整支持 `prefers-reduced-motion: reduce` 与「减少角色动作」（禁用过渡动效与高开销 backdrop 动画）。

---

## 5. 详细设计

### 5.1 随昼夜呼应的视觉与材质系统（Design Tokens）

在 `.studio` 根节点挂载 `data-atmosphere="day" | "dusk" | "night"` 与 `data-island-accent={palette.id}`：

- **相位来源**：通过轻量 Hook `useStudioAtmosphere(lightMode, reduced)` 复用 [islandLightAt](../../../apps/client/src/island-daylight.ts) 计算当前天色相位（`auto` 模式下每 30 秒检查一次分钟变化，与 3D 场景 `useIslandLight` 完全同源，且在 2D 模式下也能正确同步）。
- **三态玻璃材质规范**（均为语义 CSS 变量，杜绝散落硬编码色值）：
  - **白昼 `day`（海风雾白）**：
    - 悬浮胶囊表面：`rgba(247, 246, 240, 0.78)` + `backdrop-filter: blur(18px) saturate(135%)`
    - 工作面板表面：`rgba(248, 247, 242, 0.88)` + `backdrop-filter: blur(24px) saturate(130%)`
    - 描边与高光：顶部/整体 `1px solid rgba(255, 255, 255, 0.65)` 外配微弱阴影 `0 10px 32px rgba(24, 52, 62, 0.12)`
    - 主字色 `#1c3542`、次字色 `#516a76`、主题强调 `#2b6a64`（松烟青）与 `#9e7b3f`（温黄铜）
    - `color-scheme: light`
  - **黄昏 `dusk`（暮霭星金）**：
    - 悬浮胶囊表面：`rgba(29, 39, 58, 0.72)` + `backdrop-filter: blur(20px) saturate(140%)`
    - 工作面板表面：`rgba(27, 36, 53, 0.88)` + `backdrop-filter: blur(26px)`
    - 描边：`1px solid rgba(236, 198, 146, 0.24)`，暖琥珀金强调 `#dfa966` 与海青 `#6bb5aa`
    - 主字色 `#f3efe6`、次字色 `#b7c3d2`
    - `color-scheme: dark`
  - **夜晚 `night`（深海星穹）**：
    - 悬浮胶囊表面：`rgba(15, 25, 42, 0.72)` + `backdrop-filter: blur(20px) saturate(145%)`
    - 工作面板表面：`rgba(16, 26, 43, 0.88)` + `backdrop-filter: blur(26px)`
    - 描边：`1px solid rgba(164, 194, 230, 0.18)`，星辉青强调 `#73c2b8` 与月光金 `#d8bc82`
    - 主字色 `#eef3f8`、次字色 `#9db1c7`
    - `color-scheme: dark`
- **字体与排版**：
  - 展示标题：`StudioSerif`（衬线）配细腻字距与克制字重，让岛名、委托名和品牌有手作书籍感；
  - 正文与控件：清晰无衬线层级（14px 面板标题 / 13px 正文 / 12px 控件与辅助 / 11px 元信息），所有数字、步数、时间戳统一 `font-variant-numeric: tabular-nums`。
- **品牌标志升级**：重绘 [astrisle-logo.svg](../../../docs/assets/astrisle-logo.svg) 为极简「星环罗盘与岛屿地平线」几何 SVG（保留 `96×96` 视口与标题无障碍文本，彻底告别 `Sparkles`）。

### 5.2 无框全屏布局与悬浮 HUD 壳层

- **主网格重构**：`.studio` 变为全视口相对定位容器（`height: 100dvh; width: 100%; position: relative; overflow: hidden;`），`<main className="stage">` 绝对铺满 `inset: 0`。
- **顶部悬浮双胶囊（`<header className="topbar">`）**：
  - `position: fixed; top: 16px; left: 16px; right: 16px; pointer-events: none; z-index: 20;`
  - 左侧胶囊（`pointer-events: auto`）：品牌标志（点击进群岛总览）+ 分隔细线 + 定制磨砂岛屿选择器（`切换岛屿`）+ 「群岛总览」文字胶囊按钮；
  - 右侧胶囊（`pointer-events: auto`）：连接状态微点 + 「新建岛屿」轻按钮 + 「工作室设置」图标按钮 + 「工作面板」主切换按钮（展开时呈现激活态高亮）。
- **左侧悬浮导航轨与抽屉（`<aside className="navigator">`）**：
  - 收起态：固定悬浮于左侧中部偏上（`top: 76px; left: 16px`），垂直圆角毛玻璃胶囊，包含「查看群岛」「展开项目与委托」与 6 个工作台面板图标按钮（带悬停样式与未读角标）；
  - 展开态（`.navigator-open`）：平滑展宽为 `268px` 的悬浮磨砂卡片（`top: 76px; bottom: 16px; left: 16px`），顶部显示关闭/收起按钮与工作空间切换（修复切换时调用 `switchWorkspace(id); setOverview(false)`），中部是带状态微点与选中高亮条的「我的委托」卡片列表，底部是带文字标签的 6 个工作台导航项；
  - 增加透明点击收起层（`.nav-backdrop`）：展开时点击画布任意空白处即可收起左侧抽屉。
- **底部悬浮双胶囊**：
  - 左下 `.commission-dock` / `.archipelago-dock`：与顶栏统一的磨砂胶囊材质，展示当前任务完成度迷你进度条 + 卡点摘要 + 一键直达按钮 + 「+ 新委托」主按钮；
  - 右下 `.view-controls`：统一磨砂胶囊，集成「回到全景」图标 + 分组后的定制视角选择器（`<optgroup label="岛屿区域">` 与 `<optgroup label="工作室伙伴">`）+ 「固定镜头」锁态按钮 + 「2D 模式 / 3D 场景」切换胶囊；
  - 左上舞台标题 `.stage-title`：下移至 `top: 78px; left: 84px`（窄屏自适应居中/贴边），在深浅天色下自动配柔和文字投影保证清晰可读；观星台模式下的 `.observatory-bar` 使用与整体同源的磨砂胶囊控件，不再突兀硬编码黑框。

### 5.3 右侧可展宽工作面板（`.inspector`）

- **空间与调宽能力**：
  - 默认宽度提升至 `412px`（原 `354px`），并支持两种调宽方式：
    1. 面板顶栏新增「展开宽屏 / 恢复标准宽」按钮（在 `412px` 与 `min(680px, calc(100vw - 104px))` 之间切换）；
    2. 面板左边缘内置 `6px` 拖拽调宽手柄（支持鼠标拖动与双重置，范围 `360px–780px`，持久化至 `localStorage` 的 `astrisle.inspectorWidth`）。
  - 顶部栏清爽重构：标题 + 修订号胶囊 + 宽屏切换按钮 + 关闭按钮；正文区采用卡片化分区，留白舒展。
- **与舞台 / 底栏 / 2D 工作台的避让策略（工程决策）**：
  - **3D 模式下保持悬浮覆盖**：`.inspector` 浮于全屏 WebGL 画布之上，避免拖拽调宽时触发画布高频重绘；同时将 `--inspector-width` 同步至 `.studio` CSS 变量，在桌面宽屏（`>= 1160px`）下 `.view-controls` 自动左移至 `right: calc(var(--inspector-width) + 32px)` 避开面板，窄于 `1160px` 时回落右下角以免挤压左下 `.commission-dock`。
  - **2D 模式下自动让位形成分栏**：在 2D 模式（`flat === true`）且桌面宽屏（`>= 1024px`）下，打开 `.inspector` 时 `.flat-world` 右侧留出 `calc(var(--inspector-width) + 28px)` 内边距，并将 2D 双栏自然回流为单栏，保证用户点击 2D 任务后既看到右侧详情也不遮挡刚点击的任务列表。
- **快捷键与浮层协调**：
  - 全局 `keydown` 监听：当没有原生 `<dialog open>` 且焦点不在可取消输入行为中时，按 `Esc` 优先收起展开的左侧导航抽屉，其次收起右侧工作面板；
  - 展开左侧导航抽屉与打开右侧面板在窄屏（`< 1000px`）自动互斥，宽屏下保持清晰视觉层次。

### 5.4 全局通知 Toast 与操作反馈

- **位置与层级**：`.notice` 移至顶部居中（`top: 74px; left: 50%`），彻底避免与底部 `.commission-dock` 和 `.view-controls` 重叠；
- **状态区分与自动消失**：
  - 普通/成功提示（`noticeIsError === false`）：磨砂松烟青底色 + 状态图标，**4.5 秒后自动淡出**（鼠标悬停或焦点落入时暂停倒计时）；
  - 错误提示（`noticeIsError === true`）：新增 `.notice-error` 暖绯红高对比警示样式 + 警示图标，**保持常驻直到用户关闭或下一次操作覆盖**。
- **加载反馈**：保留异步写操作互斥安全，但不再把非冲突导航控件一并视觉灰化，正在执行的提交/操作按钮展示轻量加载态。

### 5.5 各工作面板内容与交互精修

1. **目标与计划（`GoalPanel`）**：
   - 顶部目标卡展示状态胶囊、标题、目标正文与任务完成进度条；
   - 验收条件改为精致清单卡片；工作边界改为自适应双列属性卡（修复原先 `69px` 固定列宽导致「网页来源域名」等中文折行错位的问题）；
   - 预算区增加可视化用量条（步数 / 时长 / 返工轮次 + Token 用量芯片）；
   - 委托动态（`CommissionActivity`）升级为清爽的时间轴卡片流。
2. **伙伴与任务（`TasksPanel`）**：
   - 顶部「与伙伴对话」改为带头像首字徽章的精致横向快捷卡；
   - **修复任务详情藏在列表最底部的体验问题**：点击任务行后，任务详情（`id="focused-task-detail"`）直接以卡片展开在该任务下方（同时支持再次点击收起，且从伙伴对话引用跳转时自动展开并平滑滚入视口并聚焦）；
   - 将 `packages/contracts` 真实定义的 `Task['kind']` 映射为易读中文徽章：`investigate`→调研、`implement`→实现、`review`→复核、`integrate`→整合、`office`→办公（未知值优雅回退）；同步更新 [custom-partners.spec.ts](../../../tests/e2e/custom-partners.spec.ts#L132-L137) 的两处文案断言（工程决策）。
3. **检查与证据（`EvidencePanel`）**：
   - 将 `packages/contracts` 真实定义的 `Evidence['kind']` 映射为中文分类胶囊：`tool`→工具回执、`test`→自动测试、`review`→独立复核、`render`→文档渲染、`note`→运行记录；
   - 对 JSON 格式的 `e.detail` 自动解析并提取结构化关键信息（工具名、结果摘要、耗时/状态/引用项）展示为清晰卡片，同时保留「查看原始详情」折叠 `<pre>` 供排查或测试读取。
4. **成果与验收（`ArtifactReview` / `ArtifactsPanel` / `GitDeliveryPanel` / `WritebackHistory`）**：
   - 成果家族改为独立高辨识度卡片，复核状态、版本元数据、来源证据与操作按钮层次分明；
   - 统一 `.git-delivery` 与 `.writeback-*` 样式体系（彻底移除不一致的 `rem` 与 `currentColor` 边框），配合可展宽的右侧面板让版本 Diff 与写回对比真正易读。
5. **伙伴对话（`PartnerDialogue`）**：
   - 打造沉浸式聊天布局：消息区自适应滚动、底部输入框固定吸底、引用资料渲染为精致可点击的磨砂引用芯片（区分任务 / 成果版本 / 复核证据 / 委托图标）。
6. **日报邮箱（`DailyNewsPanel`）与工作室设置（`SettingsPanel`）**：
   - 日报今日投递卡、订阅折叠区与往期文章排版升级为清爽杂志阅读感；
   - 设置面板顶部的分区导航升级为吸顶分段胶囊条，每个分区以清晰设置组卡片包裹，角色卡片顶部呈现头像徽章 + 名称 + 模型状态胶囊，技能配置区视觉收拢不再杂乱。

### 5.6 3D 场景工位发现性增强

- 在 [Scene.tsx](../../../apps/client/src/Scene.tsx) 中为 `StarTable`（星盘桌 · 目标与计划）与 `Desk`（伙伴工位 · 伙伴与任务）接入与 `ToolStation` 一致的悬浮标签与 `pointer` 光标反馈（悬停时浮现精致磨砂标签，离开恢复默认光标）；
- 优化 `.scene-label` 与 `.scene-tool-label` 样式，使其同步呼应昼夜材质（白昼象牙雾白、夜晚深海星辉玻璃），悬停过渡柔和顺滑；
- 当回信匣存在待处理请求（`openRequests.length > 0`）或交付港处于待验收态（`awaiting_acceptance`）时，在 `ToolStation` 中于 `.scene-tool-label` **外部** 渲染一个独立的非按钮 3D 轻柔光点信标（`pointer-events: none`，遵守 `reduced` 减少动效约束）——既在未悬停时提供清晰的空间发现性，又 100% 保留 `.scene-tool-label` 悬停前 `opacity: 0` 的 E2E 契约（[station-labels.spec.ts](../../../tests/e2e/station-labels.spec.ts)、[harbor-stations.spec.ts](../../../tests/e2e/harbor-stations.spec.ts)）（工程决策）。

### 5.7 真正的 2D 星岛工作台（`FlatWorkbench`）

将当前简陋的 `.flat-world` 升级为完整、美观、可直接办公的 **2D 概览工作台**（居中宽容器 `max-width: 1080px`，顶部和底部为悬浮 HUD 留出安全内边距，窄屏自动单列）：

- **群岛总览模式（`overview === true`）**：保留标题「群岛列表」，展示精美的岛屿卡片网格（每张卡片带对应岛屿主题色条、岛名、主题名、委托数量、当前选中态，保留 `aria-pressed` 契约，点击切换并可一键进入）。
- **单岛工作模式（`overview === false`）**：保留标题「工作概览」，由上到下呈现：
  1. **当前委托主卡**：标题、状态胶囊、目标摘要、完成进度条与快捷操作（「打开目标与计划」/「新建委托」）；
  2. **核心指标快捷卡（4 张）**：任务数、待回复数（有待办时暖金高亮）、成果数、日报邮箱（若可用），点击直达对应面板（完整兼容原有按钮名称与点击行为）；
  3. **双栏实时概览（有选中委托时显示）**：
     - 左栏「伙伴状态」：列出当前委托伙伴及其正在进行的任务/空闲状态，附「对话」快捷按钮；
     - 右栏「任务进展」：列出前若干项任务及状态，点击直接打开右侧对应任务详情。

### 5.8 前端模块化拆分与 CSS 目录结构

将 [App.tsx](../../../apps/client/src/App.tsx) 与 [styles.css](../../../apps/client/src/styles.css) 按职责拆分：

- **TS/TSX 模块**：
  - `apps/client/src/hooks/useStudioPreferences.ts`（统一管理岛屿主题、画质、天色、天气、静音、面板宽度等 `localStorage` 读写）
  - `apps/client/src/hooks/useStudioAtmosphere.ts`（计算并同步实时 `day | dusk | night` 昼夜氛围）
  - `apps/client/src/components/TopHud.tsx`（顶部悬浮双胶囊）
  - `apps/client/src/components/NavRail.tsx`（左侧悬浮导航轨、展开抽屉与点击外部遮罩）
  - `apps/client/src/components/StageHud.tsx`（舞台标题、观星台条、底部委托/群岛胶囊与视角控制胶囊）
  - `apps/client/src/components/FlatWorkbench.tsx`（新版 2D 星岛工作台）
  - `apps/client/src/components/NoticeToast.tsx`（顶部居中、分类型、自动消失的 Toast）
- **CSS 模块**（由 `apps/client/src/styles.css` 按顺序 `@import`，彻底清除旧版双套重复覆盖）：
  - `apps/client/src/styles/tokens.css`（基础尺度 + `day` / `dusk` / `night` 三套完整氛围 Token）
  - `apps/client/src/styles/base.css`（重置、排版、按钮、定制 `<select>` 胶囊、表单、滚动条、状态徽章）
  - `apps/client/src/styles/shell.css`（全屏舞台、顶栏双胶囊、左侧悬浮轨/抽屉、底栏胶囊、右侧可调宽面板、Toast、Modal）
  - `apps/client/src/styles/panels.css`（目标、任务、对话、审批、证据、成果 Diff、写回、Git 交付、日报、设置）
  - `apps/client/src/styles/workbench-2d.css`（2D 星岛工作台与群岛卡片网格）
  - `apps/client/src/styles/responsive.css`（`1050px` / `800px` / `700px` / `359px` 响应式与 `prefers-reduced-motion`）

---

## 6. 留给实施阶段决定的细节

以下细节在规划与实施时可结合代码与测试直接确定，不改变总体架构：
- 具体过渡曲线与微交互延迟（如 `180ms–260ms cubic-bezier(0.22, 1, 0.36, 1)`）；
- 面板内部各卡片的具体间距像素值、图标字号与阴影精细度；
- 3D 场景 `StarTable` 与 `Desk` 悬浮标签的具体 3D 锚点高度；
- 面向新增 Hook（`useStudioAtmosphere`、`useStudioPreferences`）与交互组件（Toast、证据格式化、任务类型映射）的单元测试用例拆分。

---

## 7. 验证策略

实施完成后按以下顺序验证：
1. `pnpm.cmd typecheck`
2. `pnpm.cmd format:check`
3. `pnpm.cmd exec vitest run apps/client`（含新增前端单测）
4. `pnpm.cmd build`
5. 在本地启动开发服务并检查桌面宽屏（1440×960）、最小桌面宽度（1000×700）、窄视口（390×844）及 `day` / `dusk` / `night` / `2D` 四态下的视觉与交互表现，以及运行与前端改动相关的 Playwright E2E 用例。
