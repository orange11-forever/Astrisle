import { coastLanding } from './coastal-islet';
import { harborGardenLanding } from './harbor-layout';
import {
  characterPersonality,
  CHARACTER_WALK_SPEEDS,
  distance,
  findIslandRoute,
  isWalkable,
  islandStops,
  PROMENADE_RADIUS,
  type GroundPoint,
  type IslandStop,
} from '../../../packages/domain/src/island/island-motion';

export * from '../../../packages/domain/src/island/island-motion';
export interface Walker {
  position: GroundPoint;
  yaw: number;
  speed: number;
  phase: number;
  strength: number;
  route: GroundPoint[];
  key: string;
  patrol: number;
  pause: number;
  personality: number;
  harborDelay: number;
  harborVisits: number;
  harborVisit?: { stop: IslandStop; stage: 'outbound' | 'watching' | 'returning'; wait: number };
}
export function createWalker(id: string, home: GroundPoint): Walker {
  const personality = characterPersonality(id);
  return {
    position: [...home],
    yaw: 0.28,
    speed: 0,
    phase: 0,
    strength: 0,
    route: [],
    key: '',
    patrol: Math.round((Math.atan2(home[1], home[0]) / (Math.PI * 2)) * 24),
    pause: 0,
    personality,
    harborDelay: 7.5 + personality * 4,
    harborVisits: 0,
  };
}

const islandTour: IslandStop[] = ['market', 'mooring', 'coast', 'lane'];

function turnTowards(state: Walker, yaw: number, dt: number) {
  const angle = Math.atan2(Math.sin(yaw - state.yaw), Math.cos(yaw - state.yaw));
  state.yaw += Math.max(-dt * 4, Math.min(dt * 4, angle));
  return angle;
}

function advanceHarborVisit(state: Walker, dt: number) {
  const visit = state.harborVisit;
  if (!visit) {
    state.harborDelay -= dt;
    if (state.harborDelay > 0) return;
    const stop = islandTour[(state.personality + state.harborVisits) % islandTour.length]!;
    const route = findIslandRoute(state.position, islandStops[stop].point);
    if (!route.length) {
      state.harborDelay = 8;
      return;
    }
    state.route = route;
    state.harborVisits++;
    state.harborVisit = { stop, stage: 'outbound', wait: 4.5 + state.personality * 0.5 };
    return;
  }
  if (state.route.length) return;
  if (visit.stage === 'returning') {
    state.harborVisit = undefined;
    state.harborDelay = 33 + state.personality * 7;
    return;
  }
  visit.stage = 'watching';
  turnTowards(state, islandStops[visit.stop].yaw, dt);
  visit.wait -= dt;
  if (visit.wait <= 0) {
    state.route = findIslandRoute(
      state.position,
      visit.stop === 'coast' ? coastLanding : harborGardenLanding,
    );
    visit.stage = 'returning';
  }
}

export function advanceWalker(
  state: Walker,
  delta: number,
  options: {
    roaming: boolean;
    target?: GroundPoint;
    reduced?: boolean;
    active?: boolean;
    preview?: boolean;
  },
) {
  const dt = Math.min(Math.max(delta, 0), 0.05);
  if (options.active === false || options.preview || options.reduced) {
    state.speed = 0;
    state.strength = 0;
    if (options.reduced && options.target && !options.roaming) {
      if (isWalkable(options.target)) state.position = [...options.target];
      state.route = [];
      state.key = '';
      state.harborVisit = undefined;
    }
    return state;
  }
  const key = options.roaming ? 'roam' : (options.target?.join(',') ?? 'stay');
  if (key !== state.key) {
    state.key = key;
    state.pause = 0;
    if (!options.roaming && state.harborVisit) {
      state.harborVisit = undefined;
      state.harborDelay = 18 + state.personality * 6;
    }
    state.route = options.roaming
      ? []
      : options.target
        ? findIslandRoute(state.position, options.target)
        : [];
  }
  if (options.roaming) advanceHarborVisit(state, dt);
  if (options.roaming && !state.harborVisit && !state.route.length) {
    state.pause = Math.max(0, state.pause - dt);
    if (state.pause === 0) {
      for (let attempts = 0; attempts < 24; attempts++) {
        const angle = ((state.patrol++ % 24) * Math.PI) / 12;
        const target: GroundPoint = [
          Math.cos(angle) * PROMENADE_RADIUS,
          Math.sin(angle) * PROMENADE_RADIUS,
        ];
        if (distance(state.position, target) > 0.2)
          state.route = findIslandRoute(state.position, target);
        if (state.route.length) break;
      }
    }
  }
  const next = state.route[0];
  if (!next) {
    state.speed = Math.max(0, state.speed - dt * 1.8);
    state.strength += (0 - state.strength) * (1 - Math.exp(-dt * 10));
    return state;
  }
  const remaining = distance(state.position, next);
  const desiredYaw = Math.atan2(next[0] - state.position[0], next[1] - state.position[1]);
  const angle = turnTowards(state, desiredYaw, dt);
  const maximum = CHARACTER_WALK_SPEEDS[state.personality];
  const stopAtGoal =
    !options.roaming || !!state.harborVisit || (state.patrol + state.personality) % 5 === 0;
  const stopping =
    state.route.length === 1 && stopAtGoal ? Math.sqrt(2 * 1.6 * remaining) : maximum;
  const targetSpeed = Math.min(maximum, stopping) * Math.max(0.08, Math.cos(angle));
  state.speed += Math.max(-dt * 1.6, Math.min(dt * 1.2, targetSpeed - state.speed));
  const step = Math.min(remaining, state.speed * dt);
  if (remaining > 1e-6) {
    state.position[0] += ((next[0] - state.position[0]) * step) / remaining;
    state.position[1] += ((next[1] - state.position[1]) * step) / remaining;
  }
  state.phase += (step / 0.48) * Math.PI * 2;
  state.strength += (Math.min(1, state.speed / 0.55) - state.strength) * (1 - Math.exp(-dt * 9));
  if (remaining - step < 0.012) {
    state.position = [...next];
    state.route.shift();
    if (!state.route.length) {
      if (stopAtGoal) state.speed = 0;
      if (options.roaming && !state.harborVisit && stopAtGoal)
        state.pause = 2 + state.personality * 0.8;
    }
  }
  return state;
}
