import { randomUUID } from 'node:crypto';
import type { ProjectSnapshot, Task } from '../../contracts/src/index';
import { invalidateLineage } from '../../domain/src/index';
import { freshTask, scheduleArtifactRework } from './artifact-rework';
import { dependencyArtifacts, selfReviewsOutput } from './artifact-outputs';
import { hasReviewedWebSources } from './web-research';
import {
  artifactInspectionTools,
  computePinnedHashes,
  now,
  safelyInterruptibleCalls,
  webSourcesUnverified,
  type RuntimeContext,
} from './runtime-helpers';

export async function executeReviewSubmission(
  ctx: RuntimeContext,
  id: string,
  taskId: string,
  workPath: string | undefined,
  args: Record<string, unknown>,
): Promise<unknown> {
  const s = ctx.store.get(id),
    task = s.tasks.find((t) => t.id === taskId)!;
  if (task.kind !== 'review') throw new Error('Only review tasks can submit_review');
  const versions = args.versionIds as string[],
    evidenceIds = args.evidenceIds as string[];
  const producers = s.tasks.filter((t) => task.dependencies.includes(t.id) && t.kind !== 'review');
  const reviewArtifacts = dependencyArtifacts(s, task);
  const authors = s.tasks.filter((t) => reviewArtifacts.some((a) => a.taskId === t.id));
  if (
    producers.some((t) => t.agentId === task.agentId) ||
    selfReviewsOutput(s, task, reviewArtifacts)
  )
    throw new Error('An author cannot review their own work');
  const expected = reviewArtifacts.map((a) => a.versionId);
  let verdict = String(args.verdict);
  const decisionHashes = workPath ? await computePinnedHashes(workPath, reviewArtifacts) : {};
  const latest = ctx.store.get(id);
  const latestTask = latest.tasks.find((t) => t.id === taskId);
  if (latestTask?.status === 'rework_required')
    return {
      ok: false,
      code: 'REVIEW_SUPERSEDED',
      output: 'A newer version requires a fresh review',
    };
  const latestVersions = latestTask
    ? dependencyArtifacts(latest, latestTask).map((a) => a.versionId)
    : [];
  const unchanged =
    latest.commission.revision === s.commission.revision &&
    latestTask?.status === 'running' &&
    latestVersions.length === expected.length &&
    latestVersions.every((v) => expected.includes(v)) &&
    reviewArtifacts.every(
      (a) =>
        decisionHashes[a.versionId] === a.sha256 &&
        latest.artifacts.some(
          (b) => b.versionId === a.versionId && b.sha256 === a.sha256 && b.validity === 'current',
        ),
    );
  const validEvidence =
    evidenceIds.length > 0 &&
    reviewArtifacts.every((artifact) =>
      evidenceIds.some((id) =>
        s.evidence.some((e) => {
          if (
            e.id !== id ||
            e.taskId !== taskId ||
            e.kind !== 'tool' ||
            e.status !== 'passed' ||
            !e.artifactVersionIds.includes(artifact.versionId)
          )
            return false;
          const detail = JSON.parse(e.detail);
          if (
            !detail.verifiedInputs?.some(
              (v: { versionId: string; sha256: string }) =>
                v.versionId === artifact.versionId && v.sha256 === artifact.sha256,
            )
          )
            return false;
          const path = detail.args.path ?? detail.args.source;
          if (artifactInspectionTools.has(detail.name))
            return (
              typeof path === 'string' &&
              path.replaceAll('\\', '/').replace(/^\.\//, '') === artifact.relativePath
            );
          return false;
        }),
      ),
    );
  const missingSources =
    (verdict === 'pass' || verdict === 'unable_to_verify') &&
    reviewArtifacts.some((artifact) => artifact.webSources?.length) &&
    !hasReviewedWebSources(reviewArtifacts, evidenceIds, taskId, s.evidence, s.commission.scope);
  if (verdict === 'pass' && missingSources && unchanged)
    return {
      ok: false,
      code: 'WEB_SOURCE_REVIEW_REQUIRED',
      output:
        'Independently read each bound original URL with web_read and include the successful receipts with your file inspection in submit_review. If a source cannot be verified, submit unable_to_verify.',
    };
  const outOfScopeVersions = versions.filter((v) => !expected.includes(v));
  const missingExpectedVersions = expected.filter((v) => !versions.includes(v));
  if (
    unchanged &&
    expected.length > 0 &&
    (outOfScopeVersions.length > 0 ||
      (verdict === 'pass' && validEvidence && missingExpectedVersions.length > 0))
  )
    return {
      ok: false,
      code: 'REVIEW_VERSION_SCOPE_MISMATCH',
      expectedVersionIds: expected,
      output: `Submit review only for this task's pinned current input versions (${expected.join(', ')}). Remove unrelated versions and include every pinned input version.`,
    };
  const retryableSourceReview = verdict === 'unable_to_verify' && missingSources && unchanged;
  if (
    verdict === 'pass' &&
    (!unchanged ||
      !expected.length ||
      expected.some((v) => !versions.includes(v)) ||
      versions.some((v) => !expected.includes(v)) ||
      !validEvidence)
  )
    verdict = 'unable_to_verify';
  const reviewId = randomUUID();
  ctx.change(
    id,
    'review_submitted',
    `${verdict}: ${String(args.summary)}`,
    (s) => {
      const t = s.tasks.find((t) => t.id === taskId)!;
      s.evidence.push({
        id: reviewId,
        kind: 'review',
        summary: String(args.summary),
        detail: JSON.stringify({
          verdict,
          evidenceIds,
          authorTaskIds: authors.map((t) => t.id),
        }),
        status:
          verdict === 'pass' ? 'passed' : verdict === 'changes_requested' ? 'failed' : 'not_run',
        taskId,
        artifactVersionIds: expected,
        createdAt: now(),
      });
      if (verdict === 'pass') {
        t.status = 'passed';
        t.step = 'Independent review passed';
        for (const author of producers) {
          const a = s.tasks.find((t) => t.id === author.id)!;
          if (a.status === 'awaiting_review') a.status = 'passed';
        }
      } else if (verdict === 'changes_requested') {
        const previous = s.events.filter((e) => e.type === 'rework_created').length;
        if (previous + authors.length > s.commission.budget.maxRework) {
          t.status = 'failed';
          t.error = 'rework_budget_exhausted';
          s.commission.status = 'paused';
          s.commission.summary = 'Rework limit reached';
          return;
        }
        const targetedAuthor = authors.length === 1 ? authors[0] : undefined;
        if (targetedAuthor?.artifactRework) {
          const previous = s.artifacts.find(
            (a) => a.versionId === targetedAuthor.artifactRework!.versionId,
          );
          const target = s.artifacts.find(
            (a) =>
              a.taskId === targetedAuthor.id &&
              a.validity === 'current' &&
              a.relativePath === previous?.relativePath,
          );
          const schedule =
            target &&
            scheduleArtifactRework(
              s,
              target,
              targetedAuthor,
              t.agentId,
              `${targetedAuthor.artifactRework.instruction}\nIndependent review feedback: ${String(args.summary)}`,
              targetedAuthor.artifactRework.requestId,
              now(),
            );
          if (target && schedule && 'task' in schedule) {
            const rework = schedule.task;
            ctx.event(
              s,
              'rework_created',
              `Linked ${rework.id} to ${targetedAuthor.id}`,
              rework,
              target.versionId,
            );
            return;
          }
          t.status = 'failed';
          t.step = 'Awaiting further rework';
          s.commission.status = 'paused';
          s.commission.summary =
            schedule && 'path' in schedule
              ? `Another current artifact already owns ${schedule.path}`
              : 'Resolve affected task requests before reworking';
          return;
        }
        scheduleReviewCorrections(ctx, s, t, authors, String(args.summary));
      } else {
        t.status = 'failed';
        t.step = retryableSourceReview
          ? 'Original sources could not be verified'
          : 'Unable to verify';
        if (retryableSourceReview) t.error = webSourcesUnverified;
        s.commission.status = 'paused';
        s.commission.summary = retryableSourceReview
          ? 'Original sources could not be verified; resume to retry the review'
          : 'Review evidence is insufficient; further verification is required';
      }
    },
    {
      taskId,
      operationId: reviewId,
    },
  );
  return {
    ok: true,
    verdict,
  };
}

// A downstream producer may have consumed an artifact before the source review.
// A started consumer needs a fresh workspace and baseline. Untouched tasks keep their IDs.
function scheduleReviewCorrections(
  ctx: RuntimeContext,
  snapshot: ProjectSnapshot,
  reviewer: Task,
  authors: Task[],
  feedback: string,
) {
  const rejected = new Set(authors.map((a) => a.id));
  const affected = new Set(rejected);
  const active = snapshot.tasks.filter((t) => !['rework_required', 'cancelled'].includes(t.status));
  // Compute the entire replacement graph before changing any edge. A joint review
  // can reject two tasks where one depends on the other, in either array order.
  for (const id of affected) {
    for (const task of active) {
      if (task.id !== reviewer.id && task.attempts > 0 && task.dependencies.includes(id))
        affected.add(task.id);
    }
  }
  const pending = snapshot.requests.some(
    (r) => r.taskId && affected.has(r.taskId) && r.status === 'open',
  );
  const unresolved = ctx.store
    .unknownCalls()
    .some(
      (c) =>
        c.projectId === snapshot.commission.id &&
        c.taskId &&
        affected.has(c.taskId) &&
        !safelyInterruptibleCalls.has(c.request.kind ?? ''),
    );
  reviewer.status = 'queued';
  if (pending || unresolved) {
    snapshot.commission.status = 'paused';
    snapshot.commission.summary =
      'Resolve affected task requests and verify outstanding tool results before retrying review';
    return;
  }

  const replaced = new Map<string, Task>();
  const invalid = snapshot.artifacts.filter(
    (a) => affected.has(a.taskId) && a.validity === 'current',
  );
  for (const old of active) {
    if (!affected.has(old.id)) continue;
    const fresh = freshTask(old, now());
    const outputs = invalid.filter((a) => a.taskId === old.id);
    // A consumer may have published only part of its output before upstream rejection.
    // Require those paths again, but keep the remaining planned files publishable.
    if (
      old.kind !== 'review' &&
      (!old.replacesTaskId || old.rejectedVersionIds) &&
      !outputs.some((a) => a.webSources?.length)
    ) {
      fresh.rejectedVersionIds = outputs.map((a) => a.versionId);
    }
    if (rejected.has(old.id)) {
      fresh.title = `Rework: ${old.title}`;
      fresh.description = `${old.description}\nReview feedback: ${feedback}\nReworks task ${old.id}`;
      fresh.step = 'Rework requested';
    }
    old.status = 'rework_required';
    old.updatedAt = fresh.createdAt;
    replaced.set(old.id, fresh);
  }
  invalidateLineage(
    snapshot,
    invalid.map((a) => a.versionId),
  );
  const current = new Set(
    snapshot.artifacts.filter((a) => a.validity === 'current').map((a) => a.id),
  );
  snapshot.commission.acceptedArtifactIds = snapshot.commission.acceptedArtifactIds.filter((id) =>
    current.has(id),
  );
  for (const task of active) {
    const next = replaced.get(task.id) ?? task;
    next.dependencies = next.dependencies.map((id) => {
      const target = replaced.get(id);
      if (!target) return id;
      if (next.dependencyKinds?.[id]) {
        next.dependencyKinds[target.id] = next.dependencyKinds[id];
        delete next.dependencyKinds[id];
      }
      return target.id;
    });
  }
  snapshot.tasks.push(...replaced.values());
  for (const [id, task] of replaced) {
    const type = rejected.has(id) ? 'rework_created' : 'dependent_requeued';
    ctx.event(snapshot, type, `Linked ${task.id} to ${id}`, task);
  }
}
