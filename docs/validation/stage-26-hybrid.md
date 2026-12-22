# 第 26 阶段 · 伙伴求助与生活对话验证

2026-12-22 在 Windows x64 上从 `main@cd871c2` 继续开发，代码和测试见 `13ac201`。Node.js 22.22.0，pnpm 11.21.0。自动化在隔离工作区使用合成角色和本地回环 HTTP 服务，保留真实 SQLite、文件读写、运行时调度和桌面 IPC。没有调用付费模型，也没有修改用户的岛屿、角色模型或生活对话授权。

## 验证范围

| 编号 | 复现入口 | 观察结果 |
| --- | --- | --- |
| T1 点名 | [点名指派桌面测试](../../tests/e2e/lead-assignment-desktop.spec.ts) | 从 3D、2D 分别指派同名伙伴，重启后核对作者、独立复核和版本归属。 |
| T2 旁观 | [本地日程](../../tests/integration/life-schedule.test.ts)和[生活隐私桌面测试](../../tests/e2e/life-privacy-desktop.spec.ts) | 使用种子 444 回放十分钟，覆盖独处、茶席和天气。默认关闭时两位伙伴自动完成茶席，回环服务收到 0 次请求。 |
| T3 打断 | [双人茶席](../../tests/e2e/shared-tea-desktop.spec.ts)和[场景对照](../../tests/e2e/scene-parity-desktop.spec.ts) | 覆盖行走、落座、举杯时派单及座位释放。2D、晴天、雨天、减少动效四组均为两次写入、两次读取，文件 SHA-256 相同，均已验收。 |
| T4 成本 | [用量](../../tests/integration/life-usage.test.ts)和[模型对话](../../tests/integration/life-dialogue.test.ts) | 两岛共享上限 3 次，间隔不足 30 分钟、当日第 4 次、回拨和重复事件都不会补发。限流、服务错误、断连、非法响应和 10 秒超时均只发送一次。用量不完整时标记未知。 |
| T5 求助 | [证据校验](../../tests/integration/peer-evidence.test.ts)、[咨询调度](../../tests/integration/peer-consultation.test.ts)、[采纳与复核](../../tests/integration/peer-adoption.test.ts)、[对账判据](../../tests/integration/acceptance-peer.test.ts)与[历史版本](../../tests/e2e/peer-consultation-desktop.spec.ts) | 本地脚本覆盖两人互问、并发去重、工作抢占、30 秒超时、不可变版本、原始资料回执和过期决定。真实模型自主求助仍待验证。 |
| T6 隔离 | [生活对话](../../tests/integration/life-dialogue.test.ts)、[恢复](../../tests/integration/life-recovery.test.ts)和[桌面隐私](../../tests/e2e/life-privacy-desktop.spec.ts) | 出站请求无私有项目和昵称标记。删除时在途回复不再写回，重启仍保留已用次数。更换模型后须重新开启。工作快照不受生活对话影响。 |

## Windows 验证

| 检查 | 结果 |
| --- | --- |
| `pnpm.cmd typecheck`、`pnpm.cmd format:check` | 通过。 |
| `pnpm.cmd test --maxWorkers=2` | 85 个文件、795 项通过。新增跨阶段联调用例后，复用已构建的 Windows 辅助程序运行 `pnpm.cmd exec vitest run --maxWorkers=2`，85 个文件、796 项全部通过。 |
| `pnpm.cmd test:publishing` | 20 项通过。 |
| `pnpm.cmd build` | 客户端与桌面端构建通过。Vite 报告 Zod 的注释位置和 Three.js 分包体积警告。 |
| `pnpm.cmd test:ui` | Edge 与 Electron 共 85 项通过、1 项按默认设置跳过。跳过的 [Windows 日报定时唤醒](../../tests/e2e/daily-news-windows-wake.spec.ts)需要显式启用系统计划任务。本轮未启用。 |

生活隐私桌面测试在首轮联调中遇到同名按钮和重启后岛屿订阅尚未建立的问题。改为定位顶栏按钮，等目标岛屿的经历列表就绪后再核对。另为两次测试启动指定同一白天时区，避免夜间作息阻止茶席，独立复跑通过。测试只更改隔离进程的环境。

## 两类请求的用量核对

[同一委托的联调用例](../../tests/integration/peer-adoption.test.ts)先让作者求证、采纳并发布文件，另一位伙伴独立读取后复核。全部验收触发一次生活对话。脚本服务为咨询返回 19 个输入 token 和 7 个输出 token，为生活对话返回 17 个输入 token 和 11 个输出 token。工作统计停留在 19 和 7，生活记录显示 17 和 11。重启后仍只有一次生活请求，重复验收也未增加次数。这些数字用于核对两份记录的归属，不代表真实模型价格或实际用量。

## 对账过程的独立判据

[合成场景](../../tests/acceptance/peer-reconciliation.json)的初报净额为 100，明细有三笔退款 10、10、7，正确净额为 93。验收器先导出并校验文件，再用同一委托的事件序号、版本号、哈希和回执编号检查退回、提问、引用、采纳、原作者修正及另一位伙伴对新版的独立读取。只有内容和过程均通过才调用 `accept`。

- 正例保留初稿，修正稿经独立复核后被接受。
- 对照组交付正确的 93，但没有求助，或先改稿再补采纳。两者均命中 `peer-proof-missing`，保留导出文件，未自动接受。
- 伪造引用、错用旧版复核、提问人自审和过早失效均被拒绝。

本机执行 `pnpm.cmd acceptance --scenario-file tests/acceptance/peer-reconciliation.json --check` 返回 `not_run` 和 `providerConfigured: false`。这次预检没有发出模型请求。完成第 26 阶段的整体验收还需单独授权并配置真实提供方，在两次隔离运行中核对至少一条零人工干预的完整求助纠错记录。真实蓝发模型的同机长时间帧率、隐藏窗口资源占用和人工观察也未纳入本轮自动化。第 24、25 阶段的安装包验收保持原状态。
