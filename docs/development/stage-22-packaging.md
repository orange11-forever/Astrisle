# 第二十二阶段 · Office 纯 Python 瘦身、打包就绪校验与 v0.1 候选追踪

本记录汇总 Astrisle v0.1 Windows 试用候选的打包流水线升级、离线就绪校验脚本、A1–A11 验收证据追踪矩阵，以及生成 NSIS 安装包与干净环境实测的标准步骤。[第二十一阶段优化记录](stage-21-optimization.md) · [第二十一阶段天气记录](stage-21-weather.md) · [第 20–22 阶段开发计划](../superpowers/plans/2026-11-27-v01-candidate-roadmap.md)

## 1. Office 渲染引擎纯 Python 化与包体瘦身

第二十一阶段完成依赖分离与备包脚本后，随包嵌入式 Python（`dist/office-python/`）中最大的体积来源是 `pypandoc_binary` 附带的 `pandoc.exe`（Windows x64 约 `221 MiB`，占整个运行时约 85%）。同时，原先每次 Markdown 渲染还需要额外拉起 2 次 Pandoc 子进程。

本阶段在 `workers/office/` 引入纯 Python 渲染模块 `workers/office/markdown_render.py`，直接基于已安装的 `python-docx`、`python-pptx`、`openpyxl` 与 `Pillow` 完成 Markdown 到 DOCX／PPTX 的结构化渲染，彻底移除 `pypandoc_binary` 与 `pandoc.exe`：

| 对比维度 | 升级前（Pandoc 方案） | 升级后（纯 Python 方案） |
| --- | --- | --- |
| 生产依赖（`workers/office/requirements.txt`） | `python-docx`、`openpyxl`、`python-pptx`、`Pillow`、`pypandoc_binary` | `python-docx`、`openpyxl`、`python-pptx`、`Pillow`（排除 `pytest` 与 `pypandoc-binary`） |
| 单次渲染外部子进程 | 每次渲染额外拉起 2 次 `pandoc.exe` | **0 次**外部二进制子进程，进程内纯 Python 渲染 |
| 预计 `dist/office-python/` 体积 | 约 `261 MiB`（含约 `221 MiB` `pandoc.exe`） | 约 **`28–35 MiB`**（整体瘦身 **~220 MiB**） |
| 打包资源映射（`electron-builder.yml`） | 仅复制 `workers/office/worker.py` | 使用 `filter: ['*.py']` 完整复制 `worker.py` 与 `markdown_render.py` 至 `resources/workers/office/` |
| 备包裁剪策略（`scripts/stage-office-python.mjs`） | 需特例保留 `pypandoc_binary-*.dist-info` | 无需任何特例保留，全量裁剪 `__pycache__`、`*.pyc`、`*.dist-info`、`*.egg-info` 并强制校验不存在 `pytest` / `pypandoc_binary` |

### 打包就绪自动化校验

- **[verify-package-readiness.mjs](../../scripts/verify-package-readiness.mjs)**：离线核对 `dist/desktop/`（6 项产物）、`dist/client/index.html`、`dist/helpers/{process-supervisor.exe,safe-apply.exe}`、`workers/office/{worker.py,markdown_render.py}` 与 `electron-builder.yml` 完整存在；强制断言 `dist/desktop/` 零 `.map` 泄漏、`dist/client/` 零未使用的 `blue-whale-girl.glb` 泄漏；校验 `workers/office/requirements.txt` 排除 `pytest` 与 `pypandoc-binary`，并输出核心目录字节统计表。
- **[packaging-readiness.test.ts](../../tests/integration/packaging-readiness.test.ts)**：自动化回归验证 `electron-builder.yml` 覆盖 `resolveDesktopPaths({ packaged: true, platform: 'win32' })` 要求的全部 4 项资源路径及 `workers/office/markdown_render.py`、`deleteAppDataOnUninstall: false`、生产/开发依赖分离以及 `node scripts/stage-office-python.mjs --dry-run` 正常通过。

## 2. v0.1 候选验收追踪矩阵（A1–A11）

依据[总体规划与系统设计 · 第 11 节验收矩阵](../superpowers/specs/2026-11-11-astrisle-system-design.md#11-验收矩阵)，下表将 A1–A11 逐项关联至当前仓库的自动化测试、第 20–22 阶段与历史实机证据，以及留待同版候选实测的手工项。

| ID | 验收场景 | 自动化测试与代码证据 | 阶段 / 历史实测证据 | 当前状态 | 剩余手工 / 干净环境 / 真实提供方检查 |
| --- | --- | --- | --- | --- | --- |
| **A1** | 从空目录创建项目 | [runtime-execution.test.ts](../../tests/integration/runtime-execution.test.ts)、[executor-workspace.test.ts](../../tests/integration/executor-workspace.test.ts)、[acceptance-checks.test.ts](../../tests/integration/acceptance-checks.test.ts) | [2026-11-24 DeepSeek Flash 实测](../validation/2026-11-24-deepseek-flash.md)（从零编程通过） | 自动化通过；历史真机通过 | 在固定 v0.1 候选安装包上使用真实模型提供方同版复验 1 次从零创建项目 |
| **A2** | 修改已有项目 | [workspace-apply.test.ts](../../tests/integration/workspace-apply.test.ts)、[runtime-apply.test.ts](../../tests/integration/runtime-apply.test.ts)、[winfs-apply.test.ts](../../tests/integration/winfs-apply.test.ts)、[safe-writeback.spec.ts](../../tests/e2e/safe-writeback.spec.ts) | [第十阶段写回与恢复](stage-10.md)；[2026-11-24 实测](../validation/2026-11-24-deepseek-flash.md)（修改已有项目与写回还原通过） | 自动化通过；历史真机通过 | 在无开发环境的干净 Windows 机器上通过安装包实测 `safe-apply.exe` 原项目写回与还原 |
| **A3** | 独立办公任务（DOCX / PPTX / XLSX） | [executor-office.test.ts](../../tests/integration/executor-office.test.ts)、[source-export.test.ts](../../tests/integration/source-export.test.ts)、`workers/office/tests/`（`pnpm.cmd test:publishing`）、[packaging-readiness.test.ts](../../tests/integration/packaging-readiness.test.ts) | [第十二阶段](stage-12.md)；[第二十阶段多输入原子交接](stage-20.md)；[2026-11-24 实测](../validation/2026-11-24-deepseek-flash.md#office-交付) | 纯 Python 渲染与回读自动化通过 | 1) 原生 Microsoft Word 打开多页中文 DOCX 检查字体、表格与分页（记录 Word 版本）；2) 真实模型在线复验原始两阶段 `source-publishing` 委托（合计 `30 -> 35`） |
| **A4** | 连续项目与不同目标 | [runtime-continuity.test.ts](../../tests/integration/runtime-continuity.test.ts)、[runtime-workspace-coverage.test.ts](../../tests/integration/runtime-workspace-coverage.test.ts)、[persistence-scalability.test.ts](../../tests/integration/persistence-scalability.test.ts) | [2026-11-24 实测](../validation/2026-11-24-deepseek-flash.md)（连续委托 `alpha` + `beta`、`phase: 1 -> 2` 通过） | 自动化通过；历史真机通过 | 在同版候选安装包上重启应用并执行跨期连续委托复验 |
| **A5** | 真实协作与返工 | [runtime-domain.test.ts](../../tests/integration/runtime-domain.test.ts)、[runtime-handoff-scope.test.ts](../../tests/integration/runtime-handoff-scope.test.ts)、[artifact-comparison.test.ts](../../tests/integration/artifact-comparison.test.ts)、[artifact-review-desktop.spec.ts](../../tests/e2e/artifact-review-desktop.spec.ts) | [第二十阶段记录](stage-20.md)（原子交接与复核范围自愈）；[2026-11-24 实测](../validation/2026-11-24-deepseek-flash.md)（调研定向返工通过） | 自动化通过；历史真机通过 | 真实模型在线双工作区复验两阶段办公委托与非 Office 双输入委托（无人工传话） |
| **A6** | 权限与部分交付 | [executor-policy.test.ts](../../tests/integration/executor-policy.test.ts)、[security-and-paths.test.ts](../../tests/integration/security-and-paths.test.ts)、[desktop-security.test.ts](../../tests/integration/desktop-security.test.ts)、[runtime-budget.test.ts](../../tests/integration/runtime-budget.test.ts) | [第二十一阶段安全加固](stage-21-optimization.md)（固定解析防 DNS Rebinding、IPC 与 Zip Bomb 防护） | 自动化通过 | 在同版候选中人工核验一次拒绝扩权并单独导出已验收成果 |
| **A7** | 取消、回执丢失、恢复 | [runtime-state.test.ts](../../tests/integration/runtime-state.test.ts)、[runtime-ownership.test.ts](../../tests/integration/runtime-ownership.test.ts)、[runtime-hardening.test.ts](../../tests/integration/runtime-hardening.test.ts)、[process-stop.test.ts](../../tests/integration/process-stop.test.ts) | [2026-11-24 实测](../validation/2026-11-24-deepseek-flash.md)（计划审批、预算追加、重启恢复与写回核查通过） | 自动化通过；历史真机通过 | 干净安装环境下实测 `process-supervisor.exe` 进程树停止与卸载重装后 AppData 数据保留 |
| **A8** | 业务与场景一致 | [client.spec.ts](../../tests/e2e/client.spec.ts)、[desktop.spec.ts](../../tests/e2e/desktop.spec.ts)、[island-weather.spec.ts](../../tests/e2e/island-weather.spec.ts)、[island-life.spec.ts](../../tests/e2e/island-life.spec.ts)、[scene-quality.spec.ts](../../tests/e2e/scene-quality.spec.ts) | [第二十一阶段天气与避雨](stage-21-weather.md)（雨天避雨、任务打断、减少动效与 2D 兼容） | 自动化通过 | 同机对比 3D 晴天／阵雨与 2D 模式下的固定模型委托结果，并采集 1080p 标准／低画质帧率与隐藏窗口开销 |
| **A9** | 原项目并发变化 | [native-apply.test.ts](../../tests/integration/native-apply.test.ts)、[winfs-apply.test.ts](../../tests/integration/winfs-apply.test.ts)、[workspace-perf-gc.test.ts](../../tests/integration/workspace-perf-gc.test.ts) | [第十阶段写回与恢复](stage-10.md)（并发修改冲突拦截与中断恢复） | 自动化通过；历史实测通过 | 干净安装环境下复核一次外部修改冲突拦截与恢复清单 |
| **A10** | 泛化能力 | [runtime-domain.test.ts](../../tests/integration/runtime-domain.test.ts)、[commission-web-research.test.ts](../../tests/integration/commission-web-research.test.ts)、[github-skills.test.ts](../../tests/integration/github-skills.test.ts)、[git-delivery.test.ts](../../tests/integration/git-delivery.test.ts) | [第十九阶段记录](stage-19.md)（GitHub 技能发现与隔离 Git 交付）；[2026-11-24 实测](../validation/2026-11-24-deepseek-flash.md)（公网日报与调研） | 自动化通过；历史实测通过 | 使用同版候选与真实提供方运行 1 项开发时未用过的开放委托，并在获准的 GitHub 测试仓库实际推送 1 次功能分支与核对 PR/CI |
| **A11** | 空间可理解、有性格 | [camera-navigation.spec.ts](../../tests/e2e/camera-navigation.spec.ts)、[station-labels.spec.ts](../../tests/e2e/station-labels.spec.ts)、[leisure.spec.ts](../../tests/e2e/leisure.spec.ts)、[partner-dialogue-desktop.spec.ts](../../tests/e2e/partner-dialogue-desktop.spec.ts)、[character-startup.spec.ts](../../tests/e2e/character-startup.spec.ts) | [第十七阶段](stage-17.md)；[第二十一阶段天气](stage-21-weather.md) | 自动化通过 | 安排首次使用者独立完成「找到当前任务、回复待答问题、查看成果」并记录任何卡点 |

> **说明**：所有自动化集成与 E2E 测试中的模型交互均采用本地回环脚本服务（不代表真实云模型端到端能力）。涉及真实模型、无开发环境 Windows 安装包、原生 Microsoft Word 排版与参考硬件 1080p 帧率基线的项目均已单列在“剩余手工检查”列中。

## 3. Windows 安装包构建与发布操作指南

以下命令均在仓库根目录的 Windows PowerShell（Node.js >= 22.13、已初始化 `.venv` 且存在系统 .NET Framework 4.x C# 编译器）中执行。

### 第一步：构建核心桌面、前端与 Windows 辅助程序

```powershell
pnpm.cmd typecheck
pnpm.cmd format:check
pnpm.cmd test --maxWorkers=2
pnpm.cmd test:publishing
pnpm.cmd build
```

### 第二步：运行 Stage 22 离线打包就绪校验与集成测试

```powershell
node scripts/verify-package-readiness.mjs
pnpm.cmd vitest run tests/integration/packaging-readiness.test.ts
```

通过后可确认：

- `dist/desktop/`、`dist/client/`、`dist/helpers/`、`workers/office/{worker.py,markdown_render.py}` 与 `electron-builder.yml` 全部齐全。
- `dist/desktop/` 无 `.map` 文件泄漏，`dist/client/` 无未使用的 `blue-whale-girl.glb`。
- `workers/office/requirements.txt` 仅包含纯 Python 办公生产依赖，不含 `pytest` 与 `pypandoc-binary`。

### 第三步：备包可重定位 Office Python（`dist/office-python/`）

先做离线预检（不联网、不写盘）：

```powershell
node scripts/stage-office-python.mjs --dry-run
```

联网环境直接下载官方 Python 3.12 embeddable x64 并安装生产 wheel：

```powershell
node scripts/stage-office-python.mjs --download
```

离线 / 镜像环境可传入本地压缩包与 wheelhouse 目录：

```powershell
node scripts/stage-office-python.mjs `
  --python-zip C:\path\to\python-3.12.10-embed-amd64.zip `
  --wheel-dir C:\path\to\office-wheelhouse
```

完成后脚本会自动验证 `dist/office-python/python.exe` 能正常导入 `docx`、`openpyxl`、`pptx`、`PIL.Image`、完成 `workers/office/worker.py` 的 `capabilities` 握手、且不包含 `pytest` 或 `pypandoc_binary`，同时写出 `dist/office-python/manifest.json`（含全量文件 SHA-256 哈希与总字节数）。

### 第四步：使用 `electron-builder` 生成 NSIS 安装包与免安装目录

```powershell
pnpm.cmd dlx electron-builder --win nsis dir --x64 --config electron-builder.yml
```

构建产物位于 `release/` 目录：

- `release/Astrisle Setup <version>.exe`：用户态 NSIS 安装器（`perMachine: false`、`oneClick: false`、支持自选安装目录、卸载保留用户数据 `deleteAppDataOnUninstall: false`）。
- `release/win-unpacked/`：可直接核查 `resources/helpers/`、`resources/workers/office/*.py` 与 `resources/office-python/` 目录布局的解包目录。

记录安装包校验和以供验收留档：

```powershell
Get-FileHash release\*.exe -Algorithm SHA256 | Format-List
```

### 第五步：干净 Windows 机器试装核对清单

1. 在未安装 Node.js 与 Python 的 Windows 10/11 x64 机器上运行 `Astrisle Setup *.exe` 完成安装。
2. 首次启动后验证默认回退角色加载正常、无 CSP 或缺失资源报错；配置真实模型提供方并测试连接。
3. 执行一次包含 Markdown -> DOCX/PPTX 与 CSV -> XLSX 的委托，确认纯 Python Office 渲染通过且产物可导出、可在原生 Microsoft Word / PowerPoint / Excel 打开。
4. 对本地导入项目执行预览、原项目写回与还原，确认 `resources/helpers/safe-apply.exe` 与 `process-supervisor.exe` 工作正常。
5. 开启并验证日报计划任务唤醒，随后卸载并重装 Astrisle，核对用户数据目录中的模型配置、项目副本与 SQLite 历史均保持完整。
