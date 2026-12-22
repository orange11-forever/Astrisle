import type { DatabaseSync } from 'node:sqlite';
import {
  islandLifePairKey,
  isLifeText,
  type LifeEvent,
  type LifeReply,
  type LifeState,
} from '../../contracts/src/island-life';

const MAX_MEMORIES = 30;
const MEMORY_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Occurred-at is the immutable, trusted completion time. Keep the latest
 * processed time and its event IDs after pruning or explicitly forgetting memories. */
export interface LifeWatermark {
  at: number;
  ids: string[];
}

function isPairKey(key: string): boolean {
  const ids: unknown = JSON.parse(key);
  return (
    Array.isArray(ids) &&
    ids.length === 2 &&
    ids[0] !== ids[1] &&
    ids.every((id) => typeof id === 'string' && id !== 'user')
  );
}

const isMap = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value);
const lifeKinds = new Set(['walk', 'sit', 'swing', 'shelter', 'tea', 'tend']);

export function belongsToRoster(ids: readonly string[], roster: ReadonlySet<string>): boolean {
  return ids.every((id) => roster.has(id));
}

export function withoutOldPartners(state: LifeState, roster: ReadonlySet<string>): LifeState {
  const activities = state.activities.filter((activity) =>
    belongsToRoster(activity.partnerIds, roster),
  );
  const keepId = ([id]: [string, unknown]) => roster.has(id);
  const keepPair = (key: string) => belongsToRoster(JSON.parse(key) as string[], roster);
  return {
    ...state,
    activities,
    reservations: Object.fromEntries(
      Object.entries(state.reservations).filter(
        ([, partnerId]) =>
          roster.has(partnerId) &&
          activities.some((activity) => activity.partnerIds.includes(partnerId)),
      ),
    ),
    preferences: Object.fromEntries(Object.entries(state.preferences).filter(keepId)),
    positions: Object.fromEntries(Object.entries(state.positions).filter(keepId)),
    relationships: Object.fromEntries(
      Object.entries(state.relationships).filter(([key]) => keepPair(key)),
    ),
    appointments: state.appointments.filter((appointment) =>
      belongsToRoster(appointment.partnerIds, roster),
    ),
    appointmentPairs: state.appointmentPairs.filter(keepPair),
  };
}

export function retainLifeMemories(events: readonly LifeEvent[], nowMs: number): LifeEvent[] {
  const counts = new Map<string, number>();
  return [...events]
    .sort((a, b) => b.occurredAt - a.occurredAt || b.eventId.localeCompare(a.eventId))
    .filter((event) => {
      if (event.occurredAt <= nowMs - MEMORY_AGE_MS) return false;
      const pair = islandLifePairKey(event.partnerIds);
      const count = counts.get(pair) ?? 0;
      counts.set(pair, count + 1);
      return count < MAX_MEMORIES;
    });
}

export function acceptLifeEvents(
  workspaceId: string,
  watermark: LifeWatermark,
  memories: readonly LifeEvent[],
  events: readonly LifeEvent[],
): { watermark: LifeWatermark; events: LifeEvent[] } {
  let at = watermark.at;
  let ids = new Set(watermark.ids);
  const seen = new Set(memories.map((event) => event.eventId));
  const accepted: LifeEvent[] = [];
  for (const event of [...events].sort((a, b) => a.occurredAt - b.occurredAt)) {
    if (
      event.workspaceId !== workspaceId ||
      typeof event.eventId !== 'string' ||
      typeof event.placeId !== 'string' ||
      !Array.isArray(event.partnerIds) ||
      !event.partnerIds.every((id) => typeof id === 'string') ||
      event.partnerIds.length !== 2 ||
      new Set(event.partnerIds).size !== 2 ||
      !['first_tea', 'tea_completed', 'appointment_kept', 'joint_delivery_accepted'].includes(
        event.kind,
      ) ||
      !Number.isSafeInteger(event.occurredAt) ||
      !Number.isFinite(new Date(event.occurredAt).getTime()) ||
      event.occurredAt < at ||
      seen.has(event.eventId) ||
      (event.occurredAt === at && ids.has(event.eventId))
    )
      continue;
    if (event.occurredAt > at) {
      at = event.occurredAt;
      ids = new Set();
    }
    ids.add(event.eventId);
    seen.add(event.eventId);
    accepted.push({
      eventId: event.eventId,
      workspaceId: event.workspaceId,
      kind: event.kind,
      partnerIds: [...event.partnerIds].sort(),
      occurredAt: event.occurredAt,
      placeId: event.placeId,
    });
  }
  return { watermark: { at, ids: [...ids] }, events: accepted };
}

/** A durable checkpoint retains personal preferences and local clock watermarks,
 * but positions, invitations and reservations are valid only in the live session. */
function checkpoint(state: LifeState): LifeState {
  return {
    ...state,
    visible: false,
    activities: [],
    reservations: {},
    positions: {},
    observationKey: '',
    nextAtMs: 0,
  };
}

export function withoutMemories(
  state: LifeState,
  memories: readonly LifeEvent[],
  eventId?: string,
): LifeState {
  const forgotten =
    eventId === undefined ? memories : memories.filter((event) => event.eventId === eventId);
  const affected = new Set(forgotten.map((event) => islandLifePairKey(event.partnerIds)));
  const relationships = eventId === undefined ? {} : { ...state.relationships };
  for (const pair of affected) {
    const count = memories.filter(
      (event) =>
        event.eventId !== eventId &&
        islandLifePairKey(event.partnerIds) === pair &&
        event.kind !== 'joint_delivery_accepted',
    ).length;
    if (eventId !== undefined && count > 0) relationships[pair] = count;
    else delete relationships[pair];
  }
  return {
    ...checkpoint(state),
    relationships,
    appointments:
      eventId === undefined
        ? []
        : state.appointments.filter(
            (appointment) => !affected.has(islandLifePairKey(appointment.partnerIds)),
          ),
    memoryEpoch: state.memoryEpoch + 1,
    revision: state.revision + 1,
  };
}

function validStoredDialogue(reply: LifeReply, allowed: readonly string[]): boolean {
  return (
    Array.isArray(reply.lines) &&
    reply.lines.length === 2 &&
    new Set(reply.lines.map((line) => line?.partnerId)).size === 2 &&
    reply.lines.every(
      (line) => line && allowed.includes(line.partnerId) && isLifeText(line.text, 60),
    ) &&
    (reply.summary === undefined || isLifeText(reply.summary, 120)) &&
    (reply.teaAgain === undefined || typeof reply.teaAgain === 'boolean')
  );
}

export class LifeStore {
  constructor(
    private db: DatabaseSync,
    private transaction: <T>(action: () => T) => T,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS island_life(
        workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
        data TEXT NOT NULL,
        watermark TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS island_memories(
        workspace_id TEXT NOT NULL REFERENCES island_life(workspace_id),
        event_id TEXT NOT NULL,
        pair_key TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY(workspace_id,event_id)
      );
      CREATE INDEX IF NOT EXISTS island_memories_by_pair
        ON island_memories(workspace_id,pair_key,occurred_at DESC);
      CREATE INDEX IF NOT EXISTS island_memories_by_age ON island_memories(occurred_at);
      INSERT OR IGNORE INTO migrations VALUES(9);
    `);
  }

  workspaceIds(): string[] {
    return this.db
      .prepare('SELECT workspace_id FROM island_life')
      .all()
      .map((row) => row.workspace_id as string);
  }

  loadCheckpoint(workspaceId: string): { state: LifeState; watermark: LifeWatermark } | undefined {
    const row = this.db
      .prepare('SELECT data, watermark FROM island_life WHERE workspace_id=?')
      .get(workspaceId);
    if (!row) return undefined;
    const state = JSON.parse(row.data as string) as LifeState;
    const watermark = JSON.parse(row.watermark as string) as LifeWatermark;
    if (
      state.workspaceId !== workspaceId ||
      !Number.isSafeInteger(state.memoryEpoch) ||
      !Number.isSafeInteger(state.revision) ||
      !Number.isSafeInteger(state.seed) ||
      typeof state.lastLocalDay !== 'string' ||
      !Number.isFinite(state.lastEffectiveMs) ||
      !Number.isSafeInteger(state.nextSequence) ||
      !Array.isArray(state.appointments) ||
      !Array.isArray(state.appointmentPairs) ||
      !isMap(state.preferences) ||
      !isMap(state.relationships) ||
      !Number.isSafeInteger(watermark.at) ||
      !Array.isArray(watermark.ids) ||
      !watermark.ids.every((id) => typeof id === 'string') ||
      !Object.values(state.preferences).every(
        (preference) =>
          isMap(preference) &&
          Array.isArray(preference.recent) &&
          preference.recent.every((kind) => lifeKinds.has(kind)) &&
          isMap(preference.interests) &&
          Object.entries(preference.interests).every(
            ([kind, weight]) => lifeKinds.has(kind) && Number.isFinite(weight) && weight >= 0,
          ),
      ) ||
      !Object.entries(state.relationships).every(
        ([key, count]) => isPairKey(key) && Number.isSafeInteger(count) && count >= 0,
      ) ||
      !state.appointmentPairs.every((key) => isPairKey(key)) ||
      !state.appointments.every(
        (entry) =>
          entry &&
          typeof entry.id === 'string' &&
          Array.isArray(entry.partnerIds) &&
          isPairKey(islandLifePairKey(entry.partnerIds)) &&
          typeof entry.localDay === 'string' &&
          Number.isFinite(entry.dueAtMs),
      )
    ) {
      throw new Error('Invalid island life checkpoint');
    }
    return { state: checkpoint(state), watermark };
  }

  load(workspaceId: string): LifeState | undefined {
    return this.loadCheckpoint(workspaceId)?.state;
  }

  private allMemories(workspaceId: string): LifeEvent[] {
    return this.db
      .prepare(
        'SELECT data FROM island_memories WHERE workspace_id=? ORDER BY occurred_at DESC, event_id DESC',
      )
      .all(workspaceId)
      .map((row) => {
        const event = JSON.parse(row.data as string) as LifeEvent;
        const parsed = acceptLifeEvents(workspaceId, { at: 0, ids: [] }, [], [event]).events[0];
        if (!parsed) throw new Error('Invalid island memory');
        if (event.dialogue) {
          if (!validStoredDialogue(event.dialogue, parsed.partnerIds))
            throw new Error('Invalid island dialogue');
          parsed.dialogue = event.dialogue;
        }
        return parsed;
      });
  }

  memories(workspaceId: string, nowMs: number): LifeEvent[] {
    return retainLifeMemories(this.allMemories(workspaceId), nowMs);
  }

  attachDialogue(
    state: LifeState,
    eventId: string,
    reply: LifeReply,
    expectedMemoryEpoch: number,
  ): boolean {
    return this.transaction(() => {
      const prior = this.loadCheckpoint(state.workspaceId);
      if (
        !prior ||
        prior.state.memoryEpoch !== expectedMemoryEpoch ||
        state.memoryEpoch !== expectedMemoryEpoch ||
        state.revision < prior.state.revision
      )
        return false;
      const event = this.allMemories(state.workspaceId).find(
        (memory) => memory.eventId === eventId,
      );
      if (!event || event.dialogue || !validStoredDialogue(reply, event.partnerIds)) return false;
      this.db
        .prepare('UPDATE island_memories SET data=? WHERE workspace_id=? AND event_id=?')
        .run(JSON.stringify({ ...event, dialogue: reply }), state.workspaceId, eventId);
      this.writeState(state, prior.watermark);
      return true;
    });
  }

  private writeState(state: LifeState, watermark: LifeWatermark): void {
    this.db
      .prepare(
        `
      INSERT INTO island_life(workspace_id,data,watermark) VALUES(?,?,?)
      ON CONFLICT(workspace_id) DO UPDATE SET data=excluded.data, watermark=excluded.watermark
    `,
      )
      .run(state.workspaceId, JSON.stringify(checkpoint(state)), JSON.stringify(watermark));
  }

  private removeEvents(workspaceId: string, ids: readonly string[]): void {
    const remove = this.db.prepare(
      'DELETE FROM island_memories WHERE workspace_id=? AND event_id=?',
    );
    for (const id of ids) remove.run(workspaceId, id);
  }

  save(state: LifeState, events: readonly LifeEvent[], roster?: ReadonlySet<string>): void {
    this.transaction(() => {
      const prior = this.loadCheckpoint(state.workspaceId);
      if (
        prior &&
        (state.memoryEpoch < prior.state.memoryEpoch ||
          state.revision < prior.state.revision ||
          state.lastEffectiveMs < prior.state.lastEffectiveMs)
      )
        return;
      const existing = this.allMemories(state.workspaceId);
      const accepted = acceptLifeEvents(
        state.workspaceId,
        prior?.watermark ?? { at: 0, ids: [] },
        existing,
        events,
      );
      this.writeState(state, accepted.watermark);
      const insert = this.db.prepare('INSERT OR IGNORE INTO island_memories VALUES(?,?,?,?,?)');
      for (const event of accepted.events) {
        insert.run(
          event.workspaceId,
          event.eventId,
          islandLifePairKey(event.partnerIds),
          event.occurredAt,
          JSON.stringify(event),
        );
      }
      const all = [...existing, ...accepted.events];
      const retained = new Set(
        retainLifeMemories(all, Math.max(state.lastEffectiveMs, accepted.watermark.at))
          .filter((event) => !roster || belongsToRoster(event.partnerIds, roster))
          .map((event) => event.eventId),
      );
      this.removeEvents(
        state.workspaceId,
        all.filter((event) => !retained.has(event.eventId)).map((event) => event.eventId),
      );
    });
  }

  /** Sweep unopened islands without reading their project snapshots. */
  expireMemories(nowMs: number): void {
    this.transaction(() => {
      this.db
        .prepare('DELETE FROM island_memories WHERE occurred_at<=?')
        .run(nowMs - MEMORY_AGE_MS);
    });
  }

  forget(workspaceId: string, eventId?: string): void {
    this.transaction(() => {
      const prior = this.loadCheckpoint(workspaceId);
      if (!prior) return;
      const memories = this.allMemories(workspaceId);
      this.writeState(withoutMemories(prior.state, memories, eventId), prior.watermark);
      this.removeEvents(
        workspaceId,
        memories
          .filter((event) => eventId === undefined || event.eventId === eventId)
          .map((event) => event.eventId),
      );
    });
  }

  pruneRoster(workspaceId: string, roster: ReadonlySet<string>): void {
    this.transaction(() => {
      const prior = this.loadCheckpoint(workspaceId);
      if (!prior) return;
      const pruned = withoutOldPartners(prior.state, roster);
      const removed = this.allMemories(workspaceId).filter(
        (event) => !belongsToRoster(event.partnerIds, roster),
      );
      if (removed.length === 0 && JSON.stringify(pruned) === JSON.stringify(prior.state)) return;
      pruned.memoryEpoch++;
      pruned.revision++;
      this.writeState(pruned, prior.watermark);
      this.removeEvents(
        workspaceId,
        removed.map((event) => event.eventId),
      );
    });
  }
}
