import { expect, test, type Page } from '@playwright/test';
import type {
  CharacterProfile,
  CommandResult,
  ProjectSnapshot,
  SubmitInput,
  Workspace,
} from '../../packages/contracts/src/index';

const createdAt = '2026-12-20T01:00:00Z';
const workspace: Workspace = {
  id: 'current-island',
  name: '当前岛屿',
  sourcePath: '',
  workPath: 'fixture/current',
  createdAt,
};
const otherWorkspace: Workspace = {
  ...workspace,
  id: 'other-island',
  name: '另一座岛屿',
  workPath: 'fixture/other',
};
const otherSnapshot: ProjectSnapshot = {
  workspace: otherWorkspace,
  commission: {
    id: 'other-commission',
    workspaceId: otherWorkspace.id,
    title: '另一岛私有委托',
    goal: '另一岛私有目标',
    status: 'active',
    criteria: [{ id: 'c1', description: '完成另一岛的工作' }],
    scope: {
      readRoots: [otherWorkspace.workPath],
      writeRoots: [otherWorkspace.workPath],
      allowProcess: false,
      allowNetwork: false,
      allowedHosts: [],
    },
    budget: { maxSteps: 10, maxMinutes: 2, maxRework: 1 },
    revision: 1,
    planningMode: 'auto',
    stepsUsed: 1,
    createdAt,
    updatedAt: createdAt,
    acceptedArtifactIds: [],
    summary: '',
  },
  agents: [
    { id: 'mori', name: 'Mori', temperament: 'organizer' },
    { id: 'luma', name: 'Luma', temperament: 'explorer' },
  ],
  tasks: [
    {
      id: 'other-task',
      commissionId: 'other-commission',
      agentId: 'mori',
      title: '另一岛私有任务',
      description: '另一岛私有内容',
      kind: 'implement',
      status: 'running',
      dependencies: [],
      criterionIds: ['c1'],
      inputVersions: [],
      outputArtifactIds: [],
      step: '工作中',
      attempts: 1,
      createdAt,
      updatedAt: createdAt,
    },
  ],
  artifacts: [],
  evidence: [],
  requests: [],
  events: [],
  lastSequence: 1,
};
const characters: CharacterProfile[] = [
  { id: 'mori', displayName: 'Mori' },
  { id: 'luma', displayName: 'Luma' },
  { id: 'user', displayName: '我' },
  { id: 'partner-stale', displayName: '小满' },
];

interface FixtureState {
  requests: SubmitInput[];
  finishOtherTask: (status: 'running' | 'passed') => void;
}

async function openFixture(page: Page, mode: 'lost' | 'invalid' | 'other') {
  await page.addInitScript(
    ({ workspace, otherSnapshot, characters, mode }) => {
      let profiles = characters;
      const snapshots = mode === 'other' ? [otherSnapshot] : [];
      const requests: SubmitInput[] = [];
      const receipts = new Map<string, CommandResult>();
      const listeners = new Set<(snapshot: ProjectSnapshot) => void>();
      const publish = (snapshot: ProjectSnapshot) => {
        for (const listener of listeners) listener(structuredClone(snapshot));
      };

      Object.assign(window, {
        leadFixture: {
          requests,
          finishOtherTask: (status: 'running' | 'passed') => {
            const snapshot = structuredClone(snapshots[0]);
            snapshot.tasks[0].status = status;
            snapshot.lastSequence++;
            snapshots[0] = snapshot;
            publish(snapshot);
          },
        } satisfies FixtureState,
      });

      window.astrisle = {
        bootstrap: async () => ({
          workspaces: [workspace, otherSnapshot.workspace],
          commissions: snapshots.map((snapshot) => snapshot.commission),
          runningPartners: snapshots.flatMap((snapshot) =>
            snapshot.tasks
              .filter((task) => task.status === 'running')
              .map((task) => ({ agentId: task.agentId, workspaceId: snapshot.workspace.id })),
          ),
          characters: profiles,
          provider: {
            configured: true,
            kind: 'openai-compatible',
            baseUrl: '',
            model: 'fixture',
            hasApiKey: false,
          },
          capabilities: [],
          version: 'fixture',
        }),
        snapshot: async (id: string) =>
          structuredClone(snapshots.find((s) => s.commission.id === id)),
        onSnapshot: (listener: (snapshot: ProjectSnapshot) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        submit: async (input: SubmitInput): Promise<CommandResult> => {
          requests.push(structuredClone(input));
          const receipt = receipts.get(input.requestId);
          if (receipt) return receipt;
          if (mode === 'invalid' && input.leadAgentId === 'partner-stale') {
            profiles = profiles.filter((profile) => profile.id !== input.leadAgentId);
            return { ok: false, code: 'invalid_lead', message: '该伙伴已不在当前名单中。' };
          }
          const commissionId = `commission-${snapshots.length + 1}`;
          const snapshot: ProjectSnapshot = {
            ...otherSnapshot,
            workspace,
            commission: {
              ...otherSnapshot.commission,
              id: commissionId,
              workspaceId: input.workspaceId,
              leadAgentId: input.leadAgentId,
              title: input.goal,
              goal: input.goal,
              criteria: input.criteria.map((description, index) => ({
                id: `c${index + 1}`,
                description,
              })),
              scope: input.scope,
              budget: input.budget,
              planningMode: input.planningMode,
            },
            agents: profiles
              .filter((profile) => profile.id !== 'user')
              .map(({ id, displayName }) => ({ id, name: displayName, temperament: 'organizer' })),
            tasks: [],
          };
          snapshots.push(snapshot);
          const result = {
            ok: true,
            commissionId,
            requestId: input.requestId,
            message: '委托已创建',
          };
          receipts.set(input.requestId, result);
          publish(snapshot);
          if (mode === 'lost' && requests.length === 1) throw new Error('Lost submit response');
          return result;
        },
      } as unknown as NonNullable<Window['astrisle']>;
    },
    { workspace, otherSnapshot, characters, mode },
  );
  await page.goto('/');
  await page.getByRole('button', { name: '2D 模式', exact: true }).click();
  await expect(page.getByRole('heading', { name: '工作概览' })).toBeVisible();
  await expect(page.getByLabel('选择工作空间')).toHaveValue(workspace.id);
}

async function openPartner(page: Page, name: string) {
  await page
    .getByRole('region', { name: '当前伙伴名单' })
    .getByRole('button', { name: `查看${name}详情`, exact: true })
    .click();
  return page.locator('.partner-details');
}

async function submittedRequests(page: Page) {
  return page.evaluate(
    () => (window as unknown as { leadFixture: FixtureState }).leadFixture.requests,
  );
}

test('an unknown submission stays locked across closing and retries its original request', async ({
  page,
}) => {
  await openFixture(page, 'lost');
  const partner = await openPartner(page, 'Mori');
  await partner.getByRole('button', { name: '交给她做' }).click();
  const draft = page.getByRole('dialog', { name: '新建委托' });
  await draft.getByLabel('工作目标').fill('回执恢复验收');
  await draft.getByLabel('验收条件').fill('输出可核对的结果');
  await draft.getByRole('button', { name: '提交委托' }).click();
  await expect(draft.getByRole('alert')).toContainText('未收到明确的提交回执');
  await expect(draft).toContainText('本岛正在处理委托「回执恢复验收」');
  await expect(draft.getByRole('button', { name: '重试原请求' })).toBeEnabled();
  const firstRequests = await submittedRequests(page);
  expect(firstRequests).toHaveLength(1);
  expect(firstRequests[0].leadAgentId).toBe('mori');

  await draft.getByRole('button', { name: '取消', exact: true }).click();
  await expect(draft).toBeHidden();
  const otherPartner = await openPartner(page, 'Luma');
  await otherPartner.getByRole('button', { name: '交给她做' }).click();
  await expect(draft.getByLabel('负责人')).toHaveValue('mori');
  await expect(draft.getByLabel('负责人')).toBeDisabled();
  await expect(draft.getByLabel('工作目标')).toHaveValue('回执恢复验收');
  await expect(draft.getByLabel('工作目标')).toBeDisabled();
  await expect(draft.getByLabel('验收条件')).toBeDisabled();
  await expect(draft.getByRole('button', { name: '提交委托' })).toHaveCount(0);
  await draft.getByRole('button', { name: '重试原请求' }).click();
  await expect(draft).toBeHidden();

  expect(await submittedRequests(page)).toEqual([firstRequests[0], firstRequests[0]]);
  const { commissions } = await page.evaluate(() => window.astrisle!.bootstrap());
  expect(commissions).toHaveLength(1);
  expect(commissions[0].leadAgentId).toBe('mori');
});

test('a removed lead is kept in the draft until the user chooses a valid replacement', async ({
  page,
}) => {
  await openFixture(page, 'invalid');
  const partner = await openPartner(page, '小满');
  await partner.getByRole('button', { name: '交给她做' }).click();
  const draft = page.getByRole('dialog', { name: '新建委托' });
  await expect(draft.getByLabel('负责人')).toHaveValue('partner-stale');
  await draft.getByLabel('工作目标').fill('失效选择验收');
  await draft.getByLabel('验收条件').fill('保留验收条件');
  await draft.getByRole('button', { name: '提交委托' }).click();
  await expect(draft.getByLabel('负责人')).toHaveAttribute('aria-invalid', 'true');
  await expect(draft.getByLabel('负责人')).toHaveValue('partner-stale');
  await expect(draft.getByRole('button', { name: '提交委托' })).toBeDisabled();
  await expect(draft.getByLabel('工作目标')).toHaveValue('失效选择验收');
  await expect(draft.getByLabel('验收条件')).toHaveValue('保留验收条件');
  expect((await page.evaluate(() => window.astrisle!.bootstrap())).commissions).toHaveLength(0);

  await draft.getByLabel('负责人').selectOption('luma');
  await expect(draft.getByLabel('负责人')).toHaveAttribute('aria-invalid', 'false');
  await expect(draft.getByRole('button', { name: '提交委托' })).toBeEnabled();
  expect(await submittedRequests(page)).toHaveLength(1);
  await draft.getByRole('button', { name: '提交委托' }).click();
  await expect(draft).toBeHidden();
  const requests = await submittedRequests(page);
  expect(requests).toHaveLength(2);
  expect(requests[1].requestId).not.toBe(requests[0].requestId);
  expect(requests[1]).toEqual({
    ...requests[0],
    leadAgentId: 'luma',
    requestId: requests[1].requestId,
  });
  const { commissions } = await page.evaluate(() => window.astrisle!.bootstrap());
  expect(commissions).toHaveLength(1);
  expect(commissions[0].leadAgentId).toBe('luma');
});

test('an oversized hostname is rejected before sending and leaves the draft editable', async ({
  page,
}) => {
  await openFixture(page, 'lost');
  const partner = await openPartner(page, 'Mori');
  await partner.getByRole('button', { name: '交给她做' }).click();
  const draft = page.getByRole('dialog', { name: '新建委托' });
  await draft.getByLabel('工作目标').fill('校验域名');
  await draft.getByLabel('验收条件').fill('草稿可以继续编辑');
  await draft.getByText('权限与工作预算').click();
  await draft.getByLabel('允许访问网络').check();
  const hosts = draft.getByLabel('网页来源域名');
  await hosts.fill('a'.repeat(256));
  await draft.getByRole('button', { name: '提交委托' }).click();
  await expect(draft.getByRole('alert')).toBeVisible();
  expect(await submittedRequests(page)).toEqual([]);
  await expect(hosts).toBeFocused();
  await hosts.fill('docs.example.org');
  await expect(draft.getByRole('button', { name: '提交委托' })).toBeEnabled();
});

test('3D nameplates show only the other-island status until the partner is released', async ({
  page,
}) => {
  await openFixture(page, 'other');
  await page.getByRole('button', { name: '3D 场景', exact: true }).click();
  const plate = page.locator('.scene-label[data-character-id="mori"]');
  await expect(plate).toBeVisible();
  await expect(plate).toContainText('在其他岛工作');
  await expect(plate).not.toContainText('另一岛私有');
  await expect(plate).not.toHaveAttribute('data-task-id', /.+/);
  await page.evaluate(() =>
    (window as unknown as { leadFixture: FixtureState }).leadFixture.finishOtherTask('passed'),
  );
  await expect(plate).not.toContainText('在其他岛工作');
});

test('a slow bootstrap cannot restore an older working status over a newer event', async ({
  page,
}) => {
  await openFixture(page, 'other');
  await page.evaluate(() => {
    const host = window.astrisle!;
    const bootstrap = host.bootstrap;
    host.bootstrap = async () => {
      const stale = await bootstrap();
      (window as unknown as { leadFixture: FixtureState }).leadFixture.finishOtherTask('passed');
      return { ...stale, characters: stale.characters?.filter((p) => p.id !== 'partner-stale') };
    };
    host.submit = async () => ({ ok: false, code: 'invalid_lead', message: '名单已变更' });
  });
  const partner = await openPartner(page, '小满');
  await partner.getByRole('button', { name: '交给她做' }).click();
  const draft = page.getByRole('dialog', { name: '新建委托' });
  await draft.getByLabel('工作目标').fill('刷新名单');
  await draft.getByLabel('验收条件').fill('不覆盖新状态');
  await draft.getByRole('button', { name: '提交委托' }).click();
  await expect(draft.getByLabel('负责人')).toHaveAttribute('aria-invalid', 'true');
  await draft.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('region', { name: '当前伙伴名单' })).not.toContainText(
    '在其他岛工作',
  );
});

test('another island working status is private and still permits drafting', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFixture(page, 'other');
  const roster = page.getByRole('region', { name: '当前伙伴名单' });
  await expect(roster.getByText('在其他岛工作', { exact: true })).toBeVisible();
  await roster.scrollIntoViewIfNeeded();
  const partner = await openPartner(page, 'Mori');
  await expect(partner.getByText('在其他岛工作', { exact: true })).toBeVisible();
  await expect(partner).not.toContainText('另一岛私有');
  await expect(roster).not.toContainText('另一岛私有');
  await page.evaluate(() =>
    (window as unknown as { leadFixture: FixtureState }).leadFixture.finishOtherTask('passed'),
  );
  await expect(partner.getByText('在其他岛工作', { exact: true })).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { leadFixture: FixtureState }).leadFixture.finishOtherTask('running'),
  );
  await expect(partner.getByText('在其他岛工作', { exact: true })).toBeVisible();
  await partner.getByRole('button', { name: '交给她做' }).click();
  const draft = page.getByRole('dialog', { name: '新建委托' });
  await expect(draft.getByLabel('负责人')).toHaveValue('mori');
  await expect(draft).not.toContainText('另一岛私有');
  await draft.getByLabel('工作目标').fill('整理项目说明');
  await draft.getByLabel('验收条件').fill('检查说明完整性');
  await draft.getByRole('button', { name: '取消', exact: true }).click();
  await expect(draft).toBeHidden();
  expect(await submittedRequests(page)).toHaveLength(0);
  await page.evaluate(() =>
    (window as unknown as { leadFixture: FixtureState }).leadFixture.finishOtherTask('passed'),
  );
  await expect(partner.getByText('在其他岛工作', { exact: true })).toHaveCount(0);
});
