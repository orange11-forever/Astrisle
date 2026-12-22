import { afterEach, expect, it } from 'vitest';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LifeEvent } from '../../packages/contracts/src/island-life';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { createLifeState } from '../../packages/domain/src/island-life';

const noon = new Date(2026, 11, 20, 12).getTime();
const halfHour = 1_800_000;
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-life-usage-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const open = () => {
    const store = new RuntimeStore(root);
    let closed = false;
    const close = () => {
      if (!closed) store.close();
      closed = true;
    };
    cleanups.push(close);
    return { store, close, usage: store.lifeUsage! };
  };
  const current = open();
  for (const id of ['a', 'b'])
    current.store.addWorkspace({
      id,
      name: id,
      sourcePath: root,
      workPath: root,
      createdAt: new Date(noon).toISOString(),
    });
  return { ...current, open };
}
function event(n: number, now: number, workspaceId = 'a'): LifeEvent {
  return {
    eventId: 'event-' + n,
    workspaceId,
    kind: 'appointment_kept',
    partnerIds: ['mori', 'luma'],
    placeId: 'tea-chair',
    occurredAt: now,
  };
}

it('does not refill a shared daily limit on rollback or forgetting', async () => {
  const { usage, store, close, open } = await fixture();
  expect(usage?.settings()).toMatchObject({ enabled: false, dailyLimit: 3, revision: 0 });
  expect(usage.reserveLifeCall(event(0, noon), noon)).toBeUndefined();
  const input = { requestId: 'enable', expectedRevision: 0, enabled: true, dailyLimit: 3 };
  expect(usage.updateSettings(input, 'provider')).toMatchObject({ enabled: true, revision: 1 });
  expect(usage.updateSettings(input, 'provider')).toMatchObject({ enabled: true, revision: 1 });
  expect(() => usage.updateSettings({ ...input, dailyLimit: 4 }, 'provider')).toThrow();
  const first = usage.reserveLifeCall(event(1, noon), noon)!;
  expect(first).toBeDefined();
  expect(usage.reserveLifeCall(event(2, noon, 'b'), noon)).toBeUndefined();
  usage.finishLifeCall(first.id, 'success', { inputTokens: 2, outputTokens: 3 });
  expect(
    usage.reserveLifeCall(event(2, noon + halfHour - 1, 'b'), noon + halfHour - 1),
  ).toBeUndefined();
  const second = usage.reserveLifeCall(event(2, noon + halfHour, 'b'), noon + halfHour)!;
  expect(second).toBeDefined();
  usage.finishLifeCall(second.id, 'failed');
  const third = usage.reserveLifeCall(event(3, noon + 2 * halfHour), noon + 2 * halfHour)!;
  expect(third).toBeDefined();
  usage.finishLifeCall(third.id, 'success');
  expect(usage.reserveLifeCall(event(4, noon + 3 * halfHour), noon + 3 * halfHour)).toBeUndefined();
  expect(usage.view(noon + 3 * halfHour)).toMatchObject({
    used: 3,
    usage: { inputTokens: 2, outputTokens: 3 },
    unknownUsage: 2,
  });
  store.islandLife!.forget('a');
  expect(usage.view(noon - 86400000)).toMatchObject({ used: 3 });
  close();
  const restored = open().usage;
  expect(
    restored.reserveLifeCall(event(1, noon + 3 * halfHour), noon + 3 * halfHour),
  ).toBeUndefined();
  expect(restored.view(noon - 86400000)).toMatchObject({ used: 3 });
});

it('preserves cooldown over midnight and charges an unknown interrupted call on restart', async () => {
  const { usage, close, open } = await fixture();
  usage.updateSettings(
    { requestId: 'enable', expectedRevision: 0, enabled: true, dailyLimit: 3 },
    'provider',
  );
  const late = new Date(2026, 11, 20, 23, 55).getTime();
  const reservation = usage.reserveLifeCall(event(1, late), late)!;
  expect(reservation).toBeDefined();
  close();
  const restored = open().usage;
  restored.recoverInterrupted();
  expect(restored.view(late).calls).toContainEqual(
    expect.objectContaining({ id: reservation.id, outcome: 'interrupted' }),
  );
  expect(restored.reserveLifeCall(event(2, late + 600000, 'b'), late + 600000)).toBeUndefined();
  const next = restored.reserveLifeCall(event(3, late + halfHour, 'b'), late + halfHour)!;
  expect(next).toBeDefined();
  expect(restored.view(late + halfHour).used).toBe(1);
  restored.finishLifeCall(reservation.id, 'success');
  expect(
    restored.reserveLifeCall(event(4, late + 2 * halfHour), late + 2 * halfHour),
  ).toBeUndefined();
  restored.finishLifeCall(next.id, 'cancelled', undefined, false);
  expect(restored.view(late + halfHour).used).toBe(0);
  expect(restored.reserveLifeCall(event(3, late + halfHour, 'b'), late + halfHour)).toBeUndefined();
});

it('retains the first tea identity after a forgotten ungenerated meeting', async () => {
  const { usage, store } = await fixture();
  const first = { ...event(1, noon), kind: 'first_tea' as const };
  store.islandLife!.save(createLifeState('a'), [first]);
  usage.rememberFirstEvents([first]);
  store.islandLife!.forget('a');
  expect(store.islandLife!.memories('a', noon)).toEqual([]);
  usage.updateSettings(
    { requestId: 'enable', expectedRevision: 0, enabled: true, dailyLimit: 3 },
    'provider',
  );
  expect(
    usage.reserveLifeCall(
      { ...first, eventId: 'later', occurredAt: noon + halfHour },
      noon + halfHour,
    ),
  ).toBeUndefined();
  expect(usage.view(noon + halfHour).used).toBe(0);
  expect(
    usage.reserveLifeCall(
      { ...first, workspaceId: 'b', eventId: 'other-island', occurredAt: noon + halfHour },
      noon + halfHour,
    ),
  ).toBeDefined();
});
