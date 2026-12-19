import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { publishArtifact } from '../../packages/artifacts/src/index';
import type { RuntimeOptions, Task } from '../../packages/contracts/src/index';
import { createExecutor } from '../../packages/executor/src/index';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { createRuntime } from '../../packages/runtime/src/index';
import { startMockProviderServer } from '../fixtures/mock-provider-server';
import { waitForDelivery } from '../fixtures/wait-for-delivery';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function legacyFixture() {
  const dataRoot = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-legacy-gate-')));
  cleanup.push(() => rm(dataRoot, { recursive: true, force: true, maxRetries: 5 }));
  const options: RuntimeOptions = {
    dataRoot,
    executor: createExecutor({ projectRoot: process.cwd() }),
    getCredentials: async () => null,
  };
  const runtime = createRuntime(options);
  cleanup.push(() => runtime.close());
  const workspace = await runtime.createWorkspace({ name: 'Legacy review gate' });
  const receipt = await runtime.submit({
    requestId: 'legacy-gate',
    workspaceId: workspace.id,
    goal: 'Render an independently reviewed source',
    criteria: ['Render source and review result'],
    planningMode: 'auto',
    scope: {
      readRoots: [],
      writeRoots: [],
      allowProcess: false,
      allowNetwork: false,
      allowedHosts: [],
    },
    budget: { maxSteps: 20, maxMinutes: 2, maxRework: 1 },
  });
  const id = receipt.commissionId!;
  await runtime.close();

  await writeFile(join(workspace.workPath, 'source.txt'), 'Published source bytes');
  const source = await publishArtifact(dataRoot, workspace.workPath, 'source.txt', {
    commissionId: id,
    taskId: 'source',
    name: 'Source',
    mediaType: 'text/plain',
    inputVersions: [],
  });
  const timestamp = new Date().toISOString();
  const task: Task = {
    id: 'source',
    commissionId: id,
    agentId: 'mori',
    title: 'Publish source',
    description: 'Publish source.txt',
    kind: 'implement',
    status: 'passed',
    dependencies: [],
    criterionIds: ['c1'],
    inputVersions: [],
    outputArtifactIds: [source.id],
    step: 'Passed',
    attempts: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const store = new RuntimeStore(dataRoot);
  const snapshot = store.get(id);
  snapshot.commission.status = 'paused';
  snapshot.commission.revision = 2;
  snapshot.tasks = [
    task,
    {
      ...task,
      id: 'review',
      agentId: 'luma',
      kind: 'review',
      title: 'Review source',
      dependencies: ['source'],
      dependencyKinds: { source: 'artifact_available' },
      inputVersions: [source.versionId],
      outputArtifactIds: [],
    },
    {
      ...task,
      id: 'renderer',
      agentId: 'luma',
      title: 'Render result',
      description: 'Read source.txt and publish rendered.txt',
      status: 'queued',
      attempts: 0,
      dependencies: ['review'],
      dependencyKinds: { review: 'task_passed' },
      outputArtifactIds: [],
      step: 'Queued',
    },
    {
      ...task,
      id: 'review-render',
      kind: 'review',
      title: 'Review rendered result',
      status: 'queued',
      attempts: 0,
      dependencies: ['renderer'],
      dependencyKinds: { renderer: 'artifact_available' },
      outputArtifactIds: [],
      step: 'Queued',
    },
  ];
  snapshot.artifacts = [source];
  snapshot.evidence = [
    {
      id: 'old-review',
      taskId: 'review',
      kind: 'review',
      summary: 'Previously verified source',
      status: 'passed',
      detail: JSON.stringify({ verdict: 'pass' }),
      artifactVersionIds: [source.versionId],
      createdAt: timestamp,
    },
  ];
  store.transaction(() => store.save(snapshot));
  store.close();
  return { dataRoot, id, options, snapshot, source, workspace };
}

const call = (name: string, args: unknown) => ({
  id: randomUUID(),
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

it('restores a legacy queued renderer review gate on restart and reads the original immutable version', async () => {
  const { id, options, snapshot, source, workspace } = await legacyFixture();
  const server = await startMockProviderServer((body) => {
    const messages = body.messages;
    const input = JSON.parse(messages.find((m: any) => m.role === 'user').content);
    const receipt = messages
      .filter((m: any) => m.role === 'tool')
      .map((m: any) => JSON.parse(m.content))[0];
    let calls;
    if (input.task.id === 'renderer') {
      expect(input.inputs.map((artifact: any) => artifact.versionId)).toEqual([source.versionId]);
      calls = receipt
        ? [
            call('workspace_write', { path: 'rendered.txt', content: receipt.output }),
            call('submit_artifact', {
              path: 'rendered.txt',
              name: 'Rendered',
              mediaType: 'text/plain',
            }),
            call('complete_task', { summary: 'Rendered pinned source' }),
          ]
        : [call('workspace_read', { path: 'source.txt' })];
    } else {
      expect(input.task.id).toBe('review-render');
      calls = receipt
        ? [
            call('submit_review', {
              verdict: 'pass',
              summary: 'Read rendered bytes',
              evidenceIds: [receipt.evidenceId],
              versionIds: input.expectedReviewVersionIds,
            }),
          ]
        : [call('workspace_read', { path: 'rendered.txt' })];
    }
    return { choices: [{ message: { role: 'assistant', content: '', tool_calls: calls } }] };
  });
  cleanup.push(() => server.close());
  const runtime = createRuntime({
    ...options,
    getCredentials: async () => ({
      kind: 'openai-compatible',
      baseUrl: `${server.baseUrl}/v1`,
      model: 'scripted-legacy-gate',
      apiKey: 'local-only',
    }),
  });
  cleanup.push(() => runtime.close());
  const restored = await runtime.snapshot(id);
  expect(restored.commission.revision).toBe(snapshot.commission.revision);
  expect(restored.tasks.slice(0, 2)).toEqual(snapshot.tasks.slice(0, 2));
  expect(restored.tasks.find((task) => task.id === 'renderer')).toMatchObject({
    dependencies: ['review', 'source'],
    dependencyKinds: { review: 'task_passed', source: 'artifact_available' },
    attempts: 0,
    inputVersions: [],
  });
  expect((await runtime.control(id, 'resume')).ok).toBe(true);
  const delivered = await waitForDelivery(runtime, id);
  const renderer = delivered.tasks.find((task) => task.id === 'renderer')!;
  expect(renderer.inputVersions).toEqual([source.versionId]);
  expect(renderer.attempts).toBe(1);
  expect(
    delivered.artifacts.find((artifact) => artifact.relativePath === 'rendered.txt')?.inputVersions,
  ).toEqual([source.versionId]);
  const read = delivered.evidence.find(
    (e) =>
      e.taskId === renderer.id &&
      e.kind === 'tool' &&
      JSON.parse(e.detail).name === 'workspace_read',
  )!;
  expect(read.artifactVersionIds).toEqual([source.versionId]);
  expect(JSON.parse(read.detail).result.output).toBe('Published source bytes');
  expect(await readFile(join(workspace.workPath, 'rendered.txt'), 'utf8')).toBe(
    'Published source bytes',
  );
});

it('does not change already pinned, interrupted or completed tasks on restart', async () => {
  const { dataRoot, id, options, source, snapshot } = await legacyFixture();
  const store = new RuntimeStore(dataRoot);
  const renderer = snapshot.tasks.find((task) => task.id === 'renderer')!;
  renderer.attempts = 1;
  renderer.inputVersions = [source.versionId];
  const interrupted: Task = { ...renderer, id: 'interrupted', status: 'running' };
  const completed: Task = { ...renderer, id: 'completed', status: 'passed' };
  snapshot.tasks.push(interrupted, completed);
  store.transaction(() => store.save(snapshot));
  store.startCall('unknown-write', id, interrupted.id, { kind: 'tool', name: 'workspace_write' });
  store.close();
  const runtime = createRuntime(options);
  cleanup.push(() => runtime.close());
  const restored = await runtime.snapshot(id);
  expect(restored.tasks.find((task) => task.id === renderer.id)).toEqual(renderer);
  expect(restored.tasks.find((task) => task.id === completed.id)).toEqual(completed);
  expect(restored.tasks.find((task) => task.id === interrupted.id)).toMatchObject({
    dependencies: ['review'],
    inputVersions: [source.versionId],
    status: 'waiting_approval',
    error: 'outcome_unknown',
  });
  expect((await runtime.control(id, 'resume')).code).toBe('outcome_unknown');
});

it.each(['accepted', 'cancelled', 'failed'] as const)(
  'leaves an ended %s commission unchanged',
  async (status) => {
    const { dataRoot, options, id, snapshot } = await legacyFixture();
    const store = new RuntimeStore(dataRoot);
    snapshot.commission.status = status;
    store.transaction(() => store.save(snapshot));
    store.close();
    const runtime = createRuntime(options);
    cleanup.push(() => runtime.close());
    expect((await runtime.snapshot(id)).tasks).toEqual(snapshot.tasks);
  },
);
