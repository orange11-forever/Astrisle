import { rm } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import type { RuntimeOptions, SubmitInput } from '../../packages/contracts/src/index';
import { agents, agentsFromCharacters, hasLeadOutput } from '../../packages/domain/src/index';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { startMockProviderServer } from '../fixtures/mock-provider-server';
import { reviewProject, seedReview } from '../fixtures/review-project';
import { createRuntime } from '../../packages/runtime/src/index';
import { createCanonicalTempDir } from '../fixtures/temp-dir';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(
  getCredentials: RuntimeOptions['getCredentials'] = async () => null,
  seed?: (root: string) => Promise<void>,
) {
  const dataRoot = await createCanonicalTempDir('astrisle-lead-');
  cleanup.push(() => rm(dataRoot, { recursive: true, force: true, maxRetries: 5 }));
  const options: RuntimeOptions = {
    dataRoot,
    getCredentials,
    executor: {
      definitions: () => [],
      execute: async () => ({ ok: false, output: 'unexpected call' }),
      capabilities: async () => [],
    },
  };
  const start = () => createRuntime(options);
  await seed?.(dataRoot);
  let runtime = start();
  cleanup.push(() => runtime.close());
  const workspace = await runtime.createWorkspace({ name: 'Lead test' });
  const input: SubmitInput = {
    requestId: 'lead-request',
    workspaceId: workspace.id,
    goal: 'Mori writes the file and Luma reviews.',
    criteria: ['Publish result.txt'],
    planningMode: 'review_first',
    scope: {
      readRoots: [],
      writeRoots: [],
      allowProcess: false,
      allowNetwork: false,
      allowedHosts: [],
    },
    budget: { maxSteps: 10, maxMinutes: 5, maxRework: 1 },
  };
  return {
    runtime,
    input,
    async restart() {
      await runtime.close();
      runtime = start();
      return runtime;
    },
  };
}

it('binds a lead to the submitted roster and replays the original receipt', async () => {
  const { runtime, input, restart } = await fixture();
  const selectedId = 'partner-e38d8b11-11d5-4418-ab15-f32f5b4aa9c8';
  const roster = agentsFromCharacters([
    { id: 'mori', displayName: '星' },
    { id: selectedId, displayName: '星' },
    { id: 'user', displayName: '星' },
  ]);
  const request = { ...input, leadAgentId: selectedId };
  const first = await runtime.submit(request, roster);
  expect(first.ok).toBe(true);
  const saved = await runtime.snapshot(first.commissionId!);
  expect(saved.commission.leadAgentId).toBe(selectedId);
  expect(saved.agents).toEqual(roster);
  const renamed = roster.map((agent) => ({ ...agent, name: 'New ' + agent.id }));
  expect(await runtime.submit(request, renamed)).toEqual(first);
  const other = await runtime.createWorkspace({ name: 'Automatic' });
  const legacy = await runtime.submit({ ...input, requestId: 'legacy', workspaceId: other.id });
  const reopened = await restart();
  expect(await reopened.submit(request)).toEqual(first);
  expect((await reopened.submit({ ...request, leadAgentId: 'mori' })).code).toBe(
    'request_conflict',
  );
  expect((await reopened.submit(input)).code).toBe('request_conflict');
  const recovered = await reopened.snapshot(first.commissionId!);
  expect(recovered.commission.leadAgentId).toBe(selectedId);
  expect(recovered.agents).toEqual(roster);
  expect((await reopened.snapshot(legacy.commissionId!)).commission).not.toHaveProperty(
    'leadAgentId',
  );
  expect((await reopened.bootstrap()).commissions).toHaveLength(2);
});

it('rejects an invalid, removed or avatar lead without creating a commission or receipt', async () => {
  const { runtime, input } = await fixture();
  for (const leadAgentId of ['user', 'partner-removed', '', 'mori/other']) {
    expect(await runtime.submit({ ...input, leadAgentId })).toMatchObject({
      ok: false,
      code: 'invalid_lead',
    });
  }
  expect((await runtime.bootstrap()).commissions).toEqual([]);
  expect((await runtime.submit({ ...input, leadAgentId: 'luma' })).ok).toBe(true);
});

async function planningFixture(correct: boolean) {
  const leads: string[] = [];
  const provider = await startMockProviderServer(({ messages }) => {
    const context = JSON.parse(messages.find((m: { role: string }) => m.role === 'user').content);
    leads.push(context.leadAgentId);
    const repaired = correct && messages.some((m: { role: string }) => m.role === 'tool');
    const tasks = [
      {
        key: 'build',
        title: 'Build',
        description: 'Write result.txt',
        kind: 'implement',
        agentId: repaired ? 'luma' : 'mori',
        dependencies: [],
        criterionIds: ['c1'],
      },
      {
        key: 'check',
        title: 'Check',
        description: 'Read the output',
        kind: 'review',
        agentId: repaired ? 'mori' : 'luma',
        dependencies: ['build'],
        criterionIds: ['c1'],
      },
    ];
    const call = {
      id: 'plan-' + leads.length,
      type: 'function',
      function: { name: 'propose_plan', arguments: JSON.stringify({ tasks }) },
    };
    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [call] } }] };
  });
  cleanup.push(() => provider.close());
  const setup = await fixture(async () => ({
    kind: 'openai-compatible',
    model: 'test',
    apiKey: 'test-only',
    baseUrl: provider.baseUrl + '/v1',
  }));
  return { ...setup, leads };
}

it('rejects a review-only lead and corrects the plan within the existing budget', async () => {
  const { runtime, input, leads, restart } = await planningFixture(true);
  const { commissionId } = await runtime.submit({ ...input, leadAgentId: 'luma' });
  const inspect = async (service: typeof runtime, revision: number) => {
    const snapshot = await service.snapshot(commissionId!);
    expect(snapshot.commission.status).toBe('paused');
    expect(snapshot.events.filter((e) => e.type === 'plan_rejected')).toHaveLength(revision);
    expect(
      snapshot.tasks.find((t) => t.status === 'queued' && t.kind === 'implement')?.agentId,
    ).toBe('luma');
    expect(snapshot.commission.stepsUsed).toBe(revision * 2);
    expect(snapshot.commission.budget).toEqual(input.budget);
  };
  await vi.waitFor(() => inspect(runtime, 1));
  const oldApproval = (await runtime.snapshot(commissionId!)).requests.find(
    (r) => r.status === 'open',
  )!;
  const reopened = await restart();
  expect((await reopened.revise(commissionId!, 'Keep the file small', 1)).ok).toBe(true);
  await vi.waitFor(() => inspect(reopened, 2));
  expect(leads).toEqual(['luma', 'luma', 'luma', 'luma']);
  const revised = await reopened.snapshot(commissionId!);
  expect(revised.requests.filter((r) => r.status === 'open')).toHaveLength(1);
  expect((await reopened.answer(oldApproval.id, 'approve former plan', true)).ok).toBe(false);
  expect((await reopened.snapshot(commissionId!)).commission.status).toBe('paused');
});

it.each([1, 10])(
  'never silently reassigns the lead on repeated rejection with %i steps',
  async (maxSteps) => {
    const { runtime, input, leads } = await planningFixture(false);
    const { commissionId } = await runtime.submit({
      ...input,
      leadAgentId: 'luma',
      budget: { ...input.budget, maxSteps },
    });
    await vi.waitFor(async () =>
      expect((await runtime.snapshot(commissionId!)).commission.status).toBe('paused'),
    );
    const rejected = await runtime.snapshot(commissionId!);
    expect(rejected.tasks).toEqual([]);
    expect(leads).toHaveLength(Math.min(3, maxSteps));
    expect(rejected.commission.stepsUsed).toBe(leads.length);
    expect(rejected.commission.leadAgentId).toBe('luma');
  },
);

async function relayFixture(status: 'paused' | 'awaiting_acceptance') {
  const { commissionId } = reviewProject;
  return fixture(undefined, async (root) => {
    const { current } = await seedReview(root);
    const store = new RuntimeStore(root);
    try {
      const s = store.get(commissionId);
      s.agents = [...agents, { id: 'nova', name: 'Nova', temperament: 'explorer' }];
      s.commission.leadAgentId = 'nova';
      s.commission.status = status;
      s.tasks.push({
        ...s.tasks[0],
        id: 'relay',
        agentId: 'nova',
        dependencies: [current.taskId],
        inputVersions: [current.versionId],
      });
      store.save(s);
    } finally {
      store.close();
    }
  });
}

it('counts only current versions produced by the lead with independent passing evidence', async () => {
  const { runtime } = await relayFixture('paused');
  const reviewed = await runtime.snapshot(reviewProject.commissionId);
  expect(hasLeadOutput(reviewed)).toBe(false);
  delete reviewed.commission.leadAgentId;
  expect(hasLeadOutput(reviewed)).toBe(true);
  reviewed.commission.leadAgentId = 'mori';
  expect(hasLeadOutput(reviewed)).toBe(true);
  const stale = structuredClone(reviewed);
  stale.artifacts.forEach((a) => {
    a.validity = 'stale';
  });
  expect(hasLeadOutput(stale)).toBe(false);
  const selfReview = structuredClone(reviewed);
  selfReview.tasks[1].agentId = 'mori';
  expect(hasLeadOutput(selfReview)).toBe(false);
  for (const change of [
    { status: 'failed' as const },
    { kind: 'tool' as const },
    { taskId: 'missing' },
    { artifactVersionIds: ['older'] },
  ])
    expect(hasLeadOutput({ ...reviewed, evidence: [{ ...reviewed.evidence[0], ...change }] })).toBe(
      false,
    );
});

it('rechecks the actual lead at final acceptance even on a restored ready snapshot', async () => {
  const { runtime } = await relayFixture('awaiting_acceptance');
  const { commissionId } = reviewProject;
  const snapshot = await runtime.snapshot(commissionId);
  const item = snapshot.artifacts.find((a) => a.validity === 'current')!;
  await runtime.accept(commissionId, [item.id]);
  expect((await runtime.snapshot(commissionId)).commission.status).toBe('paused');
});

it('pauses a completed relay graph and keeps verified items available without accepting the commission', async () => {
  const { commissionId } = reviewProject;
  const { runtime, restart } = await relayFixture('paused');
  expect((await runtime.control(commissionId, 'resume')).ok).toBe(true);
  const paused = await runtime.snapshot(commissionId);
  expect(paused.commission.status).toBe('paused');
  expect(paused.commission.summary).toMatch(/负责人.*修订/);
  expect(paused.events.filter((e) => e.type === 'lead_output_missing')).toHaveLength(1);
  const item = paused.artifacts.find((a) => a.validity === 'current')!;
  expect((await runtime.accept(commissionId, [item.id])).ok).toBe(true);
  const reopened = await restart();
  expect((await reopened.control(commissionId, 'resume')).ok).toBe(true);
  const after = await reopened.snapshot(commissionId);
  expect(after.commission.acceptedArtifactIds).toEqual([item.id]);
  expect(after.commission.status).toBe('paused');
  expect(after.events.some((e) => e.type === 'delivery_ready')).toBe(false);
  expect(after.commission.stepsUsed).toBe(0);
});
