import type {
  AgentIdentity,
  CharacterProfile,
  Criterion,
  ModelTaskProposal,
  ProjectSnapshot,
  Task,
} from '../../contracts/src/index';
import { DEFAULT_CHARACTERS } from '../../contracts/src/index';

export function agentsFromCharacters(profiles: readonly CharacterProfile[]): AgentIdentity[] {
  return profiles
    .filter((profile) => profile.id !== 'user')
    .map(({ id, displayName, skills }) => ({
      id,
      name: displayName,
      temperament: id === 'luma' ? 'organizer' : 'explorer',
      ...(skills ? { skills: structuredClone(skills) } : {}),
    }));
}

export const agents = agentsFromCharacters(DEFAULT_CHARACTERS);
const kinds = new Set(['investigate', 'implement', 'review', 'integrate']);

type ReviewGateTask = Pick<Task, 'kind' | 'dependencies' | 'dependencyKinds'>;

/** Reviews publish no artifacts; downstream consumers still need their direct authors. */
export function normalizeReviewGateDependencies(
  task: ReviewGateTask,
  findTask: (id: string) => ReviewGateTask | undefined,
): boolean {
  const dependencies = [...new Set(task.dependencies)];
  let changed = dependencies.length !== task.dependencies.length;
  for (const dependency of [...dependencies]) {
    const review = findTask(dependency);
    if (review?.kind !== 'review') continue;
    if (task.dependencyKinds?.[dependency] !== 'task_passed') {
      task.dependencyKinds ??= {};
      task.dependencyKinds[dependency] = 'task_passed';
      changed = true;
    }
    if (task.kind === 'review') continue;
    for (const key of review.dependencies) {
      const author = findTask(key);
      if (!author || author === task || author.kind === 'review' || dependencies.includes(key))
        continue;
      dependencies.push(key);
      task.dependencyKinds![key] = 'artifact_available';
      changed = true;
    }
  }
  if (changed) task.dependencies = dependencies;
  return changed;
}

export function validatePlan(
  value: unknown,
  criteria: Criterion[],
  roster: readonly AgentIdentity[] = agents,
  leadAgentId?: string,
): ModelTaskProposal[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 48)
    throw new Error('Plan must contain 2–48 tasks');
  const tasks = structuredClone(value) as ModelTaskProposal[],
    ids = new Set<string>();
  const partnerIds = new Set(roster.map((agent) => agent.id));
  const claimed = new Set<string>();
  for (const t of tasks) {
    if (
      !t ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(t.key) ||
      ids.has(t.key) ||
      !partnerIds.has(t.agentId) ||
      t.agentId === 'user' ||
      !kinds.has(t.kind) ||
      typeof t.title !== 'string' ||
      !t.title.trim() ||
      typeof t.description !== 'string' ||
      !t.description.trim() ||
      !Array.isArray(t.dependencies) ||
      !Array.isArray(t.criterionIds) ||
      !t.criterionIds.length ||
      t.criterionIds.some((c) => !criteria.some((k) => k.id === c))
    )
      throw new Error('Invalid task proposal');
    if (t.outputPaths !== undefined) {
      if (!Array.isArray(t.outputPaths) || t.outputPaths.length > 64)
        throw new Error('Invalid output paths');
      if (t.kind === 'review' && t.outputPaths.length)
        throw new Error('Review tasks must not claim output paths');
      for (const path of t.outputPaths) {
        if (
          typeof path !== 'string' ||
          path.length > 240 ||
          /[\\:*?"<>|\x00-\x1f]/.test(path) ||
          path.split('/').some((part) => !part || /[ .]$/.test(part))
        )
          throw new Error('Invalid output path. Use relative paths with forward slashes');
        const key = path.toLowerCase();
        if (claimed.has(key))
          throw new Error(
            `Output path ${path} has multiple producers. Assign it to one author only; reviews and consumers must not claim it`,
          );
        claimed.add(key);
      }
    }
    ids.add(t.key);
  }
  // Each task above already covers at least one valid criterion.
  if (
    leadAgentId !== undefined &&
    !tasks.some((t) => t.agentId === leadAgentId && t.kind !== 'review')
  )
    throw new Error(
      `The selected lead ${leadAgentId} must author a file for a criterion. Assign them a non-review task and a separate reviewer.`,
    );
  const visiting = new Set<string>(),
    seen = new Set<string>();
  function visit(key: string) {
    if (visiting.has(key)) throw new Error('Plan contains a cycle');
    if (seen.has(key)) return;
    const t = tasks.find((t) => t.key === key);
    if (!t) throw new Error('Unknown dependency');
    visiting.add(key);
    for (const dep of t.dependencies) visit(dep);
    visiting.delete(key);
    seen.add(key);
  }
  tasks.forEach((t) => visit(t.key));
  for (const criterion of criteria) {
    const authors = tasks.filter(
      (t) => t.kind !== 'review' && t.criterionIds.includes(criterion.id),
    );
    const reviews = tasks.filter(
      (t) => t.kind === 'review' && t.criterionIds.includes(criterion.id),
    );
    if (
      !authors.length ||
      !reviews.length ||
      authors.some(
        (a) => !reviews.some((r) => r.agentId !== a.agentId && r.dependencies.includes(a.key)),
      )
    )
      throw new Error(
        'Every author, including investigation tasks, requires a direct independent reviewer for its published outputs and criteria',
      );
  }
  for (const t of tasks)
    for (const [key, kind] of Object.entries(t.dependencyKinds ?? {}))
      if (!t.dependencies.includes(key) || !['artifact_available', 'task_passed'].includes(kind))
        throw new Error('Invalid dependency condition');
  for (const task of tasks) {
    normalizeReviewGateDependencies(task, (key) => tasks.find((t) => t.key === key));
    if (task.kind !== 'review') continue;
    for (const dependency of task.dependencies) {
      const predecessor = tasks.find((t) => t.key === dependency)!;
      if (predecessor.kind === 'review') continue;
      // A direct reviewer must be runnable while its author awaits review.
      if (predecessor.agentId === task.agentId)
        throw new Error('An author cannot review their own work');
      task.dependencyKinds ??= {};
      task.dependencyKinds[dependency] = 'artifact_available';
    }
  }
  // A DAG can still deadlock when an author waits for a reviewed predecessor
  // whose only reviewer in turn waits for this author. Simulate handoff/pass
  // boundaries without inventing successful tool results or bypassing reviews.
  const handedOff = new Set<string>();
  const passed = new Set<string>();
  let progress = true;
  while (progress) {
    progress = false;
    for (const task of tasks) {
      if (handedOff.has(task.key) || passed.has(task.key)) continue;
      if (
        !task.dependencies.every((key) =>
          task.dependencyKinds?.[key] === 'artifact_available'
            ? handedOff.has(key)
            : passed.has(key),
        )
      )
        continue;
      progress = true;
      if (task.kind === 'review') {
        passed.add(task.key);
        for (const key of task.dependencies)
          if (tasks.find((candidate) => candidate.key === key)?.kind !== 'review') passed.add(key);
      } else {
        handedOff.add(task.key);
        if (
          !tasks.some(
            (candidate) => candidate.kind === 'review' && candidate.dependencies.includes(task.key),
          )
        )
          passed.add(task.key);
      }
    }
  }
  if (tasks.some((task) => !passed.has(task.key)))
    throw new Error(
      'Plan has a review dependency deadlock; review a prerequisite before the next author, or use artifact_available for its consumer',
    );
  return tasks;
}

/** Forwarding a pinned file does not transfer authorship or its review receipt. */
export function hasLeadOutput(snapshot: ProjectSnapshot): boolean {
  const { commission, agents, artifacts, tasks, evidence } = snapshot;
  const lead = commission.leadAgentId;
  if (lead === undefined) return true;
  const partners = new Set(agents.filter((a) => a.id !== 'user').map((a) => a.id));
  if (!partners.has(lead)) return false;
  const byId = new Map(tasks.filter((t) => t.commissionId === commission.id).map((t) => [t.id, t]));
  const reviewed = new Set<string>();
  for (const entry of evidence) {
    if (entry.kind !== 'review' || entry.status !== 'passed' || !entry.taskId) continue;
    const reviewer = byId.get(entry.taskId);
    if (reviewer?.kind === 'review' && reviewer.agentId !== lead && partners.has(reviewer.agentId))
      for (const version of entry.artifactVersionIds) reviewed.add(version);
  }
  return artifacts.some((file) => {
    if (
      file.commissionId !== commission.id ||
      file.validity !== 'current' ||
      !reviewed.has(file.versionId)
    )
      return false;
    const author = byId.get(file.taskId);
    return (
      author?.agentId === lead &&
      author.kind !== 'review' &&
      author.criterionIds.some((id) => commission.criteria.some((c) => c.id === id))
    );
  });
}

export function ready(task: Task, snapshot: ProjectSnapshot): boolean {
  return (
    ['queued', 'waiting_dependency'].includes(task.status) &&
    task.dependencies.every((id) => {
      const dep = snapshot.tasks.find((t) => t.id === id);
      return task.dependencyKinds?.[id] === 'artifact_available'
        ? (dep?.kind === 'review' || ['awaiting_review', 'passed'].includes(dep?.status ?? '')) &&
            dep?.outputArtifactIds.some((outId) =>
              snapshot.artifacts.some((a) => a.id === outId && a.validity === 'current'),
            )
        : dep?.status === 'passed';
    })
  );
}
export function artifactLineage(snapshot: ProjectSnapshot, versions: string[]): Set<string> {
  const stale = new Set(versions);
  let changed = true;
  while (changed) {
    changed = false;
    for (const a of snapshot.artifacts)
      if (
        a.validity === 'current' &&
        !stale.has(a.versionId) &&
        a.inputVersions.some((v) => stale.has(v))
      ) {
        stale.add(a.versionId);
        changed = true;
      }
  }
  return stale;
}
export function invalidateLineage(snapshot: ProjectSnapshot, versions: string[]): void {
  const stale = artifactLineage(snapshot, versions);
  for (const a of snapshot.artifacts)
    if (a.validity === 'current' && stale.has(a.versionId)) a.validity = 'stale';
  for (const t of snapshot.tasks)
    if (t.inputVersions.some((v) => stale.has(v)) && t.status === 'passed') {
      t.status = 'queued';
      t.step = 'Input version changed; verification required';
    }
}
