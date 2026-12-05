# Astrisle 星海空间工作台前端全面升级实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 Astrisle 前端重塑为通透轻盈、随昼夜呼应的星海空间工作台，消除默认表单/管理后台的「AI 味」，升级悬浮 HUD、可调宽工作面板、面板信息体验、3D 工位发现性与 2D 概览工作台。

**Architecture:** 拆解 2,672 行单体 `styles.css` 为 6 个按职责分层的 CSS 模块并建立 `day / dusk / night` 三态磨砂材质 Token；拆解 1,307 行 `App.tsx` 为独立偏好/天色 Hook 与无框悬浮壳层组件（`TopHud`、`NavRail`、`StageHud`、`NoticeToast`、`FlatWorkbench`）；在保持所有 Playwright E2E 原生 `<select>` 与 ARIA 地标契约的前提下，升级全部面板视觉与交互。

**Tech Stack:** React 19、TypeScript 5.9、Vite 7、Three.js / `@react-three/fiber`、`lucide-react`、Vitest 4、原生现代 CSS（零新增运行时依赖）。

**Spec:** [docs/superpowers/specs/2026-12-05-star-sea-ui-upgrade-design.md](../specs/2026-12-05-star-sea-ui-upgrade-design.md)

## Global Constraints

- 零新增运行时 npm 依赖（仅使用 React 19、`lucide-react`、`@astrisle/contracts` 与原生 CSS）。
- 不修改 `HostAPI`、`apps/desktop/` IPC 协议、运行时调度与 SQLite 结构。
- 保留 27 个 Playwright E2E 所需的地标与原生 `<select>` 契约：`<header className="topbar">`、`aside.inspector[aria-hidden][inert][aria-label]`、`main[data-testid="island-stage"]`、所有被 `selectOption()` 调用的 `<select>` 标签、以及 `390×844` 零横向溢出与 `prefers-reduced-motion` 兼容。
- 唯一允许同步更新的既有 E2E 文案断言为 `tests/e2e/custom-partners.spec.ts:132-137`（任务类型中文化 `implement`→`实现`、`review`→`复核`）。
- 3D 工位提醒信标必须渲染在 `.scene-tool-label` 外部且为非按钮元素，确保 `.scene-tool-label` 未悬停时保持 `opacity: 0`。
- 代码格式遵循仓库 Prettier 规则，所有验证命令在仓库根目录 PowerShell 使用 `pnpm.cmd`。

## Review Focus

1. **`localStorage` 异常或越界值**：如 `astrisle.inspectorWidth` 被写为 `"NaN"`、`99999` 或禁用存储抛错时，必须安全回退至 `412` 且 clamp 在 `360..780`（在 Task 2 单测中钉死）。
2. **`Evidence.detail` 畸形或非对象 JSON**：如 `null`、`[]`、截断 JSON 或超长纯文本时，解析器必须返回 `null` 优雅降级，不可令证据面板崩溃（在 Task 3 单测中钉死）。
3. **打开原生 `<dialog open>` 时按 `Esc`**：全局键盘监听必须让位给模态对话框，绝不穿透关闭底层工作面板或导航抽屉（在 Task 4 单测中钉死）。
4. **Toast 自动消失与错误常驻**：普通通知 4.5s 自动关闭、错误通知永不自动关闭，且悬停/聚焦时暂停自动关闭（在 Task 4 单测中钉死）。
5. **窄视口与宽面板溢出防护**：`inspectorWidth` 在 CSS 层叠加 `max-width: calc(100vw - 32px)`，3D 下 `.view-controls` 仅在 `>= 1160px` 左移避让、2D 下 `.flat-world` 仅在 `>= 1024px` 右侧让位，杜绝 `1000×700` 与 `390×844` 重叠或横向滚动（在 Task 1 & Task 2 验证中钉死）。

---

### Task 1: 品牌标志重绘与模块化昼夜 CSS 体系

**Files:**
- Modify: `docs/assets/astrisle-logo.svg`
- Create: `apps/client/src/styles/tokens.css`
- Create: `apps/client/src/styles/base.css`
- Create: `apps/client/src/styles/shell.css`
- Create: `apps/client/src/styles/panels.css`
- Create: `apps/client/src/styles/workbench-2d.css`
- Create: `apps/client/src/styles/responsive.css`
- Modify: `apps/client/src/styles.css`

**Interfaces:**
- Consumes: `.studio[data-atmosphere="day"|"dusk"|"night"]`、`--inspector-width`、各壳层与面板语义类名（与 Task 3–7 对齐）。
- Produces: 统一语义 CSS 变量（`--surface-glass`、`--surface-panel`、`--surface-card`、`--surface-elevated`、`--border-subtle`、`--border-strong`、`--ink`、`--muted`、`--accent`、`--accent-soft`、`--brass`、`--danger`、`--danger-soft`、`--shadow-hud`、`--shadow-panel`）以及完整的 `.select-pill`、`.inspector-resize-handle`、`.nav-backdrop`、`.notice-error`、`.scene-attention-beacon`、`.flat-workbench` 样式规则。

- [ ] **Step 1: 重绘 `docs/assets/astrisle-logo.svg` 为极简几何「星环罗盘与岛屿地平线」标志**
  保留 `viewBox="0 0 96 96"`、`role="img"` 与 `<title id="title">Astrisle 星岛工作室标志</title>`；用外星环、细罗盘指针、柔和岛屿弧线与北极星点构成精致手作几何图标，彻底移除 `Sparkles` 路径。

- [ ] **Step 2: 创建 `apps/client/src/styles/tokens.css`**
  定义基础尺寸变量（`--hud-gap: 16px`、`--radius-pill: 999px`、`--radius-card: 14px`、`--radius-control: 9px`、`--inspector-width: 412px`）以及三套完整氛围主题：
  - `:root, .studio[data-atmosphere='day']`（海风雾白，`color-scheme: light`，`--surface-glass: rgba(247, 246, 240, 0.78)`，`--surface-panel: rgba(248, 247, 242, 0.90)`，`--ink: #1c3542`，`--accent: #2b6a64`，`--brass: #9e7b3f`）
  - `.studio[data-atmosphere='dusk']`（暮霭星金，`color-scheme: dark`，`--surface-glass: rgba(29, 39, 58, 0.76)`，`--surface-panel: rgba(27, 36, 53, 0.90)`，`--ink: #f3efe6`，`--accent: #6bb5aa`，`--brass: #dfa966`）
  - `.studio[data-atmosphere='night']`（深海星穹，`color-scheme: dark`，`--surface-glass: rgba(15, 25, 42, 0.76)`，`--surface-panel: rgba(16, 26, 43, 0.90)`，`--ink: #eef3f8`，`--accent: #73c2b8`，`--brass: #d8bc82`）

- [ ] **Step 3: 创建 `apps/client/src/styles/base.css`**
  包含 `@font-face StudioSerif`、盒模型重置、精致按钮/主按钮/幽灵按钮/图标按钮状态、`.select-pill` 定制磨砂胶囊外壳（内嵌 `appearance: none` `<select>` 与右侧自定义箭头图标）、表单输入与复选框、状态徽章（`.status-*` 在浅/深氛围下均有高对比度）、空状态卡片、精致细滚动条。

- [ ] **Step 4: 创建 `apps/client/src/styles/shell.css`**
  实现全屏无框 `.studio` 与 `.stage`（`inset: 0`）、顶部悬浮双胶囊 `.topbar`（`pointer-events: none` + `.hud-cluster` `pointer-events: auto`）、左侧悬浮导航轨 `.navigator` 与展开态 `268px` 浮窗、`.nav-backdrop`、舞台标题 `.stage-title`、观星台磨砂条 `.observatory-bar`、左下 `.commission-dock` / `.archipelago-dock`、右下 `.view-controls`（桌面 `>= 1160px` 且 `.inspector-open` 时平滑左移 `right: calc(var(--inspector-width) + 32px)`）、右侧可调宽 `.inspector`（`width: min(var(--inspector-width), calc(100vw - 32px))` + `.inspector-resize-handle`）、顶部居中 `.notice` 与 `.notice-error`、精致 `<dialog class="modal">`、3D `.scene-label` / `.scene-tool-label`（严格保留未悬停 `opacity: 0`）与独立 `.scene-attention-beacon`。

- [ ] **Step 5: 创建 `apps/client/src/styles/panels.css` 与 `apps/client/src/styles/workbench-2d.css`**
  - `panels.css`：卡片化重构目标摘要与进度条、验收清单、自适应工作边界 `.facts`、预算用量条、委托时间轴、任务卡片与原地展开的 `.task-detail`、结构化证据卡 `.evidence-summary`、成果家族与 Diff 滚动区、统一 `px` 体系的 `.writeback-*` 与 `.git-delivery`、吸底输入框的 `.partner-dialogue` 与引用芯片、杂志风 `.daily-news`、吸顶分段导航的 `.settings-index` 与角色/技能设置卡。
  - `workbench-2d.css`：多栏 `.flat-workbench`、群岛卡片网格 `.island-card-grid`、委托主卡、4 指标快捷卡、伙伴状态与任务进展双栏布局（在 `.inspector-open` 且 `>= 1024px` 时自动加 `padding-right: calc(var(--inspector-width) + 28px)` 并回流为单栏）。

- [ ] **Step 6: 创建 `apps/client/src/styles/responsive.css` 并重写 `apps/client/src/styles.css` 为模块入口**
  - `responsive.css`：覆盖 `max-width: 1159px`、`max-width: 1023px`、`max-width: 800px`、`max-width: 700px`（`390×844` 顶部精简胶囊 + 顶部横轨 + 全宽底栏与抽屉，确保零横向溢出）、`max-width: 359px`，以及 `prefers-reduced-motion: reduce`（关闭所有过渡、脉冲动画与耗时滤镜动效）。
  - `styles.css`：改为按顺序 `@import` 以上 6 个文件，删除旧版 2,672 行重复覆盖样式。

- [ ] **Step 7: 验证 CSS 构建与格式**
  Run: `pnpm.cmd build` 和 `pnpm.cmd format:check`
  Expected: 构建通过且 `dist/client/assets/*.css` 成功输出，无 CSS 语法警告。

---

### Task 2: 偏好持久化与实时昼夜氛围 Hook（TDD）

**Files:**
- Create: `apps/client/src/hooks/useStudioPreferences.ts`
- Create: `apps/client/src/hooks/useStudioAtmosphere.ts`
- Test: `apps/client/src/hooks/studio-hooks.test.ts`

**Interfaces:**
- Consumes: `islandLightAt` (`apps/client/src/island-daylight.ts`)、`parseIslandThemeOverrides` (`apps/client/src/islands.ts`)、`IslandLightMode`、`IslandWeatherMode`、`SceneQuality`。
- Produces:
  - `INSPECTOR_WIDTH_DEFAULT = 412`、`INSPECTOR_WIDTH_WIDE = 680`、`INSPECTOR_WIDTH_MIN = 360`、`INSPECTOR_WIDTH_MAX = 780`
  - `clampInspectorWidth(raw: unknown): number`
  - `useStudioPreferences(workspaceId: string, onStorageError: (message: string) => void)`
  - `StudioAtmosphere = 'day' | 'dusk' | 'night'`
  - `resolveStudioAtmosphere(lightMode: IslandLightMode, now?: Date): StudioAtmosphere`
  - `useStudioAtmosphere(lightMode: IslandLightMode): StudioAtmosphere`

- [ ] **Step 1: 编写失败单测 `apps/client/src/hooks/studio-hooks.test.ts`**
  测试以下用例：
  - `clampInspectorWidth(undefined | null | 'NaN' | '')` 返回 `412`；
  - `clampInspectorWidth(200)` 返回 `360`、`clampInspectorWidth(9999)` 返回 `780`、`clampInspectorWidth('520')` 返回 `520`；
  - `resolveStudioAtmosphere('day' | 'dusk' | 'night')` 返回对应相位；
  - `resolveStudioAtmosphere('auto', date)` 在正午（12:00）返回 `'day'`、黄昏（18:00）返回 `'dusk'`、深夜（22:00）返回 `'night'`；
  - `readStoredInspectorWidth` 在 `storage.getItem` 抛出异常时安全返回 `412`。

- [ ] **Step 2: 运行单测确认初始失败**
  Run: `pnpm.cmd exec vitest run apps/client/src/hooks/studio-hooks.test.ts`
  Expected: FAIL（模块尚未存在）。

- [ ] **Step 3: 实现 `useStudioPreferences.ts` 与 `useStudioAtmosphere.ts`**
  - `useStudioPreferences.ts`：集中管理 `islandThemeOverrides`、`sceneQuality`、`lightMode`、`weatherMode`、`weatherMuted`、`inspectorWidth`（持久化 key：`astrisle.inspectorWidth`）及 `toggleInspectorWide()` / `resetInspectorWidth()`，保持与原 `App.tsx` 中所有既有 `localStorage` key 完全一致。
  - `useStudioAtmosphere.ts`：调用 `islandLightAt(lightMode, now).phase`，`auto` 模式下每 30 秒刷新一次并在卸载时清理定时器。

- [ ] **Step 4: 运行单测确认全部通过**
  Run: `pnpm.cmd exec vitest run apps/client/src/hooks/studio-hooks.test.ts`
  Expected: PASS（全部通过）。

---

### Task 3: 信息中文化格式化器、结构化证据解析与 `SelectPill` 基础原语（TDD）

**Files:**
- Create: `apps/client/src/components/evidence-format.ts`
- Modify: `apps/client/src/components/StudioPrimitives.tsx`
- Test: `apps/client/src/components/evidence-format.test.ts`

**Interfaces:**
- Consumes: `Task['kind']`、`Evidence['kind']`（`@astrisle/contracts`）、`ChevronDown`（`lucide-react`）。
- Produces:
  - `taskKindLabel(kind: string): string`（`investigate`→`调研`、`implement`→`实现`、`review`→`复核`、`integrate`→`整合`、`office`→`办公`）
  - `evidenceKindLabel(kind: string): string`（`tool`→`工具回执`、`test`→`自动测试`、`review`→`独立复核`、`render`→`文档渲染`、`note`→`运行记录`）
  - `ParsedEvidenceDetail = { badge?: string; fields: Array<{ label: string; value: string }>; preview?: string }`
  - `parseEvidenceDetail(detail: string): ParsedEvidenceDetail | null`
  - `SelectPill` 组件（封装 `<div className="select-pill">` + 子 `<select>` + `<ChevronDown aria-hidden="true" />`，支持 `compact`、`className`）。

- [ ] **Step 1: 编写失败单测 `apps/client/src/components/evidence-format.test.ts`**
  测试：
  - 5 个 `Task['kind']` 与 5 个 `Evidence['kind']` 精确映射 + 未知枚举回退原值；
  - `parseEvidenceDetail` 解析工具回执 JSON（含 `name`、`result.ok`、`result.metadata.url`、`result.output` 截断预览）；
  - `parseEvidenceDetail` 解析复核证据 JSON（含 `evidenceIds`、`decision` / `summary`）；
  - `parseEvidenceDetail` 对普通文本、畸形 JSON、`null`、`[]`、空字符串均安全返回 `null` 不抛错。

- [ ] **Step 2: 运行单测确认初始失败**
  Run: `pnpm.cmd exec vitest run apps/client/src/components/evidence-format.test.ts`
  Expected: FAIL。

- [ ] **Step 3: 实现 `evidence-format.ts` 并在 `StudioPrimitives.tsx` 新增 `SelectPill`**
  在 `StudioPrimitives.tsx` 中导出 `SelectPill`（同时保留所有既有导出名称与签名不变）。

- [ ] **Step 4: 运行单测确认通过**
  Run: `pnpm.cmd exec vitest run apps/client/src/components/evidence-format.test.ts`
  Expected: PASS。

---

### Task 4: 悬浮 HUD 壳层组件、浮层快捷键协调、自动消失 Toast 与 `App.tsx` 重构（TDD）

**Files:**
- Create: `apps/client/src/hooks/overlay-shortcuts.ts`
- Create: `apps/client/src/components/TopHud.tsx`
- Create: `apps/client/src/components/NavRail.tsx`
- Create: `apps/client/src/components/StageHud.tsx`
- Create: `apps/client/src/components/NoticeToast.tsx`
- Modify: `apps/client/src/App.tsx`
- Test: `apps/client/src/hooks/overlay-shortcuts.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `useStudioPreferences`、`useStudioAtmosphere`；Task 3 的 `SelectPill`；`StudioPrimitives`；`deriveDockAction`。
- Produces:
  - `resolveEscAction(state: { hasOpenDialog: boolean; navOpen: boolean; inspectorOpen: boolean }): 'none' | 'close-nav' | 'close-inspector'`
  - `NOTICE_AUTO_DISMISS_MS = 4500`、`shouldAutoDismissNotice(notice: string, isError: boolean): boolean`
  - `TopHud`、`NavRail`、`StageHud`、`NoticeToast` 组件。

- [ ] **Step 1: 编写失败单测 `apps/client/src/hooks/overlay-shortcuts.test.ts`**
  测试：
  - 当 `hasOpenDialog: true` 时，`resolveEscAction` 永远返回 `'none'`（不穿透关闭底层浮层）；
  - 当无对话框时，优先 `'close-nav'`，其次 `'close-inspector'`，均关闭时 `'none'`；
  - `shouldAutoDismissNotice('已保存', false)` 为 `true`、`shouldAutoDismissNotice('失败', true)` 为 `false`、`shouldAutoDismissNotice('', false)` 为 `false`。

- [ ] **Step 2: 运行单测确认初始失败**
  Run: `pnpm.cmd exec vitest run apps/client/src/hooks/overlay-shortcuts.test.ts`
  Expected: FAIL。

- [ ] **Step 3: 实现 `overlay-shortcuts.ts` 与四个壳层组件**
  - `TopHud.tsx`：保留 `<header className="topbar">` 地标与所有按钮/选择框的无障碍名称；内部拆分为左右两个 `.hud-cluster` 磨砂胶囊，岛屿切换使用 `SelectPill`。
  - `NavRail.tsx`：保留 `展开项目与委托`、`查看群岛`、`选择工作空间`（切换时调用 `onSelectWorkspace(id)` 同步退出群岛总览）、委托清单与 6 个导航按钮；展开时渲染 `.nav-backdrop` 点击外部自动收起。
  - `StageHud.tsx`：舞台标题、观星台磨砂控制条（`SelectPill`）、庆祝状态、左下进度底栏（含完成进度条）与右下视角胶囊（`场景视角与角色特写` 使用 `<optgroup label="岛屿区域">` 和 `<optgroup label="工作室伙伴">`）。
  - `NoticeToast.tsx`：顶部居中悬浮，错误态附加 `.notice-error` 与 `AlertCircle` 图标，普通态附 `CheckCircle2` 图标并在 4.5s 后自动调用 `onDismiss`（鼠标悬停或焦点落入时暂停计时）。

- [ ] **Step 4: 重构 `apps/client/src/App.tsx`**
  - 接入 `useStudioPreferences`、`useStudioAtmosphere`、`TopHud`、`NavRail`、`StageHud`、`NoticeToast`；
  - 在 `.studio` 上设置 `data-atmosphere={atmosphere}`、`data-island-accent={activePalette.id}` 与 `style={{ '--inspector-width': `${inspectorWidth}px` }}`；
  - 右侧 `.inspector` 顶栏新增宽屏切换按钮（`Maximize2`/`Minimize2`）并在左侧边缘实现指针拖拽调宽手柄（双击复位默认 `412px`）；
  - 注册 `window` `keydown` 监听 `Escape`（调用 `resolveEscAction`，检查 `document.querySelector('dialog[open]')`）；
  - 窄屏（`< 1000px`）下展开 `navOpen` 时自动收起 `inspectorOpen`（反之亦然）。

- [ ] **Step 5: 运行前端单测与类型检查**
  Run: `pnpm.cmd exec vitest run apps/client` 和 `pnpm.cmd typecheck`
  Expected: 全部单测通过，0 类型错误。

---

### Task 5: 全量工作面板与弹窗交互精修 + E2E 任务类型断言同步

**Files:**
- Modify: `apps/client/src/components/CommissionPanels.tsx`
- Modify: `apps/client/src/BudgetPanel.tsx`
- Modify: `apps/client/src/PartnerDialogue.tsx`
- Modify: `apps/client/src/components/SettingsPanel.tsx`
- Modify: `apps/client/src/DailyNewsPanel.tsx`
- Modify: `apps/client/src/ArtifactReview.tsx`
- Modify: `apps/client/src/GitDeliveryPanel.tsx`
- Modify: `apps/client/src/WritebackHistory.tsx`
- Modify: `apps/client/src/components/CommissionModal.tsx`
- Modify: `apps/client/src/components/WorkspaceModal.tsx`
- Modify: `tests/e2e/custom-partners.spec.ts:132-137`

**Interfaces:**
- Consumes: Task 3 的 `taskKindLabel`、`evidenceKindLabel`、`parseEvidenceDetail`、`SelectPill`。
- Produces: 卡片化、无英文内部枚举泄露、支持任务原地展开与结构化证据展示的完整面板体系。

- [ ] **Step 1: 升级 `CommissionPanels.tsx` 与 `BudgetPanel.tsx`**
  - `GoalPanel`：目标摘要卡片加入任务完成比例进度条；验收条件卡片化；工作边界用自适应布局。
  - `TasksPanel`：选中任务时将 `<section className="task-detail" id="focused-task-detail" tabIndex={-1}>` **直接渲染在该任务按钮紧下方**（再次点击当前已选任务可收起），并在 `taskId` 外部切换时平滑滚入视口；使用 `taskKindLabel(t.kind)` 显示中文任务类型。
  - `EvidencePanel`：使用 `evidenceKindLabel(e.kind)` 分类胶囊；调用 `parseEvidenceDetail(e.detail)` 渲染结构化摘要网格，并将原始 `<pre>{e.detail}</pre>` 收纳至二级折叠详情（非 JSON 时直接展示 `<pre>`）。
  - `BudgetPanel`：为步数、运行时间、自动返工添加轻量比例进度条（超限时呈警示色），Token 用量展示为精致芯片。

- [ ] **Step 2: 精修 `PartnerDialogue.tsx`、`SettingsPanel.tsx`、`DailyNewsPanel.tsx`、`ArtifactReview.tsx`、`GitDeliveryPanel.tsx`、`WritebackHistory.tsx` 及两个 Modal**
  - `PartnerDialogue`：消息记录区与吸底输入区结构清晰，引用资料按钮附按 `kind` 区分的 Lucide 小图标（任务/文件/证据/委托）。
  - `SettingsPanel`：岛屿主题、天色、天气、API 协议、模型朝向均套用 `SelectPill`；分区用 `.settings-card` 分组承载；角色卡片顶栏呈现圆形首字徽章 + 名称 + 模型状态标签。
  - `ArtifactReview`、`GitDeliveryPanel`、`WritebackHistory`、`DailyNewsPanel`、`CommissionModal`、`WorkspaceModal`：统一卡片表面与 `SelectPill`（版本对比下拉框保留精确 `基准版本` / `对比版本` 标签），保持全部无障碍名称与表单校验行为不变。

- [ ] **Step 3: 同步更新 `tests/e2e/custom-partners.spec.ts:132-137`**
  将两处任务行断言由 `${author} · implement` / `${reviewer} · review` 更新为 `${author} · 实现` / `${reviewer} · 复核`。

- [ ] **Step 4: 运行类型检查与客户端单元测试**
  Run: `pnpm.cmd typecheck` 和 `pnpm.cmd exec vitest run apps/client`
  Expected: 0 类型错误，全部客户端测试通过。

---

### Task 6: 真正的 2D 星岛工作台（`FlatWorkbench.tsx`）

**Files:**
- Create: `apps/client/src/components/FlatWorkbench.tsx`
- Modify: `apps/client/src/App.tsx`

**Interfaces:**
- Consumes: `Bootstrap`、`ProjectSnapshot`、`Workspace`、`Artifact[][]`、`islandAppearance`、`taskKindLabel`、`Status`。
- Produces: `FlatWorkbench` 组件（完整替代 `App.tsx` 内联 `.flat-world` 占位结构）。

- [ ] **Step 1: 实现 `apps/client/src/components/FlatWorkbench.tsx`**
  保留根容器类名 `.flat-world.flat-workbench` 与既有标题/无障碍契约：
  - `overview === true`：显示 `<h2>群岛列表</h2>` 与 `.island-access-list.island-card-grid` 岛屿卡片网格（每张卡含主题 4 色微条、岛名、主题名 `.island-theme-label`、该岛委托数、`aria-pressed={w.id === workspaceId}`），点击切换岛屿并可直接点击「进入岛屿」。
  - `overview === false`：显示 `<h2>工作概览</h2>`、当前委托主卡（标题、状态胶囊、目标正文、完成进度条与快捷按钮）、4 张指标快捷卡（保留 `.flat-links` 按钮名称：`任务 N`、`待回复 N`、`成果 N`、`日报邮箱`），以及有委托时的双栏区（左：伙伴状态与直达对话按钮；右：近期任务列表，点击直达对应任务详情）。

- [ ] **Step 2: 在 `App.tsx` 中接入 `FlatWorkbench`**
  替换原有 40 行内联 `.flat-world` JSX，传入 `overview`、`workspaces`、`commissions`、`workspaceId`、`islandThemeOverrides`、`snapshot`、`commissionPartners`、`openRequestsCount`、`artifactFamilyCount`、`dailyNewsAvailable`、`characterName` 与回调。

- [ ] **Step 3: 运行类型检查与构建验证**
  Run: `pnpm.cmd typecheck` 和 `pnpm.cmd build`
  Expected: 0 错误，构建成功。

---

### Task 7: 3D 场景工位发现性增强、文档同步与全量验证

**Files:**
- Modify: `apps/client/src/ToolStation.tsx`
- Modify: `apps/client/src/Scene.tsx`
- Modify: `docs/development/modern-features-backlog.md`

**Interfaces:**
- Consumes: `ToolStation` props 扩展 `attention?: boolean`、`reduced?: boolean`。
- Produces: `StarTable` 与 `Desk` 统一悬浮标签与指针反馈；`回信匣` 与 `交付港` 独立非按钮待办光点信标（位于 `.scene-tool-label` 外部，保留悬停前 `opacity: 0` 契约）。

- [ ] **Step 1: 升级 `apps/client/src/ToolStation.tsx`**
  - 悬停工位时将 `document.body.style.cursor` 设为 `'pointer'`，移出或组件卸载时恢复（仅在由自己设置时恢复）；
  - 新增可选 `attention?: boolean` 与 `reduced?: boolean` 属性：当 `attention` 为真时，在 `.scene-tool-label` 外部渲染独立的非按钮 `<span className="scene-attention-beacon" data-reduced={reduced} aria-hidden="true" />`（`pointer-events: none`），不影响 `.scene-tool-label` 的 `opacity: 0` 行为。

- [ ] **Step 2: 升级 `apps/client/src/Scene.tsx`**
  - 为 `StarTable`（`星盘桌 · 目标与计划`）和左右两张 `Desk`（`伙伴工位 · 伙伴与任务`）接入 `ToolStation` 悬浮标签与指针反馈；
  - 向 `回信匣` 传入 `attention={Boolean(snapshot?.requests.some((r) => r.status === 'open'))}` 与 `reduced={reduced}`；
  - 向 `交付港` 传入 `attention={snapshot?.commission.status === 'awaiting_acceptance'}` 与 `reduced={reduced}`。

- [ ] **Step 3: 修正 `docs/development/modern-features-backlog.md`**
  将「岛屿天气（待开发）」同步更新为已完成（关联 `stage-21-weather.md`）。

- [ ] **Step 4: 全量校验（格式化、类型、单测、Office、构建）**
  Run:
  - `pnpm.cmd format`（如有格式微调）
  - `pnpm.cmd format:check`
  - `pnpm.cmd typecheck`
  - `pnpm.cmd exec vitest run apps/client`
  - `pnpm.cmd test:publishing`
  - `pnpm.cmd build`
  Expected: 全部命令退出码为 0，无任何类型、格式、测试或构建错误。
