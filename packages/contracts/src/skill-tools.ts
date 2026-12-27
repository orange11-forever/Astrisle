import { LEARN_SEARCH } from './learn-mcp';

/** Permission descriptions only. Runtime scope and task restrictions decide actual availability. */
interface ToolInfo {
  label: string;
  requirement: string;
  restriction?: string;
  capability?: string;
}

export const SKILL_TOOL_CATALOG: Readonly<Record<string, ToolInfo>> = {
  workspace_list: {
    label: '列出目录',
    requirement: '任务副本或授权读取目录',
    capability: 'workspace',
  },
  workspace_read: {
    label: '读取文件',
    requirement: '任务副本或授权读取目录',
    capability: 'workspace',
  },
  workspace_search: {
    label: '搜索文件',
    requirement: '任务副本或授权读取目录',
    capability: 'workspace',
  },
  workspace_write: {
    label: '写入文件',
    requirement: '任务副本写入',
    restriction: '限本任务负责的路径',
    capability: 'workspace',
  },
  workspace_patch: {
    label: '修改文件',
    requirement: '任务副本写入',
    restriction: '限本任务负责的路径和唯一匹配的文本',
    capability: 'workspace',
  },
  workspace_mkdir: { label: '新建目录', requirement: '任务副本写入', capability: 'workspace' },
  process_run: {
    label: '运行程序',
    requirement: '允许本机进程',
    restriction: '仅限受信任程序的绝对路径，进程不在沙箱中运行',
    capability: 'process',
  },
  web_read: {
    label: '读取网页',
    requirement: '联网和域名授权',
    restriction: '仅限授权域名，重定向也须通过校验',
  },
  web_search: {
    label: '搜索网页',
    requirement: '联网、授权域名和搜索服务',
    restriction: '仅向指定服务发送公开检索词',
  },
  [LEARN_SEARCH]: {
    label: '检索 Microsoft Learn 文档（MCP）',
    requirement: '本委托单独授权 Microsoft Learn MCP、联网和 learn.microsoft.com',
    restriction: '调用时核对服务的只读工具清单，仅发送公开关键词。检索结果须另读原文核实。',
  },
  render_source: {
    label: '生成办公文件',
    requirement: '任务副本写入和本地办公组件',
    restriction: '须使用已发布或固定的源稿',
    capability: 'source_publishing',
  },
  inspect_delivery: {
    label: '检查办公文件',
    requirement: '文件读取和本地办公组件',
    capability: 'source_publishing',
  },
  ask_input: {
    label: '请求用户协助',
    requirement: '当前任务',
    restriction: '等待用户补充信息或批准',
  },
  submit_artifact: {
    label: '发布成果',
    requirement: '生产任务',
    restriction: '仅发布本任务产出的文件，沿用上游固定版本',
  },
  complete_task: {
    label: '完成任务',
    requirement: '生产任务',
    restriction: '须先发布成果并核对文件版本',
  },
  submit_review: {
    label: '提交复核',
    requirement: '独立复核任务',
    restriction: '须核对固定版本并提交本次检查和来源复核证据',
  },
  request_plan_adjustment: {
    label: '申请调整计划',
    requirement: '未受外部技能影响的任务',
    restriction: '须提供当前计划版本和证据，仅调整后续任务',
  },
  ask_peer: {
    label: '咨询伙伴',
    requirement: '生产任务',
    restriction: '须引用本任务的读取记录或相关版本',
  },
  record_peer_decision: {
    label: '记录咨询决定',
    requirement: '发起咨询的任务',
    restriction: '须引用本任务收到的答复',
  },
  github_skill_find_repositories: {
    label: '发现公开仓库',
    requirement: 'GitHub 技能发现、联网和 api.github.com 授权',
    restriction: '限公开发现模式和预设主题',
  },
  github_skill_search: {
    label: '查找 GitHub 技能',
    requirement: 'GitHub 技能发现、联网和 api.github.com 授权',
    restriction: '仅限指定仓库或本任务发现的公开仓库',
  },
  github_skill_acquire: {
    label: '启用 GitHub 技能',
    requirement: 'GitHub 技能发现、联网和 api.github.com 授权',
    restriction: '限本任务找到的候选技能，启用后禁用进程和网页搜索',
  },
};
