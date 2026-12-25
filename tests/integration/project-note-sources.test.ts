import { chmod, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { blobPath, publishArtifact } from '../../packages/artifacts/src/index';
import type {
  ProjectNoteSourcePreview,
  ProjectSnapshot,
  Task,
} from '../../packages/contracts/src/index';
import { taskPlanState } from '../../packages/domain/src/plan-adjustment';
import {
  projectNoteSources,
  projectNoteText,
  verifyProjectNoteSource,
} from '../../packages/runtime/src/project-note-sources';
import { createTaskWorkspace, createWorkspaceStorage } from '../../packages/workspace/src/index';
import { createCanonicalTempDir } from '../fixtures/temp-dir';

const roots: string[] = [];
const credential = 'local-provider-credential';
const time = '2026-12-25T01:00:00Z';

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const dataRoot = await createCanonicalTempDir('astrisle-project-notes-');
  roots.push(dataRoot);
  const workspace = await createWorkspaceStorage({ name: 'Project' }, dataRoot);
  const workPath = await createTaskWorkspace(workspace, 'writer');
  await writeFile(join(workPath, 'report.md'), 'raw-file-content');
  const artifact = await publishArtifact(dataRoot, workPath, 'report.md', {
    commissionId: 'commission',
    taskId: 'writer',
    name: '季度报告',
    mediaType: 'text/markdown',
    inputVersions: [],
  });
  const writer: Task = {
    id: artifact.taskId,
    commissionId: artifact.commissionId,
    agentId: 'mori',
    kind: 'implement',
    title: '核对总额',
    description: '核对报告和原始计费记录',
    status: 'passed',
    dependencies: [],
    criterionIds: ['total'],
    inputVersions: [],
    outputArtifactIds: [artifact.id],
    step: '',
    attempts: 1,
    createdAt: time,
    updatedAt: time,
  };
  const reviewer: Task = {
    ...writer,
    id: 'reviewer',
    agentId: 'luma',
    kind: 'review',
    title: '复核季度报告',
    dependencies: [writer.id],
    inputVersions: [artifact.versionId],
    outputArtifactIds: [],
  };
  const snapshot: ProjectSnapshot = {
    workspace,
    commission: {
      id: writer.commissionId,
      workspaceId: workspace.id,
      title: '财务核对',
      goal: '汇总季度费用',
      criteria: [{ id: 'total', description: '单列手续费' }],
      scope: {
        readRoots: [workPath],
        writeRoots: [],
        allowProcess: false,
        allowNetwork: false,
        allowedHosts: ['internal.example'],
      },
      budget: { maxSteps: 20, maxMinutes: 10, maxRework: 2 },
      status: 'accepted',
      planningMode: 'auto',
      revision: 1,
      planRevision: 1,
      stepsUsed: 8,
      acceptedArtifactIds: [artifact.id],
      summary: 'private summary',
      createdAt: time,
      updatedAt: time,
    },
    agents: [
      { id: 'mori', name: 'Mori', temperament: 'explorer' },
      { id: 'luma', name: 'Luma', temperament: 'organizer' },
    ],
    tasks: [writer, reviewer],
    artifacts: [artifact],
    evidence: [
      {
        id: 'review',
        kind: 'review',
        summary: '手续费合计与账单一致',
        detail: JSON.stringify({
          verdict: 'pass',
          evidenceIds: ['tool'],
          authorTaskIds: ['writer'],
        }),
        status: 'passed',
        taskId: reviewer.id,
        artifactVersionIds: [artifact.versionId],
        createdAt: time,
      },
      {
        id: 'tool',
        kind: 'tool',
        summary: 'raw-tool-content',
        detail: 'raw-tool-input',
        status: 'passed',
        taskId: reviewer.id,
        artifactVersionIds: [artifact.versionId],
        createdAt: time,
      },
    ],
    planAdjustments: [
      {
        id: 'decision',
        commissionId: writer.commissionId,
        revision: 1,
        planRevision: 0,
        taskId: 'investigation',
        requesterId: 'mori',
        proposer: { kind: 'planner' },
        reason: '发现额外收费',
        rationale: '增加单独的手续费核对',
        evidenceIds: ['tool'],
        consultationIds: [],
        changes: [
          {
            taskId: writer.id,
            before: { ...taskPlanState(writer), title: '汇总' },
            after: taskPlanState(writer),
          },
        ],
        status: 'applied',
        createdAt: time,
        decidedAt: time,
      },
    ],
    requests: [],
    events: [
      {
        id: 'life',
        type: 'life_dialogue',
        commissionId: writer.commissionId,
        sequence: 1,
        message: 'private-life-conversation',
        createdAt: time,
      },
    ],
    lastSequence: 1,
  };
  const preview = (kind: ProjectNoteSourcePreview['source']['kind']) =>
    projectNoteSources(snapshot).find((entry) => entry.source.kind === kind)!;
  const verify = ({ source, sourceHash }: ProjectNoteSourcePreview) =>
    verifyProjectNoteSource(snapshot, source, sourceHash, dataRoot);
  return { snapshot, artifact, writer, reviewer, dataRoot, preview, verify };
}

it('previews only the four approved source kinds with stable IDs, hashes and work excerpts', async () => {
  const { snapshot, artifact, verify } = await fixture();
  const sources = projectNoteSources(snapshot);
  expect(sources.map(({ source }) => source)).toEqual([
    { kind: 'commission', commissionId: 'commission', id: 'commission', revision: 1 },
    { kind: 'plan', commissionId: 'commission', id: 'decision', revision: 1 },
    { kind: 'review', commissionId: 'commission', id: 'review', revision: 1 },
    { kind: 'acceptance', commissionId: 'commission', id: artifact.versionId, revision: 1 },
  ]);
  expect(sources[0].excerpt).toContain('汇总季度费用');
  expect(sources[0].excerpt).toContain('单列手续费');
  expect(sources[1].excerpt).toContain('增加单独的手续费核对');
  expect(sources[1].excerpt).toContain('核对总额');
  expect(sources[2].excerpt).toContain('手续费合计与账单一致');
  expect(sources[3].excerpt).toContain('季度报告');
  expect(JSON.stringify(sources)).not.toMatch(/raw-|private-|internal\.example|report\.md/);
  expect(projectNoteSources(structuredClone(snapshot))).toEqual(sources);
  for (const source of sources) {
    expect(source.sourceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await verify(source)).toEqual(source);
  }
});

it('redacts credentials, URLs and full paths before truncating any preview field', async () => {
  const { snapshot, artifact } = await fixture();
  const hidden = [
    credential,
    'myPrivatePassword',
    'sk-abcdefghijklmnop',
    'C:\\Users\\private\\report.txt',
    'D:/private folder/report.txt',
    '\\\\host\\secret\\notes.txt',
    '/home/private/notes.txt',
    'https://internal.example/notes',
    snapshot.workspace.workPath,
  ];
  const text =
    'api key=myPrivatePassword ' + hidden.filter((item) => item !== 'myPrivatePassword').join(' ');
  snapshot.commission.title = text;
  snapshot.commission.goal = text + '正文'.repeat(2200);
  snapshot.planAdjustments![0].rationale = text;
  snapshot.evidence[0].summary = text;
  artifact.name = text;
  const sources = projectNoteSources(snapshot, [credential]);
  for (const item of hidden) {
    expect(JSON.stringify(sources)).not.toContain(item);
    expect(projectNoteText(text, [credential])).not.toContain(item);
  }
  for (const { label, excerpt } of sources) {
    expect(label.length).toBeLessThanOrEqual(160);
    expect(excerpt.length).toBeLessThanOrEqual(1500);
  }
  expect(sources[0].excerpt).toContain('单列手续费');
});

it('masks the whole quoted credential and keeps the non-sensitive surrounding text', () => {
  const text =
    '核验 password="short phrase" 后继续\n授权 Bearer abc987\n路径 D:\\Private\\reports\\totals.md 已核对';
  const safe = projectNoteText(text);
  expect(safe).not.toMatch(/short phrase|abc987|Private|reports|totals\.md/);
  expect(safe).toContain('后继续');
  expect(safe).toContain('已核对');
});

it('requires unambiguous source IDs and keeps source order independent of storage order', async () => {
  const { snapshot, preview, verify } = await fixture();
  const review = preview('review');
  const acceptance = preview('acceptance');
  snapshot.evidence.push({ ...snapshot.evidence[0], id: 'review-other' });
  const ordered = projectNoteSources(snapshot);
  snapshot.evidence.reverse();
  expect(projectNoteSources(snapshot)).toEqual(ordered);
  snapshot.evidence.push({ ...snapshot.evidence[0], id: review.source.id });
  await expect(verify(review)).rejects.toThrow();
  snapshot.artifacts.push({ ...snapshot.artifacts[0], versionId: 'duplicate-current' });
  await expect(verify(acceptance)).rejects.toThrow();
});

it('keeps an accepted sibling available when a joint review goes stale', async () => {
  const { snapshot, writer, reviewer, artifact, dataRoot, preview, verify } = await fixture();
  await writeFile(join(snapshot.workspace.workPath, 'sibling.md'), 'another version');
  const sibling = await publishArtifact(dataRoot, snapshot.workspace.workPath, 'sibling.md', {
    commissionId: snapshot.commission.id,
    taskId: writer.id,
    name: '汇总表',
    mediaType: 'text/markdown',
    inputVersions: [],
  });
  snapshot.artifacts.push(sibling);
  writer.outputArtifactIds.push(sibling.id);
  reviewer.inputVersions.push(sibling.versionId);
  snapshot.evidence[0].artifactVersionIds.push(sibling.versionId);
  const review = preview('review');
  const acceptance = preview('acceptance');
  expect(acceptance.source.id).toBe(artifact.versionId);
  expect(await verify(review)).toEqual(review);
  const blob = blobPath(dataRoot, sibling.sha256);
  await chmod(blob, 0o644);
  await rm(blob);
  await expect(verify(review)).rejects.toThrow();
  expect(await verify(acceptance)).toEqual(acceptance);
  sibling.validity = 'stale';
  await expect(verify(review)).rejects.toThrow();
  expect(await verify(acceptance)).toEqual(acceptance);
});

it('rejects a changed revision, workspace, source identity, or original content outside the visible excerpt', async () => {
  const { snapshot, preview, verify } = await fixture();
  snapshot.commission.goal = '目标'.repeat(2000);
  const current = preview('commission');
  await expect(verify({ ...current, sourceHash: '0'.repeat(64) })).rejects.toThrow();
  await expect(
    verify({ ...current, source: { ...current.source, commissionId: 'other' } }),
  ).rejects.toThrow();
  await expect(
    verify({ ...current, source: { ...current.source, kind: 'review' } }),
  ).rejects.toThrow();
  snapshot.commission.goal += '新增约束';
  expect(preview('commission').excerpt).toEqual(current.excerpt);
  await expect(verify(current)).rejects.toThrow();
  const updated = preview('commission');
  snapshot.commission.revision++;
  await expect(verify(updated)).rejects.toThrow();
  expect(projectNoteSources(snapshot).some(({ source }) => source.kind === 'plan')).toBe(false);
  snapshot.workspace.id = 'other';
  expect(projectNoteSources(snapshot)).toEqual([]);
});

it('drops pending, rejected, expired, foreign and superseded plan changes', async () => {
  const { snapshot, preview, verify, writer } = await fixture();
  const original = preview('plan');
  const plan = snapshot.planAdjustments![0];
  snapshot.planAdjustments!.push(
    { ...plan, id: 'pending', status: 'proposed' },
    { ...plan, id: 'rejected', status: 'rejected' },
    { ...plan, id: 'expired', status: 'expired' },
    { ...plan, id: 'foreign', commissionId: 'other' },
  );
  expect(projectNoteSources(snapshot).filter(({ source }) => source.kind === 'plan')).toEqual([
    original,
  ]);
  const before = taskPlanState(writer);
  writer.title = '复核分项税费';
  snapshot.commission.planRevision = 2;
  snapshot.planAdjustments!.push({
    ...plan,
    id: 'new-decision',
    planRevision: 1,
    changes: [{ taskId: writer.id, before, after: taskPlanState(writer) }],
  });
  await expect(verify(original)).rejects.toThrow();
  expect(preview('plan').source.id).toBe('new-decision');
});

it('requires an independent passed review by a roster partner and a current, explicitly accepted version', async () => {
  const { snapshot, artifact, reviewer, preview, verify } = await fixture();
  const review = preview('review');
  const acceptance = preview('acceptance');
  snapshot.commission.acceptedArtifactIds = [];
  await expect(verify(acceptance)).rejects.toThrow();
  expect(await verify(review)).toEqual(review);
  snapshot.commission.acceptedArtifactIds = [artifact.id];
  for (const agentId of ['mori', 'user', 'other']) {
    reviewer.agentId = agentId;
    await expect(verify(review)).rejects.toThrow();
    await expect(verify(acceptance)).rejects.toThrow();
  }
  reviewer.agentId = 'luma';
  reviewer.dependencies = [];
  await expect(verify(review)).rejects.toThrow();
  reviewer.dependencies = ['writer'];
  snapshot.evidence[0].status = 'failed';
  await expect(verify(review)).rejects.toThrow();
  snapshot.evidence[0].status = 'passed';
  artifact.validity = 'stale';
  await expect(verify(review)).rejects.toThrow();
  await expect(verify(acceptance)).rejects.toThrow();
  artifact.validity = 'current';
  artifact.commissionId = 'foreign';
  await expect(verify(review)).rejects.toThrow();
  await expect(verify(acceptance)).rejects.toThrow();
});

it('binds the exact version metadata and verifies only cited immutable blobs at use time', async () => {
  const { snapshot, artifact, dataRoot, preview, verify } = await fixture();
  const review = preview('review');
  const acceptance = preview('acceptance');
  const blob = blobPath(dataRoot, artifact.sha256);
  snapshot.artifacts.push({
    ...artifact,
    id: 'unrelated',
    taskId: 'other',
    versionId: 'other',
    sha256: 'b'.repeat(64),
  });
  expect(await verify(review)).toEqual(review);
  expect(await verify(acceptance)).toEqual(acceptance);
  const digest = artifact.sha256;
  artifact.sha256 = 'c'.repeat(64);
  expect(preview('review').sourceHash).not.toEqual(review.sourceHash);
  expect(preview('acceptance').sourceHash).not.toEqual(acceptance.sourceHash);
  artifact.sha256 = digest;
  await chmod(blob, 0o644);
  await writeFile(blob, 'x'.repeat(artifact.size));
  await expect(verify(review)).rejects.toThrow();
  await expect(verify(acceptance)).rejects.toThrow();
  await rm(blob);
  await expect(verify(acceptance)).rejects.toThrow();
  expect(await verify(preview('commission'))).toBeDefined();
  expect(await verify(preview('plan'))).toBeDefined();
});
