import { afterEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  Evidence,
  PeerConsultation,
  ProjectSnapshot,
  Task,
} from '../../packages/contracts/src/index';
import { createExecutor } from '../../packages/executor/src/index';
import { createWorkspaceStorage, createTaskWorkspace } from '../../packages/workspace/src/index';
import { blobPath, publishArtifact } from '../../packages/artifacts/src/index';
import type { StoredCall } from '../../packages/persistence/src/index';
import { resolvePlanEvidence } from '../../packages/runtime/src/plan-evidence';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-plan-evidence-')));
  roots.push(root);
  const time = new Date().toISOString();
  const workspace = await createWorkspaceStorage({ name: 'Plan evidence' }, root);
  const task: Task = {
    id: 'task',
    commissionId: 'commission',
    agentId: 'mori',
    title: 'Inspect',
    description: 'Inspect',
    kind: 'investigate',
    status: 'running',
    dependencies: [],
    criterionIds: [],
    inputVersions: [],
    outputArtifactIds: [],
    step: '',
    attempts: 1,
    createdAt: time,
    updatedAt: time,
  };
  const workPath = await createTaskWorkspace(workspace, task.id);
  const scope = {
    readRoots: [root],
    writeRoots: [workPath],
    allowProcess: false,
    allowNetwork: false,
    allowedHosts: [],
  };
  const snapshot: ProjectSnapshot = {
    workspace,
    commission: {
      id: task.commissionId,
      workspaceId: workspace.id,
      title: 'Example',
      goal: 'Example',
      status: 'active',
      criteria: [],
      scope,
      budget: { maxSteps: 10, maxMinutes: 5, maxRework: 1 },
      revision: 1,
      planningMode: 'auto',
      stepsUsed: 0,
      createdAt: time,
      updatedAt: time,
      acceptedArtifactIds: [],
      summary: '',
    },
    tasks: [task],
    agents: [
      { id: 'mori', name: 'Mori', temperament: 'explorer' },
      { id: 'luma', name: 'Luma', temperament: 'organizer' },
    ],
    artifacts: [],
    evidence: [],
    events: [],
    requests: [],
    lastSequence: 0,
  };
  const calls = new Map<string, StoredCall>();
  const signal = new AbortController().signal;
  const executor = createExecutor({ projectRoot: process.cwd() });
  const event = (type: string, operationId: string) =>
    snapshot.events.push({
      id: randomUUID(),
      operationId,
      commissionId: task.commissionId,
      taskId: task.id,
      agentId: task.agentId,
      sequence: ++snapshot.lastSequence,
      type,
      message: type,
      createdAt: time,
    });

  async function execute(name: string, args: Record<string, unknown>) {
    const id = randomUUID();
    const runId = randomUUID();
    const result = await executor.execute(name, args, {
      commissionId: task.commissionId,
      taskId: task.id,
      runId,
      workPath,
      scope,
      signal,
    });
    const evidence: Evidence = {
      id,
      taskId: task.id,
      kind: 'tool',
      status: result.ok ? 'passed' : 'failed',
      summary: `${name}: ${result.ok ? 'success' : 'failure'}`,
      detail: JSON.stringify({ runId, name, args, result, verifiedInputs: [] }),
      artifactVersionIds: [...task.inputVersions],
      createdAt: time,
      readProof: result.metadata?.readProof as Evidence['readProof'],
    };
    const call: StoredCall = {
      id: runId,
      projectId: task.commissionId,
      taskId: task.id,
      runtimeEpoch: 1,
      state: 'finished',
      request: { name, args, revision: snapshot.commission.revision, kind: 'tool' },
      result: { ...result, evidenceId: id, inputVersionIds: [...task.inputVersions] },
    };
    calls.set(runId, call);
    snapshot.evidence.push(evidence);
    event('tool_finished', id);
    return { evidence, call };
  }

  const resolve = (evidenceIds: string[], consultationIds: string[] = []) =>
    resolvePlanEvidence(
      snapshot,
      task,
      { evidenceIds, consultationIds },
      workPath,
      signal,
      root,
      (id) => calls.get(id),
      ['private-provider-secret'],
    );
  return { root, workPath, snapshot, task, time, calls, execute, event, resolve };
}

it('accepts real successful or failed tool receipts and discloses bounded facts only', async () => {
  const f = await fixture();
  await writeFile(
    join(f.workPath, 'notes.txt'),
    `${f.root}\nprivate-provider-secret\n${'private body '.repeat(500)}`,
  );
  const read = await f.execute('workspace_read', { path: 'notes.txt' });
  const failure = await f.execute('workspace_read', { path: 'absent.txt' });
  expect(read.evidence.status).toBe('passed');
  expect(failure.evidence.status).toBe('failed');
  const ids = [read.evidence.id, failure.evidence.id];
  const facts = await f.resolve(ids);
  expect(facts).toEqual(await f.resolve([...ids].reverse()));
  expect(facts).toHaveLength(2);
  const serialized = JSON.stringify(facts);
  expect(serialized.length).toBeLessThan(2000);
  for (const privateText of [
    f.root,
    'private-provider-secret',
    'private body',
    'notes.txt',
    'absent.txt',
  ])
    expect(serialized).not.toContain(privateText);
  expect(facts.find((fact) => fact.id === read.evidence.id)?.summary).toMatch(/success/i);
  expect(facts.find((fact) => fact.id === failure.evidence.id)?.summary).toMatch(/failure/i);
  f.task.status = 'passed';
  expect(await f.resolve(ids)).toEqual(facts);
});

it('cannot cite another task, another revision, forged or unknown receipts', async () => {
  const f = await fixture();
  const { evidence, call } = await f.execute('workspace_list', { path: '.' });
  const refs = [evidence.id];
  const initial = await f.resolve(refs);
  call.state = 'outcome_unknown';
  await expect(f.resolve(refs)).rejects.toThrow();
  call.state = 'finished';
  call.request.revision = 0;
  await expect(f.resolve(refs)).rejects.toThrow();
  call.request.revision = f.snapshot.commission.revision;
  call.taskId = 'other-task';
  await expect(f.resolve(refs)).rejects.toThrow();
  call.taskId = f.task.id;
  evidence.kind = 'note';
  await expect(f.resolve(refs)).rejects.toThrow();
  evidence.kind = 'tool';
  const original = evidence.detail;
  const forged = JSON.parse(original);
  forged.result.output = 'forged result';
  evidence.detail = JSON.stringify(forged);
  await expect(f.resolve(refs)).rejects.toThrow();
  evidence.detail = original;
  expect(await f.resolve(refs)).toEqual(initial);
  f.task.status = 'rework_required';
  await expect(f.resolve(refs)).rejects.toThrow();
});

it('revalidates complete small reads and immutable pinned artifacts before reuse', async () => {
  const f = await fixture();
  const path = join(f.workPath, 'notes.txt');
  await writeFile(path, 'verified text');
  const partial = await f.execute('workspace_read', { path: 'notes.txt', length: 3 });
  await expect(f.resolve([partial.evidence.id])).rejects.toThrow(/incomplete/i);
  const version = await publishArtifact(f.root, f.workPath, 'notes.txt', {
    commissionId: f.task.commissionId,
    taskId: 'original-author',
    name: 'Note',
    mediaType: 'text/plain',
    inputVersions: [],
  });
  f.snapshot.artifacts.push(version);
  f.task.inputVersions.push(version.versionId);
  const { evidence } = await f.execute('workspace_read', { path: 'notes.txt' });
  expect(await f.resolve([evidence.id])).toHaveLength(1);
  await writeFile(path, 'changed text');
  await expect(f.resolve([evidence.id])).rejects.toThrow(/stale/i);
  await writeFile(path, 'verified text');
  const blob = blobPath(f.root, version.sha256);
  await chmod(blob, 0o644);
  await writeFile(blob, 'changed text');
  await expect(f.resolve([evidence.id])).rejects.toThrow(/stale/i);
});

it('requires a current evidence-bound answer to this task’s own consultation', async () => {
  const f = await fixture();
  await writeFile(join(f.workPath, 'note.txt'), 'verified source');
  const { evidence } = await f.execute('workspace_read', { path: 'note.txt' });
  const c: PeerConsultation = {
    id: 'consultation',
    key: 'key',
    commissionId: f.task.commissionId,
    revision: 1,
    taskId: f.task.id,
    askerId: f.task.agentId,
    partnerId: 'luma',
    question: 'Question',
    evidence: [
      {
        id: 'E1',
        ref: { kind: 'read', evidenceId: evidence.id },
        sha256: evidence.readProof!.sha256,
        excerpt: 'verified source',
        relativePath: 'note.txt',
      },
    ],
    status: 'answered',
    createdAt: f.time,
    answeredAt: f.time,
    answer: `Consultation answer with ${f.root} and private-provider-secret [E1]`,
    citations: ['E1'],
  };
  f.snapshot.consultations = [c];
  f.calls.set(c.id, {
    id: c.id,
    projectId: f.task.commissionId,
    taskId: f.task.id,
    runtimeEpoch: 1,
    state: 'finished',
    request: { kind: 'peer_model' },
    result: { ok: true, status: 'answered' },
  });
  f.event('peer_answered', c.id);
  const facts = await f.resolve([], [c.id]);
  expect(facts[0]).toMatchObject({ id: c.id, kind: 'consultation' });
  expect(JSON.stringify(facts)).not.toContain('private-provider-secret');
  expect(JSON.stringify(facts)).not.toContain(f.root);
  c.citations = [];
  await expect(f.resolve([], [c.id])).rejects.toThrow();
  c.citations = ['E1'];
  c.status = 'declined';
  await expect(f.resolve([], [c.id])).rejects.toThrow();
  c.status = 'adopted';
  c.decision = { adopted: true, reason: 'Valid', decidedAt: f.time };
  expect(await f.resolve([], [c.id])).toHaveLength(1);
  c.revision++;
  await expect(f.resolve([], [c.id])).rejects.toThrow();
  c.revision--;
  await writeFile(join(f.workPath, 'note.txt'), 'changed source');
  await expect(f.resolve([], [c.id])).rejects.toThrow(/stale/i);
});

it('requires one to four distinct reference IDs within the request', async () => {
  const f = await fixture();
  const { evidence } = await f.execute('workspace_list', { path: '.' });
  await expect(f.resolve([])).rejects.toThrow();
  await expect(f.resolve([evidence.id, evidence.id])).rejects.toThrow();
  await expect(f.resolve(['1', '2', '3', '4'], ['5'])).rejects.toThrow();
});
