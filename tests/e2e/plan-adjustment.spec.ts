import { expect, test, type Page } from '@playwright/test';
import type {
  PlanAdjustment,
  ProjectSnapshot,
  UserRequest,
} from '../../packages/contracts/src/index';

const createdAt = '2026-12-22T01:00:00Z';
const commissionId = 'adjustment-commission';
const baseAdjustment: PlanAdjustment = {
  id: 'adjustment-pending',
  commissionId,
  revision: 1,
  planRevision: 1,
  taskId: 'requester',
  requesterId: 'mori',
  proposer: { kind: 'lead', agentId: 'luma' },
  reason: '资料显示需要补充引用核对。',
  rationale: '改由擅长检索的伙伴完成后续检查。',
  evidenceIds: ['evidence-1'],
  consultationIds: ['consultation-1'],
  changes: [
    {
      taskId: 'future',
      before: {
        agentId: 'mori',
        title: '整理初稿',
        description: '核查章节标题。',
        dependencies: [{ taskId: 'requester', when: 'artifact_available' }],
      },
      after: {
        agentId: 'luma',
        title: '整理引用稿',
        description: '补充来源及引用检查。',
        dependencies: [{ taskId: 'requester', when: 'task_passed' }],
      },
    },
  ],
  status: 'proposed',
  createdAt,
  requestId: 'request-adjustment',
};
const pendingRequest: UserRequest = {
  id: baseAdjustment.requestId!,
  commissionId,
  planAdjustmentId: baseAdjustment.id,
  purpose: 'plan_adjustment',
  kind: 'approval',
  title: 'Review plan adjustment',
  detail: 'Fixture approval',
  status: 'open',
  createdAt,
};
const snapshot: ProjectSnapshot = {
  commission: {
    id: commissionId,
    workspaceId: 'adjustment-island',
    title: '整理项目资料',
    goal: '交付准确的资料汇编',
    status: 'active',
    criteria: [{ id: 'criterion', description: '来源可核对' }],
    scope: {
      readRoots: [],
      writeRoots: [],
      allowProcess: false,
      allowNetwork: false,
      allowedHosts: [],
    },
    budget: { maxSteps: 30, maxMinutes: 5, maxRework: 2 },
    revision: 1,
    planRevision: 1,
    planningMode: 'review_first',
    leadAgentId: 'luma',
    stepsUsed: 3,
    createdAt,
    updatedAt: createdAt,
    acceptedArtifactIds: [],
    summary: '',
  },
  workspace: {
    id: 'adjustment-island',
    name: '资料岛',
    sourcePath: '',
    workPath: 'fixture/adjustment',
    createdAt,
  },
  agents: [
    { id: 'mori', name: 'Mori', temperament: 'organizer' },
    { id: 'luma', name: 'Luma', temperament: 'explorer' },
  ],
  tasks: [
    {
      id: 'requester',
      commissionId,
      title: '核查现有资料',
      description: '检查来源',
      kind: 'investigate',
      agentId: 'mori',
      status: 'waiting_approval',
      dependencies: [],
      criterionIds: ['criterion'],
      inputVersions: [],
      outputArtifactIds: [],
      step: '',
      attempts: 1,
      createdAt,
      updatedAt: createdAt,
    },
    {
      id: 'future',
      commissionId,
      title: '整理初稿',
      description: '核查章节标题。',
      kind: 'implement',
      agentId: 'mori',
      status: 'queued',
      dependencies: ['requester'],
      dependencyKinds: { requester: 'artifact_available' },
      criterionIds: ['criterion'],
      inputVersions: [],
      outputArtifactIds: [],
      step: '',
      attempts: 0,
      createdAt,
      updatedAt: createdAt,
    },
  ],
  artifacts: [],
  events: [],
  requests: [pendingRequest],
  evidence: [
    {
      id: 'evidence-1',
      kind: 'tool',
      summary: '来源目录读取回执',
      detail: '{}',
      status: 'passed',
      artifactVersionIds: [],
      createdAt,
    },
  ],
  consultations: [
    {
      id: 'consultation-1',
      key: 'consultation-key',
      commissionId,
      revision: 1,
      taskId: 'requester',
      askerId: 'mori',
      partnerId: 'luma',
      question: '需要额外核查引用吗？',
      answer: '建议先核查引用。',
      evidence: [],
      status: 'adopted',
      createdAt,
    },
  ],
  planAdjustments: [
    {
      ...baseAdjustment,
      id: 'adjustment-automatic',
      proposer: { kind: 'planner' },
      reason: '早期资料调整。',
      status: 'applied',
      planRevision: 0,
      requestId: undefined,
      decidedAt: createdAt,
    },
    {
      ...baseAdjustment,
      id: 'adjustment-expired',
      reason: '旧版本建议。',
      requestId: 'expired-request',
      status: 'expired',
      decidedAt: createdAt,
      decision: '依据已发生变化。',
    },
    baseAdjustment,
  ],
  lastSequence: 5,
};

type Answer = { id: string; answer: string; approve?: boolean };

async function openFixture(page: Page, missing = false) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(
    ({ snapshot, missing }) => {
      const state = structuredClone(snapshot);
      const answers: Answer[] = [];
      if (missing) state.planAdjustments = [];
      Object.assign(window, { adjustmentAnswers: answers });
      window.astrisle = {
        bootstrap: async () => ({
          workspaces: [state.workspace],
          commissions: [state.commission],
          characters: [
            { id: 'mori', displayName: 'Mori' },
            { id: 'luma', displayName: 'Luma' },
            { id: 'user', displayName: '我' },
          ],
          capabilities: [],
          version: 'fixture',
        }),
        onSnapshot: () => () => {},
        snapshot: async () => structuredClone(state),
        answer: async (id: string, answer: string, approve?: boolean) => {
          answers.push({ id, answer, approve });
          const request = state.requests.find((item) => item.id === id)!;
          const adjustment = state.planAdjustments!.find(
            (item) => item.id === request.planAdjustmentId,
          )!;
          request.status = approve ? 'answered' : 'rejected';
          request.answer = answer;
          adjustment.status = approve ? 'applied' : 'rejected';
          adjustment.decision = answer;
          adjustment.decidedAt = adjustment.createdAt;
          if (approve) {
            state.commission.planRevision!++;
            for (const { taskId, after } of adjustment.changes) {
              const task = state.tasks.find((item) => item.id === taskId)!;
              task.agentId = after.agentId;
              task.title = after.title;
              task.description = after.description;
              task.dependencies = after.dependencies.map(({ taskId }) => taskId);
              task.dependencyKinds = Object.fromEntries(
                after.dependencies.map(({ taskId, when }) => [taskId, when]),
              );
            }
          }
          state.tasks[0].status = 'queued';
          state.lastSequence++;
          return { ok: true, message: '已记录决定' };
        },
      } as unknown as NonNullable<Window['astrisle']>;
    },
    { snapshot, missing },
  );
  await page.goto('/');
  await page.getByRole('button', { name: '2D 模式', exact: true }).click();
  await page.getByRole('button', { name: '展开项目与委托' }).click();
  await page.getByRole('button', { name: '整理项目资料 进行中' }).click();
  await page.getByRole('button', { name: '输入与审批', exact: true }).click();
}

async function answers(page: Page) {
  return page.evaluate(
    () => (window as unknown as { adjustmentAnswers: Answer[] }).adjustmentAnswers,
  );
}

test('shows the exact future-task changes and records approval in plan history', async ({
  page,
}, testInfo) => {
  await openFixture(page);
  await page.getByRole('button', { name: '目标与计划', exact: true }).click();
  const pendingHistory = page.getByRole('region', { name: '计划调整记录' });
  await expect(pendingHistory.getByText('等待审批', { exact: true })).toBeVisible();
  await pendingHistory.getByRole('button', { name: '前往审批' }).click();
  const panel = page.getByRole('complementary', { name: '输入与审批' });
  const form = panel.getByRole('form', { name: '审批计划调整' });
  await expect(form).toContainText('Mori');
  await expect(form).toContainText('Luma');
  await expect(form).toContainText('核查现有资料');
  await expect(form).toContainText(baseAdjustment.reason);
  await expect(form).toContainText(baseAdjustment.rationale);
  await expect(form).toContainText('整理初稿');
  await expect(form).toContainText('整理引用稿');
  await expect(form).toContainText('核查章节标题。');
  await expect(form).toContainText('补充来源及引用检查。');
  await expect(form).toContainText('成果可用');
  await expect(form).toContainText('任务通过');
  await form.getByText('来源目录读取回执', { exact: true }).click();
  await expect(form.getByText('evidence-1', { exact: true })).toBeVisible();
  await form.getByText('需要额外核查引用吗？', { exact: true }).click();
  await expect(form.getByText('consultation-1', { exact: true })).toBeVisible();
  await expect(panel.getByLabel('点名分工')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('plan-adjustment-approval.png') });
  await form.getByLabel('审批说明（可选）').fill('同意引用核对。');
  await form.getByRole('button', { name: '批准计划调整' }).press('Enter');
  await expect(form).toHaveCount(0);
  expect(await answers(page)).toEqual([
    { id: pendingRequest.id, answer: '同意引用核对。', approve: true },
  ]);
  await page.getByRole('button', { name: '目标与计划', exact: true }).click();
  const history = page.getByRole('region', { name: '计划调整记录' });
  await expect(history).toContainText('计划版本 2');
  await expect(history).toContainText('已批准并生效');
  await expect(history).toContainText('自动生效');
  await expect(history).toContainText('已失效');
  await expect(history.getByText('同意引用核对。', { exact: true })).toBeVisible();
  await expect(history).toContainText('整理初稿');
  await expect(history).toContainText('整理引用稿');
  const expired = history.locator('details.plan-adjustment-entry').filter({
    has: page.getByText('已失效', { exact: true }),
  });
  await expired.locator('summary').first().press('Enter');
  await expect(expired.getByText('依据已发生变化。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '伙伴与任务', exact: true }).click();
  const tasks = page.getByRole('complementary', { name: '伙伴与任务' });
  await expect(tasks.getByRole('button', { name: /整理引用稿/ })).toContainText('Luma');
});

test('allows mobile rejection without a mandatory comment and retains original plan', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFixture(page);
  const form = page.getByRole('form', { name: '审批计划调整' });
  await expect(form).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(
    await page
      .locator('.inspector-body')
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await form.getByRole('button', { name: '拒绝计划调整' }).click();
  await expect(form).toHaveCount(0);
  expect(await answers(page)).toEqual([{ id: pendingRequest.id, answer: '', approve: false }]);
  await page.getByRole('button', { name: '目标与计划', exact: true }).click();
  const history = page.getByRole('region', { name: '计划调整记录' });
  await expect(history).toContainText('计划版本 1');
  await expect(history).toContainText('已拒绝');
  await page.getByRole('button', { name: '伙伴与任务', exact: true }).click();
  const tasks = page.getByRole('complementary', { name: '伙伴与任务' });
  await expect(tasks.getByRole('button', { name: /整理初稿/ })).toBeVisible();
  await expect(tasks.getByRole('button', { name: /整理引用稿/ })).toHaveCount(0);
});

test('missing adjustment details cannot be approved as a generic request', async ({ page }) => {
  await openFixture(page, true);
  const panel = page.getByRole('complementary', { name: '输入与审批' });
  await expect(panel).toContainText('调整记录暂不可用');
  await expect(panel.getByRole('button', { name: /批准/ })).toHaveCount(0);
  expect(await answers(page)).toEqual([]);
});
