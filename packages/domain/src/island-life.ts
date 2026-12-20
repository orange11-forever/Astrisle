import { islandLifePairKey, type CharacterId } from '@astrisle/contracts';
import type {
  LifeActivity,
  LifeAppointment,
  LifeEvent,
  LifeInput,
  LifeKind,
  LifePreference,
  LifeState,
  PartnerPresence,
} from '@astrisle/contracts';
import { FACILITIES, type FacilityId } from './island/island-facilities';
import {
  characterWalkSpeed,
  getIslandCharacterHomes,
  findIslandRoute,
  islandRouteLength,
  distance,
  lifeWalkTarget,
  type GroundPoint,
} from './island/island-motion';
import { islandWeatherAt, WEATHER_CYCLE_MS } from './island/island-weather';

const TEA_DURATION_MS = FACILITIES['tea-chair'].duration * 1_000;
const TEA_WAIT_MS = 20_000;
const MAX_TIMER_LATENESS_MS = 10_000;
const RETRY_MS = 5_000;
const KIND_ORDER: readonly LifeKind[] = ['walk', 'sit', 'tea', 'swing', 'tend', 'shelter'];

const dayWeights: Record<
  'morning' | 'afternoon' | 'evening' | 'night',
  Record<LifeKind, number>
> = {
  morning: { walk: 5, sit: 2, tea: 2, swing: 1, tend: 6, shelter: 0 },
  afternoon: { walk: 2, sit: 4, tea: 5, swing: 5, tend: 2, shelter: 0 },
  evening: { walk: 5, sit: 4, tea: 5, swing: 1, tend: 1, shelter: 0 },
  night: { walk: 1, sit: 7, tea: 3, swing: 0, tend: 3, shelter: 0 },
};

function stableHash(value: string) {
  let hash = 2166136261;
  for (const character of value) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return hash >>> 0;
}

export function createLifeState(workspaceId: string, seed = stableHash(workspaceId)): LifeState {
  return {
    workspaceId,
    revision: 0,
    seed: seed >>> 0,
    lastEffectiveMs: 0,
    lastLocalDay: '',
    visible: false,
    nextSequence: 0,
    positions: {},
    appointmentPairs: [],
    observationKey: '',
    nextAtMs: 0,
    memoryEpoch: 0,
    activities: [],
    reservations: {},
    preferences: {},
    relationships: {},
    appointments: [],
  };
}

function random(state: LifeState) {
  state.seed = (Math.imul(state.seed, 1664525) + 1013904223) >>> 0;
  return state.seed / 0x100000000;
}

function preference(partnerId: string): LifePreference {
  return {
    recent: [],
    interests: Object.fromEntries(
      KIND_ORDER.map((kind) => [kind, 0.75 + (stableHash(partnerId + kind) % 101) / 100]),
    ),
  };
}

function timeOfDay(hour: number): keyof typeof dayWeights {
  if (hour >= 6 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 22) return 'evening';
  return 'night';
}

function facility(id: string | undefined) {
  return id && Object.hasOwn(FACILITIES, id) ? FACILITIES[id as FacilityId] : undefined;
}

function destination(activity: LifeActivity, partnerId: string) {
  return facility(activity.seats[partnerId])?.approach ?? lifeWalkTarget(activity.placeId);
}

function travelTime(id: string, from: GroundPoint, goal: GroundPoint) {
  const route = findIslandRoute(from, goal);
  return route.length
    ? Math.ceil((islandRouteLength(from, route) / characterWalkSpeed(id)) * 1_000)
    : undefined;
}

/** Next logical weather edge, using the same shelter predicate as the scene. */
function nextWeatherTransition(now: number) {
  const cycle = Math.floor(now / WEATHER_CYCLE_MS) * WEATHER_CYCLE_MS;
  const transition = (from: number, to: number, shelter: boolean) => {
    while (to - from > 1) {
      const mid = Math.floor((from + to) / 2);
      if (islandWeatherAt('auto', mid).shelterNeeded === shelter) to = mid;
      else from = mid;
    }
    return to;
  };
  const rain = transition(20_000, 26_000, true);
  const clear = transition(58_000, 64_000, false);
  return [cycle + rain, cycle + clear, cycle + WEATHER_CYCLE_MS + rain].find((time) => time > now)!;
}

function resetSession(state: LifeState) {
  state.activities = [];
  state.reservations = {};
  state.positions = {};
  state.observationKey = '';
  state.visible = false;
  state.nextAtMs = 0;
}

function pruneRoster(state: LifeState, roster: Set<string>) {
  for (const partnerId of Object.keys(state.preferences)) {
    if (!roster.has(partnerId)) delete state.preferences[partnerId];
  }
  for (const partnerId of Object.keys(state.positions)) {
    if (!roster.has(partnerId)) delete state.positions[partnerId];
  }
  const currentPair = (key: string) => (JSON.parse(key) as string[]).every((id) => roster.has(id));
  for (const key of Object.keys(state.relationships)) {
    if (!currentPair(key)) delete state.relationships[key];
  }
  state.appointmentPairs = state.appointmentPairs.filter(currentPair);
  state.appointments = state.appointments.filter((entry) =>
    entry.partnerIds.every((id) => roster.has(id)),
  );
}

/** Capture the logical route progress when a planned outing is interrupted. */
function rememberProgress(state: LifeState, activity: LifeActivity, id: string, now: number) {
  const goal = destination(activity, id);
  const from = state.positions[id];
  if (!goal || !from) return;
  if (now >= activity.arrivalMs[id]) {
    state.positions[id] = [...goal];
    return;
  }
  let remaining = (Math.max(0, now - activity.startedAtMs) / 1_000) * characterWalkSpeed(id);
  let previous = from;
  for (const point of findIslandRoute(from, goal)) {
    const length = distance(previous, point);
    if (remaining < length) {
      const fraction = remaining / length;
      state.positions[id] = [
        previous[0] + (point[0] - previous[0]) * fraction,
        previous[1] + (point[1] - previous[1]) * fraction,
      ];
      return;
    }
    remaining -= length;
    previous = point;
  }
}

function updatePhase(activity: LifeActivity, now: number) {
  activity.phase =
    now >= activity.activeAtMs
      ? 'active'
      : now >= Math.min(...Object.values(activity.arrivalMs))
        ? 'waiting'
        : 'approaching';
}

function continueAlone(activity: LifeActivity, id: string, now: number): LifeActivity {
  const arrival = activity.arrivalMs[id];
  const activeAt = activity.phase === 'active' ? activity.activeAtMs : Math.max(arrival, now);
  const endsAt =
    activity.phase === 'active' ? Math.max(now + 1, activity.endsAtMs) : activeAt + TEA_DURATION_MS;
  const remaining: LifeActivity = {
    ...activity,
    partnerIds: [id],
    placeId: activity.seats[id],
    seats: { [id]: activity.seats[id] },
    arrivalMs: { [id]: arrival },
    activeAtMs: activeAt,
    endsAtMs: endsAt,
  };
  delete remaining.appointmentId;
  updatePhase(remaining, now);
  return remaining;
}

function completeTea(state: LifeState, activity: LifeActivity, input: LifeInput): LifeEvent {
  const key = islandLifePairKey(activity.partnerIds);
  const count = state.relationships[key] ?? 0;
  state.relationships[key] = count + 1;
  if (activity.appointmentId) {
    state.appointments = state.appointments.filter((entry) => entry.id !== activity.appointmentId);
  } else if (!state.appointmentPairs.includes(key)) {
    state.appointmentPairs.push(key);
    state.appointments.push({
      id: `${activity.id}:again`,
      partnerIds: [...activity.partnerIds],
      localDay: input.localDay,
      dueAtMs: input.nowMs + 60_000,
    });
  }
  return {
    eventId: activity.id,
    workspaceId: state.workspaceId,
    kind: activity.appointmentId ? 'appointment_kept' : count === 0 ? 'first_tea' : 'tea_completed',
    partnerIds: [...activity.partnerIds].sort(),
    occurredAt: input.nowMs,
    placeId: 'tea-chair',
  };
}

type Status = PartnerPresence['state'];

function available(status: Status) {
  return status === 'idle' || status === 'waiting' || status === 'queued';
}

function quiet(kind: LifeKind) {
  return kind === 'sit' || kind === 'tea' || kind === 'shelter';
}

function eligible(activity: LifeActivity, id: string, status: Status, raining: boolean) {
  if (!available(status)) return false;
  const sheltered = facility(activity.seats[id])?.sheltered;
  if (raining && !sheltered) return false;
  if (!raining && activity.kind === 'shelter') return false;
  return status !== 'waiting' || quiet(activity.kind);
}

function reconcileActivities(
  state: LifeState,
  input: LifeInput,
  roster: Set<string>,
  status: (id: string) => Status,
  raining: boolean,
) {
  const events: LifeEvent[] = [];
  const activities: LifeActivity[] = [];
  for (const activity of state.activities) {
    const deadline = Math.min(...Object.values(activity.arrivalMs)) + TEA_WAIT_MS;
    const timedOut =
      activity.partnerIds.length === 2 && input.nowMs >= deadline && activity.activeAtMs > deadline;
    const progressAt = timedOut ? deadline : input.nowMs;
    const arrived = activity.partnerIds.filter((id) => activity.arrivalMs[id] <= progressAt);
    for (const id of arrived) {
      if (roster.has(id)) rememberProgress(state, activity, id, progressAt);
    }
    const staying = activity.partnerIds.filter(
      (id) => roster.has(id) && eligible(activity, id, status(id), raining),
    );
    for (const id of activity.partnerIds) {
      if (!roster.has(id) || !available(status(id))) delete state.positions[id];
    }

    if (activity.partnerIds.length === 2) {
      // A dependency can be queued long before the person actually takes their turn.
      const idle = staying.filter((id) => status(id) === 'idle' || status(id) === 'queued');
      if (idle.length !== 2) {
        // A partner taking work or waiting for a reply no longer shares the tea.
        // The other partner retains their exact reservation (even if still approaching).
        for (const id of activity.partnerIds) {
          if (
            roster.has(id) &&
            available(status(id)) &&
            !idle.includes(id) &&
            !arrived.includes(id)
          ) {
            rememberProgress(state, activity, id, progressAt);
          }
        }
        if (idle.length === 1) activities.push(continueAlone(activity, idle[0], input.nowMs));
        continue;
      }
      if (timedOut) {
        for (const id of activity.partnerIds) {
          if (!arrived.includes(id)) rememberProgress(state, activity, id, progressAt);
        }
        if (arrived.length) {
          const first = [...activity.partnerIds].sort(
            (a, b) => activity.arrivalMs[a] - activity.arrivalMs[b],
          )[0];
          activities.push(continueAlone(activity, first, input.nowMs));
        }
        continue;
      }
    } else if (!staying.length) {
      const [id] = activity.partnerIds;
      if (roster.has(id) && available(status(id)) && !arrived.includes(id)) {
        rememberProgress(state, activity, id, progressAt);
      }
      continue;
    }

    if (input.nowMs >= activity.endsAtMs) {
      if (raining && activity.kind === 'shelter') {
        activity.endsAtMs = input.nowMs + 24_000;
      } else {
        if (activity.kind === 'tea' && activity.partnerIds.length === 2) {
          events.push(completeTea(state, activity, input));
        }
        continue;
      }
    }
    updatePhase(activity, input.nowMs);
    activities.push(activity);
  }
  state.activities = activities;
  state.reservations = Object.fromEntries(
    activities.flatMap((activity) =>
      Object.entries(activity.seats).map(([id, seat]) => [seat, id]),
    ),
  );
  return events;
}

function markRecent(state: LifeState, id: string, kind: LifeKind) {
  const recent = state.preferences[id].recent;
  recent.push(kind);
  if (recent.length > 3) recent.shift();
}

function addActivity(
  state: LifeState,
  kind: LifeKind,
  participantIds: string[],
  placeId: string,
  seats: Record<string, string>,
  times: Record<string, number>,
  now: number,
  duration: number,
  appointmentId?: string,
) {
  const ids = [...participantIds].sort();
  const activeAt = Math.max(...Object.values(times));
  const activity: LifeActivity = {
    id: `life-${++state.nextSequence}`,
    kind,
    placeId,
    partnerIds: ids,
    seats,
    arrivalMs: times,
    startedAtMs: now,
    activeAtMs: activeAt,
    endsAtMs: activeAt + duration,
    phase: 'approaching',
    ...(appointmentId ? { appointmentId } : {}),
  };
  updatePhase(activity, now);
  state.activities.push(activity);
  for (const [id, seat] of Object.entries(seats)) state.reservations[seat] = id;
  for (const id of ids) markRecent(state, id, kind);
}

interface Choice {
  kind: LifeKind;
  placeId: string;
  seat?: FacilityId;
  duration: number;
  travel: number;
  weight: number;
}

function chooseActivity(state: LifeState, choices: Choice[], id: string): Choice | undefined {
  if (!choices.length) return undefined;
  const last = state.preferences[id].recent.at(-1);
  const alternatives = choices.filter((choice) => choice.kind !== last);
  const pool = alternatives.length ? alternatives : choices;
  const weight = pool.reduce((sum, entry) => sum + entry.weight, 0);
  let value = random(state) * weight;
  for (const entry of pool) {
    value -= entry.weight;
    if (value < 0) return entry;
  }
  return pool.at(-1);
}

interface PairChoice {
  ids: [string, string];
  seats: Record<string, FacilityId>;
  times: Record<string, number>;
  weight: number;
}

function choosePair(
  state: LifeState,
  ids: string[],
  now: number,
  appointment?: LifeAppointment,
): PairChoice | undefined {
  if (state.reservations['tea-chair'] || state.reservations['tea-guest']) return undefined;
  const pairs: PairChoice[] = [];
  const arrivals = new Map(
    ids.map((id) => [
      id,
      {
        'tea-chair': travelTime(id, state.positions[id], FACILITIES['tea-chair'].approach),
        'tea-guest': travelTime(id, state.positions[id], FACILITIES['tea-guest'].approach),
      },
    ]),
  );
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const first = ids[i];
      const second = ids[j];
      if (
        appointment &&
        islandLifePairKey([first, second]) !== islandLifePairKey(appointment.partnerIds)
      )
        continue;
      const key = islandLifePairKey([first, second]);
      const options: PairChoice[] = [];
      for (const [a, b] of [
        [first, second],
        [second, first],
      ]) {
        const travelA = arrivals.get(a)!['tea-chair'];
        const travelB = arrivals.get(b)!['tea-guest'];
        if (travelA === undefined || travelB === undefined) continue;
        const times = { [a]: now + travelA, [b]: now + travelB };
        options.push({
          ids: [first, second],
          seats: { [a]: 'tea-chair', [b]: 'tea-guest' },
          times,
          weight:
            ((1 + Math.min(5, state.relationships[key] ?? 0) * 0.2) *
              (state.preferences[first].interests.tea ?? 1) *
              (state.preferences[second].interests.tea ?? 1)) /
            (1 + Math.max(travelA, travelB) / 45_000),
        });
      }
      if (options.length) {
        options.sort(
          (a, b) => Math.max(...Object.values(a.times)) - Math.max(...Object.values(b.times)),
        );
        pairs.push(options[0]);
      }
    }
  }
  if (!pairs.length) return undefined;
  let point = random(state) * pairs.reduce((sum, entry) => sum + entry.weight, 0);
  for (const entry of pairs) {
    point -= entry.weight;
    if (point < 0) return entry;
  }
  return pairs.at(-1);
}

function schedule(
  state: LifeState,
  input: LifeInput,
  roster: Set<string>,
  status: (id: string) => Status,
  raining: boolean,
) {
  const occupied = new Set(state.activities.flatMap((entry) => entry.partnerIds));
  const free = [...roster].filter((id) => available(status(id)) && !occupied.has(id));
  const social = free.filter((id) => status(id) === 'idle' && id !== 'user');
  const period = timeOfDay(input.hour);

  if (!raining && social.length >= 2) {
    let pair: PairChoice | undefined;
    let reservedAppointment: LifeAppointment | undefined;
    const due = state.appointments.filter((entry) => entry.dueAtMs <= input.nowMs);
    for (const entry of due) {
      pair = choosePair(state, social, input.nowMs, entry);
      if (pair) {
        reservedAppointment = entry;
        break;
      }
    }
    if (!pair && period !== 'night') {
      const candidates = social.filter((id) => state.preferences[id].recent.at(-1) !== 'tea');
      const initialTea =
        candidates.filter((id) => state.preferences[id].recent.length === 0).length >= 2;
      if (
        candidates.length >= 2 &&
        (initialTea || random(state) < (period === 'morning' ? 0.28 : 0.55))
      ) {
        pair = choosePair(state, candidates, input.nowMs);
      }
    }
    if (pair) {
      addActivity(
        state,
        'tea',
        pair.ids,
        'tea-chair',
        pair.seats,
        pair.times,
        input.nowMs,
        TEA_DURATION_MS,
        reservedAppointment?.id,
      );
      for (const id of pair.ids) occupied.add(id);
    }
  }

  for (const id of free) {
    if (occupied.has(id)) continue;
    // When both are work-idle, an already due intention takes precedence
    // over starting another solitary leisure while the second partner finishes theirs.
    if (
      !raining &&
      status(id) === 'idle' &&
      state.appointments.some(
        (entry) =>
          entry.dueAtMs <= input.nowMs &&
          entry.partnerIds.includes(id) &&
          entry.partnerIds.some(
            (other) => other !== id && status(other) === 'idle' && occupied.has(other),
          ),
      )
    )
      continue;

    const choices: Choice[] = [];
    const from = state.positions[id];
    const addChoice = (
      kind: LifeKind,
      placeId: string,
      target: GroundPoint,
      duration: number,
      seat?: FacilityId,
    ) => {
      const weight = raining ? 1 : dayWeights[period][kind];
      if (!weight || (status(id) === 'waiting' && !quiet(kind))) return;
      const travel = travelTime(id, from, target);
      if (travel === undefined) return;
      choices.push({
        kind,
        placeId,
        seat,
        duration,
        travel,
        weight: (weight * (state.preferences[id].interests[kind] ?? 1)) / (1 + travel / 18_000),
      });
    };
    for (const entry of Object.values(FACILITIES)) {
      if (state.reservations[entry.id]) continue;
      if (raining && !entry.sheltered) continue;
      if (!raining && entry.activity === 'shelter') continue;
      if (!raining && period === 'night' && entry.activity === 'tend' && !entry.sheltered) continue;
      addChoice(
        raining ? 'shelter' : entry.activity,
        entry.id,
        entry.approach,
        entry.duration * 1_000,
        entry.id,
      );
    }
    if (!raining && status(id) !== 'waiting') {
      // A deterministic selection of nearby promenade points and the existing district stops.
      const offset = stableHash(id + String(state.nextSequence)) % 24;
      for (const place of [
        'market',
        'mooring',
        'coast',
        'lane',
        `promenade-${offset}`,
        `promenade-${(offset + 12) % 24}`,
      ]) {
        addChoice('walk', place, lifeWalkTarget(place)!, 4_500);
      }
    }

    const choice = chooseActivity(state, choices, id);
    if (!choice) continue;
    addActivity(
      state,
      choice.kind,
      [id],
      choice.placeId,
      choice.seat ? { [id]: choice.seat } : {},
      { [id]: input.nowMs + choice.travel },
      input.nowMs,
      choice.duration,
    );
    occupied.add(id);
  }
  return occupied;
}

function nextTransition(state: LifeState, input: LifeInput, unoccupied: boolean) {
  const now = input.nowMs;
  const times: number[] = [];
  for (const entry of state.activities) {
    times.push(...Object.values(entry.arrivalMs), entry.endsAtMs);
    if (entry.partnerIds.length === 2) {
      const deadline = Math.min(...Object.values(entry.arrivalMs)) + TEA_WAIT_MS;
      if (entry.activeAtMs > deadline) times.push(deadline);
    }
  }
  times.push(...state.appointments.map((entry) => entry.dueAtMs));
  if (input.weatherMode === 'auto') times.push(nextWeatherTransition(now));
  if (unoccupied) times.push(now + RETRY_MS);
  if (state.appointments.length) times.push(now + 60_000);
  return Math.min(...times.filter((time) => time > now), Number.MAX_SAFE_INTEGER);
}

/**
 * Pure authoritative life simulation. Observations carry trustworthy wall time.
 * Renderers may poll or stop rendering without affecting the logical timer.
 */
export function advanceLife(
  state: LifeState,
  input: LifeInput,
): { state: LifeState; events: LifeEvent[] } {
  if (state.workspaceId !== input.workspaceId) throw new Error('Island life workspace mismatch');
  if (!Number.isFinite(input.nowMs)) return { state, events: [] };
  const roster = new Set([...input.rosterIds].sort());
  const occupancy = new Map(input.occupancy.map((entry) => [entry.partnerId, entry.state]));
  const status = (id: string): Status => occupancy.get(id) ?? 'idle';
  const observationKey = JSON.stringify([
    [...roster],
    [...roster].map(status),
    input.localDay,
    timeOfDay(input.hour),
    input.weatherMode,
  ]);
  const rollback = input.nowMs < state.lastEffectiveMs || input.localDay < state.lastLocalDay;
  if (
    !rollback &&
    input.visible &&
    state.visible &&
    state.observationKey === observationKey &&
    (state.nextAtMs === 0 || input.nowMs < state.nextAtMs)
  ) {
    return { state: { ...state, lastEffectiveMs: input.nowMs }, events: [] };
  }

  const next = structuredClone(state);
  const missed = state.nextAtMs > 0 && input.nowMs > state.nextAtMs + MAX_TIMER_LATENESS_MS;
  const newDay = input.localDay > state.lastLocalDay;
  next.lastEffectiveMs = Math.max(state.lastEffectiveMs, input.nowMs);
  if (newDay) {
    next.lastLocalDay = input.localDay;
    next.appointments = next.appointments.filter((entry) => entry.localDay === input.localDay);
    next.appointmentPairs = [];
  }
  pruneRoster(next, roster);
  if (!input.visible || rollback || missed || newDay || !state.visible) resetSession(next);

  const events: LifeEvent[] = [];
  if (input.visible && !rollback) {
    next.visible = true;
    next.observationKey = observationKey;
    const homes = getIslandCharacterHomes([...roster] as CharacterId[]);
    for (const id of roster) {
      next.preferences[id] ??= preference(id);
      if (!available(status(id))) {
        delete next.positions[id];
        continue;
      }
      next.positions[id] ??= [...(input.positions[id] ?? homes.get(id as CharacterId)!)];
    }
    const raining = islandWeatherAt(input.weatherMode, input.nowMs).shelterNeeded;
    events.push(...reconcileActivities(next, input, roster, status, raining));
    const occupied = schedule(next, input, roster, status, raining);
    const unoccupied = [...roster].some((id) => available(status(id)) && !occupied.has(id));
    next.nextAtMs = nextTransition(next, input, unoccupied);
    if (next.nextAtMs === Number.MAX_SAFE_INTEGER) next.nextAtMs = 0;
  } else if (rollback && input.visible) {
    next.visible = true;
    next.nextAtMs = Math.max(
      next.lastEffectiveMs + 1,
      input.localDay < next.lastLocalDay ? input.nowMs + 60_000 : 0,
    );
  }
  // A repeated hidden observation or unchanged occupancy requires no persistence write.
  if (
    JSON.stringify({ ...next, lastEffectiveMs: 0 }) !==
    JSON.stringify({ ...state, lastEffectiveMs: 0 })
  ) {
    next.revision++;
  }
  return { state: next, events };
}
