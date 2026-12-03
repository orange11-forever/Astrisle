import { describe, expect, it } from 'vitest';
import {
  advanceWalker,
  createWalker,
  findIslandRoute,
  isWalkable,
  segmentIsWalkable,
} from './island-motion';
import { FACILITIES, type FacilityId } from './island-facilities';
import {
  SHELTER_FACILITIES,
  advanceLeisure,
  createLeisure,
  releaseLeisure,
  swingAngle,
} from './island-activities';

const homes = { mori: [-3.45, 1.2], luma: [3.45, 1.2], user: [0, 3.65] } as const;
function actor(id = 'mori') {
  const state = createLeisure(id);
  const walker = createWalker(id, [...homes[id as keyof typeof homes]]);
  const reservations = new Map<FacilityId, string>();
  const tick = (idle = true, active = true, reduced = false, capable = true) => {
    advanceLeisure(state, 0.05, {
      position: walker.position,
      idle,
      active,
      reduced,
      capable,
      visitingHarbor: !!walker.harborVisit,
      reservations,
    });
    advanceWalker(walker, 0.05, {
      roaming: idle && !state.facility,
      target: state.facility
        ? FACILITIES[state.facility].approach
        : [...homes[id as keyof typeof homes]],
      active,
      reduced,
    });
  };
  const until = (condition: () => boolean, steps = 4000) => {
    for (let n = 0; n < steps && !condition(); n++) tick();
    expect(condition()).toBe(true);
  };
  return { state, walker, reservations, tick, until };
}

describe('automatic island leisure', () => {
  it('walks onto the nursery terrace, tends the bed, and releases it when work arrives', () => {
    const a = actor();
    a.state.cycle = 3;
    a.until(() => a.state.stage === 'enjoying');
    expect(a.state.facility).toBe('nursery-bed');
    expect(a.walker.position).toEqual(FACILITIES['nursery-bed'].position);
    for (let i = 0; i < 3000; i++) a.tick(false);
    expect(a.reservations.size).toBe(0);
    expect(a.walker.position).toEqual(homes.mori);
  });
  it('waits for its next activity instead of repeatedly choosing the same free seat', () => {
    const a = actor();
    a.until(() => a.state.stage === 'enjoying');
    a.until(() => a.state.stage === 'roaming');
    a.reservations.set('tea-chair', 'luma');
    for (let i = 0; i < 350; i++) a.tick();
    expect(a.state.facility).toBeUndefined();
    a.reservations.delete('tea-chair');
    a.until(() => a.state.stage === 'approaching');
    expect(a.state.facility).toBe('tea-chair');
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
        let previous: [number, number] = [...start];
        for (const point of route) {
          expect(segmentIsWalkable(previous, point)).toBe(true);
          previous = point;
        }
      }
    }
  });

  it('defers a new seat reservation until the avatar finishes the harbor visit', () => {
    const a = actor();
    a.state.wait = 0.02;
    for (let i = 0; i < 40; i++) {
      advanceLeisure(a.state, 0.05, {
        position: a.walker.position,
        idle: true,
        active: true,
        reduced: false,
        capable: true,
        visitingHarbor: true,
        reservations: a.reservations,
      });
    }
    expect(a.reservations.size).toBe(0);
    expect(a.state.wait).toBe(0.02);
    a.tick();
    expect(a.reservations.get('garden-bench')).toBe('mori');
  });

  it('walks to a facility, sits smoothly, enjoys it, then stands and releases it', () => {
    const a = actor();
    a.until(() => a.state.stage === 'approaching');
    expect(a.state.blend).toBe(0);
    expect(a.reservations.get(a.state.facility!)).toBe('mori');
    a.until(() => a.state.stage === 'settling');
    expect(a.walker.position).toEqual(FACILITIES[a.state.facility!].approach);
    a.tick();
    expect(a.state.blend).toBeGreaterThan(0);
    expect(a.state.blend).toBeLessThan(1);
    a.until(() => a.state.stage === 'enjoying');
    expect(a.state.blend).toBe(1);
    a.until(() => a.state.stage === 'leaving');
    a.until(() => a.state.stage === 'roaming');
    expect(a.state.facility).toBeUndefined();
    expect(a.reservations.size).toBe(0);
    expect(a.state.blend).toBe(0);
  });

  it('reserves distinct facilities and never steals one another actor is using', () => {
    const reservations = new Map<FacilityId, string>();
    const states = ['mori', 'luma', 'user', 'guest'].map(createLeisure);
    for (let n = 0; n < 350; n++)
      for (const state of states)
        advanceLeisure(state, 0.05, {
          position: [0, 3.65],
          idle: true,
          active: true,
          reduced: false,
          capable: true,
          reservations,
        });
    const occupied = states.filter((s) => s.facility);
    expect(occupied).toHaveLength(3);
    expect(new Set(occupied.map((s) => s.facility)).size).toBe(3);
    for (const s of occupied) expect(reservations.get(s.facility!)).toBe(s.id);
    releaseLeisure(states[3], reservations);
    expect(reservations.size).toBe(3);
  });

  it('interrupts sitting for work, stands first, and returns without stranding the walker', () => {
    const a = actor();
    a.until(() => a.state.stage === 'enjoying');
    const at = [...a.walker.position];
    a.tick(false);
    expect(a.state.stage).toBe('leaving');
    expect(a.state.blend).toBeGreaterThan(0);
    expect(a.walker.position).toEqual(at);
    for (let i = 0; i < 1800; i++) a.tick(false);
    expect(a.state.facility).toBeUndefined();
    expect(a.reservations.size).toBe(0);
    expect(a.walker.position).toEqual([...homes.mori]);
  });

  it('pauses activity time in the background and cancels leisure for reduced motion or unsupported models', () => {
    const a = actor('user');
    a.until(() => a.state.stage === 'enjoying');
    const before = JSON.stringify(a.state);
    for (let i = 0; i < 300; i++) a.tick(true, false);
    expect(JSON.stringify(a.state)).toBe(before);
    expect(swingAngle(a.state)).toBe(swingAngle(JSON.parse(before)));
    a.tick(true, true, true);
    expect(a.state.facility).toBeUndefined();
    expect(a.reservations.size).toBe(0);
    for (let i = 0; i < 400; i++) a.tick(true, true, false, false);
    expect(a.state.stage).toBe('roaming');
    expect(a.state.facility).toBeUndefined();
  });

  it('cycles through sitting, tea and swing automatically and stops the empty swing', () => {
    const a = actor();
    const visited = new Set<string>();
    for (let i = 0; i < 7500 && visited.size < 3; i++) {
      a.tick();
      if (a.state.stage === 'enjoying') visited.add(FACILITIES[a.state.facility!].activity);
    }
    expect([...visited].sort()).toEqual(['sit', 'swing', 'tea']);
    releaseLeisure(a.state, a.reservations);
    expect(swingAngle(a.state)).toBe(0);
  });

  it('sends two idle partners to distinct shelters in rain, dispatches work cleanly, and resumes roaming when clear', () => {
    const reservations = new Map<FacilityId, string>();
    const mori = {
      state: createLeisure('mori'),
      walker: createWalker('mori', [...homes.mori]),
      home: [...homes.mori] as [number, number],
    };
    const luma = {
      state: createLeisure('luma'),
      walker: createWalker('luma', [...homes.luma]),
      home: [...homes.luma] as [number, number],
    };

    const stepPair = (options: { moriIdle?: boolean; lumaIdle?: boolean; sheltering: boolean }) => {
      for (const [member, idle] of [
        [mori, options.moriIdle ?? true],
        [luma, options.lumaIdle ?? true],
      ] as const) {
        advanceLeisure(member.state, 0.05, {
          position: member.walker.position,
          idle,
          active: true,
          reduced: false,
          capable: true,
          visitingHarbor: !!member.walker.harborVisit,
          sheltering: options.sheltering,
          reservations,
        });
        advanceWalker(member.walker, 0.05, {
          roaming: idle && !member.state.facility,
          target: member.state.facility ? FACILITIES[member.state.facility].approach : member.home,
          active: true,
          reduced: false,
        });
      }
    };

    // Start on an exposed outdoor seat first to verify rain immediately triggers leaving for shelter.
    while (mori.state.stage !== 'enjoying') {
      stepPair({ sheltering: false });
    }
    expect(FACILITIES[mori.state.facility!].sheltered).toBeFalsy();

    // Rain starts: both idle partners seek two distinct shelters and stay sheltered.
    for (
      let i = 0;
      i < 2500 && !(mori.state.stage === 'enjoying' && luma.state.stage === 'enjoying');
      i++
    ) {
      stepPair({ sheltering: true });
    }
    expect(mori.state.stage).toBe('enjoying');
    expect(luma.state.stage).toBe('enjoying');
    expect(SHELTER_FACILITIES).toContain(mori.state.facility);
    expect(SHELTER_FACILITIES).toContain(luma.state.facility);
    expect(mori.state.facility).not.toBe(luma.state.facility);
    expect(reservations.get(mori.state.facility!)).toBe('mori');
    expect(reservations.get(luma.state.facility!)).toBe('luma');

    // Prolonged rain does not time out sheltered partners back into the rain.
    for (let i = 0; i < 800; i++) stepPair({ sheltering: true });
    expect(mori.state.stage).toBe('enjoying');
    expect(luma.state.stage).toBe('enjoying');

    // Dispatching a task to mori releases mori's shelter while luma remains sheltered.
    const lumaShelter = luma.state.facility!;
    for (let i = 0; i < 1200 && mori.state.facility; i++) {
      stepPair({ moriIdle: false, lumaIdle: true, sheltering: true });
    }
    expect(mori.state.facility).toBeUndefined();
    expect(reservations.has(lumaShelter)).toBe(true);
    expect(reservations.size).toBe(1);
    expect(luma.state.stage).toBe('enjoying');
    expect(luma.state.facility).toBe(lumaShelter);

    // Rain clears: sheltered partner leaves smoothly and returns to normal roaming.
    for (let i = 0; i < 400 && luma.state.facility; i++) {
      stepPair({ moriIdle: false, lumaIdle: true, sheltering: false });
    }
    expect(luma.state.facility).toBeUndefined();
    expect(luma.state.stage).toBe('roaming');
    expect(reservations.size).toBe(0);
  });
});
