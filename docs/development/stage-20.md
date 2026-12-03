# 第二十阶段 · 多输入原子交接、存储减负与打包安全加固

2026-11-28 由 [PR #15](https://github.com/orange11-forever/Astrisle/pull/15) 合并至 `main@f1947b2`。本阶段聚焦解决两阶段办公委托实测暴露的多输入半途交接与复核范围偏差，并同步完成 SQLite 增量读写、打包态外部资源解耦、渲染层 CSP、网络私网解析拦截及主舞台底栏直达。[实施计划](../superpowers/plans/2026-11-27-architecture-and-handoff-hardening.md) · [此前实测问题](../validation/2026-11-24-deepseek-flash.md#office-交付)

## 多输入交接与复核范围自愈

1. **按整单完成度触发下游派发**：`artifact_available` 依赖统一要求上游作者已完成 `complete_task`（状态进入 `awaiting_review` 或 `passed`）并具备有效当前成果后才唤醒下游。多文件作者发布首份文件期间，下游渲染或整合任务保持等待，消除首份文件落盘即抢跑导致 `inputVersions` 固定残缺的问题。同一任务内重复修订同一路径产生的历史版本仍正常兼容。[任务就绪规则](../../packages/domain/src/index.ts) · [交接与范围回归测试](../../tests/integration/runtime-handoff-scope.test.ts)
2. **收敛复核视野并支持范围自愈**：`review` 任务的用户负载只暴露本次固定的待审输入及其自身历史版本链，并提供 `expectedReviewVersionIds`，不再向复核人混入下游渲染任务或无关任务的成果列表。当复核人已完成真实文件检查但 `submit_review` 传入越界版本或漏列应审版本时，运行时返回 `REVIEW_VERSION_SCOPE_MISMATCH` 与应审版本列表，允许在原步数预算内就地纠正；缺乏有效文件检查证据（如仅列目录或字节变更）仍降级为 `unable_to_verify` 并暂停委托。[运行时复核逻辑](../../packages/runtime/src/index.ts)

## 持久化扩展性与前端减负

- **SQLite 摘要索引与增量事件（Migration v7）**：为 `projects` 表增加 `summary_data` 列并自动回填旧库，提供 `RuntimeStore.commissions()` 供 `bootstrap()` 读取委托列表，避免每次启动或刷新时反序列化历史委托的大体积证据和事件。`save()` 在 `outbox` 已连续落盘 `1..max_seq` 时仅追加新增事件，消除 $O(N^2)$ 重复写入；遇到跳号缺口时自动回退幂等补齐。[持久化实现](../../packages/persistence/src/index.ts) · [扩展性测试](../../tests/integration/persistence-scalability.test.ts)
- **前端状态与静态图元池化**：`onSnapshot` 原地同步已知委托摘要，仅在新委托到达时请求 `bootstrap()`。主舞台底部 `.commission-dock` 在存在待答请求、待验收成果或委托暂停时展示原因摘要与一键跳转按钮（兼容 `390×844` 窄视口）。主岛静态基础几何体与标准材质改为模块级单例缓存。[底栏推导测试](../../apps/client/src/dock-status.test.ts) · [场景实现](../../apps/client/src/Scene.tsx)

## 打包资源解耦与安全边界

- **开发态与打包态路径分离**：新增 `resolveDesktopPaths` 区分开发目录与 `app.isPackaged` 下的 `process.resourcesPath`，为后续制作自包含 Windows 安装包准备好 `process-supervisor.exe`、`safe-apply.exe` 及 Office Python 的外部资源定位，同时延长首次能力探测超时以兼容冷启动环境扫描。[路径解析](../../apps/desktop/src/paths.ts)
- **渲染层 CSP 与私网解析拦截**：为主窗口本地文档响应注入严格 `Content-Security-Policy`（生产态禁止外联 `connect-src` 与内联脚本，保留模型与贴图所需的 `data:` / `blob:`）。`web_read`（含逐跳 3xx 重定向）与 `web_search` 在发起请求前通过 `dns.lookup` 与 `node:net` `BlockList` 拒绝解析到环回、链路本地、RFC1918 私网、CGNAT、ULA 及 `::ffff:` 映射地址的域名，防止 DNS Rebinding 访问内网服务；显式授权的本机测试源保持放行。[安全与路径测试](../../tests/integration/security-and-paths.test.ts)

## 验证范围与待补实测

2026-11-27 至 11-28 在本地 Windows x64 与 GitHub Actions Windows 环境完成验证（模型相关自动化测试使用本地回环脚本服务）：类型检查与格式检查通过，59 个测试文件中的 **555 项单元与集成测试**、**17 项 Office 测试**、桌面构建及 **71 项 Edge／Electron 测试**全部通过（1 项系统时钟唤醒默认跳过）。

原始两阶段 `source-publishing` 办公委托在真实云模型（如 DeepSeek Flash）下的在线复验，以及接入 `electron-builder` 制作独立安装包留待下一轮执行。[第 20–22 阶段路线图](../superpowers/plans/2026-11-27-v01-candidate-roadmap.md)
