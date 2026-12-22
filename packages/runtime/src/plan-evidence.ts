import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { Artifact, Evidence, PeerRef, ProjectSnapshot, Task } from '../../contracts/src/index';
import {
  blobPath,
  MAX_ARTIFACT_BYTES,
  readVerifiedFile,
  readVersionBytes,
} from '../../artifacts/src/index';
import { assertPlainPath, guardPath } from '../../executor/src/path-guard';
import type { StoredCall } from '../../persistence/src/index';
import { resolvePeerEvidence } from './peer-evidence';
import { canonical, redactString } from './runtime-helpers';

/** A planner receives receipt facts and digests, never raw tool arguments, results or file paths. */
export interface PlanEvidence {
  id: string;
  kind: 'tool' | 'consultation';
  summary: string;
  sha256: string;
  sources: { id: string; sha256: string }[];
}

type ReceiptLookup = (id: string) => StoredCall | undefined;

function digest(value: unknown) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Evidence has no valid receipt');
  return value as Record<string, unknown>;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);
}

function sameIds(a: unknown, b: string[]) {
  return Array.isArray(a) && canonical([...a].sort()) === canonical([...b].sort());
}

function finishedTool(snapshot: ProjectSnapshot, task: Task, id: string, getCall: ReceiptLookup) {
  const evidence = snapshot.evidence.find((entry) => entry.id === id);
  if (
    !evidence ||
    evidence.taskId !== task.id ||
    evidence.kind !== 'tool' ||
    evidence.status === 'not_run'
  )
    throw new Error('Select a current tool receipt from your own task');
  const detail = record(JSON.parse(evidence.detail));
  if (!identifier(detail.runId) || !identifier(detail.name))
    throw new Error('Evidence has no valid tool receipt');
  const receipt = getCall(detail.runId);
  const ok = evidence.status === 'passed';
  if (
    !receipt ||
    receipt.id !== detail.runId ||
    receipt.state !== 'finished' ||
    receipt.projectId !== task.commissionId ||
    receipt.taskId !== task.id ||
    receipt.request.kind !== 'tool' ||
    receipt.request.name !== detail.name ||
    receipt.request.revision !== snapshot.commission.revision ||
    canonical(receipt.request.args) !== canonical(detail.args)
  )
    throw new Error('Tool receipt is outside the current task or revision');
  const { evidenceId, inputVersionIds, ...result } = record(receipt.result);
  const metadata = result.metadata as Record<string, unknown> | undefined;
  if (
    evidenceId !== id ||
    result.ok !== ok ||
    (typeof result.code === 'string' && result.code.toLowerCase() === 'outcome_unknown') ||
    metadata?.stopStatus === 'outcome_unknown' ||
    canonical(result) !== canonical(detail.result) ||
    !sameIds(inputVersionIds, task.inputVersions) ||
    !Array.isArray(detail.verifiedInputs)
  )
    throw new Error('Tool receipt is stale, inconsistent or has an unknown outcome');
  // Current events bind the result to an actor as well. Older persisted tools
  // still have an exact evidence ID and run ID in their durable receipt.
  const events = snapshot.events.filter(
    (event) => event.type === 'tool_finished' && event.operationId === id,
  );
  if (
    events.some(
      (event) =>
        event.agentId !== task.agentId ||
        event.taskId !== task.id ||
        event.commissionId !== task.commissionId,
    )
  )
    throw new Error('Tool receipt belongs to a different actor');
  const verifiedInputs = detail.verifiedInputs.map((input) => {
    const version = record(input);
    if (
      !identifier(version.versionId) ||
      typeof version.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(version.sha256)
    )
      throw new Error('Tool receipt has an invalid version reference');
    return { versionId: version.versionId, sha256: version.sha256 };
  });
  if (
    new Set(verifiedInputs.map((input) => input.versionId)).size !== verifiedInputs.length ||
    !sameIds(
      evidence.artifactVersionIds,
      task.kind === 'review' ? verifiedInputs.map((input) => input.versionId) : task.inputVersions,
    )
  )
    throw new Error('Tool receipt version references are inconsistent');
  return { evidence, detail, receipt, result, metadata, verifiedInputs, ok, name: detail.name };
}

function currentVersion(snapshot: ProjectSnapshot, task: Task, versionId: string): Artifact {
  const version = snapshot.artifacts.find((artifact) => artifact.versionId === versionId);
  if (
    !version ||
    version.commissionId !== task.commissionId ||
    version.validity !== 'current' ||
    (version.taskId !== task.id && !task.inputVersions.includes(versionId))
  )
    throw new Error('Referenced artifact is stale or outside the current task');
  return version;
}

async function verifyVersion(
  dataRoot: string,
  version: Artifact,
  signal: AbortSignal,
  workPath?: string,
) {
  signal.throwIfAborted();
  try {
    await assertPlainPath(blobPath(dataRoot, version.sha256));
    if (!Buffer.isBuffer(await readVersionBytes(dataRoot, version, MAX_ARTIFACT_BYTES)))
      throw new Error('Version changed');
    if (workPath) {
      const target = await guardPath(
        version.relativePath,
        { workPath, scope: { readRoots: [], writeRoots: [] } },
        false,
      );
      if (
        target !== resolve(workPath, version.relativePath) ||
        !Buffer.isBuffer(
          await readVerifiedFile(target, version.sha256, MAX_ARTIFACT_BYTES, version.size),
        )
      )
        throw new Error('Input changed');
    }
  } catch {
    throw new Error('Referenced artifact is stale; exact version could not be verified');
  }
  signal.throwIfAborted();
  return { id: version.versionId, sha256: version.sha256 };
}

function assertCompleteRead(evidence: Evidence, metadata: Record<string, unknown> | undefined) {
  if (
    !evidence.readProof?.complete ||
    canonical(evidence.readProof) !== canonical(metadata?.readProof)
  )
    throw new Error('Read proof is incomplete; read the entire small UTF-8 file again');
}

export async function resolvePlanEvidence(
  snapshot: ProjectSnapshot,
  task: Task,
  refs: { evidenceIds: string[]; consultationIds: string[] },
  workPath: string,
  signal: AbortSignal,
  dataRoot: string,
  getCall: ReceiptLookup,
  extraSecrets?: readonly string[],
): Promise<PlanEvidence[]> {
  const current = snapshot.tasks.find((entry) => entry.id === task.id);
  if (
    !current ||
    current.commissionId !== snapshot.commission.id ||
    current.commissionId !== task.commissionId ||
    current.agentId !== task.agentId ||
    ['cancelled', 'rework_required'].includes(current.status) ||
    current.agentId === 'user' ||
    !snapshot.agents.some((agent) => agent.id === current.agentId)
  )
    throw new Error('Task is no longer current');
  task = current;
  if (!Array.isArray(refs.evidenceIds) || !Array.isArray(refs.consultationIds))
    throw new Error('Select evidence or consultation IDs');
  const ids = [...refs.evidenceIds, ...refs.consultationIds];
  if (
    ids.length < 1 ||
    ids.length > 4 ||
    !ids.every(identifier) ||
    new Set(ids).size !== ids.length
  )
    throw new Error('Select between one and four distinct evidence references');

  const pinned: PlanEvidence['sources'] = [];
  for (const versionId of [...task.inputVersions].sort()) {
    pinned.push(await verifyVersion(dataRoot, currentVersion(snapshot, task, versionId), signal));
  }
  const resolved: PlanEvidence[] = [];
  for (const id of [...refs.evidenceIds].sort()) {
    signal.throwIfAborted();
    const tool = finishedTool(snapshot, task, id, getCall);
    const sources = [...pinned];
    if (tool.ok && tool.name === 'workspace_read') {
      assertCompleteRead(tool.evidence, tool.metadata);
      const [read] = await resolvePeerEvidence(
        snapshot,
        task,
        [{ kind: 'read', evidenceId: id }],
        workPath,
        signal,
        dataRoot,
        extraSecrets,
      );
      sources.push({ id, sha256: read.sha256 });
    }
    for (const { versionId, sha256 } of tool.verifiedInputs.sort((a, b) =>
      a.versionId.localeCompare(b.versionId),
    )) {
      const version = currentVersion(snapshot, task, versionId);
      if (version.sha256 !== sha256) throw new Error('Referenced artifact is stale');
      const verified = await verifyVersion(dataRoot, version, signal, workPath);
      if (!sources.some((source) => source.id === versionId)) sources.push(verified);
    }
    const code =
      typeof tool.result.code === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(tool.result.code)
        ? ` (${redactString(tool.result.code, extraSecrets)})`
        : '';
    const exitCode =
      typeof tool.metadata?.exitCode === 'number' && Number.isSafeInteger(tool.metadata.exitCode)
        ? `, exit code ${tool.metadata.exitCode}`
        : '';
    resolved.push({
      id,
      kind: 'tool',
      summary: `${tool.name}: ${tool.ok ? 'success' : 'failure'}${code}${exitCode}`,
      sha256: digest([
        snapshot.commission.revision,
        task.id,
        task.agentId,
        tool.evidence,
        tool.receipt,
        sources,
      ]),
      sources: sources.slice(0, 4),
    });
  }
  for (const id of [...refs.consultationIds].sort()) {
    signal.throwIfAborted();
    const c = snapshot.consultations?.find((entry) => entry.id === id);
    const receipt = getCall(id);
    if (
      !c ||
      c.commissionId !== task.commissionId ||
      c.taskId !== task.id ||
      c.askerId !== task.agentId ||
      c.revision !== snapshot.commission.revision ||
      c.partnerId === c.askerId ||
      c.partnerId === 'user' ||
      !snapshot.agents.some((agent) => agent.id === c.partnerId) ||
      !['answered', 'adopted'].includes(c.status) ||
      (c.status === 'adopted' && c.decision?.adopted !== true) ||
      !c.answeredAt ||
      !c.answer?.trim() ||
      !c.citations?.length ||
      !receipt ||
      receipt.id !== id ||
      receipt.state !== 'finished' ||
      receipt.projectId !== task.commissionId ||
      receipt.taskId !== task.id ||
      receipt.request.kind !== 'peer_model' ||
      canonical(receipt.result) !== canonical({ ok: true, status: 'answered' })
    )
      throw new Error('Select a current, cited answer to your own consultation');
    if (
      new Set(c.citations).size !== c.citations.length ||
      c.citations.some((citation) => !c.evidence.some((source) => source.id === citation)) ||
      new Set(c.evidence.map((source) => source.id)).size !== c.evidence.length ||
      new Set(c.evidence.map((source) => canonical(source.ref))).size !== c.evidence.length
    )
      throw new Error('Consultation citations are inconsistent');
    const references: PeerRef[] = c.evidence.map((source) => source.ref);
    for (const ref of references) {
      if (ref.kind === 'read') {
        const tool = finishedTool(snapshot, task, ref.evidenceId, getCall);
        assertCompleteRead(tool.evidence, tool.metadata);
      }
    }
    const checked = await resolvePeerEvidence(
      snapshot,
      task,
      references,
      workPath,
      signal,
      dataRoot,
      extraSecrets,
    );
    if (checked.some((source, index) => source.sha256 !== c.evidence[index].sha256))
      throw new Error('Consultation evidence is stale');
    resolved.push({
      id,
      kind: 'consultation',
      summary: `Peer consultation: ${c.status} with ${c.citations.length} cited source(s)`,
      sha256: digest([snapshot.commission.revision, task.id, task.agentId, c, receipt, pinned]),
      sources: [
        ...checked.map((source) => ({
          id: source.ref.kind === 'read' ? source.ref.evidenceId : source.ref.versionId,
          sha256: source.sha256,
        })),
      ],
    });
  }
  signal.throwIfAborted();
  return resolved;
}
