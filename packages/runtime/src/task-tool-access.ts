import { isSourceHostname, SKILL_TOOL_CATALOG as catalog } from '../../contracts/src/index';
import type {
  Capability,
  Scope,
  SkillToolAccess,
  Task,
  ToolDefinition,
} from '../../contracts/src/index';
import { githubSkillFindRepositories, githubSkillHost, githubSkillSearch } from './github-skills';
import { grantedTool } from './runtime-helpers';
import { LEARN_SEARCH } from '../../contracts/src/learn-mcp';
import { createGitHubSkillTools, peerTools, requestPlanAdjustment, runtimeTools } from './tools';

interface TaskToolInput {
  task: Task;
  scope: Scope;
  executorTools: ToolDefinition[];
  skillTools: ToolDefinition[];
  externalSkillTainted: boolean;
  /** Only activation in this task restricts web reads to its pinned sources. */
  activeGitHubSkill?: boolean;
  hasPinnedUrls: boolean;
  capabilities?: Capability[];
  discoveryEnabled: boolean;
}

const unavailable: Record<string, string> = {
  workspace: '工作副本工具暂不可用',
  process: '本机进程监督组件暂不可用',
  source_publishing: '本地办公组件暂不可用',
};

const githubCatalog = createGitHubSkillTools({ mode: 'public', repositories: [] });

export function taskToolAccess(input: TaskToolInput): {
  definitions: ToolDefinition[];
  tools: SkillToolAccess[];
} {
  const { task, scope, executorTools, skillTools, capabilities, discoveryEnabled, hasPinnedUrls } =
    input;
  const review = task.kind === 'review';
  const active = input.activeGitHubSkill ?? input.externalSkillTainted;
  const tainted = active || input.externalSkillTainted || task.externalSkillTainted;
  const definitions: ToolDefinition[] = [];
  const tools: SkillToolAccess[] = [];

  function add(
    tool: ToolDefinition,
    blocked?: string,
    restriction = catalog[tool.name]?.restriction,
  ) {
    const { name, effect } = tool;
    const info = catalog[name];
    const reason = blocked ?? restriction;
    tools.push({
      name,
      effect,
      label: info?.label ?? name,
      requirement: info?.requirement ?? '遵守当前任务的工具权限',
      access: blocked ? 'blocked' : restriction ? 'conditional' : 'available',
      ...(reason && { reason }),
    });
    if (!blocked) definitions.push(tool);
  }

  function executorBlock(tool: ToolDefinition): string | undefined {
    if (review && tool.effect === 'write') return '复核任务只能读取工作副本';
    if (!grantedTool(tool, scope)) {
      if (tool.effect === 'process') return '委托未授权本机进程';
      if (!scope.allowNetwork) return '委托未授权联网';
      if (tool.name === LEARN_SEARCH)
        return '本委托未同时授权 Microsoft Learn MCP 和 learn.microsoft.com';
      return '网页搜索需要有效的搜索服务和授权域名';
    }
    if (tool.effect === 'process' && tainted) return '本任务或上游已启用外部技能，禁止运行程序';
    if (tool.name === LEARN_SEARCH && tainted)
      return '本任务或上游已启用外部技能，禁止向 MCP 服务发送检索词';
    if (tool.effect === 'network' && active) {
      if (tool.name !== 'web_read') return '启用外部技能后仅可读取固定来源';
      if (!hasPinnedUrls) return '启用外部技能后仅可读取固定来源，本任务暂无固定网址';
    }
    if (tool.name === 'web_read' && !scope.allowedHosts.some(isSourceHostname))
      return '委托未授权可读取的域名';
    const capability = catalog[tool.name]?.capability;
    if (
      capability &&
      capabilities?.some((item) => item.id === capability && item.available === false)
    )
      return unavailable[capability];
  }

  for (const tool of executorTools) {
    const restriction =
      tool.name === 'web_read' && active ? '仅可读取本任务固定的网址及授权域名' : undefined;
    add(tool, executorBlock(tool), restriction);
  }
  for (const tool of runtimeTools) {
    if (tool.name === 'submit_review' && !review) add(tool, '仅复核任务可提交复核');
    else if (review && ['submit_artifact', 'complete_task'].includes(tool.name))
      add(tool, '复核任务须提交独立复核结果');
    else add(tool);
  }
  add(requestPlanAdjustment, tainted ? '本任务或上游已启用外部技能，不能申请调整计划' : undefined);
  for (const tool of peerTools) add(tool, review ? '复核任务须独立检查' : undefined);

  const publicMode = skillTools.some((tool) => tool.name === githubSkillFindRepositories);
  const githubBlock = !scope.allowNetwork
    ? '委托未授权联网'
    : !scope.allowedHosts.some((host) => host.toLowerCase() === githubSkillHost)
      ? '委托未授权 api.github.com'
      : !discoveryEnabled
        ? '请启用该伙伴的 GitHub 技能发现并勾选此任务类型'
        : undefined;
  for (const item of githubCatalog) {
    const registered = skillTools.find((tool) => tool.name === item.name);
    if (!registered) {
      add(
        item,
        githubBlock ?? (skillTools.length ? '当前仅允许指定仓库' : '请指定仓库或启用公开发现'),
      );
    } else {
      const restriction =
        item.name === githubSkillSearch && !publicMode ? '仅限该伙伴指定的仓库' : undefined;
      add(registered, githubBlock, restriction);
    }
  }
  return { definitions, tools };
}
