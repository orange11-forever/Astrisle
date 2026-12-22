import { test, expect, type ElectronApplication } from '@playwright/test';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { launchIsolatedElectron } from '../fixtures/electron';
import { startPlanProvider } from '../fixtures/plan-adjustment-provider';

test('approves a live plan change in Electron, dispatches the new owner and keeps the diff after restart', async ({}, testInfo) => {
  test.setTimeout(150000);
  const parent = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(parent, 'astrisle-plan-review-')));
  const script = await startPlanProvider({ reviewFirst: true });
  let app: ElectronApplication | undefined;
  try {
    app = await launchIsolatedElectron(root);
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.astrisle);
    const island = await page.evaluate(async (baseUrl) => {
      const api = window.astrisle!;
      await api.saveProvider({ kind: 'openai-compatible', baseUrl, model: 'local-plan' });
      return api.createWorkspace({ name: '调整计划验收岛' });
    }, script.server.baseUrl);
    await writeFile(join(island.workPath, 'ledger.csv'), 'item,fee\na,7\n');
    const goal = '复核明细后编制结算表';
    const id = await page.evaluate(
      async ({ workspaceId, goal }) => {
        const submitted = await window.astrisle!.submit({
          workspaceId,
          requestId: 'adjust-plan',
          goal,
          criteria: ['核查费用'],
          planningMode: 'review_first',
          scope: {
            allowProcess: false,
            allowNetwork: false,
            readRoots: [],
            writeRoots: [],
            allowedHosts: [],
          },
          budget: { maxSteps: 24, maxMinutes: 5, maxRework: 2 },
        });
        if (!submitted.ok) throw new Error(submitted.message);
        return submitted.commissionId!;
      },
      { workspaceId: island.id, goal },
    );
    const snapshot = () => page.evaluate((id) => window.astrisle!.snapshot(id), id);
    await expect
      .poll(async () => (await snapshot()).requests[0]?.title)
      .toBe('Review proposed plan');
    const select = async () => {
      await page.getByRole('button', { name: '2D 模式', exact: true }).click();
      const list = page.getByRole('button', { name: '展开项目与委托' });
      if ((await list.getAttribute('aria-expanded')) !== 'true') await list.click();
      await page.locator('.commission-list button').filter({ hasText: goal }).click();
    };
    await page.reload();
    await select();
    await page.getByRole('button', { name: '输入与审批', exact: true }).click();
    await page.getByRole('button', { name: '批准此项操作' }).click();
    const form = page.getByRole('form', { name: '审批计划调整' });
    await expect(form).toContainText('The new fee requires a second calculation.');
    await expect(form).toContainText('Reassigned');
    await expect(form).toContainText('Mori');
    await expect(form).toContainText('Luma');
    await expect.poll(async () => (await snapshot()).tasks[1].status).toBe('passed');
    const pending = await snapshot();
    expect(pending.tasks[2]).toMatchObject({ attempts: 0, agentId: 'mori', title: 'final' });
    await form.getByLabel('审批说明（可选）').fill('按新分工继续核对');
    await form.getByRole('button', { name: '批准计划调整' }).click();
    await expect
      .poll(async () => (await snapshot()).commission.status, { timeout: 30000 })
      .toBe('awaiting_acceptance');
    const completed = await snapshot();
    expect(completed.tasks[2]).toMatchObject({
      agentId: 'luma',
      id: pending.tasks[2].id,
      attempts: 1,
    });
    expect(completed.tasks[3]).toMatchObject({ agentId: 'mori', status: 'passed' });
    expect(completed.artifacts[0]).toEqual(pending.artifacts[0]);
    await app.close();
    app = undefined;
    app = await launchIsolatedElectron(root);
    page = await app.firstWindow();
    await select();
    const history = page.getByRole('region', { name: '计划调整记录' });
    await expect(history).toContainText('已批准并生效');
    await expect(history).toContainText('按新分工继续核对');
    await expect(history).toContainText('计划版本 1');
    expect((await snapshot()).planAdjustments).toEqual(completed.planAdjustments);
    expect(script.proposals).toHaveLength(1);
    await page.screenshot({ path: testInfo.outputPath('plan-history.png') });
  } finally {
    await app?.close();
    await script.server.close();
    if (dirname(root) === parent && (await realpath(root)) === root)
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
