import { test, expect, type ElectronApplication } from '@playwright/test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { launchIsolatedElectron } from '../fixtures/electron';
import { startNoteProvider } from '../fixtures/project-note-provider';

test('confirms a source-limited draft, saves across restart and explicitly attaches one version in Electron', async ({}, testInfo) => {
  test.setTimeout(180000);
  const parent = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(parent, 'astrisle-project-notes-')));
  const { server, work, drafts, provider } = await startNoteProvider();
  let app: ElectronApplication | undefined;
  try {
    app = await launchIsolatedElectron(root);
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.astrisle);
    const first = await page.evaluate(async (provider) => {
      const api = window.astrisle!;
      await api.saveProvider(provider);
      const workspace = await api.createWorkspace({ name: '记账岛' });
      const receipt = await api.submit({
        requestId: 'original',
        workspaceId: workspace.id,
        goal: '核对十二月明细',
        criteria: ['核对净额'],
        planningMode: 'auto',
        scope: {
          readRoots: [],
          writeRoots: [],
          allowProcess: false,
          allowNetwork: false,
          allowedHosts: [],
        },
        budget: { maxSteps: 15, maxMinutes: 5, maxRework: 2 },
      });
      if (!receipt.ok) throw new Error(receipt.message);
      return { workspaceId: workspace.id, id: receipt.commissionId! };
    }, provider);
    const snapshot = async (id: string) => page.evaluate((id) => window.astrisle!.snapshot(id), id);
    const list = () =>
      page.evaluate((id) => window.astrisle!.listProjectNotes!(id), first.workspaceId);
    await expect
      .poll(async () => (await snapshot(first.id)).commission.status, { timeout: 30000 })
      .toBe('awaiting_acceptance');
    const version = (await snapshot(first.id)).artifacts[0];
    expect(
      (
        await page.evaluate(({ id, artifact }) => window.astrisle!.accept(id, [artifact]), {
          id: first.id,
          artifact: version.id,
        })
      ).ok,
    ).toBe(true);
    const sources = await page.evaluate(
      (id) => window.astrisle!.getProjectNoteSources!(id),
      first.id,
    );
    const source = sources.find(
      (p) => p.source.kind === 'acceptance' && p.source.id === version.versionId,
    )!;
    expect(source).toBeDefined();
    await page.reload();
    await page.getByRole('button', { name: '2D 模式', exact: true }).click();
    const navigation = async () => {
      const toggle = page.getByRole('button', { name: '展开项目与委托' });
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    };
    await navigation();
    await page.locator('.commission-list button').filter({ hasText: '核对十二月明细' }).click();
    const goal = page.getByRole('complementary', { name: '目标与计划' });
    await goal.getByRole('button', { name: '项目笔记', exact: true }).click();
    const book = goal.getByRole('region', { name: '项目笔记' });
    await book.getByRole('button', { name: '新建笔记' }).click();
    await book.getByLabel('笔记来源').selectOption({ label: source.label });
    await book.getByRole('button', { name: '请模型起草' }).click();
    await expect(book).toContainText(source.excerpt);
    await expect(book).toContainText(provider.model);
    expect(drafts).toHaveLength(0);
    await book.getByRole('button', { name: '发送来源并起草' }).click();
    await expect(book.getByLabel('笔记标题')).toHaveValue('金额口径');
    expect(drafts).toHaveLength(1);
    expect(drafts[0].messages[1].content).toBe(source.excerpt);
    expect(await list()).toEqual([]);
    await book.getByLabel('笔记正文').fill('手续费保留两位小数。');
    await book.getByRole('button', { name: '保存笔记' }).click();
    await book.getByText('金额口径 · 版本 1', { exact: true }).click();
    const note = (await list())[0];
    expect(note).toMatchObject({ version: 1, body: '手续费保留两位小数。', source: source.source });
    await app.close();
    app = undefined;
    app = await launchIsolatedElectron(root);
    page = await app.firstWindow();
    await page.getByRole('button', { name: '2D 模式', exact: true }).click();
    expect(await list()).toEqual([note]);
    const invalid = await page.evaluate(async (note) => {
      try {
        await window.astrisle!.changeProjectNote!({
          workspaceId: note.workspaceId,
          requestId: 'inject',
          action: 'delete',
          note,
        });
        return false;
      } catch {
        return true;
      }
    }, note);
    expect(invalid).toBe(true);
    work.length = 0;
    await navigation();
    await page.locator('.navigator').getByRole('button', { name: '新建委托' }).click();
    const modal = page.getByRole('dialog', { name: '新建委托' });
    await modal.getByLabel('工作目标').fill('复算一月账目');
    await modal.getByLabel('验收条件').fill('检查费用');
    await modal.getByText('项目笔记（已选 0 条）').click();
    const selected = modal.getByRole('checkbox', { name: '金额口径 · 版本 1' });
    await expect(selected).toBeVisible();
    await expect(selected).not.toBeChecked();
    await selected.check();
    await selected.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: testInfo.outputPath('project-note-selection.png') });
    await modal.getByText('权限与工作预算', { exact: true }).click();
    await modal.getByRole('checkbox', { name: '先审阅计划，再开始执行' }).uncheck();
    await modal.getByRole('button', { name: '提交委托' }).click();
    await expect(modal).toBeHidden();
    const second = await page.evaluate(
      async () =>
        (await window.astrisle!.bootstrap()).commissions.find((c) => c.goal === '复算一月账目')!,
    );
    expect(second.projectNotes).toEqual([{ id: note.id, version: 1 }]);
    await expect
      .poll(async () => (await snapshot(second.id)).commission.status, { timeout: 30000 })
      .toBe('awaiting_acceptance');
    expect(work).toHaveLength(5);
    expect(work.every((body) => JSON.stringify(body).includes('手续费保留两位小数。'))).toBe(true);
    expect(JSON.stringify(await snapshot(second.id))).not.toContain('手续费保留两位小数。');
    // Both commissions delivered net.txt. The source link must resolve the original version.
    const secondGoal = page.getByRole('complementary', { name: '目标与计划' });
    if (!(await secondGoal.isVisible()))
      await page.getByRole('button', { name: '目标与计划', exact: true }).click();
    await expect(secondGoal).toContainText('复算一月账目');
    await secondGoal.getByRole('button', { name: '项目笔记', exact: true }).click();
    const selectedBook = secondGoal.getByRole('region', { name: '项目笔记' });
    await expect(selectedBook.getByRole('region', { name: '本次委托所选笔记' })).toContainText(
      '金额口径',
    );
    await selectedBook.locator('summary').filter({ hasText: '金额口径' }).click();
    await selectedBook.getByRole('button', { name: '查看成果版本' }).click();
    const originalPreview = page.getByRole('dialog').last();
    await expect(originalPreview).toContainText('核对十二月明细');
    await expect(originalPreview).not.toContainText('复算一月账目');
    await page.keyboard.press('Escape');
    const revoked = await page.evaluate(
      (note) =>
        window.astrisle!.changeProjectNote!({
          requestId: 'stop',
          workspaceId: note.workspaceId,
          note: { id: note.id, version: note.version },
          action: 'revoke',
        }),
      note,
    );
    expect(revoked.ok).toBe(true);
    expect((await list())[0]).toMatchObject({ version: 2, status: 'revoked', body: '' });
    expect(drafts).toHaveLength(1);
  } finally {
    await app?.close();
    await server.close();
    if (dirname(root) === parent && (await realpath(root)) === root)
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
