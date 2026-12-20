import { describe, expect, it } from 'vitest';
import type { LifeActivity } from '@astrisle/contracts';
import {
  advanceWalker,
  createWalker,
  findIslandRoute,
  isWalkable,
  segmentIsWalkable,
  type GroundPoint,
} from './island-motion';
import { FACILITIES, type FacilityId } from './island-facilities';
import {
  SHELTER_FACILITIES,
  advanceLeisure,
  createLeisure,
  releaseLeisure,
  participantPhase,
  swingAngle,
  teaAction,
} from './island-activities';

const homes: Record<string, GroundPoint> = {
  mori: [-3.45, 1.2],
  luma: [3.45, 1.2],
  user: [0, 3.65],
};
const activity = (
  id: string,
  seats: Record<string, FacilityId>,
  phase: LifeActivity['phase'] = 'active',
): LifeActivity => ({
  id,
  kind: FACILITIES[Object.values(seats)[0]!].activity,
  phase,
  partnerIds: Object.keys(seats),
  placeId: Object.values(seats)[0]!,
  seats,
  arrivalMs: {},
  startedAtMs: 0,
  activeAtMs: 0,
  endsAtMs: 18_000,
});

function actor(id = 'mori', reservations = new Map<FacilityId, string>()) {
  const state = createLeisure(id);
  const walker = createWalker(id, [...homes[id]!]);
  let assigned: LifeActivity | undefined;
  const assign = (value?: LifeActivity) => {
    assigned = value;
  };
  const tick = (active = true, reduced = false, capable = true) => {
    advanceLeisure(state, 0.05, {
      position: walker.position,
      activity: assigned,
      active,
      reduced,
      capable,
      reservations,
    });
    advanceWalker(walker, 0.05, {
      roaming: false,
      target: state.facility ? FACILITIES[state.facility].approach : homes[id]!,
      active,
      reduced,
    });
  };
  const until = (condition: () => boolean, steps = 4000) => {
    for (let n = 0; n < steps && !condition(); n++) tick();
    expect(condition()).toBe(true);
  };
  return { state, walker, reservations, assign, tick, until };
}

describe('island leisure projection', () => {
  it('does not select a facility or end an authority-assigned activity on its own', () => {
    const a = actor();
    for (let n = 0; n < 2000; n++) a.tick();
    expect(a.state.facility).toBeUndefined();
    const current = activity('tend', { mori: 'nursery-bed' });
    a.assign(current);
    a.until(() => a.state.stage === 'enjoying');
    expect(a.state.facility).toBe('nursery-bed');
    expect(a.walker.position).toEqual(FACILITIES['nursery-bed'].position);
    for (let n = 0; n < 2000; n++) a.tick();
    expect(a.state.stage).toBe('enjoying');
    a.assign();
    a.tick();
    expect(a.reservations.size).toBe(0);
    a.until(() => a.state.stage === 'roaming');
    a.until(
      () => a.walker.position[0] === homes.mori![0] && a.walker.position[1] === homes.mori![1],
    );
  });

  it('has safe approaches reachable from every home and every other facility', () => {
    const starts = [...Object.values(homes), ...Object.values(FACILITIES).map((f) => f.approach)];
    for (const facility of Object.values(FACILITIES)) {
      expect(isWalkable(facility.approach)).toBe(true);
      for (const start of starts) {
        if (Math.hypot(start[0] - facility.approach[0], start[1] - facility.approach[1]) < 0.01)
          continue;
        const route = findIslandRoute([...start], facility.approach);
        expect(route.length).toBeGreaterThan(0);
        let previous: GroundPoint = [...start];
        for (const point of route) {
          expect(segmentIsWalkable(previous, point)).toBe(true);
          previous = point;
        }
      }
    }
  });

  it('projects two seats with a common activity ID and releases a worker immediately', () => {
    const reservations = new Map<FacilityId, string>();
    const a = actor('mori', reservations);
    const b = actor('luma', reservations);
    const shared = activity('shared-tea', { mori: 'tea-chair', luma: 'tea-guest' }, 'waiting');
    a.assign(shared);
    b.assign(shared);
    a.until(() => a.state.stage === 'enjoying');
    b.until(() => b.state.stage === 'enjoying');
    expect(a.state.activityId).toBe(b.state.activityId);
    expect(reservations.get('tea-chair')).toBe('mori');
    expect(reservations.get('tea-guest')).toBe('luma');
    expect(teaAction(a.state)).toBe('rest');
    expect(a.state.time).toBe(0);
    a.assign({ ...shared, phase: 'active' });
    b.assign({ ...shared, phase: 'active' });
    for (let i = 0; i < 60; i++) {
      a.tick();
      b.tick();
    }
    expect(teaAction(a.state)).toBe('sip');
    a.state.teaHeld = true;
    b.state.teaHeld = true;
    const otherTime = b.state.time;
    a.assign();
    b.assign(activity('solo-tea', { luma: 'tea-guest' }));
    a.tick();
    b.tick();
    expect(a.state).toMatchObject({ stage: 'leaving', teaHeld: true });
    expect(teaAction(a.state)).toBe('place-cup');
    expect(a.state.activityId).toBeUndefined();
    expect(a.state.reservedSeat).toBeUndefined();
    expect(reservations.get('tea-chair')).toBeUndefined();
    expect(b.state).toMatchObject({
      stage: 'enjoying',
      blend: 1,
      reservedSeat: 'tea-guest',
      teaHeld: true,
      activityId: 'solo-tea',
    });
    expect(b.state.time).toBeGreaterThan(otherTime);
    a.until(() => a.state.stage === 'roaming');
    expect(reservations.get('tea-guest')).toBe('luma');
  });

  it.each(['approaching', 'settling', 'enjoying'] as const)(
    'interrupts immediately during %s',
    (stage) => {
      const a = actor();
      a.assign(activity('tea', { mori: 'tea-chair' }));
      a.until(() => a.state.stage === stage);
      if (stage === 'settling') for (let i = 0; i < 18; i++) a.tick();
      a.assign();
      a.tick();
      expect(a.state.reservedSeat).toBeUndefined();
      expect(a.state.activityId).toBeUndefined();
      expect(a.reservations.size).toBe(0);
      a.until(() => a.state.stage === 'roaming');
      expect(a.state.blend).toBe(0);
    },
  );

  it('shows only the first arrival waiting while the guest is still walking', () => {
    const tea = activity('tea', { mori: 'tea-chair', luma: 'tea-guest' }, 'waiting');
    tea.arrivalMs = { mori: 1000, luma: 5000 };
    expect(participantPhase(tea, 'mori')).toBe('waiting');
    expect(participantPhase(tea, 'luma')).toBe('approaching');
  });

  it('keeps assigned activities for reduced motion, unsupported models and paused frames', () => {
    const a = actor();
    a.assign(activity('swing', { mori: 'garden-swing' }));
    a.until(() => a.state.stage === 'enjoying');
    a.tick();
    const before = JSON.stringify(a.state);
    for (let i = 0; i < 300; i++) a.tick(false);
    expect(JSON.stringify(a.state)).toBe(before);
    expect(swingAngle(a.state)).not.toBe(0);
    a.tick(true, true);
    expect(a.state).toMatchObject({
      activityId: 'swing',
      facility: 'garden-swing',
      blend: 1,
      stage: 'enjoying',
    });
    a.tick(true, false, false);
    expect(a.state.reservedSeat).toBe('garden-swing');
    releaseLeisure(a.state, a.reservations);
    expect(swingAngle(a.state)).toBe(0);
  });

  it('projects distinct shelter assignments and resumes the next prescribed activity', () => {
    const reservations = new Map<FacilityId, string>();
    const a = actor('mori', reservations);
    const b = actor('luma', reservations);
    a.assign({ ...activity('shelter-a', { mori: 'glasshouse-aisle' }), kind: 'shelter' });
    b.assign(activity('shelter-b', { luma: 'harbor-eave' }));
    a.until(() => a.state.stage === 'enjoying');
    b.until(() => b.state.stage === 'enjoying');
    expect(SHELTER_FACILITIES).toContain(a.state.reservedSeat);
    expect(SHELTER_FACILITIES).toContain(b.state.reservedSeat);
    expect(a.state.reservedSeat).not.toBe(b.state.reservedSeat);
    a.assign();
    a.until(() => a.state.stage === 'roaming');
    expect(b.state.kind).toBe('shelter');
    expect(reservations.size).toBe(1);
    b.assign(activity('bench', { luma: 'garden-bench' }));
    b.tick();
    expect(reservations.has('harbor-eave')).toBe(false);
    b.until(() => b.state.stage === 'enjoying');
    expect(b.state.reservedSeat).toBe('garden-bench');
  });
});
