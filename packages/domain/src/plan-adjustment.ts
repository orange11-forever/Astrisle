import { z } from 'zod';
import { identifier } from '../../contracts/src/index';
import type {
  ModelTaskProposal,
  PlanTaskChange,
  PlanTaskEdit,
  PlanTaskState,
  ProjectSnapshot,
  Task,
} from '../../contracts/src/index';
import { validatePlan } from './index';

const editsSchema = z
  .array(
    z
      .object({
        taskId: identifier,
        agentId: identifier.optional(),
        title: z.string().trim().min(1).max(160).optional(),
        description: z.string().trim().min(1).max(2000).optional(),
        dependencies: z
          .array(
            z
              .object({ taskId: identifier, when: z.enum(['artifact_available', 'task_passed']) })
              .strict(),
          )
          .max(48)
          .optional(),
      })
      .strict(),
  )
  .min(1)
  .max(48);

function liveTasks(snapshot: ProjectSnapshot): Task[] {
  return snapshot.tasks.filter(
    (task) =>
      task.commissionId === snapshot.commission.id &&
      !['cancelled', 'rework_required'].includes(task.status),
  );
}

/** Only unstarted tasks with no stored work or in-use downstream history may be edited. */
export function editableTaskIds(snapshot: ProjectSnapshot, blocked: ReadonlySet<string>): string[] {
  if (!['active', 'paused'].includes(snapshot.commission.status)) return [];
  const protectedIds = new Set(blocked);
  const inUse = new Set(blocked);
  const tasks = snapshot.tasks.filter((task) => task.commissionId === snapshot.commission.id);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    if (task.replacesTaskId) protectedIds.add(task.replacesTaskId);
    if (
      [
        'running',
        'waiting_input',
        'waiting_approval',
        'awaiting_review',
        'passed',
        'failed',
      ].includes(task.status) ||
      task.attempts !== 0 ||
      task.inputVersions.length ||
      task.outputArtifactIds.length ||
      task.externalSkillTainted ||
      task.error
    )
      inUse.add(task.id);
    if (
      !['queued', 'waiting_dependency'].includes(task.status) ||
      task.replacesTaskId ||
      task.artifactRework ||
      task.rejectedVersionIds
    )
      protectedIds.add(task.id);
  }
  for (const entry of [
    ...snapshot.artifacts,
    ...snapshot.evidence,
    ...snapshot.requests,
    ...(snapshot.consultations ?? []),
    ...snapshot.events.filter(
      (event) =>
        !['review_gate_restored', 'rework_created', 'dependent_requeued'].includes(event.type),
    ),
  ]) {
    if (entry.taskId) inUse.add(entry.taskId);
  }
  // Adding dependencies during iteration protects transitive inputs to work already in use.
  for (const id of inUse) {
    protectedIds.add(id);
    for (const dependency of byId.get(id)?.dependencies ?? []) inUse.add(dependency);
  }
  return liveTasks(snapshot)
    .filter((task) => !protectedIds.has(task.id))
    .map((task) => task.id);
}

export function taskPlanState(task: Task): PlanTaskState {
  return {
    agentId: task.agentId,
    title: task.title,
    description: task.description,
    dependencies: task.dependencies.map((taskId) => ({
      taskId,
      when: task.dependencyKinds?.[taskId] ?? 'task_passed',
    })),
  };
}

function sameDependencies(a: PlanTaskState['dependencies'], b: PlanTaskState['dependencies']) {
  if (a.length !== b.length) return false;
  const edges = new Map(a.map(({ taskId, when }) => [taskId, when]));
  return (
    edges.size === a.length &&
    new Set(b.map(({ taskId }) => taskId)).size === b.length &&
    b.every(({ taskId, when }) => edges.get(taskId) === when)
  );
}

function sameState(a: PlanTaskState, b: PlanTaskState): boolean {
  return (
    a.agentId === b.agentId &&
    a.title === b.title &&
    a.description === b.description &&
    sameDependencies(a.dependencies, b.dependencies)
  );
}

function assignTaskState(task: Task, state: PlanTaskState): void {
  if (!sameDependencies(taskPlanState(task).dependencies, state.dependencies)) {
    task.dependencies = state.dependencies.map(({ taskId }) => taskId);
    task.dependencyKinds = Object.fromEntries(
      state.dependencies.map(({ taskId, when }) => [taskId, when]),
    );
  }
  task.agentId = state.agentId;
  task.title = state.title;
  task.description = state.description;
}

/** Execution inherits external skill restrictions through dependency and replacement chains. */
export function hasTaintedUpstream(snapshot: ProjectSnapshot, taskId: string): boolean {
  const byId = new Map(snapshot.tasks.map((task) => [task.id, task]));
  const start = byId.get(taskId);
  if (!start) return false;
  const visited = new Set([taskId]);
  const queue = [...start.dependencies, ...(start.replacesTaskId ? [start.replacesTaskId] : [])];
  while (queue.length) {
    const currentId = queue.shift()!;
    if (visited.has(currentId)) continue;
    visited.add(currentId);
    const current = byId.get(currentId);
    if (!current) continue;
    if (current.externalSkillTainted) return true;
    queue.push(...current.dependencies);
    if (current.replacesTaskId) queue.push(current.replacesTaskId);
  }
  return false;
}

function validateCurrentOwnership(snapshot: ProjectSnapshot, tasks: Task[]): void {
  const reserved = new Map<string, string>();
  for (const task of tasks)
    for (const path of task.outputPaths ?? []) reserved.set(path.toLowerCase(), task.id);
  const published = new Set<string>();
  for (const artifact of snapshot.artifacts) {
    if (artifact.commissionId !== snapshot.commission.id || artifact.validity !== 'current')
      continue;
    const path = artifact.relativePath.toLowerCase();
    const owner = reserved.get(path);
    if (published.has(path) || (owner !== undefined && owner !== artifact.taskId))
      throw new Error(
        `Output path ${artifact.relativePath} conflicts with existing publication ownership`,
      );
    published.add(path);
  }
}

/** Forwarded current artifacts retain their original author even when a different task handed them off. */
function validateForwardedReviews(snapshot: ProjectSnapshot, tasks: Task[]): void {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const authors = new Map(snapshot.tasks.map((task) => [task.id, task.agentId]));
  const current = snapshot.artifacts.filter(
    (artifact) =>
      artifact.commissionId === snapshot.commission.id && artifact.validity === 'current',
  );
  for (const reviewer of tasks.filter((task) => task.kind === 'review')) {
    for (const dependency of reviewer.dependencies) {
      const producer = byId.get(dependency);
      if (!producer || producer.kind === 'review') continue;
      if (current.some((artifact) => artifact.taskId === producer.id)) continue;
      if (
        current.some(
          (artifact) =>
            producer.outputArtifactIds.includes(artifact.id) &&
            producer.inputVersions.includes(artifact.versionId) &&
            authors.get(artifact.taskId) === reviewer.agentId,
        )
      )
        throw new Error('An author cannot review their own work, including forwarded files');
    }
  }
}

function validateLeadAuthorship(snapshot: ProjectSnapshot, tasks: Task[]): void {
  const lead = snapshot.commission.leadAgentId;
  if (
    lead !== undefined &&
    !tasks.some(
      (task) =>
        task.agentId === lead &&
        task.kind !== 'review' &&
        (!['passed', 'awaiting_review'].includes(task.status) ||
          snapshot.artifacts.some(
            (artifact) =>
              artifact.commissionId === snapshot.commission.id &&
              artifact.taskId === task.id &&
              artifact.validity === 'current',
          )),
    )
  )
    throw new Error(
      'The selected lead must produce their own file; forwarding another author’s file does not count',
    );
}

/** Validate the full live graph before producing a bounded diff. No snapshot state is mutated. */
export function validatePlanAdjustment(
  snapshot: ProjectSnapshot,
  edits: PlanTaskEdit[],
  blocked: ReadonlySet<string>,
): PlanTaskChange[] {
  const proposals = editsSchema.parse(edits);
  const eligible = new Set(editableTaskIds(snapshot, blocked));
  const tasks = structuredClone(liveTasks(snapshot));
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const before = new Map(tasks.map((task) => [task.id, taskPlanState(task)]));
  const touched = new Set<string>();
  for (const { taskId, ...edit } of proposals) {
    const task = byId.get(taskId);
    if (!task || !eligible.has(taskId)) throw new Error(`Task ${taskId} cannot be adjusted`);
    if (touched.has(taskId)) throw new Error(`Duplicate task edit: ${taskId}`);
    touched.add(taskId);
    if (
      edit.dependencies &&
      new Set(edit.dependencies.map((edge) => edge.taskId)).size !== edit.dependencies.length
    )
      throw new Error('Duplicate dependency');
    const state = taskPlanState(task);
    const next: PlanTaskState = {
      agentId: edit.agentId ?? state.agentId,
      title: edit.title ?? state.title,
      description: edit.description ?? state.description,
      dependencies: edit.dependencies ?? state.dependencies,
    };
    if (sameState(state, next)) throw new Error(`Task ${taskId} edit has no effect`);
    assignTaskState(task, next);
  }

  // Legacy Office tasks participate in the same author/review rules, retaining their saved kind.
  const graph: ModelTaskProposal[] = tasks.map((task) => ({
    key: task.id,
    kind: task.kind === 'office' ? 'implement' : task.kind,
    agentId: task.agentId,
    title: task.title,
    description: task.description,
    dependencies: task.dependencies,
    dependencyKinds: task.dependencyKinds,
    criterionIds: task.criterionIds,
    outputPaths: task.outputPaths,
  }));
  const normalized = validatePlan(
    graph,
    snapshot.commission.criteria,
    snapshot.agents,
    snapshot.commission.leadAgentId,
  );
  const changes: PlanTaskChange[] = [];
  for (const proposal of normalized) {
    const task = byId.get(proposal.key)!;
    const original = before.get(task.id)!;
    const after = taskPlanState({
      ...task,
      dependencies: proposal.dependencies,
      dependencyKinds: proposal.dependencyKinds,
    });
    if (!touched.has(task.id)) {
      if (!sameState(original, after))
        throw new Error(`Adjustment requires changing untouched task ${task.id}`);
      continue;
    }
    if (sameState(original, after)) throw new Error(`Task ${task.id} edit has no effect`);
    // Preserve existing edge order if the requested change only affects text or assignment.
    if (sameDependencies(original.dependencies, after.dependencies))
      after.dependencies = original.dependencies;
    assignTaskState(task, after);
    changes.push({ taskId: task.id, before: original, after });
  }
  const adjusted = { ...snapshot, tasks: snapshot.tasks.map((task) => byId.get(task.id) ?? task) };
  if (
    tasks.some(
      (task) => hasTaintedUpstream(snapshot, task.id) && !hasTaintedUpstream(adjusted, task.id),
    )
  )
    throw new Error('An adjustment cannot remove inherited external skill taint');
  validateCurrentOwnership(snapshot, tasks);
  validateForwardedReviews(snapshot, tasks);
  validateLeadAuthorship(snapshot, tasks);
  return changes;
}

/** Apply a diff returned by validation in the caller's current snapshot transaction. */
export function applyTaskChanges(
  snapshot: ProjectSnapshot,
  changes: PlanTaskChange[],
  now: string,
): void {
  for (const change of changes) {
    const task = snapshot.tasks.find((candidate) => candidate.id === change.taskId)!;
    assignTaskState(task, change.after);
    task.updatedAt = now;
  }
}
