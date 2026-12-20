import { isDeepStrictEqual } from 'node:util';
import type { Artifact, ProjectSnapshot, Task } from '../../contracts/src/index';
import { pathComparisonKey, previousTaskIds } from './artifact-rework';

/** Exclude an author's predecessors so directed corrections retain their existing scope. */
export function otherTaskOutputs(snapshot: ProjectSnapshot, task: Task): string[] {
  const previous = previousTaskIds(snapshot, task);
  return snapshot.tasks.flatMap((t) =>
    t.id !== task.id &&
    !previous.has(t.id) &&
    t.kind !== 'review' &&
    t.status !== 'rework_required' &&
    t.status !== 'cancelled'
      ? (t.outputPaths ?? [])
      : [],
  );
}

/** An unchanged handoff may refer to a pinned artifact, but never changes its author. */
export function taskOutputs(snapshot: ProjectSnapshot, task: Task): Artifact[] {
  if (task.kind === 'review') return [];
  const owned = snapshot.artifacts.filter((a) => a.validity === 'current' && a.taskId === task.id);
  if (owned.length) return owned;
  return snapshot.artifacts.filter(
    (a) =>
      a.validity === 'current' &&
      task.inputVersions.includes(a.versionId) &&
      task.outputArtifactIds.includes(a.id),
  );
}

export function dependencyArtifacts(snapshot: ProjectSnapshot, task: Task): Artifact[] {
  const ids = new Set(
    snapshot.tasks
      .filter((t) => task.dependencies.includes(t.id))
      .flatMap((t) => taskOutputs(snapshot, t).map((a) => a.id)),
  );
  return snapshot.artifacts.filter((a) => ids.has(a.id));
}

export function hasAmbiguousOutputs(
  snapshot: ProjectSnapshot,
  selection?: readonly string[],
): boolean {
  const selected =
    selection &&
    new Set(
      snapshot.artifacts
        .filter((a) => selection.includes(a.id))
        .map((a) => pathComparisonKey(a.relativePath)),
    );
  const seen = new Set<string>();
  for (const artifact of snapshot.artifacts) {
    if (artifact.validity !== 'current') continue;
    const key = pathComparisonKey(artifact.relativePath);
    if (selected && !selected.has(key)) continue;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

export function selfReviewsOutput(
  snapshot: ProjectSnapshot,
  reviewer: Task,
  outputs: Artifact[],
): boolean {
  return outputs.some((a) =>
    snapshot.tasks.some((t) => t.id === a.taskId && t.agentId === reviewer.agentId),
  );
}

// Decide after the file read, using the resolved path and the latest snapshot.
// Only a pinned input can be forwarded. Its owner and provenance remain unchanged.
export function existingPublication(
  snapshot: ProjectSnapshot,
  task: Task,
  candidate: Artifact,
  replacing: boolean,
) {
  const key = pathComparisonKey(candidate.relativePath);
  const matches = snapshot.artifacts.filter(
    (a) => a.validity === 'current' && pathComparisonKey(a.relativePath) === key,
  );
  const [current] = matches;
  if (!current) return;
  if (matches.length > 1) return 'conflict';
  const identical = current.sha256 === candidate.sha256;
  const sameOrigin =
    current.renderedFromVersionId === candidate.renderedFromVersionId &&
    isDeepStrictEqual(current.webSources, candidate.webSources);
  if (current.taskId === task.id) return identical && sameOrigin ? current : undefined;
  if (!identical || replacing || !task.inputVersions.includes(current.versionId)) return 'conflict';
  if ((candidate.renderedFromVersionId || candidate.webSources?.length) && !sameOrigin)
    return 'conflict';
  return current;
}
