import { createHash } from 'node:crypto';
import { rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { launchIsolatedElectron } from '../fixtures/electron';
import { startNoteProvider } from '../fixtures/project-note-provider';
import { createCanonicalTempDir } from '../fixtures/temp-dir';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { createWorkspaceStorage } from '../../packages/workspace/src/index';

test('saves a scoped guide, verifies its actual use, then disables it without rewriting the old commission', async ({}, testInfo) => {
  test.setTimeout(160_000);
  const root = await createCanonicalTempDir('astrisle-skill-center-');
  const { server, provider, work } = await startNoteProvider();
  let app: ElectronApplication | undefined;
  try {
    const workspace = await createWorkspaceStorage({ name: '清单岛' }, root);
    const workspaceId = workspace.id;
    const store = new RuntimeStore(root);
    try {
      store.addWorkspace(workspace);
    } finally {
      store.close();
    }
    app = await launchIsolatedElectron(root);
    let page = await app.firstWindow();
    await page.getByRole('button', { name: '2D 模式', exact: true }).click();
    await page.evaluate((provider) => window.astrisle!.saveProvider(provider), provider);
    const open = async () => {
      await page.getByRole('button', { name: '工作室设置', exact: true }).click();
      await page.getByRole('link', { name: '技能中心', exact: true }).click();
      const center = page.getByRole('region', { name: '技能中心', exact: true });
      await expect(center).toBeVisible();
      return center;
    };
    const submit = async (goal: string) => {
      const id = await page.evaluate(
        async ({ workspaceId, goal }) => {
          const created = await window.astrisle!.submit({
            workspaceId,
            requestId: crypto.randomUUID(),
            goal,
            criteria: ['确认结算表'],
            planningMode: 'auto',
            scope: {
              readRoots: [],
              writeRoots: [],
              allowNetwork: false,
              allowProcess: false,
              allowedHosts: [],
            },
            budget: { maxSteps: 16, maxMinutes: 5, maxRework: 1 },
          });
          if (!created.ok) throw new Error(created.message);
          return created.commissionId!;
        },
        { workspaceId, goal },
      );
      const snapshot = () => page.evaluate((id) => window.astrisle!.snapshot(id), id);
      await expect
        .poll(async () => (await snapshot()).commission.status, { timeout: 25000 })
        .toBe('awaiting_acceptance');
      const ready = await snapshot();
      expect(
        (
          await page.evaluate(({ id, artifactId }) => window.astrisle!.accept(id, [artifactId]), {
            id,
            artifactId: ready.artifacts[0].id,
          })
        ).ok,
      ).toBe(true);
      return id;
    };
    const center = await open();
    await center.getByLabel('选择伙伴').selectOption('mori');
    await center.getByRole('button', { name: '添加技能' }).click();
    const name = '账目排版';
    const content = 'PRIVATE_GUIDE 逐行列出手续费。';
    const version = createHash('sha256')
      .update(JSON.stringify([name, '', content]))
      .digest('hex');
    await center.getByLabel('技能名称').fill(name);
    await center.getByLabel('技能正文').fill(content);
    const scope = center.getByRole('group', { name: '适用任务' });
    for (const kind of ['调研', '复核', '整合']) await scope.getByLabel(kind).uncheck();
    await expect(center.getByText(new RegExp(version.slice(0, 12)))).toBeVisible();
    await center.getByRole('button', { name: '保存伙伴技能' }).click();
    const profile = () =>
      page.evaluate(
        async () => (await window.astrisle!.getCharacters!()).find((p) => p.id === 'mori')!,
      );
    await expect
      .poll(async () => (await profile()).skills?.instructions[0].taskKinds)
      .toEqual(['implement']);
    const first = await submit('编制首份结算表');
    expect(work).toHaveLength(5);
    const requests = work.map((w) => JSON.stringify(w));
    expect(requests.map((r) => r.includes('PRIVATE_GUIDE'))).toEqual([
      false,
      true,
      true,
      false,
      false,
    ]);
    await center.getByRole('checkbox', { name: '启用技能' }).uncheck();
    await center.getByRole('button', { name: '保存伙伴技能' }).click();
    await expect.poll(async () => (await profile()).skills?.instructions[0].enabled).toBe(false);
    await app.close();
    app = undefined;
    app = await launchIsolatedElectron(root);
    page = await app.firstWindow();
    await page.getByRole('button', { name: '2D 模式', exact: true }).click();
    expect((await profile()).skills?.instructions[0].enabled).toBe(false);
    const view = () =>
      page.evaluate((input) => window.astrisle!.getSkillCenter!(input), {
        workspaceId,
        commissionId: first,
      });
    const frozen = await view();
    expect(frozen.tasks[0].local[0]).toMatchObject({ name, version, applicable: true });
    expect(JSON.stringify(frozen)).not.toContain('PRIVATE_GUIDE');
    const forged = await page.evaluate(async (workspaceId) => {
      try {
        await window.astrisle!.getSkillCenter!({ workspaceId, allowProcess: true } as {
          workspaceId: string;
        });
        return false;
      } catch {
        return true;
      }
    }, workspaceId);
    expect(forged).toBe(true);
    const toggle = page.getByRole('button', { name: '展开项目与委托' });
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await page.locator('.commission-list button').filter({ hasText: '编制首份结算表' }).click();
    const restored = await open();
    await restored.getByRole('button', { name: '委托任务', exact: true }).click();
    await expect(restored).toContainText(name);
    await expect(restored).toContainText(version.slice(0, 12));
    await expect(restored).toContainText('委托未授权本机进程');
    await restored.getByRole('button', { name: '近期使用', exact: true }).click();
    await expect(restored).toContainText('已提供给模型');
    await expect(restored).toContainText('编制首份结算表');
    await page.screenshot({ path: testInfo.outputPath('skill-history.png') });
    work.length = 0;
    const second = await submit('重新核对本月清单');
    expect(work).toHaveLength(5);
    expect(JSON.stringify(work)).not.toContain('PRIVATE_GUIDE');
    const final = await view();
    expect(final.tasks).toEqual(frozen.tasks);
    expect(final.recent.some((r) => r.commissionId === second && r.kind === 'local')).toBe(false);
    expect(
      final.recent.some(
        (r) => r.commissionId === first && r.kind === 'local' && r.version === version,
      ),
    ).toBe(true);
  } finally {
    await app?.close();
    await server.close();
    if (dirname(root) === (await realpath(tmpdir())) && (await realpath(root)) === root)
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
