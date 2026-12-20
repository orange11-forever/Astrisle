import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import type { Workspace, SubmitInput } from '../../packages/contracts/src/index';
import { startMockProviderServer } from '../fixtures/mock-provider-server';
import { sceneOutcome } from '../fixtures/scene-parity';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CharacterStore } from '../../apps/desktop/src/characters';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { createWorkspaceStorage } from '../../packages/workspace/src/index';
import { launchIsolatedElectron } from '../fixtures/electron';
import { setIslandForeground } from '../fixtures/island-window';
import { makeSceneCharacter } from '../fixtures/scene-parity-character';

const modes = ['baseline', 'walking', 'settling', 'sip'] as const;
type Moment = (typeof modes)[number];
const text = 'Checked on the island.\n';
const filename = 'tea.txt';

async function seed(root: string) {
  const characters = new CharacterStore(root);
  const modelPath = join(root, 'synthetic.glb');
  await writeFile(modelPath, makeSceneCharacter());
  for (const profile of await characters.profiles())
    await characters.importFile(profile.id, modelPath);
  const islands: Workspace[] = [];
  const store = new RuntimeStore(root);
  try {
    for (const name of modes) {
      const workspace = await createWorkspaceStorage({ name }, root);
      store.addWorkspace(workspace);
      islands.push(workspace);
    }
  } finally {
    store.close();
  }
  return islands;
}

async function providerFixture() {
  let seq = 0;
  let release: (() => void) | undefined;
  let authorCalls = 0;
  let modelCalls = 0;
  const call = (name: string, args: unknown) => ({
    id: 'tea-' + ++seq,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  });
  const server = await startMockProviderServer(async ({ messages }) => {
    modelCalls++;
    const prompt = JSON.parse(messages.find((m: { role: string }) => m.role === 'user').content);
    let calls;
    if (!prompt.task) {
      expect(prompt.leadAgentId).toBe('mori');
      calls = [
        call('propose_plan', {
          tasks: [
            {
              key: 'write',
              kind: 'implement',
              title: 'Create note',
              description: 'Write tea.txt',
              agentId: 'mori',
              criterionIds: ['c1'],
              dependencies: [],
              outputPaths: [filename],
            },
            {
              key: 'check',
              kind: 'review',
              title: 'Verify note',
              description: 'Read tea.txt',
              agentId: 'luma',
              criterionIds: ['c1'],
              dependencies: ['write'],
            },
          ],
        }),
      ];
    } else if (prompt.task.kind === 'implement') {
      authorCalls++;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      calls = [
        call('workspace_write', { path: filename, content: text }),
        call('submit_artifact', { path: filename, name: filename, mediaType: 'text/plain' }),
        call('complete_task', { summary: 'File ready' }),
      ];
    } else {
      const receipt = messages
        .filter((m: { role: string }) => m.role === 'tool')
        .map((m: { content: string }) => JSON.parse(m.content))
        .find((r: { evidenceId?: string }) => r.evidenceId);
      if (receipt) expect(receipt.output).toBe(text);
      calls = receipt
        ? [
            call('submit_review', {
              verdict: 'pass',
              summary: 'Checked the file',
              evidenceIds: [receipt.evidenceId],
              versionIds: [prompt.inputs[0].versionId],
            }),
          ]
        : [call('workspace_read', { path: filename })];
    }
    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: calls } }] };
  });
  return {
    ...server,
    release: () => release?.(),
    authorCalls: () => authorCalls,
    modelCalls: () => modelCalls,
  };
}

async function dispatch(page: Page, workspace: Workspace, moment: Moment) {
  const request: SubmitInput = {
    requestId: 'interrupt-' + moment,
    workspaceId: workspace.id,
    leadAgentId: 'mori',
    goal: 'Write and review tea.txt',
    criteria: ['Publish a verified plain text note'],
    planningMode: 'auto',
    budget: { maxSteps: 10, maxMinutes: 3, maxRework: 1 },
    scope: {
      allowProcess: false,
      allowNetwork: false,
      allowedHosts: [],
      readRoots: [workspace.workPath],
      writeRoots: [workspace.workPath],
    },
  };
  // Sample a real rendered frame and submit before the narrow half-seated interval passes.
  const captured = await page.evaluate(
    async ({ moment, request }) => {
      const data = (id: string) =>
        document.querySelector<HTMLButtonElement>(`.scene-label[data-character-id="${id}"]`)
          ?.dataset;
      const ready = () => {
        if (moment === 'baseline') return true;
        const author = data('mori');
        const guest = data('luma');
        if (!author?.lifeSeat || !guest?.lifeSeat || guest.lifeActivityId !== author.lifeActivityId)
          return false;
        if (moment === 'walking' && author.activityStage !== 'approaching') return false;
        if (
          moment === 'settling' &&
          !(
            author.activityStage === 'settling' &&
            Number(author.activityBlend) > 0.15 &&
            Number(author.activityBlend) < 0.85
          )
        )
          return false;
        if (
          moment === 'sip' &&
          (author.teaAction !== 'sip' ||
            author.teaHeld !== 'true' ||
            guest.activityStage !== 'enjoying')
        )
          return false;
        return true;
      };
      const started = performance.now();
      const initialActivity = data('mori')?.lifeActivityId;
      const path: string[] = [];
      let frame = 0;
      while (!ready()) {
        const elapsed = performance.now() - started;
        const a = data('mori');
        const b = data('luma');
        if (elapsed >= path.length * 2000)
          path.push(
            [
              Math.round(elapsed),
              frame,
              a?.lifePhase,
              a?.lifeSeat,
              a?.activityStage,
              a?.activityBlend,
              a?.scenePosition,
              b?.activityStage,
              b?.lifeSeat,
            ].join('|'),
          );
        frame++;
        if (
          elapsed > 60000 ||
          (elapsed > 3000 &&
            initialActivity &&
            a?.lifeActivityId &&
            a.lifeActivityId !== initialActivity)
        )
          throw new Error('Missed ' + moment + ' during tea: ' + JSON.stringify(path));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      const author = data('mori');
      const guest = data('luma');
      const before = {
        stage: author?.activityStage,
        blend: author?.activityBlend,
        held: author?.teaHeld,
        action: author?.teaAction,
        author: author?.lifeSeat,
        other: guest?.lifeSeat,
        activity: guest?.lifeActivityId,
      };
      return { result: await window.astrisle!.submit(request), before };
    },
    { moment, request },
  );
  if (!captured.result.commissionId) throw new Error(moment + ': ' + captured.result.message);
  return { before: captured.before, id: captured.result.commissionId };
}

test('tea is interrupted by real work without moving the second partner or duplicating tools', async ({}, testInfo) => {
  test.setTimeout(300_000);
  await mkdir(testInfo.outputPath(), { recursive: true });
  const root = await realpath(await mkdtemp(join(testInfo.outputPath(), 'tea-')));
  const islands = await seed(root);
  const provider = await providerFixture();
  // Exercise the normal daytime schedule regardless of the runner's local hour.
  const offset = new Date().getUTCHours() - 13;
  const app = await launchIsolatedElectron(
    root,
    undefined,
    `Etc/GMT${offset >= 0 ? '+' : ''}${offset}`,
  );
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1280, height: 840 });
    const select = page.getByLabel('切换岛屿');
    await select.selectOption(islands[0].id);
    await expect(page.locator('canvas[data-character-mori]')).toHaveCount(1, { timeout: 45000 });
    const view = (id: string) =>
      page.evaluate((workspaceId) => window.astrisle!.getIslandLife(workspaceId), id);
    await expect.poll(async () => (await view(islands[0].id)).activities.length).toBe(0);
    await setIslandForeground(app, page, true);
    await expect(page.locator('.scene-label[data-life-seat="tea-chair"]')).toHaveCount(1);
    await expect(page.locator('.scene-label[data-life-seat="tea-guest"]')).toHaveCount(1);
    const first = await view(islands[0].id);
    const tea = first.activities.find((a) => a.partnerIds.length === 2)!;
    expect(tea.kind).toBe('tea');
    expect(new Set(Object.values(tea.seats)).size).toBe(2);
    await page.getByRole('button', { name: '2D 模式', exact: true }).click();
    await expect(page.locator('canvas')).toHaveCount(0);
    await expect(page.locator('[data-partner-id="mori"]')).toHaveAttribute(
      'data-life-activity-id',
      tea.id,
    );
    await setIslandForeground(app, page, false);
    await expect.poll(async () => (await view(islands[0].id)).activities.length).toBe(0);
    await setIslandForeground(app, page, true);
    await expect.poll(async () => (await view(islands[0].id)).activities.length).toBeGreaterThan(0);
    expect((await view(islands[0].id)).memories).toEqual([]);
    expect(provider.modelCalls()).toBe(0);
    await page.evaluate(
      (baseUrl) =>
        window.astrisle!.saveProvider({
          kind: 'openai-compatible',
          baseUrl,
          model: 'tea-fixture',
          apiKey: 'local-only',
        }),
      provider.baseUrl + '/v1',
    );
    const observations = [];
    for (const [index, moment] of modes.entries()) {
      const workspace = islands[index];
      if (index === 1) await page.getByRole('button', { name: '3D 场景', exact: true }).click();
      if (index > 0) {
        await select.selectOption(workspace.id);
        await expect(page.locator('canvas[data-character-mori]')).toHaveCount(1, {
          timeout: 45000,
        });
        await expect(page.locator('.scene-label[data-life-seat]')).toHaveCount(2);
        expect(
          (await view(workspace.id)).activities.filter((a) => a.partnerIds.length === 2),
        ).toHaveLength(1);
      }
      const { id, before } = await dispatch(page, workspace, moment);
      const snapshot = () => page.evaluate((id) => window.astrisle!.snapshot(id), id);
      await expect.poll(provider.authorCalls, { timeout: 20000 }).toBe(index + 1);
      const interrupted = await view(workspace.id);
      const working = interrupted.occupancy.find((p) => p.partnerId === 'mori')!;
      expect(working.state).toBe('working');
      expect(interrupted.activities.some((a) => a.partnerIds.includes('mori'))).toBe(false);
      expect(interrupted.memories).toEqual([]);
      const remaining = interrupted.activities.find((a) => a.partnerIds.includes('luma'));
      if (index > 0) {
        expect(before.author).not.toBe(before.other);
        expect(remaining).toMatchObject({
          kind: 'tea',
          id: before.activity,
          partnerIds: ['luma'],
          seats: { luma: before.other },
        });
        const worker = page.locator('.scene-label[data-character-id="mori"]');
        await expect(worker).not.toHaveAttribute('data-life-seat', /.+/);
        await expect(worker).toContainText('工作中');
        await expect(page.locator('.scene-label[data-character-id="luma"]')).toHaveAttribute(
          'data-life-seat',
          before.other!,
        );
        await expect(worker).toHaveAttribute(
          'data-scene-target',
          (await worker.getAttribute('data-home-target'))!,
          { timeout: 15000 },
        );
        await expect(worker).toHaveAttribute('data-tea-held', 'false');
      }
      const rendered = await page.locator('.scene-label[data-character-id]').evaluateAll((nodes) =>
        nodes.map((node) => {
          const { characterId, lifeSeat, lifeActivityId, sceneTarget, homeTarget, teaHeld } = (
            node as HTMLElement
          ).dataset;
          return { characterId, lifeSeat, lifeActivityId, sceneTarget, homeTarget, teaHeld };
        }),
      );
      provider.release();
      await expect
        .poll(async () => (await snapshot()).commission.status, { timeout: 30000 })
        .toBe('awaiting_acceptance');
      const checked = await snapshot();
      const ids = checked.artifacts.map((a) => a.id);
      expect(
        (await page.evaluate(({ id, ids }) => window.astrisle!.accept(id, ids), { id, ids })).ok,
      ).toBe(true);
      const observed = await sceneOutcome(root, await snapshot());
      expect(observed).toEqual({
        status: 'accepted',
        files: [{ path: filename, sha256: createHash('sha256').update(text).digest('hex') }],
        calls: { workspace_write: 1, workspace_read: 1 },
      });
      const memories = (await view(workspace.id)).memories;
      expect(memories.map((entry) => entry.kind)).toEqual(['joint_delivery_accepted']);
      if (moment === 'baseline') {
        await expect(page.getByRole('region', { name: '最近活动' })).toContainText(
          '共同交付的成果已验收',
        );
      }
      observations.push({ moment, before, working, remaining, rendered, observed });
    }
    expect(provider.modelCalls()).toBe(4 * modes.length);
    await writeFile(
      testInfo.outputPath('T3-work-interruptions.json'),
      JSON.stringify(observations, null, 2),
    );
  } finally {
    provider.release();
    try {
      await app.close();
    } finally {
      await provider.close();
    }
  }
});
