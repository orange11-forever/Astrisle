import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  blobPath,
  publishArtifact,
  readArtifact,
  removeReadOnlyBlob,
} from '../../packages/artifacts/src/index';
import type { ProjectSnapshot, Task, Workspace } from '../../packages/contracts/src/index';
import { RuntimeStore } from '../../packages/persistence/src/index';
import {
  createTaskWorkspace,
  createWorkspaceStorage,
  gcWorkspaceData,
  integrateTaskWorkspace,
  readManifest,
} from '../../packages/workspace/src/index';
import { SafeApplyService } from '../../packages/workspace/src/apply';
import { GitDeliveryService } from '../../packages/workspace/src/git-delivery';

const cleanup: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function makeTempRoot(prefix: string): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeTask(id: string, commissionId: string, status: Task['status']): Task {
  return {
    id,
    commissionId,
    agentId: 'mori',
    title: `Task ${id}`,
    description: 'Do work',
    kind: 'implement',
    status,
    dependencies: [],
    criterionIds: [],
    inputVersions: [],
    outputArtifactIds: [],
    step: 'done',
    attempts: 1,
    createdAt: '2026-11-27T08:00:00.000Z',
    updatedAt: '2026-11-27T08:01:00.000Z',
  };
}

function makeSnapshot(
  workspace: Workspace,
  commissionId: string,
  status: ProjectSnapshot['commission']['status'],
  tasks: Task[],
  artifacts: ProjectSnapshot['artifacts'] = [],
): ProjectSnapshot {
  return {
    workspace,
    agents: [],
    tasks,
    artifacts,
    evidence: [],
    events: [],
    requests: [],
    lastSequence: 0,
    commission: {
      id: commissionId,
      workspaceId: workspace.id,
      title: `Commission ${commissionId}`,
      goal: 'Verify workspace perf and GC',
      status,
      criteria: [{ id: 'c1', description: 'Done' }],
      scope: {
        readRoots: [workspace.workPath],
        writeRoots: [workspace.workPath],
        allowProcess: false,
        allowNetwork: false,
        allowedHosts: [],
      },
      budget: { maxSteps: 20, maxMinutes: 5, maxRework: 2 },
      revision: 1,
      planningMode: 'auto',
      stepsUsed: 1,
      createdAt: '2026-11-27T08:00:00.000Z',
      updatedAt: '2026-11-27T08:05:00.000Z',
      acceptedArtifactIds: artifacts.map((a) => a.id),
      summary: 'Summary',
    },
  };
}

describe('workspace performance, safe-apply scalability, and GC', () => {
  it('imports a workspace containing junctioned/symlinked .venv and node_modules while still rejecting non-excluded links', async () => {
    const root = await makeTempRoot('astrisle-ws-excluded-');
    const source = join(root, 'source');
    const external = join(root, 'external-target');
    const dataRoot = join(root, 'data');
    await mkdir(join(source, 'src'), { recursive: true });
    await mkdir(join(source, 'target'), { recursive: true });
    await mkdir(join(source, 'coverage'), { recursive: true });
    await mkdir(join(source, '.astrisle-dev'), { recursive: true });
    await mkdir(external, { recursive: true });
    await writeFile(join(external, 'secret.txt'), 'outside');
    await writeFile(join(source, 'src', 'app.ts'), 'export const ok = true;\n');
    await writeFile(join(source, 'target', 'build.bin'), 'ignored');
    await writeFile(join(source, 'coverage', 'lcov.info'), 'ignored');
    await writeFile(join(source, '.astrisle-dev', 'state.sqlite'), 'ignored');

    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(external, join(source, '.venv'), linkType);
    await symlink(external, join(source, 'node_modules'), linkType);

    const workspace = await createWorkspaceStorage(
      { name: 'LinkedExclusions', sourcePath: source },
      dataRoot,
    );
    expect(await readFile(join(workspace.workPath, 'src', 'app.ts'), 'utf8')).toBe(
      'export const ok = true;\n',
    );
    expect(existsSync(join(workspace.workPath, '.venv'))).toBe(false);
    expect(existsSync(join(workspace.workPath, 'node_modules'))).toBe(false);
    expect(existsSync(join(workspace.workPath, 'target'))).toBe(false);
    expect(existsSync(join(workspace.workPath, 'coverage'))).toBe(false);
    expect(existsSync(join(workspace.workPath, '.astrisle-dev'))).toBe(false);

    const baseline = await readManifest(join(workspace.workPath, '..', 'baseline.json'));
    expect(baseline.excluded).toEqual(
      expect.arrayContaining(['.venv', 'node_modules', 'target', 'coverage', '.astrisle-dev']),
    );
    expect(Object.keys(baseline.files)).toEqual(['src/app.ts']);

    // Non-excluded junction/symlink must still be rejected!
    await symlink(external, join(source, 'linked-src'), linkType);
    await expect(
      createWorkspaceStorage({ name: 'ShouldFail', sourcePath: source }, join(root, 'data2')),
    ).rejects.toThrow(/Symbolic links|junctions|Reparsed/);
  });

  it('copies nested trees concurrently with single-pass integrity checks and integrates small deltas accurately', async () => {
    const root = await makeTempRoot('astrisle-ws-copy-');
    const source = join(root, 'source');
    const dataRoot = join(root, 'data');
    await mkdir(source, { recursive: true });

    const expectedFiles: Array<[string, string]> = [];
    for (let dirIndex = 0; dirIndex < 4; dirIndex++) {
      const sub = join(source, `pkg-${dirIndex}`, 'nested');
      await mkdir(sub, { recursive: true });
      for (let fileIndex = 0; fileIndex < 10; fileIndex++) {
        const rel = `pkg-${dirIndex}/nested/file-${fileIndex}.txt`;
        const content = `content-${dirIndex}-${fileIndex}\n`;
        await writeFile(join(source, rel), content);
        expectedFiles.push([rel, content]);
      }
    }

    const workspace = await createWorkspaceStorage(
      { name: 'ManyFiles', sourcePath: source },
      dataRoot,
    );
    for (const [rel, content] of expectedFiles) {
      expect(await readFile(join(workspace.workPath, rel), 'utf8')).toBe(content);
    }

    const taskWork = await createTaskWorkspace(workspace, 'task-delta');
    await writeFile(join(taskWork, 'pkg-0/nested/file-0.txt'), 'updated-0-0\n');
    await writeFile(join(taskWork, 'pkg-3/nested/brand-new.txt'), 'brand-new\n');
    await rm(join(taskWork, 'pkg-2/nested/file-9.txt'));

    const integrated = await integrateTaskWorkspace(workspace, taskWork);
    expect(integrated).toEqual({
      ok: true,
      conflicts: [],
      files: ['pkg-0/nested/file-0.txt', 'pkg-2/nested/file-9.txt', 'pkg-3/nested/brand-new.txt'],
    });
    expect(await readFile(join(workspace.workPath, 'pkg-0/nested/file-0.txt'), 'utf8')).toBe(
      'updated-0-0\n',
    );
    expect(await readFile(join(workspace.workPath, 'pkg-3/nested/brand-new.txt'), 'utf8')).toBe(
      'brand-new\n',
    );
    expect(existsSync(join(workspace.workPath, 'pkg-2/nested/file-9.txt'))).toBe(false);
  });

  it('avoids N+1 DB reads in SafeApplyService.list() while preserving corrupt-row handling', async () => {
    const root = await makeTempRoot('astrisle-apply-list-');
    const source = join(root, 'source');
    const dataRoot = join(root, 'data');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'a.txt'), 'before');
    const workspace = await createWorkspaceStorage(
      { name: 'ApplyList', sourcePath: source },
      dataRoot,
    );
    const store = new RuntimeStore(dataRoot);
    cleanup.push(() => store.close());
    store.addWorkspace(workspace);
    const snap = makeSnapshot(workspace, 'comm-apply-list', 'accepted', []);
    store.save(snap);

    for (let i = 0; i < 5; i++) {
      const opId = `00000000-0000-4000-8000-00000000000${i}`;
      const summary = {
        operationId: opId,
        workspaceId: workspace.id,
        commissionId: snap.commission.id,
        sourcePath: workspace.sourcePath,
        status: 'applied',
        createdAt: '2026-11-27T08:00:00.000Z',
        updatedAt: '2026-11-27T08:01:00.000Z',
        message: `Applied #${i}`,
        files: [],
        conflicts: [],
        canRollback: true,
      };
      store.putApplyOperation(
        {
          id: opId,
          workspaceId: workspace.id,
          commissionId: snap.commission.id,
          state: 'applied',
          data: { version: 1, operationId: opId, hugeBlob: 'x'.repeat(32_000) },
          summary,
        },
        summary,
      );
    }
    // Also insert one corrupt row without summary
    const corruptId = '99999999-9999-4999-8999-999999999999';
    store.putApplyOperation({
      id: corruptId,
      workspaceId: workspace.id,
      commissionId: snap.commission.id,
      state: 'applied',
      data: { broken: true },
    });

    const service = new SafeApplyService({ dataRoot, store });
    const spySingleLoad = vi.spyOn(store, 'applyOperation');
    const spySummaries = vi.spyOn(store, 'applyOperationSummaries');
    const spyWorkspaces = vi.spyOn(store, 'workspaces');

    const ops = service.list(workspace.id);
    expect(ops).toHaveLength(6);
    expect(ops[0]!.operationId).toBe(corruptId);
    expect(ops[0]!.status).toBe('unknown');
    expect(ops.slice(1).every((op) => op.status === 'applied' && op.canRollback)).toBe(true);
    expect(spySingleLoad).toHaveBeenCalledTimes(0);
    expect(spySummaries).toHaveBeenCalledTimes(1);
    expect(spyWorkspaces).toHaveBeenCalledTimes(1);
  });

  it('cleans up apply-operations/<operationId> directory when prepare() fails mid-way', async () => {
    const root = await makeTempRoot('astrisle-apply-cleanup-');
    const source = join(root, 'source');
    const dataRoot = join(root, 'data');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'a.txt'), 'before-a');
    await writeFile(join(source, 'b.txt'), 'before-b');
    const workspace = await createWorkspaceStorage(
      { name: 'ApplyCleanup', sourcePath: source },
      dataRoot,
    );
    await writeFile(join(workspace.workPath, 'a.txt'), 'after-a');
    await writeFile(join(workspace.workPath, 'b.txt'), 'after-b');

    const artA = await publishArtifact(dataRoot, workspace.workPath, 'a.txt', {
      commissionId: 'comm-clean',
      taskId: 'author',
      name: 'a.txt',
      mediaType: 'text/plain',
      inputVersions: [],
    });
    const artB = await publishArtifact(dataRoot, workspace.workPath, 'b.txt', {
      commissionId: 'comm-clean',
      taskId: 'author',
      name: 'b.txt',
      mediaType: 'text/plain',
      inputVersions: [],
    });
    // Remove artB's blob so prepare() writes candidates/0.bin for a.txt and then throws reading artB
    expect(await removeReadOnlyBlob(blobPath(dataRoot, artB.sha256))).toBe(true);

    const snap = makeSnapshot(workspace, 'comm-clean', 'accepted', [], [artA, artB]);
    snap.evidence = [artA, artB].map((a) => ({
      id: `rev-${a.id}`,
      kind: 'review',
      summary: 'ok',
      detail: '{}',
      status: 'passed',
      artifactVersionIds: [a.versionId],
      createdAt: '2026-11-27T08:01:00.000Z',
    }));

    const store = new RuntimeStore(dataRoot);
    cleanup.push(() => store.close());
    store.addWorkspace(workspace);
    store.save(snap);

    const fakeHelper = join(root, 'fake-safe-apply.exe');
    await writeFile(fakeHelper, 'stub');
    const service = new SafeApplyService({ dataRoot, store, helperPath: fakeHelper });

    const preview = await service.prepare(snap);
    expect(preview.supported).toBe(false);

    const applyOpsDir = join(dataRoot, 'apply-operations');
    const leftovers = existsSync(applyOpsDir) ? await readdir(applyOpsDir) : [];
    expect(leftovers).toEqual([]);
  });

  it('gcWorkspaceData removes terminal task worktrees, expired unapplied apply dirs, and unreferenced read-only blobs while keeping live data', async () => {
    const root = await makeTempRoot('astrisle-gc-');
    const source = join(root, 'source');
    const dataRoot = join(root, 'data');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'seed.txt'), 'seed');

    const workspace = await createWorkspaceStorage(
      { name: 'GcIsland', sourcePath: source },
      dataRoot,
    );
    const activeTaskPath = await createTaskWorkspace(workspace, 'task-running');
    const pinnedTaskPath = await createTaskWorkspace(workspace, 'task-pinned');
    const passedTaskPath = await createTaskWorkspace(workspace, 'task-passed');
    const failedTaskPath = await createTaskWorkspace(workspace, 'task-failed');

    // Publish referenced and unreferenced read-only blobs
    await writeFile(join(activeTaskPath, 'keep.txt'), 'referenced-artifact-content');
    const referencedArt = await publishArtifact(dataRoot, activeTaskPath, 'keep.txt', {
      commissionId: 'comm-active',
      taskId: 'task-running',
      name: 'keep.txt',
      mediaType: 'text/plain',
      inputVersions: [],
    });
    // Dedup publish of identical bytes should verify existing blob and succeed
    const dedupArt = await publishArtifact(dataRoot, activeTaskPath, 'keep.txt', {
      commissionId: 'comm-active',
      taskId: 'task-running',
      name: 'keep.txt',
      mediaType: 'text/plain',
      inputVersions: [],
    });
    expect(dedupArt.sha256).toBe(referencedArt.sha256);

    await writeFile(join(passedTaskPath, 'orphan.txt'), 'unreferenced-orphan-content');
    const orphanArt = await publishArtifact(dataRoot, passedTaskPath, 'orphan.txt', {
      commissionId: 'comm-active',
      taskId: 'task-passed',
      name: 'orphan.txt',
      mediaType: 'text/plain',
      inputVersions: [],
    });

    const store = new RuntimeStore(dataRoot);
    cleanup.push(() => store.close());
    store.addWorkspace(workspace);
    const snap = makeSnapshot(
      workspace,
      'comm-active',
      'active',
      [
        makeTask('task-running', 'comm-active', 'running'),
        makeTask('task-passed', 'comm-active', 'passed'),
        makeTask('task-failed', 'comm-active', 'failed'),
      ],
      [referencedArt],
    );
    store.save(snap);

    // Create apply-operations dirs: expired prepared, fresh prepared, applied (with native plan), and orphan
    const expiredOpId = '11111111-1111-4111-8111-111111111111';
    const freshOpId = '22222222-2222-4222-8222-222222222222';
    const appliedOpId = '33333333-3333-4333-8333-333333333333';
    const orphanOpId = '44444444-4444-4444-8444-444444444444';

    for (const id of [expiredOpId, freshOpId, appliedOpId, orphanOpId]) {
      await mkdir(join(dataRoot, 'apply-operations', id, 'candidates'), { recursive: true });
      await writeFile(join(dataRoot, 'apply-operations', id, 'candidates', '0.bin'), 'candidate');
    }
    await writeFile(join(dataRoot, 'apply-operations', appliedOpId, 'native-plan.json'), '{}');

    store.putApplyOperation({
      id: expiredOpId,
      workspaceId: workspace.id,
      commissionId: snap.commission.id,
      state: 'prepared',
      data: { expiresAt: new Date(Date.now() - 60_000).toISOString() },
    });
    store.putApplyOperation({
      id: freshOpId,
      workspaceId: workspace.id,
      commissionId: snap.commission.id,
      state: 'prepared',
      data: { expiresAt: new Date(Date.now() + 300_000).toISOString() },
    });
    store.putApplyOperation({
      id: appliedOpId,
      workspaceId: workspace.id,
      commissionId: snap.commission.id,
      state: 'applied',
      data: { expiresAt: new Date(Date.now() - 60_000).toISOString() },
    });

    const gcResult = await gcWorkspaceData({
      dataRoot,
      store,
      activeTaskIds: new Set(['task-pinned']),
    });
    expect(gcResult).toEqual({
      removedTaskDirs: 2,
      removedBlobs: 1,
      removedApplyDirs: 2,
    });

    // Preserved task dirs
    expect(existsSync(activeTaskPath)).toBe(true);
    expect(existsSync(pinnedTaskPath)).toBe(true);
    // Removed terminal task dirs
    expect(existsSync(passedTaskPath)).toBe(false);
    expect(existsSync(failedTaskPath)).toBe(false);

    // Preserved vs removed apply-operations dirs
    expect(existsSync(join(dataRoot, 'apply-operations', freshOpId))).toBe(true);
    expect(existsSync(join(dataRoot, 'apply-operations', appliedOpId))).toBe(true);
    expect(existsSync(join(dataRoot, 'apply-operations', expiredOpId))).toBe(false);
    expect(existsSync(join(dataRoot, 'apply-operations', orphanOpId))).toBe(false);

    // Preserved referenced blob vs removed unreferenced read-only blob
    expect(existsSync(blobPath(dataRoot, referencedArt.sha256))).toBe(true);
    expect((await readArtifact(dataRoot, referencedArt)).toString('utf8')).toBe(
      'referenced-artifact-content',
    );
    expect(existsSync(blobPath(dataRoot, orphanArt.sha256))).toBe(false);
  });

  it('matches committed CRLF git blobs against LF checkout baselines in GitDeliveryService', async () => {
    const root = await makeTempRoot('astrisle-git-crlf-');
    const source = join(root, 'source');
    const dataRoot = join(root, 'data');
    const remote = join(root, 'remote.git');
    await mkdir(source, { recursive: true });
    const runGit = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-C', cwd, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

    runGit(root, 'init', '--bare', '--initial-branch=main', remote);
    runGit(source, 'init', '--initial-branch=main');
    runGit(source, 'config', 'user.name', 'Fixture');
    runGit(source, 'config', 'user.email', 'fixture@example.invalid');
    runGit(source, 'config', 'core.autocrlf', 'false');
    runGit(source, 'remote', 'add', 'origin', remote);
    // Commit a blob with CRLF directly into Git object store
    await writeFile(join(source, 'crlf-blob.txt'), 'line1\r\nline2\r\n');
    runGit(source, 'add', 'crlf-blob.txt');
    runGit(source, 'commit', '-m', 'Commit CRLF blob');
    runGit(source, 'push', 'origin', 'main');
    // Simulate a working tree checkout with LF line endings before workspace import
    await writeFile(join(source, 'crlf-blob.txt'), 'line1\nline2\n');

    const workspace = await createWorkspaceStorage(
      { name: 'CrlfToLf', sourcePath: source },
      dataRoot,
    );
    await writeFile(join(workspace.workPath, 'crlf-blob.txt'), 'line1\nupdated\n');
    const artifact = await publishArtifact(dataRoot, workspace.workPath, 'crlf-blob.txt', {
      commissionId: 'comm-crlf',
      taskId: 'author',
      name: 'crlf-blob.txt',
      mediaType: 'text/plain',
      inputVersions: [],
    });
    const snap = makeSnapshot(workspace, 'comm-crlf', 'accepted', [], [artifact]);
    snap.evidence = [
      {
        id: 'rev-1',
        kind: 'review',
        summary: 'Passed',
        detail: '{}',
        status: 'passed',
        artifactVersionIds: [artifact.versionId],
        createdAt: '2026-11-27T08:01:00.000Z',
      },
    ];

    const service = new GitDeliveryService(dataRoot, { localRemoteRoot: root });
    const preview = await service.prepare(snap);
    expect(preview.changes).toHaveLength(1);
    expect(preview.changes[0]!.path).toBe('crlf-blob.txt');
    const receipt = await service.publish(snap, preview.operationId);
    expect(receipt.status).toBe('published');
  });
});
