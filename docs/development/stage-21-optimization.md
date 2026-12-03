# 第二十一阶段前序 · 全面安全加固、性能收敛与 v0.1 打包基座

2026-12-03 基于第二十阶段基线 `main@f1947b2` 完成一轮面向 v0.1 试装候选的系统性优化，覆盖网络与进程边界加固、多协议 LLM 归口与上下文压缩、SQLite Migration v8 与工作副本回收、桌面与前端产物体积收敛、CI 并行化及 Windows 独立安装包基础设施。[第二十阶段记录](stage-20.md) · [第 20–22 阶段开发计划](../superpowers/plans/2026-11-27-v01-candidate-roadmap.md)

## 1. 安全边界、防 DNS Rebinding 与 SSRF 加固

- **固定解析防 DNS Rebinding（消除 TOCTOU）**：[网页执行器](../../packages/executor/src/web.ts) 引入 `createPinnedLookup` 与独立连接（`agent: false`），在发起单跳 HTTP/HTTPS 请求（含 3xx 重定向链）前仅解析一次并复用已校验的公网 IP，避免校验与建连之间被二次解析切向内网。`isRestrictedIpAddress` 补全 IPv6 Zone ID 剥离、IPv4-mapped / 嵌入 IPv4 地址提取与全量私网、环回、链路本地、CGNAT、ULA 拦截；显式放行的本机测试源保持受控可用。[安全与路径测试](../../tests/integration/security-and-paths.test.ts)
- **桌面 IPC、预览过期与资产校验隔离**：[桌面主进程](../../apps/desktop/src/main.ts) 收紧 IPC 标识符正则校验，为写回预览增加过期自动清理（`pruneExpiredApplies`）；[角色模型校验器](../../apps/desktop/src/character-validator.ts) 使用独立隔离 Session 分区并新增安全的 [MTL 解析器](../../apps/desktop/src/mtl-parser.ts)，避免外部纹理路径穿越或非受控解析；同步加固 [安全响应头](../../apps/desktop/src/security.ts)。[桌面校验与桥接测试](../../tests/integration/desktop-mtl-and-bridge.test.ts)
- **进程与路径守护、Office 解压炸弹防护**：[路径守卫](../../packages/executor/src/path-guard.ts)、[子进程监督](../../packages/executor/src/process.ts) 与 [ProcessSupervisor.cs](../../workers/process/ProcessSupervisor.cs) 统一绝对本地路径检查与子进程收敛；[Office 工作进程](../../workers/office/worker.py) 改用流式条目解包（`read_archive_entry`），强制单条目 `64 MiB` 与整包（含内嵌图表工作簿）累计 `128 MiB` 解压上限，防范 OOXML Zip Bomb。
- **运行态密钥脱敏**：[运行时](../../packages/runtime/src/index.ts) 与 [模型提供方](../../packages/runtime/src/provider.ts) 统一通过 `redactString` / `redactValue` / `redactText` 过滤错误与工具输出中的凭据片段。

## 2. 多协议 LLM 归口、Token 计量与上下文压缩

- **统一多协议响应与计量**：[模型提供方](../../packages/runtime/src/provider.ts) 归口 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 与 Gemini 四类协议的请求、文本抽取与响应体积上限（`16 MiB`）、默认 `120s` 超时控制，并将各协议 `usage` 字段统一映射为 `TokenUsage`（`inputTokens`、`outputTokens`、`cachedTokens`）。[多协议提供方测试](../../tests/integration/provider-protocols.test.ts)
- **委托级 Token 累计与活跃时长预算**：[共享契约](../../packages/contracts/src/index.ts) 与 [运行时](../../packages/runtime/src/index.ts) 按委托持续累计 `tokenUsage` 与 `activeMilliseconds`，在达到 `budget.maxMinutes` 时按预算暂停委托，同时追踪受污染上游（`hasTaintedUpstream`）防止脏输入静默流入下游。
- **结构化工具截断与多轮上下文压缩**：`serializeToolResultForModel` 在保留关键元字段的前提下采用首尾截断策略控制单次工具回传体积；`compactMessagesForContext` 在多轮执行期间自动压缩早期冗长工具消息，缓解长委托上下文膨胀导致的超限与额外开销。[运行时加固测试](../../tests/integration/runtime-hardening.test.ts)

## 3. SQLite Migration v8 与工作副本 I/O / 垃圾回收

- **持久化结构升级（Migration v8）**：[持久化层](../../packages/persistence/src/index.ts) 为 `projects` 增加 `active_ms` 列，为 `apply_operations` 增加 `summary_data` 摘要列，建立 `calls_by_state` 索引，并新增 `partner_dialogues` 持久化表，降低列表恢复与写回记录加载成本。[持久化扩展性测试](../../tests/integration/persistence-scalability.test.ts)
- **有界并发 I/O 与工作副本 GC**：[工作副本管理](../../packages/workspace/src/index.ts) 与 [原项目写回](../../packages/workspace/src/apply.ts) 引入有界并发复制与哈希校验（`runBounded`、`hashWorkspacePaths`）、纯子目录防符号链接检查与原生写回状态检测，并新增 `gcWorkspaceData` 清理陈旧工作副本、暂存区与过期备份，同时加固 [Git 分支交付](../../packages/workspace/src/git-delivery.ts)。[工作区性能与 GC 测试](../../tests/integration/workspace-perf-gc.test.ts)

## 4. 桌面与前端产物体积收敛及 3D WebGL 韧性

- **桌面产物压缩与 Sourcemap 分离**：[桌面构建脚本](../../scripts/build-desktop.mjs) 在生产构建默认开启 `minify` 并清理 `.map` 产物（仅在 `ASTRISLE_DEV=1` 或 `ASTRISLE_SOURCEMAPS=1` 时生成）。
- **移除随包内置的大体积示例模型**：移除 `apps/client/public/models/blue-whale-girl.glb`（约 `4.0 MiB`）静态打包冗余，开发演示与用户自定义模型继续按 `.astrisle-dev/` 及用户数据目录加载，不随公开安装包分发。
- **前端构建与 3D 场景 WebGL 上下文保护**：收紧前端分包体积，并在 3D 场景中补充 WebGL Context 丢失检测与恢复保护，防止驱动重置或长时间后台切换后画布永久黑屏。

## 5. CI 并行化与 Windows v0.1 打包基座

- **CI 流水线并行拆分**：将类型/格式检查、单元与集成测试、Office 回环测试、桌面构建及 UI 端到端检查按依赖拆分为并行任务，缩短 Windows Runner 整体耗时。
- **Office Python 生产/测试依赖分离**：[生产依赖](../../workers/office/requirements.txt) 显式锁定运行时直接引用的 `Pillow==13.0.0` 并移除 `pytest`；开发与测试依赖移至 [开发依赖](../../workers/office/requirements-dev.txt)（以 `-r requirements.txt` 继承生产依赖）。
- **可重定位 Office Python 备包脚本**：新增 [stage-office-python.mjs](../../scripts/stage-office-python.mjs)，支持 `--dry-run` / `--check` 无网预检、`--python-zip` 离线备包与 `--download` 拉取官方 Python 3.12 embeddable x64 包，自动启用 `python312._pth` 的 `import site`、仅安装生产 wheel、裁剪 `pytest` / `__pycache__` / 非必要 `.dist-info`（保留 `worker.py` 定位 `pandoc.exe` 所需的 `pypandoc_binary-*.dist-info`），输出 `dist/office-python/manifest.json`（SHA-256 清单），并单独统计 `pandoc.exe`（Windows x64 约 `221 MiB`）的体积占比供发布追踪。
- **Windows 安装包配置**：新增 [electron-builder.yml](../../electron-builder.yml)（`appId: com.astrisle.studio`、`productName: Astrisle`、输出 `release/`、目标 `nsis` 与 `dir` x64）。`extraResources` 与 [打包路径解析](../../apps/desktop/src/paths.ts) 一一对齐（`helpers/process-supervisor.exe`、`helpers/safe-apply.exe`、`workers/office/worker.py`、`office-python/`）；NSIS 配置为用户态安装（`perMachine: false`、`oneClick: false`、`allowToChangeInstallationDirectory: true`）且 `deleteAppDataOnUninstall: false`，确保卸载或重装后用户模型、工作空间与 SQLite 数据得以保留。

## 6. 已验证范围与第二十二阶段待办

### 本轮已验证（本地 / 自动化）

- 安全与路径加固、多协议提供方、运行时上下文压缩与预算、SQLite Migration v8、工作副本 GC 及桌面校验桥接等新增与既有单元/集成用例（模型交互使用本地回环脚本服务）。
- Office 办公转换与回读套件（`pnpm.cmd test:publishing`，17/17 通过），确认拆离 `pytest` 与显式锁定 `Pillow==13.0.0` 后功能无回退。
- `node scripts/stage-office-python.mjs --dry-run` 预检通过，确认无网络依赖、生产依赖清单校验与打包路径映射正确。
- 格式化与代码规范校验通过。

### 留待第二十二阶段（v0.1 试用候选实测）

- **真实安装包构建与无开发环境试装**：实际运行 `scripts/stage-office-python.mjs` 生成 `dist/office-python/`，执行 `electron-builder` 产出 NSIS / `dir` 安装包并记录安装包 SHA-256 与实际体积；在无 Node/Python 开发环境的 Windows 机器完成首次启动、模型配置、Office 转换、写回/还原、日报定时唤醒及卸载重装数据保留实测。
- **真实云模型在线验收**：使用真实模型提供方（如 DeepSeek Flash、OpenAI、Anthropic、Gemini）复验两阶段办公委托、Token 统计准确性及 GitHub 测试仓库的功能分支与 PR 交付。
- **原生 Word 检查与性能基线**：在原生 Microsoft Word 中检查多页中文 DOCX 字体、表格与分页，并在参考 Windows 机器采集 1080p 标准/低画质帧率、隐藏窗口开销及长时间运行内存基线。
