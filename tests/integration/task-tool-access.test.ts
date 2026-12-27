import { expect, it } from 'vitest';
import type { Scope, Task } from '../../packages/contracts/src/index';
import { createExecutor } from '../../packages/executor/src/index';
import { taskToolAccess } from '../../packages/runtime/src/task-tool-access';
import {
  createGitHubSkillTools,
  peerTools,
  requestPlanAdjustment,
  runtimeTools,
} from '../../packages/runtime/src/tools';

const task: Task = {
  id: 'task',
  commissionId: 'commission',
  agentId: 'mori',
  title: '撰写报告',
  description: '整理资料',
  status: 'running',
  kind: 'implement',
  dependencies: [],
  criterionIds: ['c1'],
  inputVersions: [],
  outputArtifactIds: [],
  step: '',
  attempts: 1,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};
const scope: Scope = {
  readRoots: ['private-folder'],
  writeRoots: [],
  allowProcess: true,
  allowNetwork: true,
  allowedHosts: ['api.github.com', 'sources.example'],
  searchEndpoint: 'https://search.example/query',
};
const executorTools = createExecutor({ projectRoot: '.' }).definitions();
const selected = createGitHubSkillTools({ mode: 'selected', repositories: ['org/private-name'] });
const publicTools = createGitHubSkillTools({ mode: 'public', repositories: [] });

function access(overrides: Partial<Parameters<typeof taskToolAccess>[0]> = {}) {
  const { definitions, tools } = taskToolAccess({
    task,
    scope,
    executorTools,
    skillTools: selected,
    externalSkillTainted: false,
    hasPinnedUrls: false,
    discoveryEnabled: true,
    ...overrides,
  });
  expect(definitions.map(({ name }) => name)).toEqual(
    tools.filter(({ access }) => access !== 'blocked').map(({ name }) => name),
  );
  for (const tool of tools) {
    expect(tool.label).toBeTruthy();
    expect(tool.requirement).toBeTruthy();
    if (tool.access !== 'available') expect(tool.reason).toBeTruthy();
  }
  return {
    definitions,
    names: definitions.map(({ name }) => name),
    entry: (name: string) => tools.find((tool) => tool.name === name)!,
    tools,
  };
}

it('keeps actual registered definitions in order and explains the selected repository boundary', () => {
  const { definitions, entry, names, tools } = access({
    scope: {
      ...scope,
      microsoftLearnMcp: true,
      allowedHosts: [...scope.allowedHosts, 'learn.microsoft.com'],
    },
  });
  expect(definitions).toEqual([
    ...executorTools,
    ...runtimeTools.filter(({ name }) => name !== 'submit_review'),
    requestPlanAdjustment,
    ...peerTools,
    ...selected,
  ]);
  for (const tool of definitions) {
    expect([
      ...executorTools,
      ...runtimeTools,
      requestPlanAdjustment,
      ...peerTools,
      ...selected,
    ]).toContain(tool);
  }
  expect(entry('workspace_read').access).toBe('available');
  expect(entry('submit_review').access).toBe('blocked');
  expect(entry('github_skill_find_repositories').reason).toContain('指定');
  expect(entry('github_skill_search')).toMatchObject({
    access: 'conditional',
    reason: expect.stringContaining('指定'),
  });
  expect(entry('github_skill_acquire').reason).toContain('本任务');
  expect(entry('render_source').reason).toContain('源稿');
  expect(entry('complete_task').reason).toContain('发布');
  expect(names).not.toContain('safe_apply');
  expect(JSON.stringify(tools)).not.toMatch(
    /private-folder|private-name|search\.example|parameters|description/,
  );
});

it('keeps MCP opt-in separate from web reads and rechecks external skill restrictions', () => {
  const name = 'microsoft_docs_search';
  const web = { ...scope, allowedHosts: ['LEARN.microsoft.com'] };
  const allowed = { ...web, microsoftLearnMcp: true };
  for (const denied of [
    web,
    { ...allowed, allowNetwork: false },
    { ...allowed, allowedHosts: ['other.microsoft.com'] },
  ]) {
    expect(access({ scope: denied }).names).not.toContain(name);
  }
  expect(access({ scope: web }).entry(name).reason).toContain('MCP');
  expect(access({ scope: allowed }).names).toContain(name);
  expect(access({ scope: allowed, task: { ...task, kind: 'review' } }).names).toContain(name);
  expect(
    access({ scope: allowed, activeGitHubSkill: true, hasPinnedUrls: true }).names,
  ).not.toContain(name);
  expect(
    access({ scope: allowed, externalSkillTainted: true, activeGitHubSkill: false }).names,
  ).not.toContain(name);
});

it('keeps review inspection, permitted process and user requests but withholds writes, author and peer actions', () => {
  const { names, entry } = access({ task: { ...task, kind: 'review' } });
  expect(names).toEqual([
    'workspace_list',
    'workspace_read',
    'workspace_search',
    'process_run',
    'web_read',
    'web_search',
    'inspect_delivery',
    'ask_input',
    'submit_review',
    'request_plan_adjustment',
    'github_skill_search',
    'github_skill_acquire',
  ]);
  expect(entry('submit_review').reason).toContain('证据');
  expect(entry('workspace_write').reason).toContain('复核');
  expect(entry('ask_peer').reason).toContain('复核');
});

it('explains disabled scope, missing search service and exact GitHub API host independently', () => {
  const offline = access({
    scope: { ...scope, allowNetwork: false, allowProcess: false },
    skillTools: [],
  });
  expect(offline.entry('process_run').access).toBe('blocked');
  expect(offline.entry('web_read').access).toBe('blocked');
  expect(offline.entry('github_skill_acquire').reason).toContain('联网');
  expect(offline.names).toContain('render_source');
  const missing = access({
    scope: { ...scope, allowedHosts: ['github.com'], searchEndpoint: 'file:///lookup' },
    skillTools: [],
  });
  expect(missing.entry('github_skill_search').reason).toContain('api.github.com');
  expect(missing.entry('web_search').reason).toContain('搜索');
  expect(missing.names).toContain('web_read');
  const disabled = access({ discoveryEnabled: false });
  expect(disabled.entry('github_skill_acquire').reason).toContain('发现');
  expect(disabled.names).toContain('web_search');
  expect(disabled.names).not.toContain('github_skill_search');
  const noHosts = access({ scope: { ...scope, allowedHosts: [] } });
  expect(noHosts.entry('web_read').reason).toContain('域名');
  expect(noHosts.names).not.toContain('web_search');
  expect(noHosts.names).not.toContain('github_skill_search');
});

it('restricts direct activation to pinned URLs while retaining authorized GitHub discovery', () => {
  const active = { externalSkillTainted: true, activeGitHubSkill: true, skillTools: publicTools };
  const noPins = access(active);
  for (const name of ['process_run', 'web_read', 'web_search', 'request_plan_adjustment']) {
    expect(noPins.entry(name).access).toBe('blocked');
  }
  const pinned = access({ ...active, hasPinnedUrls: true });
  expect(pinned.entry('web_read')).toMatchObject({
    access: 'conditional',
    reason: expect.stringContaining('固定'),
  });
  expect(pinned.names).toEqual(expect.arrayContaining(publicTools.map(({ name }) => name)));
  expect(pinned.entry('github_skill_search').reason).toContain('本任务');
  expect(pinned.names).not.toContain('web_search');
});

it('preserves downstream web research while preventing inherited process and plan requests', () => {
  const { names } = access({ externalSkillTainted: true, activeGitHubSkill: false });
  expect(names).toEqual(expect.arrayContaining(['web_read', 'web_search', 'workspace_write']));
  expect(names).not.toContain('process_run');
  expect(names).not.toContain('request_plan_adjustment');
});

it('uses known capability failures without leaking details or denying tools for missing records', () => {
  const { names, entry, tools } = access({
    capabilities: [
      { id: 'source_publishing', name: 'office', available: false, detail: 'private-path' },
      { id: 'process', name: 'process', available: false, detail: 'private-path' },
    ],
  });
  for (const name of ['inspect_delivery', 'render_source', 'process_run']) {
    expect(entry(name).access).toBe('blocked');
  }
  expect(entry('render_source').reason).toContain('办公');
  expect(names).toContain('workspace_read');
  expect(JSON.stringify(tools)).not.toContain('private-path');
  expect(access({ capabilities: [] }).names).toEqual(access().names);
});

it('does not add executor tools that are absent from a custom executor', () => {
  const { names, tools } = access({ executorTools: [executorTools[0]] });
  expect(names).toContain('workspace_list');
  expect(tools.map(({ name }) => name)).not.toContain('workspace_read');
  expect(tools.map(({ name }) => name)).not.toContain('process_run');
});
