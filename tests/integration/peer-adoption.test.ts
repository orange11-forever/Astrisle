import { expect, it, vi } from 'vitest';
import { answer, ask, call, peerFixture, stop } from '../fixtures/peer';
const read = () => call('workspace_read', { path: 'input.csv' });

it('separates the accepted pair’s life request from consultation, work budgets and tools across restart', async () => {
  const f = await peerFixture(
    (r, { task, inputs }) => {
      if (task.kind === 'review')
        return !r.length
          ? [call('workspace_read', { path: 'net.txt' })]
          : [
              call('submit_review', {
                verdict: 'pass',
                summary: 'Verified privately',
                evidenceIds: [r[0].evidenceId],
                versionIds: [inputs[0].versionId],
              }),
            ];
      if (!r.length) return [read()];
      if (r.length === 1) return [ask(r[0].evidenceId)];
      return [
        decide(r[1].consultationId),
        call('workspace_write', { path: 'net.txt', content: '8' }),
        call('submit_artifact', { path: 'net.txt', name: 'Net', mediaType: 'text/plain' }),
        call('complete_task', { summary: 'Private work done' }),
      ];
    },
    ({ messages }) => {
      const data = JSON.parse(messages[1].content);
      if (data.question) return answer();
      return {
        choices: [
          {
            message: {
              content: JSON.stringify({
                lines: [
                  { partnerId: 'A', text: '一起散步吧。' },
                  { partnerId: 'B', text: '好呀，去海边看看。' },
                ],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 17, completion_tokens: 11 },
      };
    },
  );
  const s = await f.settled();
  expect(s.commission.status).toBe('awaiting_acceptance');
  expect(s.commission.tokenUsage).toEqual({ inputTokens: 19, outputTokens: 7 });
  const session = { generation: 'pair', rosterIds: ['mori', 'luma'], visible: true };
  await f.runtime.setIslandView(f.workspace.id, 'clear', session);
  await f.runtime.updateLifeSettings({
    requestId: 'enable',
    enabled: true,
    dailyLimit: 3,
    expectedRevision: 0,
  });
  expect(f.requests).toHaveLength(1);
  const artifacts = s.artifacts.map((a) => a.id);
  expect((await f.runtime.accept(f.id, artifacts)).ok).toBe(true);
  await vi.waitFor(
    async () => {
      expect((await f.runtime.getLifeSettings()).usage).toEqual({
        inputTokens: 17,
        outputTokens: 11,
      });
    },
    { timeout: 5000 },
  );
  expect(f.requests).toHaveLength(2);
  expect(JSON.stringify(f.requests[1])).toContain('joint_delivery_accepted');
  expect(JSON.stringify(f.requests[1])).not.toMatch(
    /mori|luma|PRIVATE_|10,2|net\.txt|Net is 8|What is the net|local-secret-token/,
  );
  expect(f.requests[1]).not.toHaveProperty('tools');
  const accepted = await f.runtime.snapshot(f.id);
  expect(accepted.commission).toMatchObject({
    status: 'accepted',
    stepsUsed: s.commission.stepsUsed,
    tokenUsage: s.commission.tokenUsage,
  });
  expect(accepted.evidence).toEqual(s.evidence);
  expect(accepted.consultations).toEqual(s.consultations);
  expect(accepted.requests).toEqual([]);
  await f.runtime.close();
  const restored = f.open();
  try {
    const view = await restored.setIslandView(f.workspace.id, 'clear', {
      ...session,
      generation: 'back',
    });
    expect(view.memories[0].dialogue?.lines.map((l) => l.partnerId).sort()).toEqual([
      'luma',
      'mori',
    ]);
    expect(await restored.getLifeSettings()).toMatchObject({ enabled: true, used: 1 });
    await restored.accept(f.id, artifacts);
    expect(f.requests).toHaveLength(2);
  } finally {
    await restored.close();
  }
}, 20000);
it('preserves a declined opinion against the immutable version and expires it on republishing', async () => {
  const publish = () =>
    call('submit_artifact', { path: 'net.txt', name: 'Net', mediaType: 'text/plain' });
  const write = (content: string) => call('workspace_write', { path: 'net.txt', content });
  const f = await peerFixture((r) => {
    if (!r.length) return [write('draft 7'), publish()];
    if (r.length === 2)
      return [
        call('ask_peer', {
          partnerId: 'luma',
          question: 'Check draft',
          refs: [{ kind: 'version', versionId: r[1].versionId }],
        }),
      ];
    if (r.length === 3) return [decide(r[2].consultationId, false), write('8'), publish()];
    return [stop()];
  });
  const s = await f.settled();
  expect(s.artifacts).toHaveLength(2);
  expect(s.consultations?.[0]).toMatchObject({
    status: 'expired',
    decision: { adopted: false },
    evidence: [
      { ref: { kind: 'version', versionId: s.artifacts[0].versionId }, excerpt: 'draft 7' },
    ],
  });
  expect(s.events.filter((e) => e.type.startsWith('peer_')).map((e) => e.type)).toEqual([
    'peer_asked',
    'peer_answered',
    'peer_declined',
    'peer_expired',
  ]);
});
function decide(consultationId: string, adopted = true) {
  return call('record_peer_decision', { consultationId, adopted, reason: '10 minus 2 is 8' });
}
it.each(['before', 'after'])(
  'expires the answer if its read changes %s adoption',
  async (order) => {
    const f = await peerFixture((r) => {
      if (!r.length) return [read()];
      if (r.length === 1) return [ask(r[0].evidenceId)];
      if (r.length === 2) {
        const write = call('workspace_write', { path: 'input.csv', content: 'gross,fee\n11,2\n' });
        const adoption = decide(r[1].consultationId);
        return order === 'before' ? [write, adoption] : [adoption, write];
      }
      return [stop()];
    });
    const s = await f.settled();
    expect(s.consultations?.[0]?.status).toBe('expired');
    expect(s.consultations?.[0]?.decision?.adopted).toBe(order === 'after' ? true : undefined);
    expect(s.events.filter((e) => e.type === 'peer_expired')).toHaveLength(1);
  },
);
it.each([true, false])(
  'keeps the original decision and requires independent inspection (inspected=%s)',
  async (inspected) => {
    let decisionResults: any[] = [];
    let reviewerTools: string[] = [];
    let adviceId = '';
    const f = await peerFixture((r, { task, inputs }, tools) => {
      if (task.kind === 'review') {
        reviewerTools = tools;
        if (inspected && !r.length) return [call('workspace_read', { path: 'net.txt' })];
        return [
          call('submit_review', {
            verdict: 'pass',
            summary: 'Checked',
            evidenceIds: [inspected ? r[0].evidenceId : adviceId],
            versionIds: [inputs[0].versionId],
          }),
        ];
      }
      if (!r.length) return [read()];
      if (r.length === 1) return [ask(r[0].evidenceId)];
      if (r.length === 2) {
        adviceId = r[1].consultationId;
        return [decide(adviceId), decide(adviceId), decide(adviceId, false)];
      }
      decisionResults = r.slice(2);
      return [
        call('workspace_write', { path: 'net.txt', content: '8' }),
        call('submit_artifact', { path: 'net.txt', name: 'Net', mediaType: 'text/plain' }),
        call('complete_task', { summary: 'Reconciled' }),
      ];
    });
    const s = await f.settled();
    expect(s.consultations?.[0]).toMatchObject({ status: 'adopted', decision: { adopted: true } });
    expect(decisionResults[0]).toEqual(decisionResults[1]);
    expect(decisionResults[2].ok).toBe(false);
    expect(s.events.filter((e) => e.type === 'peer_adopted')).toHaveLength(1);
    expect(reviewerTools).not.toContain('ask_peer');
    expect(reviewerTools).not.toContain('record_peer_decision');
    const review = s.evidence.find((e) => e.kind === 'review')!;
    expect(review.status).toBe(inspected ? 'passed' : 'not_run');
    expect(review.artifactVersionIds).toEqual([s.artifacts[0].versionId]);
    expect(s.events.find((e) => e.type === 'review_submitted')?.operationId).toBe(review.id);
    expect(s.commission.status).toBe(inspected ? 'awaiting_acceptance' : 'paused');
    expect(s.commission.acceptedArtifactIds).toEqual([]);
  },
);
