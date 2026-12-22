import { describe, expect, it } from 'vitest';
import type { LifeInput, LifeState } from '@astrisle/contracts';
import { advanceLife, createLifeState } from '../../packages/domain/src/island-life';

const base: LifeInput = {
  workspaceId: 'island-1',
  nowMs: 90_000,
  localDay: '2026-12-20',
  hour: 13,
  visible: true,
  weatherMode: 'clear',
  rosterIds: ['mori', 'luma'],
  occupancy: [],
  positions: { mori: [1.5, -7.1], luma: [-2.6, -6.55] },
};

function start(input: Partial<LifeInput> = {}) {
  return advanceLife(createLifeState(base.workspaceId, 123), { ...base, ...input }).state;
}

function tick(state: LifeState, nowMs: number, input: Partial<LifeInput> = {}) {
  return advanceLife(state, { ...base, positions: {}, ...input, nowMs });
}

describe('deterministic island life', () => {
  it('keeps an already seated reviewer at the same tea seat until their task actually starts', () => {
    const first = start();
    const tea = first.activities.find((a) => a.partnerIds.length === 2)!;
    const queued = tick(first, base.nowMs + 1, {
      occupancy: [
        { partnerId: 'mori', state: 'queued' },
        { partnerId: 'luma', state: 'queued' },
      ],
    }).state;
    expect(queued.activities.find((a) => a.id === tea.id)?.seats).toEqual(tea.seats);
    const working = tick(queued, base.nowMs + 2, {
      occupancy: [
        { partnerId: 'mori', state: 'working' },
        { partnerId: 'luma', state: 'queued' },
      ],
    });
    expect(working.state.activities).toContainEqual(
      expect.objectContaining({
        id: tea.id,
        partnerIds: ['luma'],
        seats: { luma: tea.seats.luma },
      }),
    );
    expect(working.events).toEqual([]);
  });
  it('reserves both tea seats atomically and releases a late guest', () => {
    const pairInput: Partial<LifeInput> = {
      positions: { mori: [1.5, -7.1], luma: [1.45, 15.55] },
    };
    const first = start(pairInput);
    expect(first).toEqual(start(pairInput));
    const tea = first.activities.find((activity) => activity.partnerIds.length === 2)!;
    expect(tea.kind).toBe('tea');
    expect(Object.keys(first.reservations).sort()).toEqual(['tea-chair', 'tea-guest']);
    const earliest = Math.min(...Object.values(tea.arrivalMs));
    const latest = Math.max(...Object.values(tea.arrivalMs));
    expect(latest - earliest).toBeGreaterThan(20_000);
    const waiting = tick(first, earliest);
    expect(waiting.state.activities.find((activity) => activity.id === tea.id)?.phase).toBe(
      'waiting',
    );
    const before = tick(waiting.state, earliest + 19_999);
    expect(before.state.activities.find((activity) => activity.id === tea.id)?.phase).toBe(
      'waiting',
    );
    const expired = tick(before.state, earliest + 20_000);
    expect(
      expired.state.activities.find((activity) => activity.id === tea.id)?.partnerIds,
    ).toHaveLength(1);
    expect(expired.state.activities.find((activity) => activity.id === tea.id)?.phase).toBe(
      'active',
    );
    expect(expired.events).toEqual([]);
    const impossible = start({ positions: { mori: [1.5, -7.1], luma: [30, 30] } });
    expect(impossible.activities.some((activity) => activity.partnerIds.length > 1)).toBe(false);
    expect(Object.values(impossible.reservations)).not.toContain('luma');
  });

  it('interrupts a shared tea for actual work, keeps the idle partner in the same seat, and records no meeting', () => {
    const state = start();
    const tea = state.activities.find((entry) => entry.kind === 'tea')!;
    const time = Math.max(...Object.values(tea.arrivalMs));
    const active = tick(state, time).state;
    const interrupted = tick(active, time + 1, {
      occupancy: [{ partnerId: 'mori', state: 'busy_elsewhere' }],
    });
    expect(Object.values(interrupted.state.reservations)).not.toContain('mori');
    const remaining = interrupted.state.activities.find((entry) =>
      entry.partnerIds.includes('luma'),
    )!;
    expect(remaining).toMatchObject({
      kind: 'tea',
      seats: { luma: tea.seats.luma },
      phase: 'active',
    });
    expect(tick(interrupted.state, tea.endsAtMs).events).toEqual([]);
  });

  it('records a completed shared tea once and can honor its same-day follow-up without recursion', () => {
    const state = start();
    const tea = state.activities.find((entry) => entry.kind === 'tea')!;
    const active = tick(state, tea.activeAtMs).state;
    const completed = tick(active, tea.endsAtMs);
    expect(completed.events).toEqual([
      expect.objectContaining({
        kind: 'first_tea',
        partnerIds: ['luma', 'mori'],
        occurredAt: tea.endsAtMs,
      }),
    ]);
    expect(tick(completed.state, tea.endsAtMs).events).toEqual([]);
    expect(completed.state.appointments).toHaveLength(1);
    const appointment = completed.state.appointments[0];
    let current = completed.state;
    const events = [];
    for (
      let i = 0;
      i < 80 && current.nextAtMs > 0 && current.nextAtMs < appointment.dueAtMs + 180_000;
      i++
    ) {
      const result = tick(current, current.nextAtMs);
      current = result.state;
      events.push(...result.events);
      if (events.some((event) => event.kind === 'appointment_kept')) break;
    }
    expect(events.filter((event) => event.kind === 'appointment_kept')).toHaveLength(1);
    expect(current.appointments).toHaveLength(0);
  });

  it('cancels outdoor reservations for rain and never invents a meeting after a hidden or sleeping session', () => {
    const state = start();
    const tea = state.activities.find((entry) => entry.kind === 'tea')!;
    const rained = tick(state, tea.activeAtMs + 1, { weatherMode: 'rain' });
    expect(rained.state.activities.every((entry) => entry.kind === 'shelter')).toBe(true);
    expect(rained.state.reservations['tea-chair']).toBeUndefined();
    expect(rained.events).toEqual([]);
    const hidden = tick(state, tea.activeAtMs + 1, { visible: false });
    expect(hidden.state.reservations).toEqual({});
    expect(hidden.state.activities).toEqual([]);
    expect(tick(hidden.state, tea.endsAtMs + 100_000).events).toEqual([]);
    expect(tick(state, tea.endsAtMs + 100_000).events).toEqual([]);
    const rewound = tick(state, base.nowMs - 1);
    expect(rewound.events).toEqual([]);
    expect(rewound.state.activities).toEqual([]);
    expect(rewound.state.lastEffectiveMs).toBeGreaterThanOrEqual(base.nowMs);
  });

  it('expires yesterday’s appointment at midnight and gives waiting partners only solitary quiet activities', () => {
    const state = start();
    const tea = state.activities.find((entry) => entry.kind === 'tea')!;
    const completed = tick(tick(state, tea.activeAtMs).state, tea.endsAtMs);
    const nextDay = tick(completed.state, tea.endsAtMs + 1, {
      localDay: '2026-12-21',
      hour: 0,
      occupancy: [{ partnerId: 'mori', state: 'waiting' }],
    });
    expect(nextDay.state.appointments).toEqual([]);
    expect(nextDay.events).toEqual([]);
    for (const activity of nextDay.state.activities) {
      if (activity.partnerIds.includes('mori')) {
        expect(activity.partnerIds).toEqual(['mori']);
        expect(['sit', 'shelter', 'tea']).toContain(activity.kind);
      }
    }
  });

  it('replays ten minutes independent of render polling and never overlaps four partners or seats', () => {
    const input: LifeInput = {
      ...base,
      weatherMode: 'auto',
      rosterIds: ['mori', 'luma', 'partner-3', 'partner-4'],
      positions: {},
    };
    function run(dense: boolean) {
      let state = createLifeState(input.workspaceId, 444);
      const events = [];
      const seen = new Set<string>();
      const until = base.nowMs + 600_000;
      for (let now = base.nowMs; now <= until; ) {
        const result = advanceLife(state, { ...input, nowMs: now });
        state = result.state;
        events.push(...result.events);
        const participants = state.activities.flatMap((entry) => entry.partnerIds);
        expect(new Set(participants).size).toBe(participants.length);
        const seats = state.activities.flatMap((entry) => Object.values(entry.seats));
        expect(new Set(seats).size).toBe(seats.length);
        expect(Object.keys(state.reservations).sort()).toEqual(seats.sort());
        for (const activity of state.activities) {
          seen.add(activity.kind);
          if (activity.partnerIds.length === 2) seen.add('paired');
        }
        if (now === until) break;
        now = Math.min(until, dense ? now + 1_000 : Infinity, state.nextAtMs || until);
      }
      expect(seen).toContain('paired');
      expect(seen).toContain('shelter');
      expect(seen).toContain('walk');
      return { state, events };
    }
    expect(run(false)).toEqual(run(true));
  });

  it('keeps a surviving reservation when a partner leaves the roster during the approach', () => {
    const initial = start({ positions: {} });
    const tea = initial.activities.find((entry) => entry.kind === 'tea')!;
    expect(tea.phase).toBe('approaching');
    expect(tea.activeAtMs - base.nowMs).toBeLessThan(30_000);
    expect(tea.activeAtMs - Math.min(...Object.values(tea.arrivalMs))).toBeLessThan(20_000);
    const next = tick(initial, base.nowMs + 1, { rosterIds: ['luma'] });
    const remaining = next.state.activities.find((entry) => entry.id === tea.id)!;
    expect(remaining.partnerIds).toEqual(['luma']);
    expect(remaining.seats).toEqual({ luma: tea.seats.luma });
    expect(Object.values(next.state.reservations)).not.toContain('mori');
    expect(next.state.preferences.mori).toBeUndefined();
    expect(next.events).toEqual([]);
  });

  it('schedules a clock rollback wake-up without preserving old reservations', () => {
    const original = start();
    const reverted = tick(original, base.nowMs - 10_000);
    expect(reverted.state.visible).toBe(true);
    expect(reverted.state.nextAtMs).toBe(base.nowMs + 1);
    expect(reverted.state.activities).toEqual([]);
    const resumed = tick(reverted.state, reverted.state.nextAtMs);
    expect(resumed.state.activities.every((entry) => entry.id !== original.activities[0].id)).toBe(
      true,
    );
    expect(resumed.events).toEqual([]);
    const yesterday = tick(original, base.nowMs + 1, { localDay: '2026-12-19' });
    expect(yesterday.state.activities).toEqual([]);
    expect(yesterday.state.nextAtMs - base.nowMs).toBeGreaterThanOrEqual(30_000);
  });

  it('avoids immediately repeating an activity when a solitary companion has alternatives', () => {
    let state = start({ rosterIds: ['mori'] });
    const selected = [state.activities[0].kind];
    let latestId = state.activities[0].id;
    for (let i = 0; i < 50 && selected.length < 10; i++) {
      const result = tick(state, state.nextAtMs, { rosterIds: ['mori'] });
      state = result.state;
      const current = state.activities[0];
      if (current.id !== latestId) {
        selected.push(current.kind);
        latestId = current.id;
      }
    }
    expect(selected).toHaveLength(10);
    for (let i = 1; i < selected.length; i++) expect(selected[i]).not.toBe(selected[i - 1]);
  });

  it('initially offers quiet solitary leisure at night and keeps queued or waiting partners out of tea invitations', () => {
    const night = start({ hour: 2 });
    expect(
      night.activities.every((entry) => entry.partnerIds.length === 1 && entry.kind !== 'swing'),
    ).toBe(true);
    const queued = start({ occupancy: [{ partnerId: 'mori', state: 'queued' }] });
    expect(queued.activities.every((entry) => entry.partnerIds.length === 1)).toBe(true);
    const waiting = start({ occupancy: [{ partnerId: 'mori', state: 'waiting' }] });
    const mori = waiting.activities.find((entry) => entry.partnerIds.includes('mori'))!;
    expect(mori.partnerIds).toEqual(['mori']);
    expect(['sit', 'tea']).toContain(mori.kind);
  });
});
