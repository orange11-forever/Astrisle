# 第 23 阶段 · 自动返工、双输入交接和桌面验证

后续的[第 23.5 阶段复验](2026-12-19-stage23-5-deepseek.md)已完成。下文的验证数量及版本问题对应修复前的提交，保留用于对照。

2026-12-19，从 `main@4611e63` 开始，测试代码为 `44fdc08`。首轮本机验证使用脚本服务。随后用真实 DeepSeek Flash 复验 4 个样本，交付内容均通过，但 4 期办公委托中有 1 期没有沿用上游源稿版本。[真实模型结果](2026-12-19-deepseek-flash.md) · [阶段计划](../superpowers/plans/2026-12-19-v01-rc1-roadmap.md) · [首版验收表](v01-candidate-template.md)

## 复现与修正

1. 两期委托分别检查文件内容时，即使第二期覆盖了要求保留的原件，也可能通过验收。现在可以在第二期及后续阶段声明 `preserveFromPrevious`。验收器在接受本期成果前比对两次导出中指定路径的 SHA-256。两边都必须有有效哈希。未声明的文件仍可以更新，例如连续委托的 `status.json`。
2. 普通复核退回后，同名新版缺少直接的 `previousVersionId`。以往版本历史还能通过返工事件分组，但复核上下文只沿显式版本关系取历史。现在返工任务保存本次实际退回的版本，发布同路径文件时链接对应旧稿。补交的新文件不继承其他文件的历史，也不放宽定向返工和联网来源限制。
3. 复核伙伴退回上游成果后，普通排队任务有时仍依赖状态已变为 `rework_required` 的旧任务。现在一并更新排队任务的依赖 ID 与原有交接条件。回归覆盖返工补交一份说明，下游等待新版和说明全部就绪。同一位复核者一次退回两项相互依赖的成果时，先核对两份返工额度，再统一重连依赖，任务数组顺序不影响结果。
4. 已经消费旧版的下游以前可能卡在待审或复用旧基线。现在会为受影响的工作创建新任务和工作副本，失效产物仍保留历史。下游已经交了一份文件时，须重交该路径，还可以补齐没来得及发布的文件。定向返工、已绑定网页来源的成果仍遵守原路径限制。
5. 工具开始前再次核对任务和输入，已替换任务的迟到模型响应不会启动新写入，迟到的模型失败也不会暂停新任务。若关联请求仍需回复，或非模型工具尚无确定回执，委托会保守暂停，待核查后继续。

[交接时序回归](../../tests/integration/runtime-handoff-scope.test.ts) 覆盖联合退回的两种任务顺序、额度不足后续跑、已待审、已过审、模型请求在途、迟到的错误响应、部分发布和准备工具期间的输入失效。

## 两期 Office

[内置场景](../../tests/acceptance/scenarios.ts) 保留了原始目标和内容判据。脚本提供方安排两位伙伴交叉复核，实际执行文件写入、Office 渲染、复核回读、SQLite 持久化和导出。每期保留源稿和成品的版本标识，核对 Word、PowerPoint 来自本期 Markdown，Excel 来自本期 CSV。

| 独立样本 | 第一期 | 第二期 | 保留原件 | 人工干预 |
| --- | --- | --- | --- | --- |
| `source-publishing-AYlpbQ` | 5/5，合计 30 | 10/10，合计 35 | 5/5 | 0 |
| `source-publishing-JEtvfq` | 5/5，合计 30 | 10/10，合计 35 | 5/5 | 0 |

两份本机脚本样本的运行器 SHA-256 为 `a9193704779c46d1c473b43c7f9872caf4760513499f7263659dd0eaf1156e65`。每期均用 9 步，最终状态为 `accepted`。每个样本另有 4 项源文件与导出完整性检查。原始证据保留在 `.astrisle-acceptance/stage23/scripted-office/<样本编号>/` 的 `report.json` 和 `scripted-validation.json`。脚本预先确定了分工。真实模型的任务图、版本关系与偏差见[独立实测](2026-12-19-deepseek-flash.md)。

## 双输入和自动返工

[双输入委托](../../tests/acceptance/dual-input.json) 由两位伙伴分别读取订单和退款。下游读取两份已发布摘要，取得收入 120 与退款 20。[集成测试](../../tests/integration/dual-input.test.ts) 覆盖首轮算对、首轮误算为 140 后修正、返工只补说明却漏交原件三条路径。漏交时完成请求被拒，没有接受成果，也没有导出。

在误算样本中，复核伙伴读取实际文件，按原始明细核算后返回 `changes_requested`。原作者更正为 100，由另一位伙伴重新读取并复核。测试核对旧稿哈希、退回原因、新版前序编号、两份输入版本与两次互不混用的检查回执。脚本注入了错误，不能据此估算真实模型纠错率。

## 桌面场景

[Electron 回归](../../tests/e2e/scene-parity-desktop.spec.ts) 使用隔离目录、合成角色和本地 HTTP 脚本服务。2D、3D 晴天、阵雨及减少动效四组均进入 `accepted`。两份文本成果逐个比对 SHA-256，每组各有 2 次 `workspace_write`、2 次 `workspace_read`，4 份回执与工具开始、结束事件相符。两位作者共用同一目标工位时都能开始工作。阵雨用例在角色取得避雨位置后派发任务，实际到达不同避雨点由[浏览器天气测试](../../tests/e2e/island-weather.spec.ts)单独覆盖。

## Windows 内部验证包

[本机验证记录与同版验收表](2026-12-19-stage23-windows.md)对应提交 `44fdc08`，本地产物为 `release/stage23-44fdc08/Astrisle Setup 0.1.0-dev.23.2.exe`。使用现有嵌入式 Python 前，已按清单核对 1,167 个文件和生产依赖版本。解包启动后，通过桌面接口提交两期委托，分别核对 5 份与 10 份导出文件的字节，完全退出再启动后两单仍为已验收。

## 最终 Windows 验证

以下结果来自本地提交 `44fdc08`，后续仅整理文档。共 756 项自动化测试通过，1 项按默认配置跳过。

| 命令 | 结果 |
| --- | --- |
| `pnpm.cmd typecheck`、`pnpm.cmd format:check` | 通过 |
| `pnpm.cmd test --maxWorkers=2` | 70 个文件，662 项通过 |
| `pnpm.cmd test:publishing` | 20 项通过 |
| `pnpm.cmd build` | 通过，Vite 保留大分块和第三方注释警告 |
| `pnpm.cmd test:ui` | Edge 与真实 Electron 共 74 项通过。需要开启真实 Windows 计划任务的 `daily-news-windows-wake.spec.ts` 默认跳过 |
| `node scripts/verify-package-readiness.mjs`、`node scripts/stage-office-python.mjs --dry-run` | 通过 |

上述自动化套件使用本地脚本模型和隔离的本地 Git 裸仓库。真实提供方复验单独计数。预览包没有发布到 GitHub，当前分支没有远端 CI 结论。

## 验证中发现的问题

首次全量桌面测试期间检查项已更新，运行的旧构建还未暴露实时工位信息，导致场景一致性检查失败。后续将构建与测试版本对齐，并在加载桌面用例前检查场景产物。另一轮 GitHub 技能恢复测试偶发中文字符损坏。拆开 UTF-8 标点的多字节序列确认原因为脚本服务器逐块解码，已改用请求流的 UTF-8 解码器，保留原有全文相等断言。

## 真实提供方复验

按[模型配置步骤](../development/stage-9.md#使用)准备真实提供方。在工作区根目录使用隐藏输入，不将密钥写到命令行。以下命令可复跑两个原始办公样本、一个独立双输入样本和一个包含账目差异的返工样本。

```powershell
pnpm.cmd acceptance --scenario source-publishing --check --key-stdin
pnpm.cmd acceptance --scenario source-publishing --repeat 2 --output .astrisle-acceptance/stage23/live-office --key-stdin
pnpm.cmd acceptance --scenario-file tests/acceptance/dual-input.json --output .astrisle-acceptance/stage23/live-dual --key-stdin
pnpm.cmd acceptance --scenario-file docs/validation/2026-12-19-review-correction.json --output .astrisle-acceptance/stage23/live-rework --key-stdin
```

逐份检查报告中的模型标识、任务图、固定输入、首次失败、独立复核及新旧版本。遇到真实模型首轮全对的情况，另外保留一个包含复核退回和自主返工的实例。预检、首次通过和人工指定修改不能替代该证据。干净系统安装、卸载重装、原生 Word 排版、长期性能与首次试用者记录留到第 24 阶段。
