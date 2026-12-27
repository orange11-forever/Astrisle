import { expect, test, type Page } from '@playwright/test';
import type {
  Bootstrap,
  CharacterProfile,
  Commission,
  HostAPI,
  SkillCenterView,
} from '../../packages/contracts/src/index';

const createdAt = '2026-12-25T01:00:00Z';
const commission: Commission = {
  id: 'commission-a',
  workspaceId: 'a',
  title: '整理资料',
  goal: '核实来源',
  status: 'active',
  criteria: [],
  scope: {
    readRoots: [],
    writeRoots: [],
    allowProcess: false,
    allowNetwork: false,
    allowedHosts: [],
  },
  budget: { maxSteps: 30, maxMinutes: 5, maxRework: 2 },
  revision: 1,
  planningMode: 'review_first',
  stepsUsed: 0,
  createdAt,
  updatedAt: createdAt,
  acceptedArtifactIds: [],
  summary: '',
};
const profiles: CharacterProfile[] = [
  {
    id: 'mori',
    displayName: '小蓝',
    skills: {
      instructions: [
        { name: '核对来源', content: '逐条核对', source: 'import', taskKinds: ['review'] },
      ],
      autoDiscover: true,
      repositories: ['openai/skills'],
    },
  },
  {
    id: 'partner-123',
    displayName: '小蓝',
    skills: {
      instructions: [{ name: '旧指南', content: '保留原始记录' }],
      autoDiscover: false,
      repositories: [],
    },
  },
  { id: 'user', displayName: '我' },
];

const github = {
  name: '整理归档',
  repository: 'openai/skills',
  path: 'skills/archive/SKILL.md',
  commit: 'b'.repeat(40),
  blob: 'c'.repeat(40),
  size: 317,
};
const activity = {
  commissionId: commission.id,
  commissionTitle: commission.title,
  taskId: 't1',
  taskTitle: '核实来源',
  agentId: 'mori',
  agentName: '旧名称',
  at: createdAt,
  status: 'success' as const,
};
const view: SkillCenterView = {
  workspaceId: 'a',
  commissionId: commission.id,
  tasks: [
    {
      taskId: 't1',
      title: '核实来源',
      agentId: 'mori',
      agentName: '旧名称',
      kind: 'review',
      status: 'running',
      local: [
        {
          name: '原始规则',
          version: 'a'.repeat(64),
          source: 'manual',
          enabled: true,
          taskKinds: ['review'],
          applicable: true,
        },
        {
          name: '写作手册',
          version: 'd'.repeat(64),
          source: 'local',
          enabled: true,
          taskKinds: ['implement'],
          applicable: false,
        },
      ],
      github: [github],
      discovery: 'blocked',
      repositories: ['openai/skills'],
      tools: [
        {
          name: 'workspace_read',
          label: '读取文件',
          effect: 'read',
          access: 'available',
          requirement: '读取工作副本',
        },
        {
          name: 'execute',
          label: '运行命令',
          effect: 'process',
          access: 'blocked',
          requirement: '命令权限',
          reason: '外部指南限制命令执行',
        },
      ],
    },
    {
      taskId: 't2',
      title: '汇整档案',
      agentId: 'mori',
      agentName: '旧名称',
      kind: 'integrate',
      status: 'queued',
      local: [],
      github: [],
      tools: [],
      discoveryConfigured: true,
      discovery: 'disabled',
      repositories: ['openai/skills'],
    },
  ],
  recent: [
    {
      ...activity,
      id: 'learn',
      kind: 'tool',
      name: 'microsoft_docs_search',
      learnMcp: { discovered: 3, resultCount: 7 },
    },
    { ...activity, id: 'a1', kind: 'github', name: github.name, github },
    { ...activity, id: 'a2', kind: 'local', name: '原始规则', version: 'a'.repeat(64) },
    {
      ...activity,
      id: 'a3',
      kind: 'tool',
      name: 'workspace_read',
      agentId: 'partner-123',
      agentName: '另一位伙伴',
      status: 'failed',
    },
  ],
};

async function openCenter(page: Page) {
  await page.getByRole('button', { name: '工作室设置', exact: true }).click();
  const link = page.getByRole('link', { name: '技能中心', exact: true });
  await expect(link).toBeVisible();
  await expect(link).not.toBeFocused();
  await link.click();
  return page.getByRole('region', { name: '技能中心' });
}

test('consults the tool catalog before choosing any island in the 3D preview', async ({ page }) => {
  await page.goto('/');
  // CharacterVisual sets this attribute after drawing the mesh. On software-rendered
  // runners the first frame can otherwise overlap Playwright's pointer checks.
  await expect(page.locator('.studio-canvas canvas[data-character-mori]')).toBeVisible({
    timeout: 45_000,
  });
  const center = await openCenter(page);
  await center.getByRole('button', { name: '委托任务' }).click();
  await center.getByText('工具目录', { exact: true }).click();
  const readTool = center.getByRole('listitem').filter({ hasText: 'workspace_read' });
  await expect(readTool).toBeVisible();
  await expect(readTool).toContainText('读取文件');
  await expect(readTool).toContainText('任务副本或授权读取目录');
  const learn = center.getByRole('listitem').filter({ hasText: 'microsoft_docs_search' });
  await expect(learn).toContainText('Microsoft Learn');
  await expect(learn).toContainText('learn.microsoft.com');
  await expect(center).toContainText('请先选择一座岛屿');
});

async function setup(page: Page, mode: 'empty' | 'normal' | 'late' | 'missing') {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(
    ({ profiles, commission, view, createdAt, mode }) => {
      const workspaces = ['a', 'b'].map((id) => ({
        id,
        name: id === 'a' ? '资料岛' : '另一座岛',
        sourcePath: '',
        workPath: 'fixture/' + id,
        createdAt,
      }));
      const state: Bootstrap = {
        workspaces: mode === 'empty' ? [] : workspaces,
        commissions: mode === 'empty' ? [] : [commission],
        characters: profiles,
        provider: {
          kind: 'openai-compatible',
          baseUrl: '',
          model: '',
          configured: false,
          hasApiKey: false,
        },
        capabilities: [],
        version: 'fixture',
      };
      const host: Pick<HostAPI, 'bootstrap' | 'onSnapshot' | 'updateCharacter' | 'getSkillCenter'> =
        {
          bootstrap: async () => structuredClone(state),
          onSnapshot: () => () => {},
          updateCharacter: async (id, patch) => {
            const profile = state.characters!.find((p) => p.id === id)!;
            Object.assign(profile, patch);
            return structuredClone(profile);
          },
        };
      if (mode !== 'missing')
        host.getSkillCenter = async ({ workspaceId, commissionId }) => {
          if (workspaceId === 'b') return { workspaceId, tasks: [], recent: [] };
          if (mode === 'late')
            await new Promise<void>((resolve) => Object.assign(window, { finishRequest: resolve }));
          if (commissionId !== commission.id) throw new Error('委托不匹配');
          return structuredClone(view);
        };
      window.astrisle = host as HostAPI;
    },
    { profiles, commission, view, createdAt, mode },
  );
  await page.goto('/');
  await page.getByRole('button', { name: '2D 模式', exact: true }).click();
  return openCenter(page);
}

test('manages each partner by ID, preserves drafts and saves without a commission', async ({
  page,
}) => {
  const center = await setup(page, 'empty');
  const partner = center.getByLabel('选择伙伴');
  await expect(partner).toHaveValue('');
  await expect(partner.getByRole('option', { name: '我', exact: true })).toHaveCount(0);
  await expect(center).toContainText('核对来源');
  await expect(center).toContainText('SKILL.md 导入');
  await expect(center).toContainText('复核');
  await expect(center).toContainText('openai/skills');
  await partner.selectOption('mori');
  const body = center.getByRole('textbox', { name: '技能正文' });
  await body.fill('核实每个链接');
  await center.getByRole('checkbox', { name: '启用技能' }).uncheck();
  await partner.selectOption('partner-123');
  await expect(body).toHaveValue('保留原始记录');
  await expect(center.getByRole('checkbox', { name: '启用技能' })).toBeChecked();
  await partner.selectOption('mori');
  await expect(body).toHaveValue('核实每个链接');
  await center.getByRole('button', { name: '保存伙伴技能' }).click();
  await expect(page.getByText('伙伴技能已保存', { exact: true })).toBeVisible();
  await expect(partner).toHaveValue('mori');
  await expect(body).toHaveCount(1);
  await partner.selectOption('');
  await expect(center).toContainText('已停用');
  await center.getByRole('button', { name: '返回设置' }).click();
  const role = page.getByRole('region', { name: '小蓝 的角色设置' }).first();
  await role.getByText('伙伴技能', { exact: true }).click();
  await expect(role.getByLabel('技能正文')).toHaveValue('核实每个链接');
});

test('distinguishes frozen task guides, pinned versions and actual tool receipts in narrow 2D', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const center = await setup(page, 'normal');
  await center.getByRole('button', { name: '委托任务' }).click();
  await expect(center).toContainText('整理资料');
  await expect(center).toContainText('旧名称');
  await expect(center).toContainText('原始规则');
  await expect(center).toContainText('不适用');
  await expect(center).not.toContainText('核对来源');
  await expect(center).toContainText(github.commit);
  await expect(center).toContainText(github.blob);
  await expect(center).toContainText(github.path);
  await expect(center).toContainText('读取工作副本');
  await expect(center).toContainText('外部指南限制命令执行');
  await center.getByText('汇整档案', { exact: true }).click();
  await expect(center.getByText('此任务未启用')).toBeVisible();
  await center.getByRole('button', { name: '近期使用' }).click();
  await expect(center).toContainText('已提供给模型');
  await expect(center).toContainText('读取文件');
  await expect(center).toContainText('workspace_read');
  await expect(center).toContainText('发现 3 个工具');
  await expect(center).toContainText('7 条文档线索');
  await center.getByLabel('选择伙伴').selectOption('mori');
  await expect(center).not.toContainText('读取文件');
  await expect(center).toContainText('原始规则');
  await expect(center).not.toContainText('逐条核对');
  await expect(center).not.toContainText('保留原始记录');
  expect(
    await page.locator('.inspector-body').evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});

test('drops a delayed result after switching islands', async ({ page }) => {
  const center = await setup(page, 'late');
  await center.getByRole('button', { name: '近期使用' }).click();
  await page.waitForFunction(() => 'finishRequest' in window);
  await page.getByLabel('切换岛屿').selectOption('b');
  await openCenter(page);
  await center.getByRole('button', { name: '近期使用' }).click();
  await page.evaluate(() => (window as unknown as { finishRequest: () => void }).finishRequest());
  await expect(center).toContainText('另一座岛');
  await expect(center).toContainText('暂无使用记录');
  await expect(center).not.toContainText('原始规则');
});

test('keeps profile editing available on an older host with no skill history API', async ({
  page,
}) => {
  const center = await setup(page, 'missing');
  await center.getByRole('button', { name: '近期使用' }).click();
  await expect(center).toContainText('技能记录暂不可用');
  await center.getByRole('button', { name: '伙伴配置' }).click();
  await center.getByLabel('选择伙伴').selectOption('mori');
  await expect(center.getByRole('button', { name: '保存伙伴技能' })).toBeEnabled();
});
