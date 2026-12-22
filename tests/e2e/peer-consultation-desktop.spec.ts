import { expect, test, type ElectronApplication } from '@playwright/test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { agentsFromCharacters } from '../../packages/domain/src/index';
import { DEFAULT_CHARACTERS } from '../../packages/contracts/src/index';
import { launchIsolatedElectron } from '../fixtures/electron';
import { reviewProject, seedReview } from '../fixtures/review-project';

test('shows peer decisions and opens the consulted historical version', async () => {
  test.setTimeout(90000);
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'astrisle-peer-'));
  let app: ElectronApplication | undefined;
  try {
    const { original } = await seedReview(root);
    const store = new RuntimeStore(root);
    try {
      const snapshot = store.get(reviewProject.commissionId);
      snapshot.agents = agentsFromCharacters([...DEFAULT_CHARACTERS]);
      snapshot.consultations = [
        {
          id: 'peer-record',
          commissionId: snapshot.commission.id,
          taskId: reviewProject.authorId,
          askerId: 'mori',
          partnerId: 'luma',
          key: 'stable-peer-key',
          revision: 1,
          question: '如何更正第一版？',
          createdAt: original.createdAt,
          status: 'expired',
          answer: '请补上验收日期。',
          citations: ['E1', 'E2'],
          evidence: [
            {
              id: 'E1',
              ref: { kind: 'version', versionId: original.versionId },
              sha256: original.sha256,
              excerpt: '# Original title',
            },
            {
              id: 'E2',
              ref: { kind: 'read', evidenceId: 'read-captured' },
              sha256: 'a'.repeat(64),
              excerpt: 'Captured read marker',
              relativePath: 'input.txt',
            },
          ],
          decision: {
            adopted: true,
            reason: '已核对源文件并据此更正。',
            decidedAt: original.createdAt,
          },
        },
      ];
      store.save(snapshot);
    } finally {
      store.close();
    }
    app = await launchIsolatedElectron(root);
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '2D 模式', exact: true }).click();
    await page.getByRole('button', { name: '展开项目与委托' }).click();
    await page.getByRole('button', { name: '项目说明验收 待验收' }).click();
    const section = page.getByRole('region', { name: '伙伴求助' });
    await expect(section).toContainText('Mori');
    await expect(section).toContainText('Luma');
    await expect(section).toContainText('依据已过期');
    await section.getByText('如何更正第一版？', { exact: true }).click();
    await expect(section).toContainText('请补上验收日期。');
    await expect(section).toContainText('已核对源文件并据此更正。');
    await expect(section).toContainText('Captured read marker');
    await expect(section).toContainText('a'.repeat(64));
    await section.getByRole('button', { name: /查看固定版本.*draft\.md/ }).click();
    await expect(page.getByRole('dialog', { name: reviewProject.file })).toContainText(
      'Original draft marker.',
    );
  } finally {
    await app?.close();
    if ((await realpath(root)) === root && dirname(root) === parent)
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
