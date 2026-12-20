import { rm } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import type { LifeView, RuntimeOptions, SubmitInput } from '../../packages/contracts/src/index';
import { createRuntime } from '../../packages/runtime/src/index';
import { startMockProviderServer } from '../fixtures/mock-provider-server';
import { createCanonicalTempDir } from '../fixtures/temp-dir';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanup.splice(0).reverse()) await close();
});

const session = { rosterIds: ['mori', 'luma'], visible: true, generation: 'first' };
async function fixture(
  getCredentials: RuntimeOptions['getCredentials'] = async () => null,
  withTimers = false,
) {
  vi.useFakeTimers({ toFake: withTimers ? ['Date', 'setTimeout', 'clearTimeout'] : ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 20, 13, 0));
  const root = await createCanonicalTempDir('astrisle-presence-');
  cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const runtime = createRuntime({
    dataRoot: root,
    executor: {
      definitions: () => [],
      execute: async () => ({ ok: false, output: 'unexpected call' }),
      capabilities: async () => [],
    },
    getCredentials,
  });
  cleanup.push(() => runtime.close());
  const island = await runtime.createWorkspace({ name: 'Tea' });
  const other = await runtime.createWorkspace({ name: 'PRIVATE_PROJECT' });
  return { runtime, island, other };
}

it('advances a visible island for ten minutes without a model or an animation frame', async () => {
  const credentials = vi.fn(async () => null);
  const { runtime, island } = await fixture(credentials, true);
  const calls = credentials.mock.calls.length;
  const events: LifeView[] = [];
  const off = runtime.subscribeIslandLife((view) => events.push(view));
  await runtime.setIslandView(island.id, 'clear', session);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(events.some((v) => v.activities.some((a) => a.partnerIds.length === 1))).toBe(true);
  expect(
    events.some((v) => v.activities.some((a) => a.phase === 'active' && a.partnerIds.length === 2)),
  ).toBe(true);
  const last = events.at(-1)!;
  expect(last.memories.filter((m) => m.kind === 'first_tea')).toHaveLength(1);
  expect(new Set(last.memories.map((m) => m.eventId)).size).toBe(last.memories.length);
  for (const view of events) {
    const seats = view.activities.flatMap((a) => Object.values(a.seats));
    expect(new Set(seats).size).toBe(seats.length);
  }
  await runtime.setIslandView(island.id, 'clear', { ...session, visible: false });
  const hiddenCount = events.length;
  await vi.advanceTimersByTimeAsync(600_000);
  expect(events).toHaveLength(hiddenCount);
  expect(credentials.mock.calls.length).toBe(calls);
  off();
});

it('preempts a tea invitation on another island without leaking a task or workspace', async () => {
  let calls = 0;
  const provider = await startMockProviderServer(({ messages }) => {
    calls++;
    const prompt = JSON.parse(messages.find((m: { role: string }) => m.role === 'user').content);
    if (prompt.task) return undefined; // Keep the real author in flight until cancellation.
    const tasks = [
      {
        key: 'produce',
        title: 'PRIVATE_PROJECT author',
        description: 'Write a file',
        agentId: 'mori',
        kind: 'implement',
        dependencies: [],
        criterionIds: ['c1'],
      },
      {
        key: 'review',
        title: 'PRIVATE_PROJECT review',
        description: 'Read the output',
        agentId: 'luma',
        kind: 'review',
        dependencies: ['produce'],
        criterionIds: ['c1'],
      },
    ];
    return {
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'plan',
                type: 'function',
                function: { name: 'propose_plan', arguments: JSON.stringify({ tasks }) },
              },
            ],
          },
        },
      ],
    };
  });
  cleanup.push(() => provider.close());
  const { runtime, island, other } = await fixture(async () => ({
    kind: 'openai-compatible',
    baseUrl: provider.baseUrl + '/v1',
    model: 'local-fixture',
    apiKey: 'test-only',
  }));
  const events: LifeView[] = [];
  const off = runtime.subscribeIslandLife((view) => events.push(view));
  const tea = await runtime.setIslandView(island.id, 'clear', session);
  expect(tea.activities.some((a) => a.kind === 'tea' && a.partnerIds.length === 2)).toBe(true);
  expect(calls).toBe(0);
  const request: SubmitInput = {
    requestId: 'private',
    workspaceId: other.id,
    leadAgentId: 'mori',
    goal: 'PRIVATE_PROJECT',
    criteria: ['private file'],
    planningMode: 'auto',
    scope: {
      readRoots: [],
      writeRoots: [],
      allowProcess: false,
      allowNetwork: false,
      allowedHosts: [],
    },
    budget: { maxSteps: 5, maxMinutes: 3, maxRework: 1 },
  };
  const result = await runtime.submit(request);
  expect(result.ok).toBe(true);
  await vi.waitFor(() => expect(calls).toBe(2), { timeout: 8000 });
  const active = await runtime.snapshot(result.commissionId!);
  const task = active.tasks.find((t) => t.status === 'running')!;
  const interrupted = events.at(-1)!;
  expect(interrupted.revision).toBeGreaterThan(tea.revision);
  expect(interrupted.occupancy.find((p) => p.partnerId === 'mori')).toEqual({
    partnerId: 'mori',
    state: 'busy_elsewhere',
  });
  expect(interrupted.activities.flatMap((a) => Object.keys(a.seats))).not.toContain('mori');
  expect(interrupted.memories).toEqual([]);
  for (const marker of ['PRIVATE_PROJECT', other.id, result.commissionId!, task.id])
    expect(JSON.stringify(interrupted)).not.toContain(marker);
  expect(await runtime.getIslandLife(island.id)).toEqual(interrupted);
  const local = await runtime.setIslandView(other.id, 'clear', {
    ...session,
    generation: 'second',
  });
  expect(local.occupancy).toContainEqual({
    partnerId: 'mori',
    state: 'working',
    commissionId: result.commissionId,
    taskId: task.id,
  });
  expect(local.occupancy.find((p) => p.partnerId === 'luma')?.state).toBe('queued');
  await runtime.clearIslandView('first');
  expect((await runtime.getIslandLife(other.id)).workspaceId).toBe(other.id);
  off();
  const count = events.length;
  await runtime.control(result.commissionId!, 'cancel');
  await vi.waitFor(async () =>
    expect((await runtime.snapshot(result.commissionId!)).commission.status).toBe('cancelled'),
  );
  expect(events).toHaveLength(count);
  expect((await runtime.getIslandLife(other.id)).occupancy.every((p) => p.state === 'idle')).toBe(
    true,
  );
});

it('stops hidden sessions, rejects unknown islands and removes departed partners without model calls', async () => {
  const credentials = vi.fn(async () => null);
  const { runtime, island, other } = await fixture(credentials);
  const initialCalls = credentials.mock.calls.length;
  await expect(runtime.setIslandView('unknown', 'clear', session)).rejects.toThrow();
  const before = await runtime.setIslandView(island.id, 'clear', session);
  const hidden = await runtime.setIslandView(island.id, 'clear', { ...session, visible: false });
  expect(hidden.activities).toEqual([]);
  vi.setSystemTime(Date.now() + 120_000);
  const after = await runtime.setIslandView(island.id, 'rain', session);
  expect(after.revision).toBeGreaterThan(before.revision);
  expect(after.activities.filter((a) => a.kind === 'shelter')).toHaveLength(2);
  expect(after.memories).toEqual([]);
  const changed = await runtime.setIslandView(island.id, 'clear', {
    ...session,
    rosterIds: ['mori', 'partner-new'],
  });
  expect(JSON.stringify(changed)).not.toContain('luma');
  await runtime.setIslandView(other.id, 'clear', { ...session, generation: 'next' });
  await expect(runtime.getIslandLife(island.id)).rejects.toThrow();
  await runtime.clearIslandView('next');
  await expect(runtime.getIslandLife(other.id)).rejects.toThrow();
  expect(credentials.mock.calls.length).toBe(initialCalls);
});
