import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { LifeEvent, LifeInput } from '../../packages/contracts/src/island-life';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { createLifeState } from '../../packages/domain/src/island-life';
import { IslandLifeService } from '../../packages/runtime/src/island-life';
import { IslandPresence } from '../../packages/runtime/src/island-presence';
import { seedReview, reviewProject } from '../fixtures/review-project';

const baseTime = Date.UTC(2026, 11, 20, 12);
const dayMs = 24 * 60 * 60 * 1000;
const cleanups: Array<() => unknown> = [];

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-life-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const store = new RuntimeStore(root);
  for (const id of ['island-a', 'island-b']) {
    store.addWorkspace({
      id,
      name: id,
      sourcePath: root,
      workPath: root,
      createdAt: new Date(baseTime).toISOString(),
    });
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    store.close();
  };
  cleanups.push(close);
  return { root, store, close };
}

function event(i: number, workspaceId = 'island-a', partnerIds = ['mori', 'luma']): LifeEvent {
  return {
    eventId: 'tea-' + i,
    workspaceId,
    kind: 'first_tea',
    partnerIds,
    occurredAt: baseTime + i,
    placeId: 'tea-table',
  };
}

function input(nowMs: number, visible = true): LifeInput {
  return {
    workspaceId: 'island-a',
    nowMs,
    localDay: new Date(nowMs).toISOString().slice(0, 10),
    hour: 12,
    visible,
    weatherMode: 'clear',
    rosterIds: ['mori', 'luma'],
    occupancy: ['mori', 'luma'].map((partnerId) => ({ partnerId, state: 'idle' })),
    positions: {},
  };
}

describe('island life recovery', () => {
  it('includes a draining call on first subscription after its task changed status', async () => {
    const { root, store } = await fixture();
    await seedReview(root);
    const snapshot = store.get(reviewProject.commissionId);
    snapshot.tasks[0].status = 'rework_required';
    snapshot.commission.status = 'active';
    store.save(snapshot);
    const running = new Map([
      [
        'mori',
        {
          commissionId: reviewProject.commissionId,
          taskId: reviewProject.authorId,
          controller: new AbortController(),
          promise: Promise.resolve(),
        },
      ],
    ]);
    const islands = new IslandPresence(store, running);
    cleanups.push(() => islands.close());
    const view = islands.set('island-a', 'clear', {
      visible: true,
      rosterIds: ['mori', 'luma'],
      generation: 'initial',
    });
    expect(view.occupancy[0]).toEqual({ partnerId: 'mori', state: 'busy_elsewhere' });
    expect(view.activities.flatMap((a) => a.partnerIds)).not.toContain('mori');
    running.clear();
    islands.observe(snapshot);
    expect(islands.get('island-a').occupancy[0].state).toBe('idle');
  });

  it('continues scheduling in memory when a valid JSON checkpoint has invalid relationship data', async () => {
    const { root, store } = await fixture();
    store.islandLife!.save(createLifeState('island-a'), []);
    const db = new DatabaseSync(join(root, 'astrisle.sqlite'));
    try {
      db.exec("UPDATE island_life SET data=json_set(data,'$.relationships',json('true'))");
    } finally {
      db.close();
    }
    const service = new IslandLifeService(store);
    cleanups.push(() => service.close());
    const first = service.reconcile({
      ...input(baseTime),
      positions: { mori: [1.5, -7.1], luma: [-2.6, -6.55] },
    });
    expect(first.degraded).toBe(true);
    const tea = first.activities.find((a) => a.partnerIds.length === 2)!;
    const next = service.reconcile(input(tea.endsAtMs));
    expect(next.memories.map((e) => e.kind)).toEqual(['first_tea']);
    expect(service.nextAtMs).toBeGreaterThan(tea.endsAtMs);
  });
  it('deduplicates unordered participant pairs, keeps 30 recent memories and expires them after 30 days', async () => {
    const { root, store, close } = await fixture();
    const life = store.islandLife!;
    const state = createLifeState('island-a', 42);
    state.lastEffectiveMs = baseTime + 31;
    const events = Array.from({ length: 31 }, (_, i) => event(i + 1));
    life.save(state, [...events, { ...events[0]!, partnerIds: ['luma', 'mori'] }]);
    life.save(state, events);
    expect(life.memories('island-a', baseTime + 31)).toHaveLength(30);
    expect(life.memories('island-a', baseTime + 31)[0]?.eventId).toBe('tea-31');
    expect(life.memories('island-a', baseTime + 31)[0]?.partnerIds).toEqual(['luma', 'mori']);
    expect(life.memories('island-b', baseTime + 31)).toEqual([]);

    close();
    const reopened = new RuntimeStore(root);
    cleanups.push(() => reopened.close());
    const restored = reopened.islandLife!;
    expect(restored.memories('island-a', baseTime + 31)).toHaveLength(30);
    expect(restored.memories('island-a', baseTime + 31 + 30 * dayMs)).toEqual([]);
    restored.save({ ...state, lastEffectiveMs: baseTime + 31 + 30 * dayMs }, events);
    expect(restored.memories('island-a', baseTime + 31 + 30 * dayMs)).toEqual([]);
  });

  it('never invents meetings after sleep or restores a cleared memory', async () => {
    const { root, store, close } = await fixture();
    const life = store.islandLife!;
    const state = createLifeState('island-a', 42);
    state.lastEffectiveMs = baseTime + 1;
    state.reservations = { 'tea-chair': 'mori', 'tea-guest': 'luma' };
    state.activities = [
      {
        id: 'unfinished',
        kind: 'tea',
        phase: 'active',
        partnerIds: ['mori', 'luma'],
        placeId: 'tea-table',
        seats: { mori: 'tea-chair', luma: 'tea-guest' },
        arrivalMs: { mori: baseTime, luma: baseTime },
        startedAtMs: baseTime,
        activeAtMs: baseTime,
        endsAtMs: baseTime + 18_000,
      },
    ];
    life.save(state, [event(1)]);
    life.forget('island-a', 'tea-1');
    const clearedState = life.load('island-a')!;
    expect(clearedState.memoryEpoch).toBe(state.memoryEpoch + 1);
    life.save(state, [event(1)]);
    life.save(clearedState, [event(1)]);
    expect(life.memories('island-a', baseTime + 1)).toEqual([]);

    close();
    const reopened = new RuntimeStore(root);
    cleanups.push(() => reopened.close());
    expect(reopened.islandLife!.load('island-a')?.reservations).toEqual({});
    expect(reopened.islandLife!.load('island-a')?.activities).toEqual([]);
    const service = new IslandLifeService(reopened);
    cleanups.push(() => service.close());
    expect(service.reconcile(input(baseTime + 5 * 60_000)).memories).toEqual([]);
    expect(service.reconcile(input(baseTime + 5 * 60_000, false)).activities).toEqual([]);
    expect(service.reconcile(input(baseTime + dayMs)).memories).toEqual([]);
    expect(service.reconcile(input(baseTime)).memories).toEqual([]);
  });

  it('records one real observed tea and cancels meetings interrupted by hiding or clock rollback', async () => {
    const { root, store, close } = await fixture();
    const service = new IslandLifeService(store);
    cleanups.push(() => service.close());
    const begin = {
      ...input(baseTime),
      positions: { mori: [1.5, -7.1], luma: [-2.6, -6.55] } as LifeInput['positions'],
    };
    const initial = service.reconcile(begin);
    const tea = initial.activities.find((activity) => activity.partnerIds.length === 2)!;
    expect(tea.kind).toBe('tea');
    expect(
      service.reconcile(input(tea.activeAtMs)).activities.find((activity) => activity.id === tea.id)
        ?.phase,
    ).toBe('active');
    expect(service.reconcile(input(tea.endsAtMs)).memories).toHaveLength(1);
    expect(service.reconcile(input(tea.endsAtMs)).memories).toHaveLength(1);

    const other = (nowMs: number, visible = true): LifeInput => ({
      ...begin,
      workspaceId: 'island-b',
      nowMs,
      visible,
    });
    const pair = service
      .reconcile(other(tea.endsAtMs))
      .activities.find((activity) => activity.partnerIds.length === 2)!;
    expect(pair.kind).toBe('tea');
    service.reconcile(other(pair.activeAtMs));
    expect(service.reconcile(other(pair.activeAtMs + 1, false)).activities).toEqual([]);
    expect(service.nextAtMs).toBe(Infinity);
    expect(service.reconcile(other(pair.endsAtMs)).memories).toEqual([]);
    expect(service.reconcile(other(pair.endsAtMs - 1)).activities).toEqual([]);
    expect(service.nextAtMs).toBe(pair.endsAtMs + 1);
    expect(service.reconcile(other(pair.endsAtMs + 1)).memories).toEqual([]);
    service.close();
    close();

    const reopened = new RuntimeStore(root);
    cleanups.push(() => reopened.close());
    expect(reopened.islandLife!.load('island-a')?.activities).toEqual([]);
    expect(reopened.islandLife!.load('island-a')?.reservations).toEqual({});
    expect(reopened.islandLife!.memories('island-a', tea.endsAtMs)).toHaveLength(1);
    expect(reopened.islandLife!.memories('island-b', pair.endsAtMs)).toEqual([]);
  });

  it('keeps the other tea participant at the same seat when one partner is removed', async () => {
    const { store } = await fixture();
    const service = new IslandLifeService(store);
    cleanups.push(() => service.close());
    const initial = service.reconcile({
      ...input(baseTime),
      positions: { mori: [1.5, -7.1], luma: [-2.6, -6.55] },
    });
    const tea = initial.activities.find((activity) => activity.partnerIds.length === 2)!;
    service.reconcile(input(tea.activeAtMs));
    service.updateRoster(['luma']);
    const after = service.reconcile({
      ...input(tea.activeAtMs + 1),
      rosterIds: ['luma'],
      occupancy: [{ partnerId: 'luma', state: 'idle' }],
    });
    expect(after.activities.find((activity) => activity.partnerIds.includes('luma'))).toMatchObject(
      {
        kind: 'tea',
        seats: { luma: tea.seats.luma },
        phase: 'active',
      },
    );
    expect(after.memories).toEqual([]);
  });
  it('removes a deleted partner from all island states, including an unopened island', async () => {
    const { store } = await fixture();
    const life = store.islandLife!;
    for (const workspaceId of ['island-a', 'island-b']) {
      const state = createLifeState(workspaceId, 42);
      state.lastEffectiveMs = baseTime + 2;
      state.preferences = {
        mori: { interests: {}, recent: ['tea'] },
        luma: { interests: {}, recent: ['tea'] },
      };
      state.relationships = { '["luma","mori"]': 1 };
      life.save(state, [event(2, workspaceId)]);
    }
    const service = new IslandLifeService(store);
    cleanups.push(() => service.close());
    service.reconcile(input(baseTime + 2));
    service.updateRoster(['luma', 'new-id']);
    service.close();
    for (const workspaceId of ['island-a', 'island-b']) {
      const state = life.load(workspaceId)!;
      expect(Object.keys(state.preferences)).toContain('luma');
      expect(Object.keys(state.preferences)).not.toContain('mori');
      expect(state.relationships).toEqual({});
      expect(life.memories(workspaceId, baseTime + 2)).toEqual([]);
      expect(state.memoryEpoch).toBe(1);
    }
  });

  it('stores completed deliveries as private, pair-scoped events without creating work outbox events', async () => {
    const { root, store } = await fixture();
    const service = new IslandLifeService(store);
    cleanups.push(() => service.close());
    service.updateRoster(['mori', 'luma', 'sora']);
    service.recordDelivery('island-b', 'private-commission', ['mori', 'luma', 'sora'], baseTime);
    service.recordDelivery('island-b', 'private-commission', ['sora', 'luma', 'mori'], baseTime);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const memories = store.islandLife!.memories('island-b', baseTime);
    expect(memories).toHaveLength(3);
    expect(memories.every((memory) => memory.kind === 'joint_delivery_accepted')).toBe(true);
    expect(JSON.stringify(memories)).not.toContain('private-commission');
    service.forget('island-b');
    service.recordDelivery('island-b', 'private-commission', ['mori', 'luma', 'sora'], baseTime);
    service.close();
    expect(store.islandLife!.memories('island-b', baseTime)).toEqual([]);
    const db = new DatabaseSync(join(root, 'astrisle.sqlite'));
    cleanups.push(() => db.close());
    expect(db.prepare('SELECT count(*) AS n FROM outbox').get()?.n).toBe(0);
  });
  it('runs in memory after the isolated v9 migration fails', async () => {
    const { root, close } = await fixture();
    close();
    const db = new DatabaseSync(join(root, 'astrisle.sqlite'));
    db.exec(
      'DROP TABLE island_memories; DROP TABLE island_life; DELETE FROM migrations WHERE version=9; CREATE TABLE island_memories(invalid INTEGER);',
    );
    db.close();
    const reopened = new RuntimeStore(root);
    cleanups.push(() => reopened.close());
    expect(reopened.islandLife).toBeUndefined();
    const service = new IslandLifeService(reopened);
    cleanups.push(() => service.close());
    expect(service.reconcile(input(baseTime)).degraded).toBe(true);
    expect(reopened.workspaceExists('island-a')).toBe(true);
  });

  it('purges expired memory rows in unopened islands without clearing the replay watermark', async () => {
    const { root, store } = await fixture();
    const state = createLifeState('island-b');
    state.lastEffectiveMs = baseTime + 1;
    store.islandLife!.save(state, [event(1, 'island-b')]);
    const service = new IslandLifeService(store);
    cleanups.push(() => service.close());
    service.reconcile(input(baseTime + 1 + 30 * dayMs));
    service.close();
    const db = new DatabaseSync(join(root, 'astrisle.sqlite'));
    cleanups.push(() => db.close());
    expect(
      db.prepare("SELECT count(*) AS n FROM island_memories WHERE workspace_id='island-b'").get()
        ?.n,
    ).toBe(0);
    store.islandLife!.save(state, [event(1, 'island-b')]);
    expect(store.islandLife!.memories('island-b', baseTime + 1)).toEqual([]);
  });
  it('degrades to fresh local simulation after a corrupt life checkpoint is read', async () => {
    const { root, store } = await fixture();
    store.islandLife!.save(createLifeState('island-a'), []);
    const db = new DatabaseSync(join(root, 'astrisle.sqlite'));
    cleanups.push(() => db.close());
    db.exec("UPDATE island_life SET data='invalid JSON' WHERE workspace_id='island-a'");
    const service = new IslandLifeService(store);
    cleanups.push(() => service.close());
    const view = service.reconcile(input(baseTime));
    expect(view.degraded).toBe(true);
    expect(view.activities.length).toBeGreaterThan(0);
    expect(view.memories).toEqual([]);
    expect(store.workspaceExists('island-a')).toBe(true);
  });
  it('rolls back a checkpoint when its event insertion fails', async () => {
    const { root, store } = await fixture();
    const life = store.islandLife!;
    const state = createLifeState('island-a');
    life.save(state, []);
    const db = new DatabaseSync(join(root, 'astrisle.sqlite'));
    cleanups.push(() => db.close());
    db.exec(
      "CREATE TRIGGER reject_life_event BEFORE INSERT ON island_memories BEGIN SELECT RAISE(ABORT, 'event failed'); END;",
    );
    expect(() =>
      life.save({ ...state, revision: 1, lastEffectiveMs: baseTime + 1 }, [event(1)]),
    ).toThrow('event failed');
    expect(life.load('island-a')?.revision).toBe(0);
    expect(life.memories('island-a', baseTime + 1)).toEqual([]);
    expect(store.workspaceExists('island-a')).toBe(true);
  });

  it('does not persist unchanged render-frequency observations', async () => {
    const { root, store } = await fixture();
    const service = new IslandLifeService(store);
    cleanups.push(() => service.close());
    const db = new DatabaseSync(join(root, 'astrisle.sqlite'));
    cleanups.push(() => db.close());
    db.exec(`
      CREATE TABLE life_checkpoint_writes(revision INTEGER);
      CREATE TRIGGER count_life_insert BEFORE INSERT ON island_life
      BEGIN INSERT INTO life_checkpoint_writes VALUES(1); END;
    `);
    service.reconcile(input(baseTime));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(db.prepare('SELECT count(*) AS n FROM life_checkpoint_writes').get()?.n).toBe(1);
    for (let frame = 0; frame < 50; frame++) service.reconcile(input(baseTime));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(db.prepare('SELECT count(*) AS n FROM life_checkpoint_writes').get()?.n).toBe(1);
  });
  it('defers SQLite writes, reports write failure on the next view, and keeps work available', async () => {
    const { root, store } = await fixture();
    const service = new IslandLifeService(store);
    cleanups.push(() => service.close());
    const db = new DatabaseSync(join(root, 'astrisle.sqlite'));
    cleanups.push(() => db.close());
    db.exec(
      "CREATE TRIGGER reject_life_save BEFORE INSERT ON island_life BEGIN SELECT RAISE(ABORT, 'write failed'); END;",
    );
    const initial = service.reconcile(input(baseTime));
    expect(initial.workspaceId).toBe('island-a');
    expect(initial.degraded).toBeUndefined();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(service.reconcile(input(baseTime + 1000)).degraded).toBe(true);
    expect(store.workspaces()).toHaveLength(2);
  });
});
