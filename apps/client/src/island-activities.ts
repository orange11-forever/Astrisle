import type { LifeActivity, LifeKind } from '@astrisle/contracts';
import { FACILITIES, type FacilityId } from './island-facilities';
import type { GroundPoint } from './island-motion';

export type TeaAction =
  | 'pull-chair'
  | 'seat'
  | 'reach'
  | 'sip'
  | 'look'
  | 'place-cup'
  | 'stand'
  | 'rest'
  | 'none';

export interface LeisureState {
  id: string;
  stage: 'roaming' | 'approaching' | 'settling' | 'enjoying' | 'leaving';
  activityId?: string;
  kind?: LifeKind;
  phase?: LifeActivity['phase'];
  /** Current visual contact can outlive the authoritative seat during the stand animation. */
  facility?: FacilityId;
  reservedSeat?: FacilityId;
  elapsed: number;
  time: number;
  blend: number;
  leaveBlend: number;
  teaHeld: boolean;
  puttingCup: boolean;
}

export interface LeisureWorld {
  states: Map<string, LeisureState>;
  reservations: Map<FacilityId, string>;
}

export function createLeisure(id: string): LeisureState {
  return {
    id,
    stage: 'roaming',
    elapsed: 0,
    time: 0,
    blend: 0,
    leaveBlend: 0,
    teaHeld: false,
    puttingCup: false,
  };
}

function releaseSeat(state: LeisureState, reservations: Map<FacilityId, string>) {
  if (state.reservedSeat && reservations.get(state.reservedSeat) === state.id)
    reservations.delete(state.reservedSeat);
  state.reservedSeat = undefined;
  state.activityId = undefined;
  state.phase = undefined;
}

export function releaseLeisure(state: LeisureState, reservations: Map<FacilityId, string>) {
  releaseSeat(state, reservations);
  Object.assign(state, createLeisure(state.id), { facility: undefined, kind: undefined });
}

export const SHELTER_FACILITIES: readonly FacilityId[] = [
  'glasshouse-aisle',
  'harbor-eave',
  'glasshouse-porch',
];
const ease = (value: number) => {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
};

export function lifeFacility(
  activity: LifeActivity | undefined,
  id: string,
): FacilityId | undefined {
  const facility = activity?.seats[id];
  return facility && Object.hasOwn(FACILITIES, facility) ? (facility as FacilityId) : undefined;
}

/** Only the first arrival waits. Its companion can still be en route. */
export function participantPhase(activity: LifeActivity, id: string) {
  if (
    activity.phase === 'waiting' &&
    activity.arrivalMs[id] > Math.min(...Object.values(activity.arrivalMs))
  )
    return 'approaching';
  return activity.phase;
}

/** Animate the contact assigned by the life view. This module never selects or advances an activity. */
export function advanceLeisure(
  state: LeisureState,
  delta: number,
  options: {
    position: GroundPoint;
    activity?: LifeActivity;
    active: boolean;
    reduced: boolean;
    capable: boolean;
    contactBlocked?: boolean;
    reservations: Map<FacilityId, string>;
  },
): LeisureState {
  const { reservations, activity } = options;
  const seat = lifeFacility(activity, state.id);
  const dt = Number.isFinite(delta) && options.active ? Math.min(0.05, Math.max(0, delta)) : 0;
  if (state.reservedSeat !== seat) releaseSeat(state, reservations);
  state.activityId = activity?.id;
  state.phase = activity && participantPhase(activity, state.id);
  state.reservedSeat = seat;
  if (seat) reservations.set(seat, state.id);

  if (state.facility !== seat && state.facility) {
    // Preserve the old contact only for the visual exit. Ownership has already been released.
    if (state.stage !== 'leaving') {
      state.stage = 'leaving';
      state.elapsed = 0;
      state.leaveBlend = state.blend;
      state.puttingCup =
        state.kind === 'tea' && state.teaHeld && !options.reduced && options.capable;
    }
    state.elapsed += dt;
    const putTime = state.puttingCup ? 0.45 : 0;
    if (state.puttingCup) state.time = 11.5 + Math.min(1, state.elapsed / putTime);
    if (options.reduced || state.elapsed >= putTime) state.teaHeld = false;
    state.blend =
      options.reduced || !options.capable
        ? 0
        : state.leaveBlend * (1 - ease((state.elapsed - putTime) / 0.8));
    if (state.blend > 0) return state;
    state.stage = 'roaming';
    state.facility = undefined;
    state.kind = undefined;
    state.puttingCup = false;
  }
  if (!seat) {
    state.stage = 'roaming';
    state.kind = activity?.kind;
    state.blend = 0;
    state.elapsed = 0;
    state.time = 0;
    state.teaHeld = false;
    return state;
  }
  if (state.facility !== seat || state.stage === 'leaving') {
    state.facility = seat;
    state.stage = 'approaching';
    state.blend = 0;
    state.elapsed = 0;
    state.time = 0;
  }
  state.kind = activity?.kind;
  if (options.reduced) {
    state.stage = 'enjoying';
    state.blend = 1;
    state.teaHeld = false;
    return state;
  }
  if (!options.active) return state;
  state.elapsed += dt;
  if (state.stage === 'approaching') {
    const approach = FACILITIES[seat].approach;
    if (
      !options.contactBlocked &&
      Math.hypot(options.position[0] - approach[0], options.position[1] - approach[1]) < 0.012
    ) {
      state.stage = 'settling';
      state.elapsed = 0;
    }
  } else if (state.stage === 'settling') {
    // A tea chair first moves back a little before the character settles onto it.
    const pullTime = state.kind === 'tea' ? 0.35 : 0;
    state.blend = ease((state.elapsed - pullTime) / 1.2);
    if (state.blend === 1) {
      state.stage = 'enjoying';
      state.elapsed = 0;
    }
  } else if (state.stage === 'enjoying' && state.phase === 'active') {
    state.time += dt;
  }
  return state;
}

export function teaAction(state: LeisureState): TeaAction {
  if (state.kind !== 'tea') return 'none';
  if (state.stage === 'settling') return state.elapsed < 0.35 ? 'pull-chair' : 'seat';
  if (state.stage === 'leaving')
    return state.puttingCup && state.elapsed < 0.45 ? 'place-cup' : 'stand';
  if (state.stage !== 'enjoying' || state.phase !== 'active') return 'rest';
  if (state.time < 0.9) return 'reach';
  if (state.time < 6) return 'sip';
  if (state.time < 8) return 'look';
  if (state.time < 11.5) return 'sip';
  if (state.time < 12.5) return 'place-cup';
  return 'rest';
}

export function swingAngle(state?: LeisureState) {
  return state?.kind === 'swing' && state.reservedSeat === 'garden-swing'
    ? Math.sin(state.time * 1.65) * 0.23 * state.blend
    : 0;
}

export function chairPull(state?: LeisureState) {
  if (state?.kind !== 'tea' || state.stage !== 'settling') return 0;
  return 0.12 * ease(state.elapsed / 0.35) * (1 - state.blend);
}
