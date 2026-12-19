import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { ProjectSnapshot } from '../../packages/contracts/src/index';
import { readArtifact } from '../../packages/artifacts/src/index';

export function countToolReceipts(snapshot: Pick<ProjectSnapshot, 'evidence' | 'events'>) {
  const counts: Record<string, number> = {};
  const receipts = snapshot.evidence.filter(({ kind }) => kind === 'tool');
  for (const receipt of receipts) {
    const { name } = JSON.parse(receipt.detail) as { name?: string };
    assert(typeof name === 'string' && name.length > 0, 'Tool receipt missing its name');
    assert.equal(receipt.status, 'passed', `Tool ${name} failed`);
    counts[name] = (counts[name] ?? 0) + 1;
  }
  const started = snapshot.events.filter(({ type }) => type === 'tool_started').length;
  const finished = snapshot.events.filter(({ type }) => type === 'tool_finished').length;
  assert.equal(started, finished, 'Tool start and finish event counts differ');
  assert.equal(finished, receipts.length, 'Tool event and receipt counts differ');
  return counts;
}

export async function sceneOutcome(dataRoot: string, snapshot: ProjectSnapshot) {
  const files = await Promise.all(
    snapshot.artifacts
      .filter(({ validity }) => validity === 'current')
      .map(async (artifact) => ({
        path: artifact.relativePath,
        sha256: createHash('sha256')
          .update(await readArtifact(dataRoot, artifact))
          .digest('hex'),
      })),
  );
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, calls: countToolReceipts(snapshot), status: snapshot.commission.status };
}
