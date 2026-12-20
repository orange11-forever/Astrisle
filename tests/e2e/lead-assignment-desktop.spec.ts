import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CharacterStore } from '../../apps/desktop/src/characters';
import type {
  AgentIdentity,
  Artifact,
  CommandResult,
  ProjectSnapshot,
  SubmitInput,
  Task,
} from '../../packages/contracts/src/index';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { createWorkspaceStorage } from '../../packages/workspace/src/index';
import { launchIsolatedElectron } from '../fixtures/electron';

const partnerName = '小满';
const firstGoal = '由 Mori 撰写交接说明，记录本期核对结果。';
const secondGoal = '撰写第二座岛的交接说明。';
const filename = 'assignment.md';
const content = '# 点名委托交接说明\n\n已核对本期工作。';
const olderQuestion = '请说明你刚才完成的工作。';
const selectedQuestion = '整理一份下一期的检查清单。';
const olderAnswer = '本期交接说明已经完成。';
const selectedAnswer = '可以将检查清单另建为一项工作。';

async function seedWorkspace(dataRoot: string, name: string) {
  const workspace = await createWorkspaceStorage({ name }, dataRoot);
  const store = new RuntimeStore(dataRoot);
  try {
    store.addWorkspace(workspace);
    return workspace;
  } finally {
    store.close();
  }
}

async function startAssignmentProvider(leads: Record<string, string>) {
  const failures: string[] = [];
  const planned: { goal: string; lead: string }[] = [];
  const turns: string[] = [];
  let sequence = 0;
  const call = (name: string, args: unknown) => ({
    id: `lead-call-${++sequence}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  });
  const server = createServer(async (req, res) => {
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      const messages: { role: string; content: string }[] = request.messages;
      const prompt = JSON.parse(messages.find((message) => message.role === 'user')!.content) as {
        goal: string;
        leadAgentId?: string;
        agents: AgentIdentity[];
        task?: Task;
        inputs: Artifact[];
        question?: string;
        partner?: AgentIdentity;
        sources?: { key: string; kind: string }[];
      };
      let message;
      if (prompt.question) {
        expect(request.tools?.length ?? 0).toBe(0);
        expect(prompt.partner?.id).toBe(leads[firstGoal]);
        const source = prompt.sources?.find((source) => source.kind === 'artifact');
        expect(source).toBeDefined();
        turns.push(prompt.question);
        message = {
          role: 'assistant',
          content: JSON.stringify({
            answer: prompt.question === olderQuestion ? olderAnswer : selectedAnswer,
            sources: [source!.key],
          }),
        };
      } else {
        let calls;
        if (!prompt.task) {
          const author = leads[prompt.goal];
          expect(author).toBeDefined();
          expect(prompt.leadAgentId).toBe(author);
          expect(prompt.agents.filter((agent) => agent.id.startsWith('partner-'))).toHaveLength(2);
          expect(prompt.agents.some((agent) => agent.id === author)).toBe(true);
          expect(prompt.agents.some((agent) => agent.id === 'user')).toBe(false);
          planned.push({ goal: prompt.goal, lead: author });
          calls = [
            call('propose_plan', {
              tasks: [
                {
                  key: 'write',
                  title: '撰写点名交接说明',
                  description: '撰写并发布交接说明',
                  kind: 'implement',
                  agentId: author,
                  criterionIds: ['c1'],
                  dependencies: [],
                  outputPaths: [filename],
                },
                {
                  key: 'review',
                  title: '核对点名交接说明',
                  description: '回读已提交的版本',
                  kind: 'review',
                  agentId: 'luma',
                  criterionIds: ['c1'],
                  dependencies: ['write'],
                  outputPaths: [],
                },
              ],
            }),
          ];
        } else if (prompt.task.kind === 'review') {
          expect(prompt.task.agentId).toBe('luma');
          const read = messages
            .filter((message) => message.role === 'tool')
            .map((message) => JSON.parse(message.content))
            .find((result) => result.evidenceId);
          calls = read
            ? [
                call('submit_review', {
                  verdict: read.output === content ? 'pass' : 'changes_requested',
                  summary: '已回读确切成果版本',
                  evidenceIds: [read.evidenceId],
                  versionIds: prompt.inputs.map((artifact) => artifact.versionId),
                }),
              ]
            : [call('workspace_read', { path: filename })];
        } else {
          expect(prompt.task.agentId).toBe(leads[prompt.goal]);
          calls = [
            call('workspace_write', { path: filename, content }),
            call('submit_artifact', { path: filename, name: filename, mediaType: 'text/markdown' }),
            call('complete_task', { summary: '交接说明已发布' }),
          ];
        }
        message = { role: 'assistant', content: null, tool_calls: calls };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }] }));
    } catch (error) {
      failures.push(String(error));
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    failures,
    planned,
    turns,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

function commissionDraft(page: Page) {
  return page.getByRole('dialog', { name: '新建委托' });
}

async function closeWorkPanel(page: Page, name: string) {
  const panel = page.getByRole('complementary', { name, exact: true });
  await panel.getByRole('button', { name: '收起工作面板', exact: true }).click();
  await expect(panel).toBeHidden();
}

function currentPartner(page: Page, id: string) {
  return page
    .getByRole('region', { name: '当前伙伴名单' })
    .locator(`[data-partner-id="${id}"] button`);
}

async function openAssignment(page: Page, trigger: Locator, id: string) {
  await expect(trigger).toBeVisible();
  await trigger.press('Enter');
  await page.getByRole('button', { name: '交给她做', exact: true }).click();
  const draft = commissionDraft(page);
  await expect(draft.getByLabel('负责人')).toHaveValue(id);
  return draft;
}

async function waitForDelivery(page: Page, goal: string) {
  const commission = await page.evaluate(async (title) => {
    const { commissions } = await window.astrisle!.bootstrap();
    return commissions.find((item) => item.goal === title)!;
  }, goal);
  expect(commission).toBeDefined();
  await expect
    .poll(
      () =>
        page.evaluate(async (id) => {
          const { commission, tasks } = await window.astrisle!.snapshot(id);
          if (commission.status === 'awaiting_acceptance') return commission.status;
          return [
            commission.status,
            commission.summary,
            ...tasks.map((task) => `${task.status} ${task.error || task.step}`),
          ].join(' | ');
        }, commission.id),
      { timeout: 60_000, intervals: [300, 750, 1500] },
    )
    .toBe('awaiting_acceptance');
  return page.evaluate((id) => window.astrisle!.snapshot(id), commission.id);
}

function expectLeadDelivery(snapshot: ProjectSnapshot, selectedId: string) {
  expect(snapshot.commission.leadAgentId).toBe(selectedId);
  expect(snapshot.events.filter((event) => event.type === 'commission_created')).toHaveLength(1);
  expect(snapshot.artifacts).toHaveLength(1);
  const artifact = snapshot.artifacts[0];
  expect(artifact.validity).toBe('current');
  const author = snapshot.tasks.find((task) => task.id === artifact.taskId);
  expect(author?.agentId).toBe(selectedId);
  expect(author?.kind).toBe('implement');
  expect(author?.criterionIds).toContain('c1');
  expect(author?.status).toBe('passed');
  const review = snapshot.evidence.find(
    (evidence) =>
      evidence.kind === 'review' &&
      evidence.status === 'passed' &&
      evidence.artifactVersionIds.includes(artifact.versionId),
  );
  expect(review).toBeDefined();
  const reviewer = snapshot.tasks.find((task) => task.id === review?.taskId);
  expect(reviewer?.agentId).toBe('luma');
  expect(reviewer?.agentId).not.toBe(author?.agentId);
  expect(reviewer?.inputVersions).toContain(artifact.versionId);
  expect(reviewer?.status).toBe('passed');
}

function deliveryEvidence(snapshot: ProjectSnapshot) {
  const artifact = snapshot.artifacts[0];
  const author = snapshot.tasks.find((task) => task.id === artifact.taskId)!;
  const review = snapshot.evidence.find(
    (evidence) =>
      evidence.kind === 'review' &&
      evidence.status === 'passed' &&
      evidence.artifactVersionIds.includes(artifact.versionId),
  )!;
  const reviewer = snapshot.tasks.find((task) => task.id === review.taskId)!;
  return {
    workspaceId: snapshot.workspace.id,
    commissionId: snapshot.commission.id,
    status: snapshot.commission.status,
    leadAgentId: snapshot.commission.leadAgentId,
    roster: snapshot.agents.map(({ id, name }) => ({ id, name })),
    author: { taskId: author.id, agentId: author.agentId, status: author.status },
    artifact: {
      id: artifact.id,
      versionId: artifact.versionId,
      validity: artifact.validity,
      sha256: artifact.sha256,
    },
    reviewer: {
      taskId: reviewer.id,
      agentId: reviewer.agentId,
      status: reviewer.status,
      inputVersions: reviewer.inputVersions,
      evidenceId: review.id,
      evidenceStatus: review.status,
      reviewedVersions: review.artifactVersionIds,
    },
    acceptedArtifactIds: snapshot.commission.acceptedArtifactIds,
    events: snapshot.events.map(({ id, sequence, type, taskId, agentId, artifactVersionId }) => ({
      id,
      sequence,
      type,
      taskId,
      agentId,
      artifactVersionId,
    })),
  };
}

function submitReceipts(root: string) {
  const db = new DatabaseSync(join(root, 'astrisle.sqlite'), { readOnly: true });
  try {
    return db
      .prepare('SELECT request_id, payload, result FROM receipts ORDER BY request_id')
      .all()
      .map((row) => {
        const payload = JSON.parse(String(row.payload)) as SubmitInput;
        const result = JSON.parse(String(row.result)) as CommandResult;
        return {
          requestId: String(row.request_id),
          payloadRequestId: payload.requestId,
          workspaceId: payload.workspaceId,
          goal: payload.goal,
          leadAgentId: payload.leadAgentId,
          result,
        };
      })
      .filter((receipt) => receipt.goal === firstGoal || receipt.goal === secondGoal);
  } finally {
    db.close();
  }
}

async function acceptDelivery(page: Page, snapshot: ProjectSnapshot) {
  await page.getByRole('button', { name: '成果与验收', exact: true }).click();
  const version = page.getByRole('region', { name: `成果版本 ${filename}` });
  await expect(version).toContainText(`作者 ${partnerName}`);
  await expect(version).toContainText('复核人 Luma');
  await version.getByLabel(`选择成果 ${filename}`).check();
  await page.getByRole('button', { name: '接受选中成果（1）' }).click();
  await expect(version.getByText('已接受', { exact: true })).toBeVisible();
  return page.evaluate((id) => window.astrisle!.snapshot(id), snapshot.commission.id);
}

async function selectCommission(page: Page, goal: string) {
  const navigation = page.getByRole('button', { name: '展开项目与委托' });
  if ((await navigation.getAttribute('aria-expanded')) !== 'true') await navigation.click();
  await page.locator('.commission-list button').filter({ hasText: goal }).click();
}

test('drafts from an idle nameplate without executing', async () => {
  test.setTimeout(120_000);
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'astrisle-lead-'));
  let app: ElectronApplication | undefined;
  try {
    await seedWorkspace(root, '点名验收岛');
    app = await launchIsolatedElectron(root);
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.getByRole('heading', { name: '点名验收岛', exact: true })).toBeVisible();
    expect((await page.evaluate(() => window.astrisle!.bootstrap())).commissions).toHaveLength(0);
    const nameplate = page.locator('button.scene-label[data-character-id="mori"]');
    await expect(nameplate).toBeVisible();
    await nameplate.press('Enter');
    await expect(page.getByRole('button', { name: '交给她做', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '交给她做', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '新建委托' });
    await expect(dialog.getByLabel('负责人')).toHaveValue('mori');
    await dialog.getByLabel('工作目标').fill('暂存一个尚未确认的点名目标');
    await expect(dialog.getByRole('button', { name: '提交委托' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect((await page.evaluate(() => window.astrisle!.bootstrap())).commissions).toHaveLength(0);
  } finally {
    try {
      await app?.close();
    } finally {
      if ((await realpath(root)) === root && dirname(root) === parent)
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});

test('assigns distinct same-name partners from 3D and 2D and preserves verified deliveries after restart', async ({}, testInfo) => {
  test.setTimeout(240_000);
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'astrisle-lead-delivery-'));
  const profiles = new CharacterStore(root);
  const first = await profiles.create(partnerName);
  const second = await profiles.create(partnerName);
  const provider = await startAssignmentProvider({
    [firstGoal]: second.id,
    [secondGoal]: first.id,
  });
  let app: ElectronApplication | undefined;
  try {
    const islands = {
      a: await seedWorkspace(root, '点名验收甲岛'),
      b: await seedWorkspace(root, '点名验收乙岛'),
    };
    app = await launchIsolatedElectron(root);
    let page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByLabel('切换岛屿').selectOption(islands.a.id);
    await page.getByRole('button', { name: '工作室设置', exact: true }).click();
    await page.getByLabel('API 基础地址').fill(provider.baseUrl);
    await page.getByLabel('模型名称', { exact: true }).fill('assignment-fixture');
    await page.getByLabel('API 密钥', { exact: true }).fill('isolated-test-token');
    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('当前模型　assignment-fixture')).toBeVisible();
    await closeWorkPanel(page, '工作室设置');
    expect(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
    ).toBe(false);
    const nameplate = page.locator(`button.scene-label[data-character-id="${second.id}"]`);
    let draft = await openAssignment(page, nameplate, second.id);
    const lead = draft.getByLabel('负责人');
    const firstOption = await lead.locator(`option[value="${first.id}"]`).textContent();
    const secondOption = await lead.locator(`option[value="${second.id}"]`).textContent();
    expect(firstOption).toContain(partnerName);
    expect(secondOption).toContain(partnerName);
    expect(firstOption).not.toBe(secondOption);
    await expect(lead.locator('option[value="user"]')).toHaveCount(0);
    expect((await page.evaluate(() => window.astrisle!.bootstrap())).commissions).toHaveLength(0);
    expect(provider.planned).toHaveLength(0);
    await draft.getByLabel('工作目标').fill(firstGoal);
    await draft.getByLabel('验收条件').fill('交接说明包含本期核对结果');
    await draft.getByText('权限与工作预算').click();
    await draft.getByLabel('允许受信任的本机命令').check();
    await draft.getByLabel('允许访问网络').check();
    await draft.getByLabel('网页来源域名').fill('example.test');
    await draft.getByLabel('最多步骤').fill('34');
    await draft.getByLabel('最多分钟').fill('9');
    await expect(draft.getByLabel('先审阅计划，再开始执行')).toBeChecked();
    await draft.getByRole('button', { name: '提交委托' }).click();
    await expect(draft).toBeHidden();
    await page.getByRole('button', { name: '输入与审批', exact: true }).click();
    const assignmentPlan = page.getByRole('region', { name: '点名分工' });
    await expect(assignmentPlan.getByRole('heading')).toHaveText(`负责人 · ${secondOption}`);
    await expect(assignmentPlan).toContainText(`${secondOption} · 实现 · 撰写点名交接说明`);
    await expect(assignmentPlan).toContainText('Luma · 复核 · 核对点名交接说明');
    await expect(assignmentPlan).not.toContainText(firstOption!);
    const planBeforeApproval = await page.evaluate(async (goal) => {
      const host = window.astrisle!;
      const commission = (await host.bootstrap()).commissions.find((entry) => entry.goal === goal)!;
      return host.snapshot(commission.id);
    }, firstGoal);
    expect(planBeforeApproval.commission.status).toBe('paused');
    expect(planBeforeApproval.commission.leadAgentId).toBe(second.id);
    expect(planBeforeApproval.artifacts).toHaveLength(0);
    expect(planBeforeApproval.tasks.find((task) => task.kind === 'implement')?.agentId).toBe(
      second.id,
    );
    expect(planBeforeApproval.tasks.find((task) => task.kind === 'review')?.agentId).toBe('luma');
    await page.getByRole('button', { name: '批准此项操作', exact: true }).click();
    const firstDelivery = await waitForDelivery(page, firstGoal);
    expectLeadDelivery(firstDelivery, second.id);
    expect(firstDelivery.commission.scope.allowNetwork).toBe(true);
    expect(firstDelivery.commission.scope.allowProcess).toBe(true);
    expect(firstDelivery.commission.budget.maxSteps).toBe(34);

    // Exercise the compact layout where the inspector overlays the view controls.
    await page.setViewportSize({ width: 1024, height: 768 });
    await closeWorkPanel(page, '输入与审批');
    await page.getByRole('button', { name: '2D 模式', exact: true }).click();
    draft = await openAssignment(page, currentPartner(page, first.id), first.id);
    await expect(draft.getByRole('button', { name: '提交委托' })).toBeDisabled();
    await expect(draft.getByRole('button', { name: '查看委托' })).toBeVisible();
    const busyGoal = '甲岛保留的草稿目标';
    await draft.getByLabel('工作目标').fill(busyGoal);
    await page.keyboard.press('Escape');
    await expect(draft).toBeHidden();

    await page.getByLabel('切换岛屿').selectOption(islands.b.id);
    await page
      .getByRole('region', { name: '当前委托概览' })
      .getByRole('button', { name: '新建委托', exact: true })
      .click();
    draft = commissionDraft(page);
    await expect(draft.getByLabel('负责人')).toHaveValue('');
    await expect(draft.getByLabel('工作目标')).toHaveValue('');
    await draft.getByLabel('负责人').selectOption(second.id);
    await draft.getByLabel('负责人').selectOption('');
    await expect(draft.getByLabel('负责人')).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(draft).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    draft = await openAssignment(page, currentPartner(page, first.id), first.id);
    const box = await draft.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(391);
    await expect(draft.getByLabel('工作目标')).toHaveValue('');
    await draft.getByLabel('工作目标').fill(secondGoal);
    await draft.getByLabel('验收条件').fill('交接说明包含本期核对结果');
    await draft.getByText('权限与工作预算').click();
    await expect(draft.getByLabel('允许访问网络')).not.toBeChecked();
    await expect(draft.getByLabel('允许受信任的本机命令')).not.toBeChecked();
    await draft.getByLabel('先审阅计划，再开始执行').uncheck();
    await draft.getByRole('button', { name: '提交委托' }).press('Enter');
    await expect(draft).toBeHidden();
    await page.setViewportSize({ width: 1440, height: 960 });
    const secondDelivery = await waitForDelivery(page, secondGoal);
    expectLeadDelivery(secondDelivery, first.id);
    const acceptedSecond = await acceptDelivery(page, secondDelivery);

    await page.getByLabel('切换岛屿').selectOption(islands.a.id);
    await selectCommission(page, firstGoal);
    draft = await openAssignment(page, currentPartner(page, first.id), first.id);
    await expect(draft.getByLabel('工作目标')).toHaveValue(busyGoal);
    await page.keyboard.press('Escape');
    await currentPartner(page, second.id).press('Enter');
    await page.getByRole('button', { name: '询问当前工作', exact: true }).click();
    for (const [question, answer] of [
      [olderQuestion, olderAnswer],
      [selectedQuestion, selectedAnswer],
    ]) {
      await page.getByRole('textbox', { name: /向小满.*提问/ }).fill(question);
      await page.getByRole('button', { name: '发送问题', exact: true }).click();
      await expect(page.getByText(answer, { exact: true })).toBeVisible();
    }
    await page
      .locator('.dialogue-transcript li')
      .filter({ hasText: selectedQuestion })
      .getByRole('button', { name: '转为委托', exact: true })
      .click();
    draft = commissionDraft(page);
    await expect(draft.getByLabel('负责人')).toHaveValue(second.id);
    await expect(draft.getByLabel('工作目标')).toHaveValue(selectedQuestion);
    await expect(draft.getByLabel('验收条件')).toHaveValue('');
    await draft.getByText('权限与工作预算').click();
    await expect(draft.getByLabel('允许访问网络')).not.toBeChecked();
    await expect(draft.getByLabel('允许受信任的本机命令')).not.toBeChecked();
    await expect(draft.getByLabel('网页来源域名')).toHaveValue('');
    await expect(draft.getByLabel('最多步骤')).toHaveValue('40');
    await expect(draft.getByLabel('最多分钟')).toHaveValue('20');
    await page.keyboard.press('Escape');
    await expect(draft).toBeHidden();
    expect((await page.evaluate(() => window.astrisle!.bootstrap())).commissions).toHaveLength(2);
    expect(provider.turns).toEqual([olderQuestion, selectedQuestion]);
    const acceptedFirst = await acceptDelivery(page, firstDelivery);

    await page.evaluate(
      (id) => window.astrisle!.updateCharacter!(id, { displayName: '夏至' }),
      second.id,
    );
    await app.close();
    const receipts = submitReceipts(root);
    expect(receipts).toHaveLength(2);
    for (const saved of [acceptedFirst, acceptedSecond]) {
      const receipt = receipts.find((entry) => entry.result.commissionId === saved.commission.id);
      expect(receipt?.result.ok).toBe(true);
      expect(receipt?.requestId).toBe(receipt?.result.requestId);
      expect(receipt?.payloadRequestId).toBe(receipt?.requestId);
      expect(receipt?.workspaceId).toBe(saved.workspace.id);
      expect(receipt?.leadAgentId).toBe(saved.commission.leadAgentId);
    }
    app = await launchIsolatedElectron(root);
    page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: '2D 模式', exact: true }).click();
    const afterRestart = await page.evaluate(() => window.astrisle!.bootstrap());
    expect(afterRestart.commissions).toHaveLength(2);
    expect(afterRestart.characters?.find((profile) => profile.id === second.id)?.displayName).toBe(
      '夏至',
    );
    const restoredDeliveries: ProjectSnapshot[] = [];
    for (const [saved, selectedId] of [
      [acceptedFirst, second.id],
      [acceptedSecond, first.id],
    ] as const) {
      const restored = await page.evaluate(
        (id) => window.astrisle!.snapshot(id),
        saved.commission.id,
      );
      expectLeadDelivery(restored, selectedId);
      expect(restored.commission.status).toBe('accepted');
      expect(restored.commission.acceptedArtifactIds).toEqual(saved.commission.acceptedArtifactIds);
      expect(restored.agents).toEqual(saved.agents);
      expect(restored.artifacts).toEqual(saved.artifacts);
      expect(restored.evidence).toEqual(saved.evidence);
      restoredDeliveries.push(restored);
    }
    await page.getByLabel('切换岛屿').selectOption(islands.a.id);
    await selectCommission(page, firstGoal);
    await page.getByRole('button', { name: '成果与验收', exact: true }).click();
    await expect(page.getByRole('region', { name: `成果版本 ${filename}` })).toContainText(
      '作者 夏至',
    );
    expect(provider.planned).toEqual([
      { goal: firstGoal, lead: second.id },
      { goal: secondGoal, lead: first.id },
    ]);
    expect(provider.failures).toEqual([]);
    expect(submitReceipts(root)).toEqual(receipts);
    const evidencePath = testInfo.outputPath('T1-lead-assignment-evidence.json');
    await writeFile(
      evidencePath,
      JSON.stringify(
        {
          runId: acceptedFirst.commission.id,
          verifiedAt: new Date().toISOString(),
          provider: 'loopback-script',
          receipts,
          planBeforeApproval: {
            commissionId: planBeforeApproval.commission.id,
            leadAgentId: planBeforeApproval.commission.leadAgentId,
            status: planBeforeApproval.commission.status,
            assignment: planBeforeApproval.tasks.map(({ id, kind, agentId }) => ({
              id,
              kind,
              agentId,
            })),
            artifactCount: planBeforeApproval.artifacts.length,
            request: planBeforeApproval.requests.map(({ id, kind, status }) => ({
              id,
              kind,
              status,
            })),
          },
          beforeRestart: [acceptedFirst, acceptedSecond].map(deliveryEvidence),
          afterRestart: restoredDeliveries.map(deliveryEvidence),
          renamedProfile: { id: second.id, before: partnerName, after: '夏至' },
        },
        null,
        2,
      ),
      'utf8',
    );
    await testInfo.attach('T1-lead-assignment-evidence', {
      path: evidencePath,
      contentType: 'application/json',
    });
  } finally {
    try {
      await app?.close();
    } finally {
      await provider.close();
      if ((await realpath(root)) === root && dirname(root) === parent)
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});
