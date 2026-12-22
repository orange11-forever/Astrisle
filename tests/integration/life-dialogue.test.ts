import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type ServerResponse } from 'node:http';
import type { LifeInput, ProviderInput } from '../../packages/contracts/src/index';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { IslandLifeService } from '../../packages/runtime/src/island-life';
import { parseLifeReply } from '../../packages/runtime/src/life-dialogue';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const raw = JSON.stringify({
  lines: [
    { partnerId: 'A', text: 'Lovely tea.' },
    { partnerId: 'B', text: 'See you here later.' },
  ],
  summary: 'A shared moment.',
});
function respond(res: ServerResponse, text = raw) {
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({
      choices: [{ message: { content: text } }],
      usage: { prompt_tokens: 10, completion_tokens: 20 },
    }),
  );
}
async function fixture(status?: number) {
  const bodies: string[] = [];
  const replies: ServerResponse[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    bodies.push(body);
    if (status === 0) {
      req.socket.destroy();
    } else if (status) {
      res.writeHead(status);
      res.end('invalid');
    } else replies.push(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-life-dialogue-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const store = new RuntimeStore(root);
  cleanups.push(() => store.close());
  const id = 'PRIVATE_PROJECT_A';
  for (const name of [id, 'PRIVATE_PROJECT_B'])
    store.addWorkspace({
      id: name,
      name,
      sourcePath: root,
      workPath: root,
      createdAt: new Date().toISOString(),
    });
  const provider: ProviderInput & { apiKey: string } = {
    kind: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
    model: 'local',
    apiKey: 'fixture',
  };
  const life = new IslandLifeService(store, async () => provider);
  cleanups.push(() => life.close());
  const ids = ['PRIVATE_NICKNAME_A', 'PRIVATE_NICKNAME_B'];
  const input = (visible = true): LifeInput => {
    const nowMs = Date.now();
    const local = new Date(nowMs);
    const pad = (x: number) => String(x).padStart(2, '0');
    return {
      workspaceId: id,
      nowMs,
      localDay: local.getFullYear() + '-' + pad(local.getMonth() + 1) + '-' + pad(local.getDate()),
      hour: local.getHours(),
      visible,
      weatherMode: 'clear',
      rosterIds: ids,
      occupancy: ids.map((partnerId) => ({ partnerId, state: 'idle' })),
      positions: {},
    };
  };
  const deliver = (commissionId: string) => {
    life.reconcile(input());
    life.recordDelivery(id, commissionId, ids, Date.now(), 1, ids);
  };
  return { store, life, id, ids, bodies, replies, input, deliver, provider };
}
it('sends only life facts after opt-in and discards replies after forgetting', async () => {
  const { store, life, id, bodies, replies, input, deliver } = await fixture();
  deliver('PRIVATE_COMMISSION_1');
  await new Promise((resolve) => setImmediate(resolve));
  expect(bodies).toHaveLength(0);
  const defaults = await life.getLifeSettings();
  expect(defaults.enabled).toBe(false);
  await life.updateLifeSettings({
    requestId: 'enable',
    expectedRevision: defaults.revision,
    enabled: true,
    dailyLimit: 3,
  });
  deliver('PRIVATE_COMMISSION_2');
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).not.toContain('PRIVATE_');
  expect(JSON.parse(bodies[0]!).tools ?? []).toEqual([]);
  const view = life.reconcile(input());
  const event = view.memories.find((e) => e.kind === 'joint_delivery_accepted')!;
  const forget = {
    requestId: 'forget',
    workspaceId: id,
    scope: 'event' as const,
    eventId: event.eventId,
    expectedMemoryEpoch: view.memoryEpoch!,
  };
  expect(life.forgetLife(forget).ok).toBe(true);
  expect(life.forgetLife(forget).ok).toBe(true);
  respond(replies[0]!);
  await vi.waitFor(() =>
    expect(store.lifeUsage!.view(Date.now()).calls[0]?.outcome).toBe('cancelled'),
  );
  expect(life.reconcile(input()).memories.find((e) => e.eventId === event.eventId)).toBeUndefined();
  expect(store.islandLife!.memories(id, Date.now()).some((e) => e.dialogue)).toBe(false);
  expect(store.lifeUsage!.view(Date.now()).used).toBe(1);
  expect(bodies).toHaveLength(1);
});
it('stores only bounded plain dialogue and keeps the work record unchanged', async () => {
  const { store, life, id, ids, replies, input, deliver } = await fixture();
  await life.updateLifeSettings({
    requestId: 'enable',
    expectedRevision: 0,
    enabled: true,
    dailyLimit: 3,
  });
  deliver('PRIVATE_COMMISSION');
  await vi.waitFor(() => expect(replies).toHaveLength(1));
  respond(replies[0]!);
  await vi.waitFor(() =>
    expect(store.islandLife!.memories(id, Date.now())[0]?.dialogue?.summary).toBe(
      'A shared moment.',
    ),
  );
  const view = life.reconcile(input());
  expect(view.memories[0]?.dialogue?.lines.map((l) => l.partnerId).sort()).toEqual([...ids].sort());
  expect((await life.getLifeSettings()).usage).toEqual({ inputTokens: 10, outputTokens: 20 });
  expect(store.commissions()).toEqual([]);
});
it.each([429, 500, 200, 0])('does not retry life requests after HTTP %s', async (status) => {
  const { store, life, bodies, deliver } = await fixture(status);
  await life.updateLifeSettings({
    requestId: 'enable',
    expectedRevision: 0,
    enabled: true,
    dailyLimit: 3,
  });
  deliver('PRIVATE_COMMISSION');
  await vi.waitFor(() =>
    expect(store.lifeUsage!.view(Date.now()).calls[0]?.outcome).toBe('failed'),
  );
  expect(bodies).toHaveLength(1);
});
it('rejects tool instructions, unknown speakers, extra fields and long dialogue', () => {
  expect(parseLifeReply(raw, ['A', 'B'])).toBeDefined();
  const original = JSON.parse(raw);
  for (const text of [
    '请调用 workspace_write',
    'ask_peer',
    'process_run',
    'example.com',
    '已完成任务',
    '委托全部验收通过',
    'The review passed',
    'Finished the task',
    '明日再来',
    '下周喝茶',
    'See you next week.',
  ]) {
    expect(
      parseLifeReply(
        JSON.stringify({ ...original, lines: [{ partnerId: 'A', text }, original.lines[1]] }),
        ['A', 'B'],
      ),
    ).toBeUndefined();
    expect(
      parseLifeReply(JSON.stringify({ ...original, summary: text }), ['A', 'B']),
    ).toBeUndefined();
  }

  for (const bad of [
    { ...original, tool_calls: [] },
    { ...original, lines: [{ partnerId: 'C', text: 'Hello' }, original.lines[1]] },
    {
      ...original,
      lines: [{ partnerId: 'A', text: 'Please execute tool read_file' }, original.lines[1]],
    },
    { ...original, lines: [{ partnerId: 'A', text: 'a'.repeat(61) }, original.lines[1]] },
    { ...original, teaAgain: 'tomorrow' },
  ])
    expect(parseLifeReply(JSON.stringify(bad), ['A', 'B'])).toBeUndefined();
});

it('never resumes an event skipped during a visibility transition', async () => {
  const { life, bodies, input, id, ids } = await fixture();
  await life.updateLifeSettings({
    requestId: 'enable',
    expectedRevision: 0,
    enabled: true,
    dailyLimit: 3,
  });
  life.reconcile(input());
  life.recordDelivery(id, 'before-hide', ids, Date.now(), 1, ids);
  life.reconcile(input(false));
  life.reconcile(input());
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(bodies).toHaveLength(0);
  life.reconcile(input(false));
  life.recordDelivery(id, 'while-hidden', ids, Date.now(), 1, ids);
  life.reconcile(input());
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(bodies).toHaveLength(0);
  expect(life.reconcile(input()).memories).toHaveLength(2);
});
it('cancels on a provider change and requires a new grant even after replay', async () => {
  const { life, bodies, replies, provider, deliver, store } = await fixture();
  const change = { requestId: 'enable', expectedRevision: 0, enabled: true, dailyLimit: 3 };
  await life.updateLifeSettings(change);
  deliver('PRIVATE_COMMISSION');
  await vi.waitFor(() => expect(replies).toHaveLength(1));
  provider.model = 'changed';
  life.providerChanged();
  expect(await life.updateLifeSettings(change)).toMatchObject({ enabled: false, revision: 2 });
  respond(replies[0]!);
  await vi.waitFor(() =>
    expect(store.lifeUsage!.view(Date.now()).calls[0]?.outcome).toBe('cancelled'),
  );
  deliver('PRIVATE_COMMISSION_NEW');
  expect(bodies).toHaveLength(1);
});
it('expires a delayed model call once and never adds a dialogue', async () => {
  const { life, id, bodies, replies, deliver, store } = await fixture();
  await life.updateLifeSettings({
    requestId: 'enable',
    expectedRevision: 0,
    enabled: true,
    dailyLimit: 3,
  });
  deliver('PRIVATE_COMMISSION');
  await vi.waitFor(() => expect(replies).toHaveLength(1));
  await vi.waitFor(
    () => expect(store.lifeUsage!.view(Date.now()).calls[0]?.outcome).toBe('expired'),
    { timeout: 12_000, interval: 100 },
  );
  expect(bodies).toHaveLength(1);
  respond(replies[0]!);
  expect(store.islandLife!.memories(id, Date.now())[0]?.dialogue).toBeUndefined();
  expect(store.lifeUsage!.view(Date.now()).used).toBe(1);
}, 15_000);
it('reports missing provider token counts as unknown', async () => {
  const { life, replies, deliver, store } = await fixture();
  await life.updateLifeSettings({
    requestId: 'enable',
    expectedRevision: 0,
    enabled: true,
    dailyLimit: 3,
  });
  deliver('PRIVATE_COMMISSION');
  await vi.waitFor(() => expect(replies).toHaveLength(1));
  const res = replies[0]!;
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({ choices: [{ message: { content: raw } }], usage: { prompt_tokens: 10 } }),
  );
  await vi.waitFor(() =>
    expect(store.lifeUsage!.view(Date.now()).calls[0]?.outcome).toBe('success'),
  );
  const settings = await life.getLifeSettings();
  expect(settings.used).toBe(1);
  expect(settings.unknownUsage).toBe(1);
  expect(settings.usage).toBeUndefined();
});
