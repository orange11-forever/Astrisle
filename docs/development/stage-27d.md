# 第 27D 阶段 · Microsoft Learn 只读检索

[使用步骤](../../README.md#microsoft-learn-只读检索) · [技能中心](stage-27c.md) · [后续计划](modern-features-backlog.md)

新委托可以单独授权伙伴检索 [Microsoft Learn](https://learn.microsoft.com/en-us/training/support/mcp)。例如，作者检索 PowerShell 的 Get-Help，读取官网原文，把说明和出处一同交付。复核伙伴需要打开交付版本，并独立读取它引用的页面。

## 授权和工具发现

1. [新建委托](../../apps/client/src/components/CommissionModal.tsx)默认关闭 MCP。勾选后，提交时将 `learn.microsoft.com` 加入本次网页来源。取消联网会清除 MCP 选项。手填域名只授权网页读取。旧委托和其他岛屿不会自动获得 MCP 权限。
2. [提交校验](../../packages/contracts/src/submission.ts)、[运行时](../../packages/runtime/src/index.ts)与[执行器](../../packages/executor/src/learn-mcp.ts)核对开关、联网权限和完整域名。沿用现有提交与技能中心查询接口，渲染进程没有直连外部服务的入口。
3. [任务权限](../../packages/runtime/src/task-tool-access.ts)同时决定工具列表和技能中心说明。本任务或上游已启用外部 GitHub 指南时，任务不能向该服务发送检索词。伙伴需要工具时才连接服务，查看目录和历史记录不会发起请求。
4. 每次检索单独建立会话，按 [MCP 初始化流程](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)发送 `initialize` 与 `notifications/initialized`，再用 [tools/list](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) 发现工具。只允许预设的 `microsoft_docs_search`。若只读标记、工具名或查询参数结构不匹配，直接停止。服务返回的指令、其他工具和动态说明不会加入伙伴提示词。

## 请求和回执

- 只连接 [微软公布的 HTTPS 端点](https://learn.microsoft.com/en-us/training/support/mcp-developer-reference)。按 [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 处理 JSON 与 SSE 回复，核对请求编号。复用网页工具的地址检查和固定解析结果，拒绝重定向。发现最多 4 页，每页最多 64 项。握手、发现和调用共用 20 秒期限，每次响应最大 1 MiB。结束时尝试释放本次会话，取消或超时后停止请求。
- 工具只接受 `query`，最多 256 个字符。允许文字、数字、空格和常见技术词标点，拒绝额外参数、路径分隔符和已识别的凭据。服务会收到检索词，语法检查无法辨认所有私密内容，请仅查询公开信息。
- 最多提供 8 条指向 `https://learn.microsoft.com` 的文档线索。检索摘要按外部资料处理。调研成果须绑定自己读取原文的 `web_read` 回执，复核仍需独立核查。MCP 检索回执不能代替原文证据。
- [调用记录](../../packages/runtime/src/runtime-tools.ts)关联委托、任务、伙伴和运行编号，保存结果与状态，省略 MCP 请求参数和会话头。成功发现工具后，[技能中心](../../packages/runtime/src/skill-center.ts)展示发现数量，查询成功后再展示线索数量。重启时，中断的 MCP 读取按只读请求处理，保留记录，不自动重放。

## 验证

[协议与联调测试](../../tests/integration/learn-mcp.test.ts)覆盖缺失授权、参数拒绝、会话关闭、分页、错误编号、进度通知、取消和超时，使用脚本模型与受控回复核对交付、独立复核、跨岛隔离和重启。[任务授权测试](../../tests/integration/task-tool-access.test.ts)核对外部指南限制。[桌面测试](../../tests/e2e/web-research-desktop.spec.ts)检查表单与 IPC，[浏览器测试](../../tests/e2e/skill-center.spec.ts)核对目录与使用记录。

默认测试不访问 Microsoft Learn。要用系统 DNS 试查公开关键词，可在一次性 PowerShell 会话中运行以下命令。

```powershell
$env:ASTRISLE_TEST_LEARN_MCP = '1'
pnpm.cmd exec vitest run tests/integration/learn-mcp.test.ts --maxWorkers=1
```

### 2026-12-27 Windows 回归

| 检查 | 结果 |
| --- | --- |
| MCP、权限、技能中心、执行器和网页调研定向测试 | 6 个文件，56 项通过，含下列全量验证中的用例 |
| `pnpm.cmd typecheck`、`pnpm.cmd format:check` | 通过 |
| `pnpm.cmd test --maxWorkers=2` | 95 个文件，929 项通过 |
| `pnpm.cmd test:publishing` | Office 回读 20 项通过 |
| `pnpm.cmd build` | 客户端和桌面构建通过 |
| `pnpm.cmd test:ui --retries=0` | Edge 77 项、Electron 23 项通过，需显式启用的 Windows 日报定时唤醒跳过 1 项 |

回归中补充了 SSE 进度通知和文档链接协议检查。客户端会忽略进度通知并继续等待对应回复，拒绝与微软页面同源的 `blob:` 链接。

### 2026-12-27 Windows 公网验证

本机系统解析将域名映射到 `198.18.0.0/15` 保留网段，默认执行器返回 `SCOPE_DENIED`，未发送查询。隔离验收通过执行器已有的 `lookup` 测试接口提供公网 DNS 的 A 记录，保留地址校验、原始域名和 HTTPS 证书检查。应用不自带备用 DNS，也没有修改系统网络设置。

隔离运行使用本地脚本模型、真实 Microsoft Learn MCP 和真实网页。查询 `PowerShell Get-Help` 时发现 3 个工具，返回 8 条可用线索。Mori 读取 [Get-Help 官方页面](https://learn.microsoft.com/powershell/module/microsoft.powershell.core/get-help?view=powershell-7.6)并交付文件，Luma 读取文件并独立查询同一页面。两份网页回执分别属于不同任务，委托进入待验收状态。重启后仍能核对成果来源和检索记录。脚本指定了操作顺序，真实模型自主选择工具及撰写质量另行验收。
