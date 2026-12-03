import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type {
  NewWorkspaceInput,
  Workspace,
  ApplyPreview,
  ApplyChange,
  CommandResult,
} from '../../contracts/src/index';
import type { RuntimeStore } from '../../persistence/src/index';
import { removeReadOnlyBlob } from '../../artifacts/src/index';
import { ToolError, assertPlainPath, contained, validatePath } from '../../executor/src/path-guard';

export type Manifest = {
  schemaVersion: 1;
  files: Record<string, string>;
  excluded: string[];
  createdAt: string;
  workspaceId: string;
};
export { scan as scanWorkspaceManifest, changes as manifestChanges, readManifest };
const excluded = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.next',
  '.cache',
  'dist',
  'build',
  'target',
  'out',
  '.turbo',
  '.nuxt',
  'coverage',
  '.pnpm-store',
  '.astrisle-dev',
]);
const locks = new Map<string, Promise<unknown>>();
const previews = new Map<string, ApplyPreview>();
const MAX_FILES = 20000,
  MAX_FILE = 32 * 1024 * 1024,
  MAX_TOTAL = 256 * 1024 * 1024,
  COPY_CONCURRENCY = 16;
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const metaRoot = (workspace: Workspace) => path.dirname(workspace.workPath);

async function assertPlainChildDirectory(full: string): Promise<void> {
  const st = await fs.lstat(full);
  if (st.isSymbolicLink())
    throw new ToolError('PATH_DENIED', 'Symbolic links and junctions are not supported');
  if (!st.isDirectory()) throw new Error(`Unsupported filesystem entry: ${full}`);
  const canonical = await fs.realpath(full);
  if (path.relative(full, canonical) !== '')
    throw new ToolError('PATH_DENIED', 'Reparsed path is not supported');
}

async function runBounded<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  let hasError = false;
  let firstErrorIndex = Number.POSITIVE_INFINITY;
  let firstErrorValue: unknown;
  const workerCount = Math.min(concurrency, items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (!hasError) {
      const index = nextIndex++;
      if (index >= items.length) break;
      try {
        await worker(items[index]!, index);
      } catch (error) {
        if (!hasError || index < firstErrorIndex) {
          hasError = true;
          firstErrorIndex = index;
          firstErrorValue = error;
        }
        break;
      }
    }
  });
  await Promise.allSettled(runners);
  if (hasError) throw firstErrorValue;
}

async function scan(root: string, workspaceId: string): Promise<Manifest> {
  await assertPlainPath(root);
  const files: Record<string, string> = {},
    omitted: string[] = [];
  let total = 0;
  let fileCount = 0;
  async function visit(directory: string) {
    for (const entry of (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = path.join(directory, entry.name),
        relative = path.relative(root, full).split(path.sep).join('/');
      if (excluded.has(entry.name)) {
        omitted.push(relative);
        continue;
      }
      validatePath(relative);
      const st = await fs.lstat(full);
      if (st.isSymbolicLink())
        throw new ToolError('PATH_DENIED', 'Symbolic links and junctions are not supported');
      if (st.isDirectory()) {
        const canonical = await fs.realpath(full);
        if (path.relative(full, canonical) !== '')
          throw new ToolError('PATH_DENIED', 'Reparsed path is not supported');
        await visit(full);
      } else if (st.isFile()) {
        total += st.size;
        if (st.size > MAX_FILE || total > MAX_TOTAL || fileCount >= MAX_FILES)
          throw new Error('Workspace import exceeds the supported size limit');
        files[relative] = hash(await fs.readFile(full));
        fileCount += 1;
      } else throw new Error(`Unsupported filesystem entry: ${relative}`);
    }
  }
  await visit(root);
  return {
    schemaVersion: 1,
    files,
    excluded: omitted,
    workspaceId,
    createdAt: new Date().toISOString(),
  };
}
async function readManifest(file: string): Promise<Manifest> {
  return JSON.parse(await fs.readFile(file, 'utf8')) as Manifest;
}
async function copyFiles(source: string, target: string, manifest: Manifest) {
  await assertPlainPath(source);
  await assertPlainPath(target, true);
  const entries = Object.entries(manifest.files);
  const relDirs = new Set<string>();
  for (const [relative] of entries) {
    validatePath(relative);
    let dir = path.posix.dirname(relative);
    while (dir && dir !== '.') {
      if (relDirs.has(dir)) break;
      relDirs.add(dir);
      dir = path.posix.dirname(dir);
    }
  }
  for (const dir of [...relDirs].sort()) {
    await assertPlainChildDirectory(path.join(source, dir));
    const targetDir = path.join(target, dir);
    await fs.mkdir(targetDir, { recursive: true });
    await assertPlainChildDirectory(targetDir);
  }
  await runBounded(entries, COPY_CONCURRENCY, async ([relative, expected]) => {
    const from = path.join(source, relative),
      to = path.join(target, relative);
    const fromStat = await fs.lstat(from);
    if (fromStat.isSymbolicLink())
      throw new ToolError('PATH_DENIED', 'Symbolic links and junctions are not supported');
    if (!fromStat.isFile()) throw new Error(`Unsupported filesystem entry: ${relative}`);
    const bytes = await fs.readFile(from);
    if (hash(bytes) !== expected) throw new Error(`Source changed during copy: ${relative}`);
    await fs.writeFile(to, bytes, { flag: 'wx' });
  });
}
async function hashWorkspacePaths(
  root: string,
  relativePaths: readonly string[],
): Promise<Record<string, string | undefined>> {
  const result: Record<string, string | undefined> = {};
  if (relativePaths.length === 0) return result;
  await assertPlainPath(root);
  for (const relative of relativePaths) {
    validatePath(relative);
    const full = path.join(root, relative);
    await assertPlainPath(full);
    let st;
    try {
      st = await fs.lstat(full);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        result[relative] = undefined;
        continue;
      }
      throw error;
    }
    if (st.isSymbolicLink())
      throw new ToolError('PATH_DENIED', 'Symbolic links and junctions are not supported');
    if (st.isDirectory()) {
      result[relative] = undefined;
      continue;
    }
    if (!st.isFile()) throw new Error(`Unsupported filesystem entry: ${relative}`);
    if (st.size > MAX_FILE) throw new Error('Workspace import exceeds the supported size limit');
    result[relative] = hash(await fs.readFile(full));
  }
  return result;
}
function changes(base: Manifest, next: Manifest): ApplyChange[] {
  return [...new Set([...Object.keys(base.files), ...Object.keys(next.files)])]
    .sort()
    .filter((p) => base.files[p] !== next.files[p])
    .map((p) => ({
      path: p,
      action: !base.files[p] ? 'create' : !next.files[p] ? 'delete' : 'modify',
      beforeHash: base.files[p],
      afterHash: next.files[p],
    }));
}
async function exclusive<T>(id: string, action: () => Promise<T>): Promise<T> {
  const preceding = locks.get(id) || Promise.resolve();
  const current = preceding.catch(() => {}).then(action);
  locks.set(id, current);
  try {
    return await current;
  } finally {
    if (locks.get(id) === current) locks.delete(id);
  }
}

export async function createWorkspaceStorage(
  input: NewWorkspaceInput,
  dataRoot: string,
): Promise<Workspace> {
  if (!input.name?.trim() || input.name.length > 200)
    throw new Error('A workspace name of 1–200 characters is required');
  const id = randomUUID(),
    root = path.resolve(dataRoot, 'workspaces', id),
    workPath = path.join(root, 'work');
  const sourcePath = input.sourcePath ? path.resolve(input.sourcePath) : '';
  if (sourcePath) {
    validatePath(input.sourcePath!);
    await assertPlainPath(sourcePath);
    if (!(await fs.stat(sourcePath)).isDirectory())
      throw new Error('Import source must be a directory');
    if (contained(sourcePath, root))
      throw new Error('Data directory must not be inside the import source');
  }
  await assertPlainPath(root, true);
  await fs.mkdir(workPath, { recursive: true });
  try {
    const baseline = sourcePath
      ? await scan(sourcePath, id)
      : {
          schemaVersion: 1 as const,
          files: {},
          excluded: [],
          workspaceId: id,
          createdAt: new Date().toISOString(),
        };
    if (sourcePath) await copyFiles(sourcePath, workPath, baseline);
    await fs.writeFile(path.join(root, 'baseline.json'), JSON.stringify(baseline, null, 2), {
      flag: 'wx',
    });
    return {
      id,
      name: input.name.trim(),
      sourcePath,
      workPath,
      createdAt: new Date().toISOString(),
    };
  } catch (e) {
    await fs.rm(root, { recursive: true, force: true });
    throw e;
  }
}

export async function createTaskWorkspace(workspace: Workspace, taskId: string): Promise<string> {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(taskId)) throw new Error('Invalid task ID');
  return exclusive(workspace.id, async () => {
    const root = path.join(metaRoot(workspace), 'tasks', taskId),
      work = path.join(root, 'work');
    await assertPlainPath(root, true);
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(work); // a repeated ID must never reuse a dirty task directory
    const baseline = await scan(workspace.workPath, workspace.id);
    await copyFiles(workspace.workPath, work, baseline);
    await fs.writeFile(path.join(root, 'baseline.json'), JSON.stringify(baseline), { flag: 'wx' });
    return work;
  });
}

/** Read-only inventory. Integration can require this exact inventory under its own lock. */
export async function previewTaskWorkspaceChanges(
  workspace: Workspace,
  taskPath: string,
): Promise<ApplyChange[]> {
  return exclusive(workspace.id, async () => {
    const full = path.resolve(taskPath),
      tasks = path.join(metaRoot(workspace), 'tasks');
    if (
      !contained(tasks, full) ||
      path.basename(full) !== 'work' ||
      path.dirname(path.dirname(full)) !== tasks
    )
      throw new Error('Task path is not managed by this workspace');
    await assertPlainPath(full);
    const base = await readManifest(path.join(path.dirname(full), 'baseline.json'));
    if (base.workspaceId !== workspace.id)
      throw new Error('Task baseline belongs to another workspace');
    return changes(base, await scan(full, workspace.id));
  });
}

export async function integrateTaskWorkspace(
  workspace: Workspace,
  taskPath: string,
  expectedChanges?: ApplyChange[],
): Promise<{ ok: boolean; conflicts: string[]; files: string[] }> {
  return exclusive(workspace.id, async () => {
    const full = path.resolve(taskPath),
      tasks = path.join(metaRoot(workspace), 'tasks');
    if (
      !contained(tasks, full) ||
      path.basename(full) !== 'work' ||
      path.dirname(path.dirname(full)) !== tasks
    )
      throw new Error('Task path is not managed by this workspace');
    await assertPlainPath(full);
    const base = await readManifest(path.join(path.dirname(full), 'baseline.json'));
    if (base.workspaceId !== workspace.id)
      throw new Error('Task baseline belongs to another workspace');
    const next = await scan(full, workspace.id),
      delta = changes(base, next);
    if (expectedChanges && JSON.stringify(delta) !== JSON.stringify(expectedChanges))
      return {
        ok: false,
        conflicts: ['Task change inventory changed after publication validation'],
        files: [],
      };
    if (delta.length === 0) return { ok: true, conflicts: [], files: [] };
    const deltaPaths = delta.map((c) => c.path);
    const currentFiles = await hashWorkspacePaths(workspace.workPath, deltaPaths);
    const conflicts = delta
      .filter(
        (c) =>
          currentFiles[c.path] !== base.files[c.path] &&
          currentFiles[c.path] !== next.files[c.path],
      )
      .map((c) => c.path);
    if (conflicts.length) return { ok: false, conflicts, files: [] };
    // Stage every changed candidate before touching the managed integration tree.
    const staged = new Map<string, Buffer>();
    for (const change of delta)
      if (change.action !== 'delete') {
        const input = path.join(full, change.path);
        await assertPlainPath(input);
        const bytes = await fs.readFile(input);
        if (hash(bytes) !== next.files[change.path])
          throw new Error('Task changed during integration');
        staged.set(change.path, bytes);
      }
    const recheckedFiles = await hashWorkspacePaths(workspace.workPath, deltaPaths);
    const raced = delta
      .filter((c) => recheckedFiles[c.path] !== currentFiles[c.path])
      .map((c) => c.path);
    if (raced.length) return { ok: false, conflicts: raced, files: [] };
    for (const change of delta) {
      if (currentFiles[change.path] === next.files[change.path]) continue;
      const output = path.join(workspace.workPath, change.path);
      await assertPlainPath(output, true);
      if (change.action === 'delete') await fs.unlink(output);
      else {
        await fs.mkdir(path.dirname(output), { recursive: true });
        await assertPlainPath(output, true);
        await fs.writeFile(output, staged.get(change.path)!);
      }
    }
    return { ok: true, conflicts: [], files: delta.map((c) => c.path) };
  });
}

const TERMINAL_COMMISSION_STATUSES = new Set(['accepted', 'cancelled', 'failed']);
const TERMINAL_TASK_STATUSES = new Set(['passed', 'failed', 'cancelled']);
const NATIVE_APPLY_SENTINELS = ['native-plan.json', 'native-journal.ndjson', 'native-lock'];

async function hasNativeApplyState(operationDir: string): Promise<boolean> {
  for (const name of NATIVE_APPLY_SENTINELS) {
    const exists = await fs
      .lstat(path.join(operationDir, name))
      .then(() => true)
      .catch(() => false);
    if (exists) return true;
  }
  return false;
}

export async function gcWorkspaceData(options: {
  dataRoot: string;
  store: RuntimeStore;
  activeTaskIds?: ReadonlySet<string>;
}): Promise<{ removedTaskDirs: number; removedBlobs: number; removedApplyDirs: number }> {
  const { dataRoot, store } = options;
  const activeTasks = new Set<string>(options.activeTaskIds ?? []);
  const referencedBlobs = new Set<string>();

  for (const snapshot of store.projects()) {
    for (const artifact of snapshot.artifacts) {
      if (/^[a-f0-9]{64}$/.test(artifact.sha256)) {
        referencedBlobs.add(artifact.sha256);
      }
    }
    if (!TERMINAL_COMMISSION_STATUSES.has(snapshot.commission.status)) {
      for (const task of snapshot.tasks) {
        if (!TERMINAL_TASK_STATUSES.has(task.status)) {
          activeTasks.add(task.id);
        }
      }
    }
  }

  let removedTaskDirs = 0;
  const workspacesRoot = path.join(dataRoot, 'workspaces');
  const workspaceEntries = await fs
    .readdir(workspacesRoot, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? [] : Promise.reject(error),
    );
  for (const wsEntry of workspaceEntries) {
    if (!wsEntry.isDirectory()) continue;
    const tasksRoot = path.join(workspacesRoot, wsEntry.name, 'tasks');
    const taskEntries = await fs
      .readdir(tasksRoot, { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) =>
        error.code === 'ENOENT' ? [] : Promise.reject(error),
      );
    for (const taskEntry of taskEntries) {
      if (!taskEntry.isDirectory() || activeTasks.has(taskEntry.name)) continue;
      await fs.rm(path.join(tasksRoot, taskEntry.name), { recursive: true, force: true });
      removedTaskDirs += 1;
    }
  }

  let removedApplyDirs = 0;
  const applyOpsRoot = path.join(dataRoot, 'apply-operations');
  const applyEntries = await fs
    .readdir(applyOpsRoot, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? [] : Promise.reject(error),
    );
  if (applyEntries.length > 0) {
    const applyMap = new Map(store.applyOperationSummaries().map((row) => [row.id, row]));
    const nowMs = Date.now();
    for (const opEntry of applyEntries) {
      if (!opEntry.isDirectory()) continue;
      const opDir = path.join(applyOpsRoot, opEntry.name);
      if (await hasNativeApplyState(opDir)) continue;
      const row = applyMap.get(opEntry.name);
      let shouldRemove = false;
      if (!row) {
        shouldRemove = true;
      } else if (row.state === 'prepared') {
        const full = store.applyOperation(row.id);
        const plan = full?.data as { expiresAt?: unknown } | null | undefined;
        const expiresAt = typeof plan?.expiresAt === 'string' ? Date.parse(plan.expiresAt) : NaN;
        if (Number.isFinite(expiresAt) && expiresAt < nowMs) {
          shouldRemove = true;
        }
      }
      if (shouldRemove) {
        await fs.rm(opDir, { recursive: true, force: true });
        removedApplyDirs += 1;
      }
    }
  }

  let removedBlobs = 0;
  const blobsRoot = path.join(dataRoot, 'blobs');
  const shardEntries = await fs
    .readdir(blobsRoot, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? [] : Promise.reject(error),
    );
  for (const shardEntry of shardEntries) {
    if (!shardEntry.isDirectory() || !/^[a-f0-9]{2}$/.test(shardEntry.name)) continue;
    const shardDir = path.join(blobsRoot, shardEntry.name);
    const blobEntries = await fs
      .readdir(shardDir, { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) =>
        error.code === 'ENOENT' ? [] : Promise.reject(error),
      );
    for (const blobEntry of blobEntries) {
      if (!blobEntry.isFile()) continue;
      if (!/^[a-f0-9]{64}$/.test(blobEntry.name) || referencedBlobs.has(blobEntry.name)) continue;
      if (await removeReadOnlyBlob(path.join(shardDir, blobEntry.name))) {
        removedBlobs += 1;
      }
    }
    await fs.rmdir(shardDir).catch(() => {});
  }

  return { removedTaskDirs, removedBlobs, removedApplyDirs };
}

export async function exportWorkspace(workspace: Workspace, destination: string): Promise<void> {
  validatePath(destination);
  const target = path.resolve(destination);
  await assertPlainPath(target, true);
  if (contained(workspace.workPath, target) || contained(target, workspace.workPath))
    throw new Error('Export destination overlaps the managed workspace');
  // Exclusive directory creation protects existing user files, including empty directories.
  await fs.mkdir(target);
  const manifest = await scan(workspace.workPath, workspace.id);
  await copyFiles(workspace.workPath, target, manifest);
}

export async function prepareWorkspaceApply(workspace: Workspace): Promise<ApplyPreview> {
  const baseline = await readManifest(path.join(metaRoot(workspace), 'baseline.json')),
    candidate = await scan(workspace.workPath, workspace.id);
  let conflicts: string[] = [];
  if (workspace.sourcePath) {
    const current = await scan(workspace.sourcePath, workspace.id);
    conflicts = changes(baseline, candidate)
      .filter((c) => current.files[c.path] !== baseline.files[c.path])
      .map((c) => c.path);
  }
  const preview: ApplyPreview = {
    operationId: randomUUID(),
    changes: changes(baseline, candidate),
    conflicts,
    supported: false,
    reason:
      'Windows locked-write helper has not passed concurrent external-write and crash-recovery verification. Export to a new directory is available; the original project is untouched.',
  };
  previews.set(preview.operationId, preview);
  return preview;
}
export async function applyWorkspace(operationId: string): Promise<CommandResult> {
  const preview = previews.get(operationId);
  return {
    ok: false,
    code: preview ? 'SAFE_APPLY_UNAVAILABLE' : 'UNKNOWN_OPERATION',
    message: preview?.reason || 'Unknown or expired apply preview; prepare a new preview.',
  };
}
