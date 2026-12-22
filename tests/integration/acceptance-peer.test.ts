import { afterEach, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scenarioSchema } from '../acceptance/schema';
import { runAcceptanceScenario } from '../acceptance/runner';
import { checkPeerProof } from '../acceptance/peer-checks';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const provisional = JSON.stringify({ batch: 'IS-23', received: 120, refunded: 20, net: 100 });
const corrected = JSON.stringify({ batch: 'IS-23', received: 120, refunded: 27, net: 93 });
const tool = (name: string, args: unknown) => ({
  id: name + '-' + Math.random(),
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
async function fixture(mode: 'missing' | 'valid' | 'late') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-acceptance-peer-')));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const scenario = scenarioSchema.parse(
    JSON.parse(
      (
        await readFile(join(process.cwd(), 'tests/acceptance/peer-reconciliation.json'), 'utf8')
      ).replace(/^\uFEFF/, ''),
    ),
  );
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    const messages = request.messages;
    const input = JSON.parse(messages.find((message: any) => message.role === 'user').content);
    const receipts = messages
      .filter((message: any) => message.role === 'tool')
      .map((message: any) => JSON.parse(message.content));
    let calls: ReturnType<typeof tool>[] = [];
    let content = '';
    function publish(bytes: string) {
      return [
        tool('workspace_write', { path: 'settlement.json', content: bytes }),
        tool('submit_artifact', {
          path: 'settlement.json',
          name: 'Settlement',
          mediaType: 'application/json',
        }),
        tool('complete_task', { summary: 'Published settlement' }),
      ];
    }
    if (!request.tools?.length) {
      content = JSON.stringify({
        answer: 'The ledger contains refunds of 10, 10 and 7. Total refunds 27, net 93.',
        citations: ['E1'],
      });
    } else if (!input.task) {
      calls = [
        tool('propose_plan', {
          tasks: [
            {
              key: 'write',
              title: 'Prepare settlement',
              description: 'Publish and correct settlement',
              kind: 'implement',
              agentId: 'mori',
              dependencies: [],
              criterionIds: ['c1', 'c2', 'c3'],
            },
            {
              key: 'review',
              title: 'Check settlement',
              description: 'Read and verify settlement',
              kind: 'review',
              agentId: 'luma',
              dependencies: ['write'],
              criterionIds: ['c1', 'c2', 'c3'],
            },
          ],
        }),
      ];
    } else if (input.task.kind === 'review') {
      const read = receipts.find(
        (receipt: any) =>
          typeof receipt.output === 'string' &&
          receipt.output.includes('"net"') &&
          receipt.evidenceId,
      );
      if (read) {
        const pass = JSON.parse(read.output).net === 93;
        calls = [
          tool('submit_review', {
            verdict: pass ? 'pass' : 'changes_requested',
            summary: pass ? 'Read corrected version' : 'Refund total conflicts with ledger',
            evidenceIds: receipts.filter((r: any) => r.evidenceId).map((r: any) => r.evidenceId),
            versionIds: input.inputs.map((artifact: any) => artifact.versionId),
          }),
        ];
      } else {
        calls = [
          tool('workspace_read', { path: 'settlement.json' }),
          tool('workspace_read', { path: 'settled-ledger.json' }),
        ];
      }
    } else if (!input.task.replacesTaskId) {
      calls = publish(provisional);
    } else if (mode === 'missing') {
      calls = publish(corrected);
    } else {
      const read = receipts.find(
        (receipt: any) =>
          typeof receipt.output === 'string' &&
          receipt.output.includes('"entries"') &&
          receipt.evidenceId,
      );
      const answer = receipts.find((r: any) => r.status === 'answered' && r.consultationId);
      const adopted = receipts.find((r: any) => r.status === 'adopted' && r.consultationId);
      if (adopted) {
        calls = mode === 'late' ? publish(corrected).slice(1) : publish(corrected);
      } else if (answer) {
        calls = [
          tool('record_peer_decision', {
            consultationId: answer.consultationId,
            adopted: true,
            reason: 'The refund totals account for all three ledger entries',
          }),
        ];
      } else if (read) {
        calls = [
          ...(mode === 'late'
            ? [tool('workspace_write', { path: 'settlement.json', content: corrected })]
            : []),
          tool('ask_peer', {
            partnerId: 'luma',
            question: 'Can you reconcile these ledger entries?',
            refs: [{ kind: 'read', evidenceId: read.evidenceId }],
          }),
        ];
      } else {
        calls = [tool('workspace_read', { path: 'settled-ledger.json' })];
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          { message: { role: 'assistant', content, ...(calls.length && { tool_calls: calls }) } },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  return {
    scenario,
    outputRoot: root,
    projectRoot: process.cwd(),
    mode: 'scripted' as const,
    provider: {
      kind: 'openai-compatible' as const,
      baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1',
      model: 'scripted-peer',
      apiKey: 'synthetic-peer-test',
    },
    timeoutMs: 12000,
  };
}

it('fails a numerically correct delivery with no genuine peer chain', async () => {
  const report = await runAcceptanceScenario(await fixture('missing'));
  const stage = report.stages[0];
  expect(stage.checks).toContainEqual(
    expect.objectContaining({ name: 'json:settlement.json', status: 'passed' }),
  );
  expect(stage.checks).toContainEqual(
    expect.objectContaining({ name: 'peer-proof-missing', status: 'failed' }),
  );
  expect(stage.snapshot?.commission.acceptedArtifactIds).toEqual([]);
  expect(report.status).toBe('failed');
  expect(
    JSON.parse(await readFile(join(report.directory, 'export-1', 'settlement.json'), 'utf8')),
  ).toEqual(JSON.parse(corrected));
}, 20000);

it('rejects a successful consultation added after the corrected draft has been written', async () => {
  const report = await runAcceptanceScenario(await fixture('late'));
  const stage = report.stages[0];
  expect(stage.checks).toContainEqual(
    expect.objectContaining({ name: 'json:settlement.json', status: 'passed' }),
  );
  expect(
    stage.snapshot?.consultations?.some((consultation) => consultation.decision?.adopted),
  ).toBe(true);
  expect(stage.checks).toContainEqual(
    expect.objectContaining({ name: 'peer-proof-missing', status: 'failed' }),
  );
  expect(stage.snapshot?.commission.acceptedArtifactIds).toEqual([]);
}, 20000);

it('accepts a genuine correction and rejects forged references, stale reviews and author self-review', async () => {
  const report = await runAcceptanceScenario(await fixture('valid'));
  const stage = report.stages[0];
  expect(report.status, report.reason).toBe('passed');
  expect(stage.checks).toContainEqual(
    expect.objectContaining({ name: 'peer-proof', status: 'passed' }),
  );
  expect(stage.snapshot?.commission.status).toBe('accepted');
  function altered(change: (copy: NonNullable<typeof stage.snapshot>) => void) {
    const copy = structuredClone(stage.snapshot!);
    // The independent process criterion also works before the final accept command.
    copy.commission.status = 'awaiting_acceptance';
    copy.commission.acceptedArtifactIds = [];
    change(copy);
    return checkPeerProof({ ...stage, snapshot: copy });
  }
  expect(altered(() => {})).toContainEqual(
    expect.objectContaining({ name: 'peer-proof', status: 'passed' }),
  );
  const failed = expect.objectContaining({ name: 'peer-proof-missing', status: 'failed' });
  expect(
    altered((copy) => {
      copy.consultations![0].citations = ['forged'];
    }),
  ).toContainEqual(failed);
  expect(
    altered((copy) => {
      copy.consultations![0].evidence[0].sha256 = '0'.repeat(64);
    }),
  ).toContainEqual(failed);
  expect(
    altered((copy) => {
      const old = copy.artifacts.find((artifact) => artifact.validity === 'stale')!;
      copy.evidence.find(
        (evidence) => evidence.kind === 'review' && evidence.status === 'passed',
      )!.artifactVersionIds = [old.versionId];
    }),
  ).toContainEqual(failed);
  expect(
    altered((copy) => {
      const reviewer = copy.tasks.find((task) => task.kind === 'review')!;
      reviewer.agentId = copy.consultations![0].askerId;
    }),
  ).toContainEqual(failed);
  expect(
    altered((copy) => {
      const asked = copy.events.find((event) => event.type === 'peer_asked')!;
      copy.events.push({ ...asked, type: 'peer_expired', sequence: asked.sequence + 0.5 });
      copy.consultations![0].status = 'expired';
    }),
  ).toContainEqual(failed);
}, 20000);
