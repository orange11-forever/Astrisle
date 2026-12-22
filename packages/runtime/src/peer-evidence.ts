import { isAbsolute, resolve } from 'node:path';
import type {
  Evidence,
  PeerRef,
  PeerExcerpt,
  ProjectSnapshot,
  Task,
} from '../../contracts/src/index';
import {
  blobPath,
  MAX_ARTIFACT_BYTES,
  readVerifiedFile,
  readVersionBytes,
} from '../../artifacts/src/index';
import { MAX_PEER_READ_BYTES, isPeerText } from '../../executor/src/index';
import { assertPlainPath, guardPath } from '../../executor/src/path-guard';
import { redact } from '../../executor/src/process';

function receiptDetail(evidence: Evidence) {
  try {
    return JSON.parse(evidence.detail);
  } catch {
    return undefined;
  }
}

async function readExcerpt(
  snapshot: ProjectSnapshot,
  task: Task,
  evidenceId: string,
  workPath: string,
) {
  const evidence = snapshot.evidence.find((entry) => entry.id === evidenceId);
  if (evidence?.taskId !== task.id || task.commissionId !== snapshot.commission.id)
    throw new Error('Read reference is outside the task scope');
  const detail = receiptDetail(evidence);
  const proof = evidence.readProof;
  if (
    evidence.kind !== 'tool' ||
    evidence.status !== 'passed' ||
    detail?.name !== 'workspace_read' ||
    detail?.result?.ok !== true ||
    !proof?.complete ||
    !Number.isSafeInteger(proof.bytes) ||
    proof.bytes < 0 ||
    proof.bytes > MAX_PEER_READ_BYTES ||
    typeof proof.relativePath !== 'string'
  )
    throw new Error('Read proof is incomplete; read the entire small UTF-8 file again');
  const relativePath = proof.relativePath;
  if (isAbsolute(relativePath)) throw new Error('Read reference is outside the task scope');
  let bytes;
  try {
    const file = await guardPath(
      relativePath,
      {
        workPath,
        scope: { readRoots: [], writeRoots: [] },
      },
      false,
    );
    bytes = await readVerifiedFile(file, proof.sha256, MAX_PEER_READ_BYTES, proof.bytes);
  } catch {
    throw new Error('Read proof is stale or outside the task scope; read the file again');
  }
  if (!Buffer.isBuffer(bytes) || !isPeerText(bytes))
    throw new Error('Read proof is stale; read the file again');
  return { sha256: proof.sha256, relativePath, excerpt: bytes.toString('utf8') };
}

async function versionExcerpt(
  snapshot: ProjectSnapshot,
  task: Task,
  versionId: string,
  dataRoot: string,
  workPath: string,
) {
  const version = snapshot.artifacts.find((artifact) => artifact.versionId === versionId);
  if (
    !version ||
    version.commissionId !== snapshot.commission.id ||
    (version.taskId !== task.id && !task.inputVersions.includes(versionId))
  )
    throw new Error('Artifact reference is outside the task scope');
  if (version.validity !== 'current')
    throw new Error('Artifact reference is stale; select the current version');
  let bytes;
  try {
    await assertPlainPath(blobPath(dataRoot, version.sha256));
    bytes = await readVersionBytes(dataRoot, version, MAX_ARTIFACT_BYTES);
  } catch {
    throw new Error('Artifact reference is stale; immutable version could not be verified');
  }
  if (!Buffer.isBuffer(bytes))
    throw new Error('Artifact reference is stale; immutable version could not be verified');
  if (isPeerText(bytes)) return { sha256: version.sha256, excerpt: bytes.toString('utf8') };
  // Binary documents are represented solely by a successful structural read of this
  // exact version from the task that asks the question.
  for (const evidence of [...snapshot.evidence].reverse()) {
    if (evidence.taskId !== task.id || evidence.kind !== 'tool' || evidence.status !== 'passed')
      continue;
    const detail = receiptDetail(evidence);
    if (
      detail?.name !== 'inspect_delivery' ||
      detail.result?.ok !== true ||
      typeof detail.args?.source !== 'string' ||
      resolve(workPath, detail.args.source) !== resolve(workPath, version.relativePath) ||
      !Array.isArray(detail.verifiedInputs) ||
      !detail.verifiedInputs.some(
        (input: { versionId: string; sha256: string }) =>
          input.versionId === version.versionId && input.sha256 === version.sha256,
      ) ||
      !detail.result.metadata?.document ||
      typeof detail.result.metadata.document !== 'object'
    )
      continue;
    return {
      sha256: version.sha256,
      excerpt: JSON.stringify({
        document: detail.result.metadata.document,
        verification: detail.result.metadata.verification,
      }),
    };
  }
  throw new Error(
    'Binary artifact inspection is incomplete; use inspect_delivery on the pinned version first',
  );
}

export async function resolvePeerEvidence(
  snapshot: ProjectSnapshot,
  task: Task,
  refs: PeerRef[],
  workPath: string,
  signal: AbortSignal,
  dataRoot = resolve(snapshot.workspace.workPath, '../../..'),
  extraSecrets?: readonly string[],
): Promise<PeerExcerpt[]> {
  if (
    task.commissionId !== snapshot.commission.id ||
    !snapshot.tasks.some((entry) => entry.id === task.id)
  )
    throw new Error('Task is outside the commission scope');
  if (!Array.isArray(refs) || refs.length < 1 || refs.length > 4)
    throw new Error('Select between one and four evidence references');
  const limit = Math.floor(4000 / refs.length);
  const excerpts: PeerExcerpt[] = [];
  for (const ref of refs) {
    signal.throwIfAborted();
    const verified =
      ref.kind === 'read'
        ? await readExcerpt(snapshot, task, ref.evidenceId, workPath)
        : await versionExcerpt(snapshot, task, ref.versionId, dataRoot, workPath);
    signal.throwIfAborted();
    excerpts.push({
      id: 'E' + (excerpts.length + 1),
      ref,
      ...verified,
      excerpt: redact(verified.excerpt, extraSecrets).slice(0, limit),
    });
  }
  return excerpts;
}
