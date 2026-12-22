import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi, onTestFinished } from 'vitest';
import { createRuntime } from '../../packages/runtime/src/index';
import { createExecutor } from '../../packages/executor/src/index';
import { RuntimeStore } from '../../packages/persistence/src/index';
import type { ProjectSnapshot } from '../../packages/contracts/src/index';
import { startPlanProvider, type Scenario } from '../fixtures/plan-adjustment-provider';

async function fixture(options: Scenario = {}) {
  const dataRoot = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-plan-change-')));
  const script = await startPlanProvider(options);
  const { server, proposals, receipts, execution } = script;
  const open = () =>
    createRuntime({
      dataRoot,
      executor: createExecutor({ projectRoot: process.cwd() }),
      getCredentials: async () => ({
        kind: 'openai-compatible',
        model: 'loopback',
        baseUrl: server.baseUrl,
        apiKey: 'local-secret-value',
      }),
    });
  let runtime = open();
  onTestFinished(async () => {
    await runtime.close();
    await server.close();
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 5 });
  });
  const workspace = await runtime.createWorkspace({ name: 'PRIVATE_ISLAND' });
  await writeFile(join(workspace.workPath, 'ledger.csv'), 'item,fee\na,7\n');
  const submitted = await runtime.submit({
    requestId: randomUUID(),
    workspaceId: workspace.id,
    goal: 'Calculate the correct amount',
    criteria: ['Verify charges'],
    ...(options.named ? { leadAgentId: 'luma' } : {}),
    scope: {
      allowNetwork: false,
      allowProcess: false,
      readRoots: [],
      writeRoots: [],
      allowedHosts: [],
    },
    planningMode: options.reviewFirst ? 'review_first' : 'auto',
    budget: { maxSteps: options.maxSteps ?? 24, maxMinutes: 5, maxRework: 2 },
  });
  expect(submitted.ok).toBe(true);
  const id = submitted.commissionId!;
  const until = (match: (s: ProjectSnapshot) => boolean) =>
    vi.waitFor(
      async () => {
        const s = await runtime.snapshot(id);
        expect(
          match(s),
          JSON.stringify({
            status: s.commission.status,
            summary: s.commission.summary,
            last: s.events.slice(-2),
          }),
        ).toBe(true);
        return s;
      },
      { timeout: 12000, interval: 80 },
    );
  if (options.reviewFirst) {
    const initial = await until((s) => s.requests.some((r) => r.title === 'Review proposed plan'));
    expect((await runtime.answer(initial.requests[0].id, 'initial', true)).ok).toBe(true);
  }
  return {
    get runtime() {
      return runtime;
    },
    id,
    workspace,
    execution,
    receipts,
    proposals,
    until,
    ready: () => until((s) => s.commission.status === 'awaiting_acceptance'),
    pending: () =>
      until(
        (s) =>
          s.tasks.some((t) => t.title === 'check' && t.status === 'passed') ||
          s.commission.status !== 'active',
      ),
    restart: async (mutate?: (store: RuntimeStore, s: ProjectSnapshot) => void) => {
      await runtime.close();
      if (mutate) {
        const store = new RuntimeStore(dataRoot);
        try {
          mutate(store, store.get(id));
        } finally {
          store.close();
        }
      }
      runtime = open();
    },
    actorPath: () => join(workspace.workPath, '..', 'tasks', script.requestTaskId, 'work'),
  };
}
it('applies an evidence-bound local plan once and dispatches the changed author and independent reviewer', async () => {
  const f = await fixture({ duplicate: true });
  const s = await f.ready();
  expect(f.proposals).toHaveLength(1);
  expect(f.proposals[0].tools.map((t: any) => t.function.name)).toEqual([
    'propose_plan_adjustment',
  ]);
  const payload = JSON.parse(f.proposals[0].messages[1].content);
  expect(payload.proposer).toEqual({ kind: 'planner' });
  expect(payload.evidence).toHaveLength(1);
  expect(JSON.stringify(payload)).not.toContain(f.workspace.workPath);
  expect(f.receipts[0]).toMatchObject({ ok: true, status: 'applied' });
  expect(f.receipts[1]).toEqual(f.receipts[0]);
  expect(f.execution).toEqual([
    'draft / mori',
    'check / luma',
    'Reassigned / luma',
    'audit / mori',
  ]);
  expect(s.commission).toMatchObject({
    revision: 1,
    planRevision: 1,
    stepsUsed: 10,
    tokenUsage: { inputTokens: 9, outputTokens: 4 },
  });
  expect(s.planAdjustments).toHaveLength(1);
  expect(s.planAdjustments?.[0]).toMatchObject({
    requesterId: 'mori',
    status: 'applied',
    planRevision: 0,
    changes: [
      { before: { agentId: 'mori' }, after: { agentId: 'luma' } },
      { before: { agentId: 'luma' }, after: { agentId: 'mori' } },
    ],
  });
  expect(s.events.filter((e) => e.type === 'plan_adjustment_applied')).toHaveLength(1);
  expect(s.evidence.filter((e) => e.kind === 'review' && e.status === 'passed')).toHaveLength(2);
  expect(
    (
      await f.runtime.accept(
        f.id,
        s.artifacts.map((a) => a.id),
      )
    ).ok,
  ).toBe(true);
}, 25000);

it.each([true, false])(
  'routes a named commission to its actual lead and preserves the review gate across restart (approve=%s)',
  async (approve) => {
    const f = await fixture({ named: true, reviewFirst: true });
    const waiting = await f.pending();
    expect(f.proposals).toHaveLength(1);
    expect(JSON.parse(f.proposals[0].messages[1].content).proposer).toEqual({
      kind: 'lead',
      agentId: 'luma',
    });
    expect(waiting.tasks[2]).toMatchObject({ title: 'final', attempts: 0 });
    const request = waiting.requests.find((r) => r.purpose === 'plan_adjustment')!;
    expect(request.status).toBe('open');
    expect(waiting.planAdjustments?.[0]).toMatchObject({
      id: request.planAdjustmentId,
      status: 'proposed',
      proposer: { kind: 'lead', agentId: 'luma' },
    });
    await f.restart();
    expect((await f.runtime.snapshot(f.id)).commission.status).toBe('paused');
    expect((await f.runtime.control(f.id, 'resume')).ok).toBe(true);
    expect((await f.runtime.answer(request.id, 'check', approve)).ok).toBe(true);
    expect((await f.runtime.answer(request.id, 'check', approve)).ok).toBe(true);
    expect((await f.runtime.answer(request.id, 'conflict', !approve)).ok).toBe(false);
    const after = await f.ready();
    expect(after.tasks[2]).toMatchObject({
      id: waiting.tasks[2].id,
      title: approve ? 'Reassigned' : 'final',
      agentId: 'luma',
      attempts: 1,
    });
    expect(after.planAdjustments?.[0].status).toBe(approve ? 'applied' : 'rejected');
    expect(after.commission.planRevision ?? 0).toBe(approve ? 1 : 0);
    expect(after.artifacts[0]).toEqual(waiting.artifacts[0]);
    expect(f.proposals).toHaveLength(1);
    expect(
      (
        await f.runtime.accept(
          f.id,
          after.artifacts.map((a) => a.id),
        )
      ).ok,
    ).toBe(true);
  },
  30000,
);

it.each(['evidence', 'receipt', 'path', 'directory', 'revision', 'substituted diff'] as const)(
  'expires an approval when %s changes before confirmation',
  async (mode) => {
    const f = await fixture({ reviewFirst: true });
    const waiting = await f.pending();
    const request = waiting.requests.find((r) => r.purpose === 'plan_adjustment');
    expect(request?.status).toBe('open');
    const target = waiting.tasks[2];
    if (mode === 'evidence') await writeFile(join(f.actorPath(), 'ledger.csv'), 'new');
    if (mode === 'directory') await mkdir(join(f.workspace.workPath, '..', 'tasks', target.id));
    await f.restart((store, s) => {
      if (mode === 'receipt') {
        store.startCall('orphan', f.id, target.id, { kind: 'model' });
        store.endCall('orphan', { ok: true });
      }
      if (mode === 'path') store.setTaskPath(target.id, 'unused');
      if (mode === 'substituted diff') {
        s.planAdjustments![0].changes[0].after.title = 'Different but otherwise valid assignment';
        store.save(s);
      }
      if (mode === 'revision') {
        s.commission.revision++;
        store.save(s);
      }
    });
    expect((await f.runtime.answer(request!.id, 'yes', true)).ok).toBe(false);
    const after = await f.runtime.snapshot(f.id);
    expect(after.planAdjustments?.[0].status).toBe('expired');
    expect(after.requests.find((r) => r.id === request!.id)?.status).toBe('rejected');
    expect(after.tasks[2]).toEqual(target);
    expect(after.commission.status).toBe('paused');
  },
  26000,
);

it('binds an adopted peer answer to the proposal without delegating review to it', async () => {
  const f = await fixture({ consult: true });
  const s = await f.ready();
  expect(s.consultations?.[0].status).toBe('adopted');
  expect(s.planAdjustments?.[0]).toMatchObject({
    status: 'applied',
    consultationIds: [s.consultations![0].id],
    evidenceIds: [],
  });
  const evidence = JSON.parse(f.proposals[0].messages[1].content).evidence;
  expect(evidence[0].kind).toBe('consultation');
  expect(JSON.stringify(evidence)).not.toMatch(/The fee is 7|ledger\.csv/);
  expect(s.evidence.filter((e) => e.kind === 'review' && e.status === 'passed')).toHaveLength(2);
}, 24000);

it('invalidates a pending change on cancellation without reviving a task', async () => {
  const f = await fixture({ reviewFirst: true });
  const s = await f.pending();
  const request = s.requests.find((r) => r.purpose === 'plan_adjustment')!;
  await f.runtime.control(f.id, 'cancel');
  expect((await f.runtime.answer(request.id, 'later', true)).ok).toBe(false);
  const cancelled = await f.until((s) => s.commission.status === 'cancelled');
  expect(cancelled.planAdjustments?.[0].status).toBe('expired');
  expect(cancelled.tasks[2]).toMatchObject({ attempts: 0, status: 'cancelled', title: 'final' });
  expect(cancelled.requests.some((r) => r.status === 'open')).toBe(false);
}, 22000);

it('commits exactly one decision for concurrent confirmations and never implicitly resumes', async () => {
  const f = await fixture({ reviewFirst: true });
  const waiting = await f.pending();
  await f.restart();
  const request = waiting.requests.find((r) => r.purpose === 'plan_adjustment')!;
  expect((await f.runtime.answer(request.id, 'no decision')).ok).toBe(false);
  const replies = await Promise.all([
    f.runtime.answer(request.id, 'yes', true),
    f.runtime.answer(request.id, 'yes', true),
  ]);
  expect(replies.map((r) => r.ok)).toEqual([true, true]);
  const after = await f.runtime.snapshot(f.id);
  expect(after.commission).toMatchObject({ status: 'paused', planRevision: 1 });
  expect(after.tasks[2].attempts).toBe(0);
  expect(after.events.filter((e) => e.type === 'plan_adjustment_applied')).toHaveLength(1);
}, 22000);

it.each(['forged', 'invalid', 'budget'] as const)(
  'does not mutate scope or future work for %s adjustments',
  async (mode) => {
    const f = await fixture({
      forged: mode === 'forged',
      invalid: mode === 'invalid',
      maxSteps: mode === 'budget' ? 3 : undefined,
    });
    const s = await f.until((s) => s.commission.status !== 'active');
    expect(f.proposals).toHaveLength(mode === 'invalid' ? 1 : 0);
    expect(s.planAdjustments ?? []).toEqual([]);
    expect(s.tasks[2].title).toBe('final');
    expect(s.commission.scope.allowProcess).toBe(false);
    if (mode === 'budget') expect(s.commission).toMatchObject({ status: 'paused', stepsUsed: 3 });
    else expect(f.receipts[0].ok).toBe(false);
  },
  24000,
);

it('cancels the planning turn on pause and leaves no uncertain side effect on restart', async () => {
  const f = await fixture({ wait: true });
  await f.until((s) => f.proposals.length > 0 || s.commission.status !== 'active');
  expect(f.proposals).toHaveLength(1);
  await f.runtime.control(f.id, 'pause');
  await f.restart();
  const s = await f.runtime.snapshot(f.id);
  expect(s.requests).toEqual([]);
  expect(s.tasks[2].title).toBe('final');
  expect(s.commission.stepsUsed).toBe(4);
  expect(s.planAdjustments ?? []).toEqual([]);
  expect(f.proposals).toHaveLength(1);
}, 22000);
