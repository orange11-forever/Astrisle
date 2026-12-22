import { expect, test, type ElectronApplication } from '@playwright/test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { createWorkspaceStorage } from '../../packages/workspace/src/index';
import { launchIsolatedElectron } from '../fixtures/electron';
import { setIslandForeground } from '../fixtures/island-window';
import { startMockProviderServer } from '../fixtures/mock-provider-server';
import { reviewProject, seedReview } from '../fixtures/review-project';

test('honours consent and forgets a meeting while generation is pending', async () => {
  test.setTimeout(180000);
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'astrisle-life-privacy-'));
  // The island does not start a new tea meeting at night. Both launches share one daytime clock.
  const offset = new Date().getUTCHours() - 13;
  const timeZone = `Etc/GMT${offset >= 0 ? '+' : ''}${offset}`;
  let requests = 0;
  let release: (() => void) | undefined;
  const provider = await startMockProviderServer(async ({ tools }) => {
    expect(tools?.length ?? 0).toBe(0);
    requests++;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      choices: [
        {
          message: {
            role: 'assistant',
            content: JSON.stringify({
              lines: [
                { partnerId: 'A', text: '今天的茶很香。' },
                { partnerId: 'B', text: '下次再一起喝茶。' },
              ],
              summary: '两人共饮一杯茶。',
            }),
          },
        },
      ],
    };
  });
  let app: ElectronApplication | undefined;
  try {
    await seedReview(root);
    const store = new RuntimeStore(root);
    const second = await createWorkspaceStorage({ name: '第二座岛' }, root);
    try {
      store.addWorkspace(second);
    } finally {
      store.close();
    }
    app = await launchIsolatedElectron(root, undefined, timeZone);
    let page = await app.firstWindow();
    await page.getByRole('button', { name: '2D 模式', exact: true }).click();
    const before = await page.evaluate(
      (id) => window.astrisle!.snapshot(id),
      reviewProject.commissionId,
    );
    const first = before.workspace.id;
    await page.getByLabel('切换岛屿').selectOption(first);
    await page.evaluate(
      (baseUrl) =>
        window.astrisle!.saveProvider({
          kind: 'openai-compatible',
          baseUrl,
          model: 'life-fixture',
        }),
      provider.baseUrl + '/v1',
    );
    expect(await page.evaluate(() => window.astrisle!.getLifeSettings())).toMatchObject({
      enabled: false,
      dailyLimit: 3,
      used: 0,
    });
    await setIslandForeground(app, page, true);
    const life = (id: string) => page.evaluate((id) => window.astrisle!.getIslandLife(id), id);
    const journal = page.getByRole('region', { name: '最近活动' });
    await expect(journal).toContainText('第一次一起喝茶', { timeout: 60000 });
    expect((await life(first)).memories.length).toBeGreaterThan(0);
    expect(requests).toBe(0);
    await setIslandForeground(app, page, false);
    await page.getByLabel('切换岛屿').selectOption(second.id);
    await page.getByRole('button', { name: '工作室设置', exact: true }).click();
    const settings = page.getByRole('region', { name: '生活对话与费用' });
    await expect(settings).toContainText('life-fixture');
    await settings.getByLabel('自动生成生活对话').check();
    await settings.getByRole('button', { name: '保存生活设置' }).click();
    await expect(settings).toContainText('已启用');
    await page.getByRole('banner').getByRole('button', { name: '收起工作面板' }).click();
    await expect(journal).toContainText('还没有共同经历');
    await setIslandForeground(app, page, true);
    await expect.poll(() => requests, { timeout: 60000 }).toBe(1);
    await expect(journal).toContainText('第一次一起喝茶');
    await journal.getByRole('button', { name: '删除这条经历' }).click();
    await page
      .getByRole('dialog', { name: '删除这条经历' })
      .getByRole('button', { name: '确认删除' })
      .click();
    release?.();
    await expect.poll(async () => (await life(second.id)).memories.length).toBe(0);
    await expect(journal).not.toContainText('第一次一起喝茶');
    await expect(journal).not.toContainText('今天的茶很香。');
    await expect
      .poll(async () => (await page.evaluate(() => window.astrisle!.getLifeSettings())).used)
      .toBe(1);
    expect(requests).toBe(1);
    expect(
      await page.evaluate((id) => window.astrisle!.snapshot(id), reviewProject.commissionId),
    ).toEqual(before);
    await app.close();
    app = undefined;
    app = await launchIsolatedElectron(root, undefined, timeZone);
    page = await app.firstWindow();
    await page.getByRole('button', { name: '2D 模式', exact: true }).click();
    await page.getByLabel('切换岛屿').selectOption(second.id);
    const restoredJournal = page.getByRole('region', { name: '最近活动' });
    await expect(restoredJournal).toContainText('还没有共同经历');
    expect((await life(second.id)).memories).toHaveLength(0);
    expect((await page.evaluate(() => window.astrisle!.getLifeSettings())).used).toBe(1);
    expect(requests).toBe(1);
    await page.getByLabel('切换岛屿').selectOption(first);
    await expect(restoredJournal).toContainText('第一次一起喝茶');
    expect((await life(first)).memories.length).toBeGreaterThan(0);
    await restoredJournal.getByRole('button', { name: '清空本岛经历' }).click();
    await page
      .getByRole('dialog', { name: '清空本岛经历' })
      .getByRole('button', { name: '确认删除' })
      .click();
    await expect.poll(async () => (await life(first)).memories.length).toBe(0);
    expect((await page.evaluate(() => window.astrisle!.getLifeSettings())).used).toBe(1);
    await page.evaluate(
      (baseUrl) =>
        window.astrisle!.saveProvider({
          kind: 'openai-compatible',
          baseUrl,
          model: 'different-model',
        }),
      provider.baseUrl + '/v1',
    );
    expect((await page.evaluate(() => window.astrisle!.getLifeSettings())).enabled).toBe(false);
  } finally {
    release?.();
    await app?.close();
    await provider.close();
    if ((await realpath(root)) === root && dirname(root) === parent)
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
