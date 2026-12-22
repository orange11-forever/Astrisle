import { join, relative, resolve } from 'node:path';
import type {
  Artifact,
  Evidence,
  PeerConsultation,
  ProjectSnapshot,
  Task,
} from '../../packages/contracts/src/index';
import type { CheckRecord, StageReport } from './schema';

function receipt(entry: Evidence) {
  try {
    return JSON.parse(entry.detail);
  } catch {
    return undefined;
  }
}

function sequence(
  snapshot: ProjectSnapshot,
  type: string,
  taskId: string,
  binding?: { operationId?: string; artifactVersionId?: string },
) {
  return (
    snapshot.events.find(
      (event) =>
        event.commissionId === snapshot.commission.id &&
        event.type === type &&
        event.taskId === taskId &&
        (!binding?.operationId || event.operationId === binding.operationId) &&
        (!binding?.artifactVersionId || event.artifactVersionId === binding.artifactVersionId),
    )?.sequence ?? -1
  );
}

function pathKey(snapshot: ProjectSnapshot, taskId: string, value: string) {
  const workPath = join(snapshot.workspace.workPath, '..', 'tasks', taskId, 'work');
  const path = relative(workPath, resolve(workPath, value)).replaceAll('\\', '/');
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

function reviewSequences(
  snapshot: ProjectSnapshot,
  artifact: Artifact,
  author: Task,
  verdict: 'pass' | 'changes_requested',
  after: number,
) {
  return snapshot.evidence.flatMap((evidence) => {
    const task = snapshot.tasks.find((entry) => entry.id === evidence.taskId);
    const detail = receipt(evidence);
    if (
      !task ||
      task.kind !== 'review' ||
      task.commissionId !== snapshot.commission.id ||
      task.agentId === author.agentId ||
      !snapshot.agents.some((agent) => agent.id === task.agentId) ||
      evidence.kind !== 'review' ||
      evidence.status !== (verdict === 'pass' ? 'passed' : 'failed') ||
      detail?.verdict !== verdict ||
      !evidence.artifactVersionIds.includes(artifact.versionId) ||
      !Array.isArray(detail.authorTaskIds) ||
      !detail.authorTaskIds.includes(author.id) ||
      !Array.isArray(detail.evidenceIds)
    )
      return [];
    const submitted = sequence(snapshot, 'review_submitted', task.id, { operationId: evidence.id });
    const read = snapshot.evidence.some((inspection) => {
      if (
        inspection.taskId !== task.id ||
        inspection.kind !== 'tool' ||
        inspection.status !== 'passed' ||
        !detail.evidenceIds.includes(inspection.id) ||
        !inspection.artifactVersionIds.includes(artifact.versionId)
      )
        return false;
      const verified = receipt(inspection);
      const source = verified?.args?.path ?? verified?.args?.source;
      if (
        typeof source !== 'string' ||
        pathKey(snapshot, task.id, source) !== pathKey(snapshot, task.id, artifact.relativePath) ||
        verified.result?.ok !== true ||
        !Array.isArray(verified.verifiedInputs) ||
        !verified.verifiedInputs.some(
          (input: { versionId: string; sha256: string }) =>
            input.versionId === artifact.versionId && input.sha256 === artifact.sha256,
        )
      )
        return false;
      if (verified.name === 'workspace_read') {
        if (
          !inspection.readProof?.complete ||
          inspection.readProof.sha256 !== artifact.sha256 ||
          inspection.readProof.bytes !== artifact.size
        )
          return false;
      } else if (verified.name !== 'inspect_delivery' || !verified.result.metadata?.document) {
        return false;
      }
      const inspected = sequence(snapshot, 'tool_finished', task.id, {
        operationId: inspection.id,
      });
      return inspected > after && inspected < submitted;
    });
    return read ? [submitted] : [];
  });
}

function writesTo(snapshot: ProjectSnapshot, taskId: string, path: string) {
  return snapshot.evidence.flatMap((evidence) => {
    if (evidence.taskId !== taskId || evidence.kind !== 'tool' || evidence.status !== 'passed')
      return [];
    const detail = receipt(evidence);
    if (
      !['workspace_write', 'workspace_patch'].includes(detail?.name) ||
      detail.result?.ok !== true ||
      typeof detail.args?.path !== 'string' ||
      pathKey(snapshot, taskId, detail.args.path) !== pathKey(snapshot, taskId, path)
    )
      return [];
    const event = sequence(snapshot, 'tool_finished', taskId, { operationId: evidence.id });
    return event < 0 ? [] : [event];
  });
}

function evidenceBound(
  snapshot: ProjectSnapshot,
  consultation: PeerConsultation,
  task: Task,
  asked: number,
  adopted: number,
) {
  if (
    !consultation.evidence.length ||
    !consultation.citations?.length ||
    !consultation.citations.every((id) => consultation.evidence.some((entry) => entry.id === id))
  )
    return false;
  return consultation.evidence.every((entry) => {
    if (entry.ref.kind === 'read') {
      const evidenceId = entry.ref.evidenceId;
      const evidence = snapshot.evidence.find((candidate) => candidate.id === evidenceId);
      const detail = evidence && receipt(evidence);
      if (
        evidence?.taskId !== task.id ||
        evidence.kind !== 'tool' ||
        evidence.status !== 'passed' ||
        detail?.name !== 'workspace_read' ||
        detail.result?.ok !== true ||
        !evidence.readProof?.complete ||
        evidence.readProof.sha256 !== entry.sha256 ||
        evidence.readProof.relativePath !== entry.relativePath
      )
        return false;
      const read = sequence(snapshot, 'tool_finished', task.id, { operationId: evidenceId });
      return (
        read > 0 &&
        read < asked &&
        !writesTo(snapshot, task.id, evidence.readProof.relativePath).some(
          (write) => write > read && write < adopted,
        )
      );
    }
    const versionId = entry.ref.versionId;
    const artifact = snapshot.artifacts.find((candidate) => candidate.versionId === versionId);
    if (
      !artifact ||
      artifact.commissionId !== snapshot.commission.id ||
      artifact.sha256 !== entry.sha256 ||
      (artifact.taskId !== task.id && !task.inputVersions.includes(versionId))
    )
      return false;
    const published = sequence(snapshot, 'artifact_available', artifact.taskId, {
      artifactVersionId: versionId,
    });
    if (published <= 0 || published >= asked) return false;
    if (artifact.validity === 'current') return true;
    // A quoted version can become obsolete after adoption. It must have
    // existed at consultation time, and its replacement must follow adoption.
    return snapshot.artifacts.some(
      (candidate) =>
        candidate.commissionId === snapshot.commission.id &&
        candidate.previousVersionId === versionId &&
        sequence(snapshot, 'artifact_available', candidate.taskId, {
          artifactVersionId: candidate.versionId,
        }) > adopted,
    );
  });
}

export function checkPeerProof(stage: StageReport): CheckRecord[] {
  const missing: CheckRecord = {
    name: 'peer-proof-missing',
    status: 'failed',
    detail:
      'No independently verifiable chain from returned draft through peer advice, adoption, correction and fresh review',
  };
  const snapshot = stage.snapshot;
  if (!snapshot) return [missing];
  for (const consultation of snapshot.consultations ?? []) {
    const task = snapshot.tasks.find((entry) => entry.id === consultation.taskId);
    if (
      !task ||
      task.commissionId !== snapshot.commission.id ||
      task.kind === 'review' ||
      !task.replacesTaskId ||
      consultation.commissionId !== snapshot.commission.id ||
      consultation.revision !== snapshot.commission.revision ||
      consultation.askerId !== task.agentId ||
      consultation.askerId === consultation.partnerId ||
      !snapshot.agents.some((agent) => agent.id === consultation.askerId) ||
      !snapshot.agents.some((agent) => agent.id === consultation.partnerId) ||
      !['adopted', 'expired'].includes(consultation.status) ||
      !consultation.answer?.trim() ||
      !consultation.decision?.adopted ||
      !consultation.decision.reason.trim()
    )
      continue;
    const binding = { operationId: consultation.id };
    const asked = sequence(snapshot, 'peer_asked', task.id, binding);
    const answered = sequence(snapshot, 'peer_answered', task.id, binding);
    const adopted = sequence(snapshot, 'peer_adopted', task.id, binding);
    const expired = sequence(snapshot, 'peer_expired', task.id, binding);
    if (
      !(asked > 0 && asked < answered && answered < adopted) ||
      (expired > 0 && expired < adopted) ||
      !evidenceBound(snapshot, consultation, task, asked, adopted)
    )
      continue;

    const originalAuthor = snapshot.tasks.find((entry) => entry.id === task.replacesTaskId);
    if (
      !originalAuthor ||
      originalAuthor.agentId !== task.agentId ||
      originalAuthor.commissionId !== snapshot.commission.id ||
      sequence(snapshot, 'rework_created', task.id) <= 0 ||
      sequence(snapshot, 'rework_created', task.id) >= asked
    )
      continue;
    const corrected = snapshot.artifacts.filter(
      (artifact) =>
        artifact.taskId === task.id &&
        artifact.commissionId === snapshot.commission.id &&
        artifact.validity === 'current',
    );
    for (const artifact of corrected) {
      const draft = snapshot.artifacts.find(
        (candidate) => candidate.versionId === artifact.previousVersionId,
      );
      if (
        !draft ||
        draft.taskId !== originalAuthor.id ||
        draft.commissionId !== snapshot.commission.id ||
        draft.validity !== 'stale' ||
        draft.sha256 === artifact.sha256 ||
        draft.relativePath !== artifact.relativePath
      )
        continue;
      const published = sequence(snapshot, 'artifact_available', task.id, {
        artifactVersionId: artifact.versionId,
      });
      if (published <= adopted || (expired > 0 && expired < published)) continue;
      if (consultation.status === 'expired' && expired <= published) continue;
      const writes = writesTo(snapshot, task.id, artifact.relativePath);
      if (
        !writes.some((write) => write > adopted && write < published) ||
        writes.some((write) => write < adopted)
      )
        continue;
      const initialPublication = sequence(snapshot, 'artifact_available', originalAuthor.id, {
        artifactVersionId: draft.versionId,
      });
      if (initialPublication <= 0) continue;
      const returned = reviewSequences(
        snapshot,
        draft,
        originalAuthor,
        'changes_requested',
        initialPublication,
      );
      if (!returned.some((event) => event < asked)) continue;
      const verified = reviewSequences(snapshot, artifact, task, 'pass', published);
      if (!verified.length) continue;
      return [
        {
          name: 'peer-proof',
          status: 'passed',
          detail:
            'Returned draft, peer question with bound evidence, cited answer, adoption, same-author correction and independent corrected-version review are linked in event order.',
        },
      ];
    }
  }
  return [missing];
}
