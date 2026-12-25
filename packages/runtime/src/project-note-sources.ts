import { createHash } from 'node:crypto';
import { blobPath, MAX_ARTIFACT_BYTES, readVersionBytes } from '../../artifacts/src/index';
import {
  findArtifactVersion,
  identifier,
  type Artifact,
  type ProjectNoteSource,
  type ProjectNoteSourcePreview,
  type ProjectSnapshot,
} from '../../contracts/src/index';
import { taskPlanState } from '../../domain/src/plan-adjustment';
import { assertPlainPath } from '../../executor/src/path-guard';
import { dependencyArtifacts } from './artifact-outputs';
import { canonical, redactString } from './runtime-helpers';

const hidden = '[已隐藏]';

/** Apply the same filter to outgoing notes, draft text and excerpts before any truncation. */
export function projectNoteText(text: string, extraSecrets: readonly string[] = []): string {
  const secrets = [...new Set(extraSecrets.filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const secret of secrets) text = text.replaceAll(secret, hidden);
  text = text
    .replace(
      /(?:\b(?:api[ _-]?key|access[ _-]?token|token|password|secret|authorization)|密码|密钥|令牌)\s*["']?\s*[:=：]\s*(?:"[^"]*"|'[^']*'|(?:Bearer\s+|Basic\s+)?[^\s"',;，；]+)/giu,
      hidden,
    )
    .replace(/\bBearer\s+[^\s"',;，；]+/gi, hidden);
  return redactString(text)
    .replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s<>"']+/gi, hidden)
    .replace(/["'](?:[A-Z]:[\\/]|\\\\|\/)[^\r\n"']+["']/gi, hidden)
    .replace(
      /(?:[A-Z]:[\\/]|\\\\|(?<![\w/])\/)(?:[^\r\n<>"'，。；\\/]+[\\/])*[^\s<>"'，。；]*/gi,
      hidden,
    )
    .replace(/(?:^|\s)(?:\.{1,2}[\\/]|[\w.-]+[\\/])[\w./\\-]+/g, ' ' + hidden);
}

function previewText(snapshot: ProjectSnapshot, extraSecrets: readonly string[]) {
  const { scope } = snapshot.commission;
  const paths = [
    snapshot.workspace.sourcePath,
    snapshot.workspace.workPath,
    ...scope.readRoots,
    ...scope.writeRoots,
    ...snapshot.artifacts.map((a) => a.relativePath).filter((path) => /[\\/]/.test(path)),
  ];
  const privateValues = [
    ...extraSecrets,
    ...scope.allowedHosts,
    ...paths.flatMap((path) => [path, path.replaceAll('\\', '/'), path.replaceAll('/', '\\')]),
  ];
  return (text: string, limit: number) =>
    clip(
      projectNoteText(text, privateValues)
        .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
        .trim(),
      limit,
    );
}

function clip(text: string, limit: number) {
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
}

interface SourceEntry {
  preview: ProjectNoteSourcePreview;
  versions: Artifact[];
}

function uniqueRecords<T extends { id: string }>(records: readonly T[]): T[] {
  const byId = new Map<string, T | undefined>();
  for (const record of records) byId.set(record.id, byId.has(record.id) ? undefined : record);
  return [...byId.values()].filter((record) => record !== undefined);
}

function sourceEntries(snapshot: ProjectSnapshot, extraSecrets: readonly string[]): SourceEntry[] {
  const { commission, workspace } = snapshot;
  if (commission.workspaceId !== workspace.id) return [];

  const clean = previewText(snapshot, extraSecrets);
  const partners = new Map(snapshot.agents.map((agent) => [agent.id, agent.name]));
  partners.delete('user');
  const tasks = new Map(
    uniqueRecords(snapshot.tasks)
      .filter((task) => task.commissionId === commission.id)
      .map((task) => [task.id, task]),
  );
  const entries: SourceEntry[] = [];
  function add(
    kind: ProjectNoteSource['kind'],
    id: string,
    label: string,
    excerpt: string,
    record: unknown,
    versions: Artifact[] = [],
  ) {
    if (!identifier.safeParse(id).success) return;
    const source = { commissionId: commission.id, revision: commission.revision, kind, id };
    const bindings = versions.map((version) => ({
      version,
      author: tasks.get(version.taskId)?.agentId,
    }));
    const sourceHash = createHash('sha256')
      .update(canonical([workspace.id, source, label, excerpt, record, bindings]))
      .digest('hex');
    entries.push({ preview: { source, sourceHash, label, excerpt }, versions });
  }

  const { title, goal, criteria } = commission;
  const requirements = clean(criteria.map((criterion) => criterion.description).join('；'), 650);
  add(
    'commission',
    commission.id,
    '委托目标 · ' + clean(title, 150),
    ['目标：' + clean(goal, 830), ...(requirements ? ['验收条件：' + requirements] : [])].join(
      '\n',
    ),
    { title, goal, criteria },
  );

  const applied = uniqueRecords(snapshot.planAdjustments ?? [])
    .filter(
      (plan) =>
        plan.commissionId === commission.id &&
        plan.revision === commission.revision &&
        plan.status === 'applied' &&
        plan.planRevision < (commission.planRevision ?? 0),
    )
    .sort((a, b) => b.planRevision - a.planRevision || a.id.localeCompare(b.id));
  // Process the latest decision first, including cases where a later edit restores an old assignment.
  const changed = new Set<string>();
  for (const plan of applied) {
    const current =
      plan.changes.length &&
      plan.changes.every(({ taskId, after }) => {
        const task = tasks.get(taskId);
        return (
          task &&
          !changed.has(taskId) &&
          !['cancelled', 'rework_required'].includes(task.status) &&
          canonical(taskPlanState(task)) === canonical(after)
        );
      });
    for (const change of plan.changes) changed.add(change.taskId);
    if (!current) continue;
    const updates = plan.changes.map(({ after }) => {
      const name = clean(partners.get(after.agentId) ?? after.agentId, 80);
      return clean(after.title, 120) + '（' + name + '）' + clean(after.description, 200);
    });
    add(
      'plan',
      plan.id,
      '计划调整 · ' + clean(plan.changes[0].after.title, 150),
      [
        '调整原因：' + clean(plan.reason, 300),
        '已采用的方案：' + clean(plan.rationale, 510),
        '调整后的任务：' + clip(updates.join('；'), 650),
      ].join('\n'),
      plan,
    );
  }

  const reviewed = new Set<string>();
  const reviews = uniqueRecords(snapshot.evidence)
    .filter((entry) => entry.kind === 'review' && entry.status === 'passed')
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const evidence of reviews) {
    if (!evidence.taskId) continue;
    const reviewer = tasks.get(evidence.taskId);
    if (
      reviewer?.kind !== 'review' ||
      reviewer.status !== 'passed' ||
      !partners.has(reviewer.agentId)
    )
      continue;
    if (
      reviewer.dependencies.some(
        (id) => !tasks.has(id) || tasks.get(id)?.agentId === reviewer.agentId,
      )
    )
      continue;
    if (
      reviewer.inputVersions.length !== evidence.artifactVersionIds.length ||
      new Set(evidence.artifactVersionIds).size !== evidence.artifactVersionIds.length
    )
      continue;
    const inputs = new Set(dependencyArtifacts(snapshot, reviewer).map((a) => a.versionId));
    const versions: Artifact[] = [];
    for (const id of evidence.artifactVersionIds) {
      const version = findArtifactVersion(snapshot, id);
      if (
        !version ||
        version.validity !== 'current' ||
        !inputs.has(id) ||
        !reviewer.inputVersions.includes(id)
      )
        continue;
      const author = tasks.get(version.taskId);
      if (
        !author ||
        author.kind === 'review' ||
        !partners.has(author.agentId) ||
        author.agentId === reviewer.agentId
      )
        continue;
      reviewed.add(id);
      versions.push(version);
    }
    // A partial rework can preserve acceptance of an unchanged sibling, but invalidates
    // the original joint review as a whole.
    if (!versions.length || versions.length !== evidence.artifactVersionIds.length) continue;
    add(
      'review',
      evidence.id,
      '独立复核 · ' + clean(reviewer.title, 150),
      '复核通过：' +
        clean(versions.map((v) => v.name).join('、'), 300) +
        '\n' +
        clean(evidence.summary, 1180),
      { evidence, reviewer: reviewer.agentId },
      versions,
    );
  }

  const currentVersions = uniqueRecords(
    snapshot.artifacts.filter((a) => a.commissionId === commission.id && a.validity === 'current'),
  ).sort((a, b) => a.versionId.localeCompare(b.versionId));
  for (const version of currentVersions) {
    if (!reviewed.has(version.versionId) || !commission.acceptedArtifactIds.includes(version.id))
      continue;
    const author = tasks.get(version.taskId)!;
    add(
      'acceptance',
      version.versionId,
      '已验收 · ' + clean(version.name, 150),
      '已验收成果：' + clean(version.name, 240) + '\n制作任务：' + clean(author.title, 160),
      { name: version.name, title: author.title },
      [version],
    );
  }
  return entries;
}

export function projectNoteSources(
  snapshot: ProjectSnapshot,
  extraSecrets: readonly string[] = [],
): ProjectNoteSourcePreview[] {
  return sourceEntries(snapshot, extraSecrets).map(({ preview }) => preview);
}

export async function verifyProjectNoteSource(
  snapshot: ProjectSnapshot,
  source: ProjectNoteSource,
  sourceHash: string,
  dataRoot: string,
  extraSecrets: readonly string[] = [],
): Promise<ProjectNoteSourcePreview> {
  const selected = sourceEntries(snapshot, extraSecrets).find(
    ({ preview }) =>
      canonical(preview.source) === canonical(source) && preview.sourceHash === sourceHash,
  );
  if (!selected) throw new Error('笔记来源已变化，请重新选择。');
  for (const version of selected.versions) {
    try {
      await assertPlainPath(blobPath(dataRoot, version.sha256));
      if (Buffer.isBuffer(await readVersionBytes(dataRoot, version, MAX_ARTIFACT_BYTES))) continue;
    } catch {
      // Do not disclose a local path in the error returned to the renderer.
    }
    throw new Error('笔记引用的成果版本无法核验。');
  }
  return selected.preview;
}
