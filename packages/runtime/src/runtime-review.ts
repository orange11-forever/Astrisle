import { randomUUID } from 'node:crypto';
import { invalidateLineage } from '../../domain/src/index';
import { scheduleArtifactRework } from './artifact-rework';
import { hasReviewedWebSources } from './web-research';
import {
  artifactInspectionTools,
  computePinnedHashes,
  now,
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
  const authors = s.tasks.filter((t) => task.dependencies.includes(t.id) && t.kind !== 'review');
  if (authors.some((t) => t.agentId === task.agentId))
    throw new Error('An author cannot review their own work');
  const expected = s.artifacts
    .filter((a) => authors.some((t) => t.id === a.taskId) && a.validity === 'current')
    .map((a) => a.versionId);
  let verdict = String(args.verdict);
  const reviewArtifacts = s.artifacts.filter((a) => expected.includes(a.versionId));
  const decisionHashes = workPath ? await computePinnedHashes(workPath, reviewArtifacts) : {};
  const latest = ctx.store.get(id);
  const latestTask = latest.tasks.find((t) => t.id === taskId);
  const latestVersions = latest.artifacts
    .filter((a) => a.validity === 'current' && latestTask?.dependencies.includes(a.taskId))
    .map((a) => a.versionId);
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
  ctx.change(
    id,
    'review_submitted',
    `${verdict}: ${String(args.summary)}`,
    (s) => {
      const t = s.tasks.find((t) => t.id === taskId)!;
      s.evidence.push({
        id: randomUUID(),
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
        for (const author of authors) {
          const a = s.tasks.find((t) => t.id === author.id)!;
          if (a.status === 'awaiting_review') a.status = 'passed';
        }
      } else if (verdict === 'changes_requested') {
        const previous = s.events.filter((e) => e.type === 'rework_created').length;
        if (previous >= s.commission.budget.maxRework) {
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
        t.status = 'queued';
        for (const author of authors) {
          const old = s.tasks.find((t) => t.id === author.id)!;
          const outputs = s.artifacts.filter((artifact) => artifact.taskId === old.id);
          const restrictOutputs =
            old.replacesTaskId ||
            outputs.some(
              (artifact) => artifact.validity === 'current' && artifact.webSources?.length,
            );
          old.status = 'rework_required';
          invalidateLineage(
            s,
            outputs.map((artifact) => artifact.versionId),
          );
          const rework = {
            ...structuredClone(old),
            id: randomUUID(),
            // A general correction may add missing deliverables. Remember the exact
            // rejected versions without imposing a targeted replacement's path list.
            ...(restrictOutputs && { replacesTaskId: old.id }),
            rejectedVersionIds: restrictOutputs
              ? undefined
              : outputs.filter((a) => expected.includes(a.versionId)).map((a) => a.versionId),
            kind: old.kind === 'office' ? ('implement' as const) : old.kind,
            title: `Rework: ${old.title}`,
            description: `${old.description}\nReview feedback: ${String(args.summary)}\nReworks task ${old.id}`,
            status: 'queued' as const,
            outputArtifactIds: [],
            inputVersions: [],
            attempts: 0,
            step: 'Rework requested',
            createdAt: now(),
            updatedAt: now(),
          };
          s.tasks.push(rework);
          for (const dependent of s.tasks) {
            if (
              !dependent.dependencies.includes(old.id) ||
              (dependent.id !== t.id &&
                !['queued', 'waiting_dependency'].includes(dependent.status))
            )
              continue;
            dependent.dependencies = dependent.dependencies.map((dep) =>
              dep === old.id ? rework.id : dep,
            );
            if (dependent.dependencyKinds?.[old.id]) {
              dependent.dependencyKinds[rework.id] = dependent.dependencyKinds[old.id];
              delete dependent.dependencyKinds[old.id];
            }
          }
          ctx.event(s, 'rework_created', `Linked ${rework.id} to ${old.id}`, rework);
        }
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
    },
  );
  return {
    ok: true,
    verdict,
  };
}
