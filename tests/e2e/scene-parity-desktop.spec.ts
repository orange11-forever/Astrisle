import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { CharacterStore } from '../../apps/desktop/src/characters';
import { STATION_POINTS } from '../../apps/client/src/island-motion';
import type { Artifact, CharacterProfile, Task } from '../../packages/contracts/src/index';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { createWorkspaceStorage } from '../../packages/workspace/src/index';
import { launchIsolatedElectron } from '../fixtures/electron';
import { startMockProviderServer } from '../fixtures/mock-provider-server';
import { sceneOutcome } from '../fixtures/scene-parity';
import { makeSceneCharacter } from '../fixtures/scene-parity-character';
import { setIslandForeground } from '../fixtures/island-window';

const notes = [
  { author: 'Parity Author A', reviewer: 'mori', path: 'a.txt', content: 'First fixed result.\n' },
  { author: 'Parity Author B', reviewer: 'luma', path: 'b.txt', content: 'Second fixed result.\n' },
] as const;
const goal = 'Produce and independently review two fixed text notes';
const modeNames = ['2D', 'clear', 'rain', 'reduced'] as const;
type Mode = (typeof modeNames)[number];

async function seed(dataRoot: string) {
  const models = new CharacterStore(dataRoot);
  for (const { author } of notes) await models.create(author);
  const modelPath = join(dataRoot, 'synthetic.glb');
  await writeFile(modelPath, makeSceneCharacter());
  for (const profile of await models.profiles()) await models.importFile(profile.id, modelPath);
  const characters = await models.profiles();
  const workspace = await createWorkspaceStorage({ name: 'Scene parity' }, dataRoot);
  const store = new RuntimeStore(dataRoot);
  try {
    store.addWorkspace(workspace);
  } finally {
    store.close();
  }
  return { characters, workspace };
}

async function scriptedProvider(characters: CharacterProfile[]) {
  const authors = new Set<string>();
  const reviewers = new Set<string>();
  let releaseAuthors!: () => void;
  let releaseReviewers!: () => void;
  const authorGate = new Promise<void>((resolve) => (releaseAuthors = resolve));
  const reviewGate = new Promise<void>((resolve) => (releaseReviewers = resolve));
  let nextCall = 0;
  const call = (name: string, args: unknown) => ({
    id: `call-${++nextCall}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  });
  const provider = await startMockProviderServer(async (body) => {
    const messages = body.messages as { role: string; content: string }[];
    const prompt = JSON.parse(messages.find(({ role }) => role === 'user')!.content) as {
      task?: Task;
      inputs?: Artifact[];
    };
    const returned = messages
      .filter(({ role }) => role === 'tool')
      .map(({ content }) => JSON.parse(content) as { evidenceId?: string; output?: string });
    let calls;
    if (!prompt.task) {
      calls = [
        call('propose_plan', {
          tasks: notes.flatMap((note, index) => [
            {
              key: `author-${index}`,
              title: `Write ${note.path}`,
              description: `Write and publish ${note.path}`,
              kind: 'implement',
              agentId: characters.find(({ displayName }) => displayName === note.author)!.id,
              dependencies: [],
              criterionIds: ['c1'],
            },
            {
              key: `review-${index}`,
              title: `Review ${note.path}`,
              description: `Read and check the exact bytes of ${note.path}`,
              kind: 'review',
              agentId: note.reviewer,
              dependencies: [`author-${index}`],
              dependencyKinds: { [`author-${index}`]: 'artifact_available' },
              criterionIds: ['c1'],
            },
          ]),
        }),
      ];
    } else if (prompt.task.kind === 'implement') {
      const note = notes.find(({ path }) => prompt.task!.title === `Write ${path}`)!;
      expect(note).toBeDefined();
      authors.add(note.author);
      await authorGate;
      calls = [
        call('workspace_write', { path: note.path, content: note.content }),
        call('submit_artifact', { path: note.path, name: note.path, mediaType: 'text/plain' }),
        call('complete_task', { summary: 'Published the text file' }),
      ];
    } else {
      expect(prompt.task.kind).toBe('review');
      const note = notes.find(({ reviewer }) => reviewer === prompt.task!.agentId)!;
      expect(prompt.inputs?.map(({ relativePath }) => relativePath)).toEqual([note.path]);
      reviewers.add(note.reviewer);
      await reviewGate;
      calls = returned.length
        ? [
            call('submit_review', {
              verdict: returned[0].output === note.content ? 'pass' : 'changes_requested',
              summary: 'Independently checked the published text',
              evidenceIds: [returned[0].evidenceId],
              versionIds: prompt.inputs!.map(({ versionId }) => versionId),
            }),
          ]
        : [call('workspace_read', { path: note.path })];
    }
    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: calls } }] };
  });
  return { ...provider, authors, reviewers, releaseAuthors, releaseReviewers };
}

const partnerLabel = (page: Page, id: string) => page.locator(`[data-character-id="${id}"]`);

async function configureScene(page: Page, mode: Mode, characters: CharacterProfile[]) {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.getByRole('button', { name: '工作室设置', exact: true }).click();
  await page.getByLabel('岛上天气').selectOption(mode === 'rain' ? 'rain' : 'clear');
  await page.getByLabel('静音环境雨声').check();
  await page.getByLabel('减少角色动作').setChecked(mode === 'reduced');
  await page
    .getByRole('complementary', { name: '工作室设置' })
    .getByRole('button', { name: '收起工作面板' })
    .click();
  if (mode === '2D') {
    await page.getByRole('button', { name: '2D 模式', exact: true }).click();
    await expect(page.getByText('工作概览')).toBeVisible();
    await expect(page.locator('canvas')).toHaveCount(0);
  } else {
    await expect(page.locator('.studio-canvas')).toHaveAttribute(
      'data-weather-phase',
      mode === 'rain' ? 'rain' : 'clear',
    );
    const canvas = page.locator('.studio-canvas canvas');
    for (const { id, model } of characters) {
      await expect(canvas).toHaveAttribute(`data-character-${id}`, model!.assetId, {
        timeout: 45_000,
      });
    }
    if (mode === 'rain') {
      // Both idle partners must have actual, distinct shelter reservations before work starts.
      // Dispatch is allowed while the avatars are still walking to those reserved points.
      for (const { reviewer } of notes)
        await expect(partnerLabel(page, reviewer)).toHaveAttribute('data-shelter-facility', /.+/, {
          timeout: 60_000,
        });
      const shelters = await Promise.all(
        notes.map(({ reviewer }) =>
          partnerLabel(page, reviewer).getAttribute('data-shelter-facility'),
        ),
      );
      expect(shelters.every(Boolean)).toBe(true);
      expect(new Set(shelters).size).toBe(notes.length);
    }
    if (mode === 'reduced') {
      const view = await page.evaluate(async () => {
        const api = window.astrisle!;
        return api.getIslandLife((await api.bootstrap()).workspaces[0].id);
      });
      expect(view.activities.length).toBeGreaterThan(0);
      for (const activity of view.activities)
        for (const id of activity.partnerIds)
          await expect(partnerLabel(page, id)).toHaveAttribute(
            'data-life-activity-id',
            activity.id,
          );
    }
  }
}

async function runMode(dataRoot: string, mode: Mode) {
  const { characters, workspace } = await seed(dataRoot);
  const provider = await scriptedProvider(characters);
  let app: ElectronApplication | undefined;
  try {
    app = await launchIsolatedElectron(dataRoot);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.astrisle);
    await page.getByRole('button', { name: '工作室设置', exact: true }).click();
    await page.getByLabel('API 基础地址').fill(`${provider.baseUrl}/v1`);
    await page.getByLabel('模型名称', { exact: true }).fill('scene-parity-loopback');
    await page.getByLabel('API 密钥', { exact: true }).fill('isolated-test-token');
    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('当前模型　scene-parity-loopback')).toBeVisible();
    await page
      .getByRole('complementary', { name: '工作室设置' })
      .getByRole('button', { name: '收起工作面板' })
      .click();
    await setIslandForeground(app, page, true);
    await configureScene(page, mode, characters);

    await page.getByRole('button', { name: '新委托', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '新建委托' });
    await dialog.getByLabel('工作目标').fill(goal);
    await dialog
      .getByLabel('验收条件（每行一项）')
      .fill('Both text files contain the requested fixed contents.');
    await dialog.getByText('权限与工作预算', { exact: true }).click();
    await dialog.getByLabel('先审阅计划，再开始执行').uncheck();
    await expect(dialog.getByLabel('允许访问网络')).not.toBeChecked();
    await expect(dialog.getByLabel('允许受信任的本机命令（测试、构建及工具）')).not.toBeChecked();
    await dialog.getByRole('button', { name: '提交委托' }).click();
    await expect(dialog).toBeHidden();
    const commissions = (await page.evaluate(() => window.astrisle!.bootstrap())).commissions;
    expect(commissions).toHaveLength(1);
    const id = commissions[0].id;
    const snapshot = () => page.evaluate((id) => window.astrisle!.snapshot(id), id);
    await expect
      .poll(() => [...provider.authors].sort())
      .toEqual(notes.map(({ author }) => author));
    const running = await snapshot();
    const active = running.tasks.filter(
      ({ status, kind }) => status === 'running' && kind === 'implement',
    );
    expect(active).toHaveLength(2);
    // Both authors have reached the provider. Read the targets consumed by the real scene frames,
    // including other partners' active intents, instead of recomputing an independent placement.
    if (mode !== '2D') {
      const table = STATION_POINTS.table.join(',');
      await expect
        .poll(
          async () => {
            const labels = await page
              .locator('.scene-label[data-character-id]')
              .evaluateAll((nodes) =>
                nodes.map((node) => ({
                  characterId: node.getAttribute('data-character-id'),
                  taskId: node.getAttribute('data-task-id'),
                  home: node.getAttribute('data-home-target'),
                  target: node.getAttribute('data-scene-target'),
                })),
              );
            const workers = labels.filter((label) =>
              active.some((task) => task.id === label.taskId && task.agentId === label.characterId),
            );
            return {
              partners: labels.length,
              workers: workers.length,
              tableOccupants: labels.filter(({ target }) => target === table).length,
              authorAtTable: workers.filter(({ target }) => target === table).length,
              authorAtHome: workers.filter(({ home, target }) => target !== null && target === home)
                .length,
            };
          },
          { timeout: 30_000 },
        )
        .toEqual({
          partners: characters.filter(({ id }) => id !== 'user').length,
          workers: 2,
          tableOccupants: 1,
          authorAtTable: 1,
          authorAtHome: 1,
        });
    }
    provider.releaseAuthors();
    await expect
      .poll(() => [...provider.reviewers].sort(), { timeout: 30_000 })
      .toEqual(['luma', 'mori']);
    if (mode === 'rain') {
      await expect(page.locator('.studio-canvas')).toHaveAttribute('data-weather-phase', 'rain');
      for (const { reviewer } of notes) {
        const label = partnerLabel(page, reviewer);
        await expect(label).toContainText('复核中');
        await expect(label).not.toHaveAttribute('data-shelter-facility', /.+/);
      }
    }
    provider.releaseReviewers();
    await expect
      .poll(async () => (await snapshot()).commission.status, { timeout: 30_000 })
      .toBe('awaiting_acceptance');
    const ready = await snapshot();
    expect(ready.commission.scope.allowNetwork).toBe(false);
    expect(ready.workspace.id).toBe(workspace.id);
    expect(ready.tasks.every(({ status }) => status === 'passed')).toBe(true);
    const current = ready.artifacts.filter(({ validity }) => validity === 'current');
    expect(current).toHaveLength(notes.length);
    const receipt = await page.evaluate(({ id, ids }) => window.astrisle!.accept(id, ids), {
      id,
      ids: current.map(({ id }) => id),
    });
    expect(receipt.ok, receipt.message).toBe(true);
    await expect.poll(async () => (await snapshot()).commission.status).toBe('accepted');
    const accepted = await snapshot();
    expect(accepted.commission.acceptedArtifactIds.sort()).toEqual(
      current.map(({ id }) => id).sort(),
    );
    return sceneOutcome(dataRoot, accepted);
  } finally {
    provider.releaseAuthors();
    provider.releaseReviewers();
    try {
      await app?.close();
    } finally {
      await provider.close();
    }
  }
}

test('the desktop delivers identical bytes and tool receipts in all four scene conditions', async ({}, testInfo) => {
  test.setTimeout(360_000);
  const output = testInfo.outputPath();
  await mkdir(output, { recursive: true });
  const expectedFiles = notes.map(({ path, content }) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
  }));
  const baseline = await test.step('2D baseline', async () =>
    runMode(await realpath(await mkdtemp(join(output, '2D-'))), '2D'));
  expect(baseline.files).toEqual(expectedFiles);
  expect(baseline.calls).toEqual({ workspace_write: 2, workspace_read: 2 });
  expect(baseline.status).toBe('accepted');
  for (const mode of modeNames.slice(1)) {
    await test.step(mode, async () => {
      const actual = await runMode(await realpath(await mkdtemp(join(output, `${mode}-`))), mode);
      expect(actual.files).toEqual(baseline.files);
      expect(actual.calls).toEqual(baseline.calls);
      expect(actual.status).toBe('accepted');
    });
  }
});
