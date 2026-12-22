import { expect, it, vi } from 'vitest';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { PeerConsultations } from '../../packages/runtime/src/peer-consultation';
import { setTimeout as delay } from 'node:timers/promises';
import { ask, call, peerFixture, stop } from '../fixtures/peer';

const read = () => call('workspace_read', { path: 'input.csv' });
it('answers busy without spending a step when two authors ask one another across islands', async () => {
  let readers = 0;
  const statuses: string[] = [];
  let release!: () => void;
  let finish!: () => void;
  const bothReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bothAnswered = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const f = await peerFixture(async (results, context) => {
    if (!results.length) return [read()];
    if (results.length === 1) {
      if (++readers === 2) release();
      await bothReady;
      return [
        ask(
          results[0].evidenceId,
          'Check totals',
          context.task.agentId === 'mori' ? 'luma' : 'mori',
        ),
      ];
    }
    statuses.push(results[1].status);
    if (statuses.length === 2) finish();
    await bothAnswered;
    return [stop()];
  });
  const other = await f.submit('Concurrent island');
  const s = await f.settled();
  expect(statuses).toEqual(['busy', 'busy']);
  expect(f.requests).toHaveLength(0);
  for (const snapshot of [s, await f.runtime.snapshot(other.id)]) {
    expect(snapshot.commission.stepsUsed).toBe(4);
    expect(snapshot.consultations ?? []).toEqual([]);
  }
}, 15000);
it('cannot cite a read truncated by the author model context even if the file fits the executor buffer', async () => {
  let receipts: any[] = [];
  const f = await peerFixture((r) => {
    if (!r.length)
      return [call('workspace_write', { path: 'input.csv', content: 'x'.repeat(34000) }), read()];
    if (r.length === 2) return [ask(r[1].evidenceId)];
    receipts = r;
    return [stop()];
  });
  const state = await f.settled();
  expect(receipts[1].truncated).toBe(true);
  expect(receipts[2].status).toBe('stale');
  expect(state.evidence[1].readProof?.complete).not.toBe(true);
  expect(f.requests).toHaveLength(0);
});

it('stops showing a previous answer to the next turn after the cited file changed', async () => {
  let historical: any;
  const f = await peerFixture((r) => {
    if (!r.length) return [read()];
    if (r.length === 1) return [ask(r[0].evidenceId)];
    if (r.length === 2) return [call('workspace_write', { path: 'input.csv', content: 'new' })];
    historical = r[1];
    return [stop()];
  });
  const state = await f.settled();
  expect(state.consultations?.[0]).toMatchObject({ status: 'expired', answer: 'Net is 8' });
  expect(historical).toMatchObject({ status: 'stale' });
  expect(historical).not.toHaveProperty('answer');
});

it('rejects a forged local reference in the answer text as well as the citation list', async () => {
  const f = await peerFixture(
    (r) => (!r.length ? [read()] : r.length === 1 ? [ask(r[0].evidenceId)] : [stop()]),
    () => ({
      choices: [
        {
          message: {
            content: JSON.stringify({
              answer: 'According to [E999], the net is 8',
              citations: ['E1'],
            }),
          },
        },
      ],
    }),
  );
  expect((await f.settled()).consultations?.[0].status).toBe('unavailable');
});
it('coalesces overlapping calls before either model reply and limits a stalled response to thirty seconds', async () => {
  let replies: unknown[] = [];
  const original = PeerConsultations.prototype.consult;
  // The ordinary task loop awaits each tool. Simulate duplicate concurrent delivery at this boundary.
  const spy = vi
    .spyOn(PeerConsultations.prototype, 'consult')
    .mockImplementationOnce(async function (this: PeerConsultations, ...args) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const first = original.apply(this, args);
      const duplicate = original.apply(this, args);
      const results = await Promise.all([first, duplicate]);
      replies = results;
      return results[0];
    });
  try {
    const f = await peerFixture(
      (r) => (!r.length ? [read()] : r.length === 1 ? [ask(r[0].evidenceId)] : [stop()]),
      () => undefined,
    );
    const deadline = Date.now() + 6000;
    while (!f.requests.length && Date.now() < deadline) await delay(10);
    expect(f.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect((await f.runtime.snapshot(f.id)).consultations?.[0].status).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    vi.useRealTimers();
    const state = await f.settled();
    expect(state.consultations?.map((c) => c.status)).toEqual(['timeout']);
    expect(replies).toHaveLength(2);
    expect(replies[0]).toEqual(replies[1]);
    expect(f.requests).toHaveLength(1);
    expect(state.commission.stepsUsed).toBe(5);
  } finally {
    vi.useRealTimers();
    spy.mockRestore();
  }
}, 15000);
it('shares duplicate evidence and charges exactly two peer sends within the work budget', async () => {
  let receipts: any[] = [];
  const f = await peerFixture((r) => {
    if (!r.length) return [read()];
    if (r.length === 1) {
      const id = r[0].evidenceId;
      return [
        ask(id, 'self', 'mori'),
        ask(id, 'forbidden', 'user'),
        ask(id, 'other', 'stranger'),
        ask(id),
        ask(id, '  What  is the net? '),
        ask(id, 'Check fee'),
        ask(id, 'Third'),
      ];
    }
    receipts = r;
    return [stop()];
  });
  const s = await f.settled();
  expect(f.requests).toHaveLength(2);
  expect(JSON.stringify(f.requests)).not.toMatch(/PRIVATE_|local-secret-token/);
  expect(JSON.stringify(f.requests[0])).toContain('10,2');
  expect(s.consultations).toHaveLength(2);
  expect(receipts[4]).toMatchObject({ status: 'answered', answer: 'Net is 8', citations: ['E1'] });
  expect(receipts[5]).toEqual(receipts[4]);
  expect(receipts[7].status).toBe('limit');
  expect(s.commission.stepsUsed).toBe(6);
  expect(s.commission.tokenUsage).toEqual({ inputTokens: 38, outputTokens: 14 });
  expect(s.events.filter((e) => e.type === 'peer_asked').map((e) => e.operationId)).toEqual(
    s.consultations?.map((c) => c.id),
  );
  expect(s.evidence.filter((e) => e.kind === 'review')).toHaveLength(0);
});

it('refuses the first peer call when the requesting turn used the last step', async () => {
  const f = await peerFixture((r) => (r.length ? [ask(r[0].evidenceId)] : [read()]), undefined, 3);
  const s = await f.settled();
  expect(s.commission.status).toBe('paused');
  expect(s.commission.stepsUsed).toBe(3);
  expect(f.requests).toHaveLength(0);
  expect(s.consultations ?? []).toEqual([]);
});

it('yields to work on another island and never replays an interrupted consultation', async () => {
  const f = await peerFixture(
    (r) => (!r.length ? [read()] : r.length === 1 ? [ask(r[0].evidenceId)] : [stop()]),
    () => undefined,
  );
  await f.runtime.setIslandView(f.workspace.id, 'clear', {
    generation: 'g',
    visible: true,
    rosterIds: ['mori', 'luma'],
  });
  await vi.waitFor(() => expect(f.requests).toHaveLength(1), { timeout: 6000 });
  expect(
    (await f.runtime.getIslandLife(f.workspace.id)).occupancy.find((p) => p.partnerId === 'luma')
      ?.state,
  ).toBe('working');
  const other = await f.submit('Other island');
  const s = await f.settled();
  expect(s.consultations?.[0]).toMatchObject({ status: 'cancelled' });
  expect(s.consultations?.[0].answer).toBeUndefined();
  expect((await f.runtime.snapshot(other.id)).tasks[0].attempts).toBe(1);
  await f.runtime.close();
  // Reconstruct a crash after reservation, before either nested receipt was closed.
  const store = new RuntimeStore(f.dataRoot);
  const crashed = store.get(f.id);
  const peer = crashed.consultations![0];
  peer.status = 'pending';
  crashed.commission.status = 'active';
  crashed.tasks[0].status = 'running';
  crashed.requests = [];
  store.transaction(() => {
    store.save(crashed);
    for (const kind of ['peer_tool', 'peer_model'])
      store.startCall('interrupted-' + kind, f.id, peer.taskId, { kind, name: 'ask_peer' });
  });
  store.close();
  const recovered = f.open();
  try {
    const after = await recovered.snapshot(f.id);
    expect(after.commission.status).toBe('paused');
    expect(after.consultations![0].status).toBe('cancelled');
    expect(after.requests).toEqual([]);
    expect(after.tasks[0].status).toBe('queued');
    expect(f.requests).toHaveLength(1);
  } finally {
    await recovered.close();
  }
}, 20000);

it.each(['bad-citation', 'native-tool', 'extra-field', 'insufficient'] as const)(
  'rejects %s as grounds for adoption',
  async (mode) => {
    const f = await peerFixture(
      (r) => {
        if (!r.length) return [read()];
        if (r.length === 1) return [ask(r[0].evidenceId)];
        if (r.length === 2)
          return [
            call('record_peer_decision', {
              consultationId: r[1].consultationId,
              adopted: true,
              reason: 'verified',
            }),
          ];
        return [stop()];
      },
      () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answer: 'Cannot tell',
                citations: mode === 'bad-citation' ? ['E3'] : mode === 'insufficient' ? [] : ['E1'],
                ...(mode === 'insufficient' ? { insufficient: true } : {}),
                ...(mode === 'extra-field' ? { command: 'publish' } : {}),
              }),
              ...(mode === 'native-tool'
                ? {
                    tool_calls: [
                      call('workspace_write', { path: 'unexpected.txt', content: 'bad' }),
                    ],
                  }
                : {}),
            },
          },
        ],
      }),
    );
    const s = await f.settled();
    expect(f.requests).toHaveLength(1);
    expect(s.consultations![0].status).toBe(mode === 'insufficient' ? 'answered' : 'unavailable');
    expect(s.consultations![0].decision).toBeUndefined();
    expect(s.evidence).toHaveLength(1);
  },
);
