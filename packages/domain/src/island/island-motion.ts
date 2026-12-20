import type { CharacterId } from '@astrisle/contracts';
import { FACILITY_OBSTACLES } from './island-facilities';
import { nurseryLanding, nurseryRoute, onNurseryPath } from './garden-access';
import { coastLanding, coastLookout, coastRoute, onCoastPath } from './coastal-islet';
import { laneLanding, laneQuay, laneRoute, onLanePath } from './harbor-lane';
import {
  atHarborRail,
  crossesHarborRail,
  harborBridge,
  harborGardenLanding,
  harborStops,
  harborStreetZ,
  harborToWorld,
  onHarborBridge,
  onHarborStreet,
  worldToHarbor,
} from './harbor-layout';

export type GroundPoint = [number, number];
export const ISLAND_RADIUS = 9;
export const PROMENADE_RADIUS = 7.1;
export const STATION_POINTS = {
  table: [-1.65, 1.4],
  compare: [0, -5.3],
  dock: [2.5, 2.7],
  mail: [-3, 3],
} satisfies Record<string, GroundPoint>;
const builtInHomes = {
  mori: [-3.45, 1.2],
  luma: [3.45, 1.2],
  user: [0, 3.65],
} satisfies Record<string, GroundPoint>;
const deckHomes: GroundPoint[] = [
  [1.8, 4.55],
  [-1.95, 4.35],
];
const customHomes: GroundPoint[] = [];
let nextHomeCandidate = 0;
// Furniture footprints, expanded by a companion's clearance in isWalkable.
const obstacles: [number, number, number][] = [
  [0, -0.65, 1.72],
  [-3.6, -1.1, 1.08],
  [3.6, -1.1, 1.08],
  [-3.3, -3.55, 1.12],
  [0, -3.55, 0.95],
  [2.75, -3.75, 1.14],
  [-4.2, 2.7, 0.55],
  [4.2, 2.7, 1.0],
  [-5, 2, 0.34],
  [-5, -2, 0.34],
  [4.65, -2.7, 0.3],
  [1.2, -4.7, 0.3],
  [-1.7, -4.7, 0.3],
  [-5.5, -6.4, 0.65],
  [4.2, -6.9, 0.6],
  [-7.9, -0.7, 0.5],
  [6.75, 5, 0.85],
  ...FACILITY_OBSTACLES,
];
export const distance = (a: GroundPoint, b: GroundPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function isGardenWalkable([x, z]: GroundPoint) {
  return (
    Number.isFinite(x) &&
    Number.isFinite(z) &&
    Math.hypot(x, z) <= ISLAND_RADIUS - 0.65 &&
    !atHarborRail(worldToHarbor([x, z])) &&
    obstacles.every(([ox, oz, r]) => Math.hypot(x - ox, z - oz) > r + 0.55)
  );
}

function onMainPaths(point: GroundPoint) {
  const local = worldToHarbor(point);
  return onHarborBridge(local) || onHarborStreet(local) || isGardenWalkable(point);
}

const sidePaths = [
  { contains: onNurseryPath, landing: nurseryLanding, route: nurseryRoute },
  { contains: onCoastPath, landing: coastLanding, route: coastRoute },
  { contains: onLanePath, landing: laneLanding, route: laneRoute },
];

export function isWalkable(point: GroundPoint) {
  return onMainPaths(point) || sidePaths.some((path) => path.contains(point));
}

function segmentStaysWithin(
  a: GroundPoint,
  b: GroundPoint,
  walkable: (point: GroundPoint) => boolean,
) {
  if (!walkable(a) || !walkable(b)) return false;
  const steps = Math.ceil(distance(a, b) / 0.12);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (!walkable([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return false;
  }
  return true;
}

export function segmentIsWalkable(a: GroundPoint, b: GroundPoint) {
  if (isGardenWalkable(a) && isGardenWalkable(b) && !crossesHarborRail(a, b))
    return clearsGardenFurniture(a, b);
  return segmentStaysWithin(a, b, isWalkable);
}

// The garden boundary is convex. For two points on it, only furniture and the rail can cut a route.
function clearsGardenFurniture([x, z]: GroundPoint, [endX, endZ]: GroundPoint) {
  const dx = endX - x;
  const dz = endZ - z;
  const lengthSquared = dx * dx + dz * dz;
  for (const [ox, oz, radius] of obstacles) {
    const t = lengthSquared
      ? Math.min(1, Math.max(0, ((ox - x) * dx + (oz - z) * dz) / lengthSquared))
      : 0;
    const offsetX = x + t * dx - ox;
    const offsetZ = z + t * dz - oz;
    if (offsetX * offsetX + offsetZ * offsetZ <= (radius + 0.55) ** 2) return false;
  }
  return true;
}

function gardenSegment(a: GroundPoint, b: GroundPoint) {
  return clearsGardenFurniture(a, b) && !crossesHarborRail(a, b);
}

/** Small bounded visibility graph. Replanned only when a destination changes. */
function findGardenRoute(start: GroundPoint, goal: GroundPoint): GroundPoint[] {
  if (!isGardenWalkable(start) || !isGardenWalkable(goal)) return [];
  if (gardenSegment(start, goal)) return [[...goal]];
  const nodes: GroundPoint[] = [start, goal];
  for (const [x, z, radius] of obstacles) {
    const radiusWithClearance = radius + 0.75;
    for (let i = 0; i < 12; i++) {
      const angle = (i * Math.PI) / 6,
        point: GroundPoint = [
          x + Math.cos(angle) * radiusWithClearance,
          z + Math.sin(angle) * radiusWithClearance,
        ];
      if (isGardenWalkable(point)) nodes.push(point);
    }
  }
  const scores = nodes.map(() => Infinity),
    previous = nodes.map(() => -1),
    visited = new Set<number>();
  scores[0] = 0;
  for (let pass = 0; pass < nodes.length; pass++) {
    let current = -1,
      best = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const score = scores[i] + distance(nodes[i], goal);
      if (!visited.has(i) && score < best) {
        best = score;
        current = i;
      }
    }
    if (current < 0) return [];
    if (current === 1) {
      const route: GroundPoint[] = [];
      let index = 1;
      while (index > 0) {
        route.unshift([...nodes[index]]);
        index = previous[index];
      }
      return route;
    }
    visited.add(current);
    for (let i = 1; i < nodes.length; i++) {
      if (visited.has(i)) continue;
      const score = scores[current] + distance(nodes[current], nodes[i]);
      if (score < scores[i] && gardenSegment(nodes[current], nodes[i])) {
        scores[i] = score;
        previous[i] = current;
      }
    }
  }
  return [];
}

/** The bridge and street meet at one corner, away from water, stalls, and moorings. */
function findHarborRoute(start: GroundPoint, goal: GroundPoint): GroundPoint[] {
  if (segmentIsWalkable(start, goal)) return [[...goal]];
  const from = worldToHarbor(start);
  const to = worldToHarbor(goal);
  const fromStreet = onHarborStreet(from);
  const toStreet = onHarborStreet(to);
  const route = [harborToWorld(fromStreet ? [from[0], harborStreetZ] : [harborBridge.x, from[1]])];
  if (fromStreet !== toStreet) route.push(harborToWorld([harborBridge.x, harborStreetZ]));
  route.push(harborToWorld(toStreet ? [to[0], harborStreetZ] : [harborBridge.x, to[1]]));
  route.push([...goal]);
  let previous = start;
  const distinct: GroundPoint[] = [];
  for (const point of route) {
    if (distance(previous, point) < 1e-6) continue;
    if (!segmentIsWalkable(previous, point)) return [];
    distinct.push(point);
    previous = point;
  }
  // Preserve the caller's precise final coordinate for standstill targets.
  distinct[distinct.length - 1] = [...goal];
  return distinct;
}

export function findIslandRoute(start: GroundPoint, goal: GroundPoint): GroundPoint[] {
  const startOnMain = onMainPaths(start);
  const goalOnMain = onMainPaths(goal);
  const fromSide = startOnMain ? undefined : sidePaths.find((path) => path.contains(start));
  const toSide = goalOnMain ? undefined : sidePaths.find((path) => path.contains(goal));
  if ((!startOnMain && !fromSide) || (!goalOnMain && !toSide)) return [];
  if (fromSide && fromSide === toSide) return fromSide.route(start, goal);
  const main = findMainRoute(fromSide?.landing ?? start, toSide?.landing ?? goal);
  if (!main.length) return [];
  const outbound = fromSide ? fromSide.route(start, fromSide.landing) : [];
  const inbound = toSide ? toSide.route(toSide.landing, goal) : [];
  if ((fromSide && !outbound.length) || (toSide && !inbound.length)) return [];
  return [...outbound, ...main, ...inbound];
}

function findMainRoute(start: GroundPoint, goal: GroundPoint): GroundPoint[] {
  const inGarden = isGardenWalkable(start);
  const toGarden = isGardenWalkable(goal);
  if (inGarden && toGarden) return findGardenRoute(start, goal);
  if (!inGarden && !toGarden) return findHarborRoute(start, goal);
  const garden = inGarden
    ? findGardenRoute(start, harborGardenLanding)
    : findGardenRoute(harborGardenLanding, goal);
  const harbor = inGarden
    ? findHarborRoute(harborGardenLanding, goal)
    : findHarborRoute(start, harborGardenLanding);
  if (!garden.length || !harbor.length) return [];
  return inGarden ? [...garden, ...harbor] : [...harbor, ...garden];
}

/** Saved profiles arrive in creation order. Reuse each slot's path-checked point on profile refresh. */
export function getIslandCharacterHomes(ids: readonly CharacterId[]) {
  const homes = new Map<CharacterId, GroundPoint>([
    ['mori', builtInHomes.mori],
    ['luma', builtInHomes.luma],
    ['user', builtInHomes.user],
  ]);
  for (const id of ids) {
    if (homes.has(id)) continue;
    const slot = homes.size - 3;
    if (slot === customHomes.length) allocateCustomHome();
    homes.set(id, customHomes[slot]);
  }
  return homes;
}

function allocateCustomHome() {
  const nearbyHomes = [...Object.values(builtInHomes), ...customHomes];
  const stations = Object.values(STATION_POINTS);
  const spacing = 1.2 / Math.sqrt(Math.max(1, (customHomes.length + 1) / 20));
  for (;;) {
    const index = nextHomeCandidate++;
    // Fan out across the garden after filling the open front of the studio deck.
    const angle = index * Math.PI * (3 - Math.sqrt(5));
    const radius = 4.5 + ((index * Math.SQRT2) % 1) * 3.2;
    const point: GroundPoint = deckHomes[index] ?? [
      radius * Math.cos(angle),
      radius * Math.sin(angle),
    ];
    if (nearbyHomes.some((home) => distance(point, home) < spacing)) continue;
    if (stations.some((station) => distance(point, station) < 0.7)) continue;
    if (!findGardenRoute(builtInHomes.user, point).length) continue;
    customHomes.push(point);
    return;
  }
}

export function characterPersonality(id: string) {
  if (id === 'mori') return 0;
  if (id === 'luma') return 1;
  if (!id.startsWith('partner-')) return 2;
  let hash = 0;
  for (const char of id) hash = (hash + char.charCodeAt(0)) % 3;
  return hash;
}

export const islandStops = {
  ...harborStops,
  coast: { name: '看潮池', point: coastLookout, yaw: -1.26 },
  lane: { name: '看码头作业', point: laneQuay, yaw: Math.PI + 0.25 },
};
export type IslandStop = keyof typeof islandStops;

export const CHARACTER_WALK_SPEEDS = [0.72, 0.64, 0.58] as const;

export function characterWalkSpeed(id: string) {
  return CHARACTER_WALK_SPEEDS[characterPersonality(id)]!;
}

export function islandRouteLength(start: GroundPoint, route: readonly GroundPoint[]) {
  let previous = start;
  let length = 0;
  for (const point of route) {
    length += distance(previous, point);
    previous = point;
  }
  return length;
}

export function lifeWalkTarget(placeId: string): GroundPoint | undefined {
  if (Object.hasOwn(islandStops, placeId)) return islandStops[placeId as IslandStop].point;
  const match = /^promenade-(\d+)$/.exec(placeId);
  if (!match) return undefined;
  const index = Number(match[1]);
  if (index < 0 || index >= 24) return undefined;
  const angle = (index * Math.PI) / 12;
  return [Math.cos(angle) * PROMENADE_RADIUS, Math.sin(angle) * PROMENADE_RADIUS];
}
