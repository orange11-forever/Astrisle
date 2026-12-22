import { afterEach, expect, it } from 'vitest';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { createExecutor } from '../../packages/executor/src/index';
import { createWorkspaceStorage, createTaskWorkspace } from '../../packages/workspace/src/index';
import { blobPath, publishArtifact } from '../../packages/artifacts/src/index';
import type {
  Evidence,
  PeerRef,
  ProjectSnapshot,
  Task,
  ToolContext,
} from '../../packages/contracts/src/index';
import { resolvePeerEvidence } from '../../packages/runtime/src/peer-evidence';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-peer-evidence-')));
  roots.push(root);
  const workspace = await createWorkspaceStorage({ name: 'Peer evidence' }, root);
  const time = new Date().toISOString();
  const task: Task = {
    id: 'author',
    commissionId: 'commission',
    agentId: 'mori',
    title: 'Write',
    description: 'Write',
    kind: 'implement',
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
  const signal = new AbortController().signal;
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
    agents: [],
    artifacts: [],
    evidence: [],
    events: [],
    requests: [],
    lastSequence: 0,
  };
  const executor = createExecutor({ projectRoot: process.cwd() });
  const context: ToolContext = {
    commissionId: task.commissionId,
    taskId: task.id,
    runId: 'run',
    workPath,
    scope,
    signal,
  };
  async function read(args: Record<string, unknown>, taskId = task.id) {
    const result = await executor.execute('workspace_read', args, context);
    expect(result.ok).toBe(true);
    const evidence: Evidence = {
      id: randomUUID(),
      kind: 'tool',
      taskId,
      summary: 'workspace_read: success',
      detail: JSON.stringify({ name: 'workspace_read', args, result }),
      status: 'passed',
      artifactVersionIds: [],
      createdAt: time,
      readProof: result.metadata?.readProof as Evidence['readProof'],
    };
    snapshot.evidence.push(evidence);
    return { kind: 'read', evidenceId: evidence.id } as const;
  }
  return {
    root,
    task,
    workPath,
    snapshot,
    read,
    signal,
    resolve: (refs: PeerRef[]) => resolvePeerEvidence(snapshot, task, refs, workPath, signal),
  };
}

it('refuses a sliced, foreign, stale or replaced read even when its filename is unchanged', async () => {
  const f = await fixture();
  const original = Buffer.from('item,amount\nA,70\nB,50\n');
  const file = join(f.workPath, 'ledger.csv');
  await writeFile(file, original);
  const full = await f.read({ path: 'ledger.csv' });
  const partial = await f.read({ path: 'ledger.csv', offset: 1, length: 3 });
  const foreign = await f.read({ path: 'ledger.csv' }, 'other-task');
  const valid = await f.resolve([full]);
  expect(valid[0]).toMatchObject({
    id: 'E1',
    ref: full,
    sha256: createHash('sha256').update(original).digest('hex'),
    relativePath: 'ledger.csv',
    excerpt: original.toString(),
  });
  await expect(f.resolve([partial])).rejects.toThrow(/incomplete/i);
  await expect(f.resolve([foreign])).rejects.toThrow(/scope/i);
  await writeFile(file, 'item,amount\nA,50\nB,70\n');
  await expect(f.resolve([full])).rejects.toThrow(/stale/i);
  const replacement = await f.read({ path: 'ledger.csv' });
  expect((await f.resolve([replacement]))[0].sha256).not.toBe(valid[0].sha256);
});

it('keeps ordinary reads available without permitting external, malformed or oversized content as peer evidence', async () => {
  const f = await fixture();
  await writeFile(join(f.root, 'external.txt'), 'private external grant');
  await writeFile(join(f.workPath, 'invalid.txt'), Buffer.from([0xff, 0xfe, 0xfd]));
  await writeFile(join(f.workPath, 'large.txt'), 'a'.repeat(65537));
  const refs = await Promise.all([
    f.read({ path: join(f.root, 'external.txt') }),
    f.read({ path: 'invalid.txt' }),
    f.read({ path: 'large.txt' }),
  ]);
  for (const ref of refs) await expect(f.resolve([ref])).rejects.toThrow(/incomplete|scope/i);
});

it('redacts secrets and accepts only current immutable artifact versions available to this task', async () => {
  const f = await fixture();
  await writeFile(join(f.workPath, 'note.txt'), 'password=synthetic-password');
  const artifact = await publishArtifact(f.root, f.workPath, 'note.txt', {
    commissionId: f.task.commissionId,
    taskId: 'other-author',
    name: 'Note',
    mediaType: 'text/plain',
    inputVersions: [],
  });
  f.snapshot.artifacts.push(artifact);
  const ref = { kind: 'version', versionId: artifact.versionId } as const;
  await expect(f.resolve([ref])).rejects.toThrow(/scope/i);
  f.task.inputVersions.push(artifact.versionId);
  const valid = await f.resolve([ref]);
  expect(valid[0]).toMatchObject({ sha256: artifact.sha256, excerpt: 'password=[REDACTED]' });
  artifact.validity = 'stale';
  await expect(f.resolve([ref])).rejects.toThrow(/stale/i);
});

it('rejects a read path replaced by a junction even when the referenced bytes are identical', async () => {
  const f = await fixture();
  const local = join(f.workPath, 'input');
  const outside = join(f.root, 'external');
  await mkdir(local);
  await mkdir(outside);
  await writeFile(join(local, 'ledger.json'), '{"total":93}');
  await writeFile(join(outside, 'ledger.json'), '{"total":93}');
  const ref = await f.read({ path: 'input/ledger.json' });
  await rm(local, { recursive: true });
  await symlink(outside, local, process.platform === 'win32' ? 'junction' : 'dir');
  await expect(f.resolve([ref])).rejects.toThrow(/stale|scope/i);
});

it('requires exact version structural inspection and rejects altered immutable blobs', async () => {
  const f = await fixture();
  await writeFile(join(f.workPath, 'delivery.xlsx'), Buffer.from([80, 75, 3, 4, 0, 1]));
  const artifact = await publishArtifact(f.root, f.workPath, 'delivery.xlsx', {
    commissionId: f.task.commissionId,
    taskId: f.task.id,
    name: 'Workbook',
    mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    inputVersions: [],
  });
  f.snapshot.artifacts.push(artifact);
  const ref = { kind: 'version', versionId: artifact.versionId } as const;
  const result = { ok: true, metadata: { document: { sheets: [{ name: 'Data', rows: [[93]] }] } } };
  const inspection: Evidence = {
    id: 'inspection',
    kind: 'tool',
    status: 'passed',
    summary: 'inspect_delivery: success',
    taskId: f.task.id,
    artifactVersionIds: [artifact.versionId],
    createdAt: artifact.createdAt,
    detail: JSON.stringify({
      name: 'inspect_delivery',
      args: { source: 'delivery.xlsx' },
      result,
      verifiedInputs: [{ versionId: 'old-version', sha256: artifact.sha256 }],
    }),
  };
  f.snapshot.evidence.push(inspection);
  await expect(f.resolve([ref])).rejects.toThrow(/inspection is incomplete/i);
  inspection.detail = JSON.stringify({
    name: 'inspect_delivery',
    args: { source: 'delivery.xlsx' },
    result,
    verifiedInputs: [{ versionId: artifact.versionId, sha256: artifact.sha256 }],
  });
  expect((await f.resolve([ref]))[0].excerpt).toContain('[[93]]');
  const blob = blobPath(f.root, artifact.sha256);
  await chmod(blob, 0o644);
  await writeFile(blob, Buffer.from([80, 75, 3, 4, 0, 2]));
  await expect(f.resolve([ref])).rejects.toThrow(/stale/i);
});

it('removes explicitly known secrets before the character limit can cut through them', async () => {
  const f = await fixture();
  const secret = 'private-value-for-provider-auth';
  await writeFile(join(f.workPath, 'note.txt'), 'a'.repeat(3990) + secret);
  const ref = await f.read({ path: 'note.txt' });
  const excerpts = await resolvePeerEvidence(
    f.snapshot,
    f.task,
    [ref],
    f.workPath,
    f.signal,
    f.root,
    [secret],
  );
  expect(excerpts[0].excerpt).toBe('a'.repeat(3990) + '[REDACTED]');
});
