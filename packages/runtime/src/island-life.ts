import { createHash } from 'node:crypto';
import {
  islandLifePairKey,
  type LifeEvent,
  type LifeInput,
  type LifeState,
  type LifeView,
} from '../../contracts/src/island-life';
import { advanceLife, createLifeState } from '../../domain/src/island-life';
import type { RuntimeStore } from '../../persistence/src/index';
import {
  acceptLifeEvents,
  belongsToRoster,
  retainLifeMemories,
  withoutMemories,
  withoutOldPartners,
  type LifeWatermark,
} from '../../persistence/src/island-life';

interface LifeSession {
  state: LifeState;
  watermark: LifeWatermark;
  memories: LifeEvent[];
  pending: LifeEvent[];
}

interface AcceptedDelivery {
  workspaceId: string;
  commissionId: string;
  revision: number;
  partnerIds: string[];
  nowMs: number;
}

/** The runtime owns logical life state. Disk writes happen after the synchronous work transition. */
export class IslandLifeService {
  private sessions = new Map<string, LifeSession>();
  private dirty = new Set<string>();
  private deliveries: AcceptedDelivery[] = [];
  private roster?: ReadonlySet<string>;
  private rosterPending = false;
  private activeIsland?: string;
  private scheduled?: ReturnType<typeof setImmediate>;
  private flushing = false;
  private closed = false;
  private degraded = false;
  private retentionThroughMs = 0;

  constructor(private store: RuntimeStore) {
    this.degraded = !store.islandLife;
  }

  get nextAtMs(): number {
    const state = this.activeIsland ? this.sessions.get(this.activeIsland)?.state : undefined;
    return state && state.nextAtMs > 0 ? state.nextAtMs : Infinity;
  }

  private session(workspaceId: string, nowMs: number): LifeSession {
    const existing = this.sessions.get(workspaceId);
    if (existing) return existing;
    let session: LifeSession | undefined;
    if (!this.degraded) {
      try {
        const storage = this.store.islandLife!;
        const restored = storage.loadCheckpoint(workspaceId);
        if (restored) {
          session = {
            ...restored,
            memories: storage.memories(
              workspaceId,
              Math.max(
                nowMs,
                restored.state.lastEffectiveMs,
                restored.watermark.at,
                this.retentionThroughMs,
              ),
            ),
            pending: [],
          };
        }
      } catch {
        this.degraded = true;
      }
    }
    session ??= {
      state: createLifeState(workspaceId),
      watermark: { at: 0, ids: [] },
      memories: [],
      pending: [],
    };
    this.sessions.set(workspaceId, session);
    if (this.roster) this.pruneSession(session, this.roster);
    this.queue(workspaceId);
    return session;
  }

  private pruneSession(session: LifeSession, roster: ReadonlySet<string>): void {
    const pruned = withoutOldPartners(session.state, roster);
    // The domain resolves interrupted pairs using the previous seats and routes.
    // Persistence always removes transient activities from its checkpoint.
    pruned.activities = session.state.activities;
    pruned.reservations = session.state.reservations;
    const memories = session.memories.filter((event) => belongsToRoster(event.partnerIds, roster));
    if (
      memories.length === session.memories.length &&
      JSON.stringify(pruned) === JSON.stringify(session.state)
    )
      return;
    pruned.memoryEpoch++;
    pruned.revision++;
    session.state = pruned;
    session.memories = memories;
    // Keep pending event watermarks even when their memories are removed by the roster.
    // The store applies the same roster filter when saving this batch.
    this.queue(pruned.workspaceId);
  }

  updateRoster(rosterIds: readonly string[]): void {
    const roster = new Set(rosterIds);
    if (
      this.roster &&
      roster.size === this.roster.size &&
      [...roster].every((id) => this.roster!.has(id))
    )
      return;
    this.roster = roster;
    for (const session of this.sessions.values()) this.pruneSession(session, roster);
    this.rosterPending = true;
    this.schedule();
  }

  private append(session: LifeSession, events: readonly LifeEvent[], nowMs: number): void {
    const accepted = acceptLifeEvents(
      session.state.workspaceId,
      session.watermark,
      session.memories,
      events,
    );
    session.watermark = accepted.watermark;
    this.retentionThroughMs = Math.max(
      this.retentionThroughMs,
      nowMs,
      session.state.lastEffectiveMs,
      session.watermark.at,
    );
    const newest = retainLifeMemories(
      [...session.memories, ...accepted.events],
      this.retentionThroughMs,
    );
    if (accepted.events.length > 0 || newest.length !== session.memories.length) {
      session.pending.push(...accepted.events);
      session.memories = newest;
      session.state.revision++;
      this.queue(session.state.workspaceId);
    }
  }

  reconcile(input: LifeInput): LifeView {
    this.updateRoster(input.rosterIds);
    const session = this.session(input.workspaceId, input.nowMs);
    if (input.visible) {
      if (this.activeIsland && this.activeIsland !== input.workspaceId) {
        const old = this.sessions.get(this.activeIsland);
        if (old) {
          old.state = {
            ...old.state,
            visible: false,
            activities: [],
            reservations: {},
            positions: {},
            observationKey: '',
            nextAtMs: 0,
            revision: old.state.revision + 1,
          };
          this.queue(old.state.workspaceId);
        }
      }
      this.activeIsland = input.workspaceId;
    } else if (this.activeIsland === input.workspaceId) this.activeIsland = undefined;
    const deliveries = this.deliveries.filter(
      (delivery) => delivery.workspaceId === input.workspaceId,
    );
    this.deliveries = this.deliveries.filter(
      (delivery) => delivery.workspaceId !== input.workspaceId,
    );
    for (const delivery of deliveries) this.applyDelivery(session, delivery);
    const previous = session.state;
    let result: ReturnType<typeof advanceLife>;
    try {
      result = advanceLife(previous, input);
    } catch {
      // A damaged optional checkpoint must not prevent future activity timers or work.
      this.degraded = true;
      const fresh = createLifeState(input.workspaceId);
      fresh.revision = previous.revision;
      fresh.nextSequence = previous.nextSequence;
      fresh.memoryEpoch = previous.memoryEpoch;
      fresh.lastEffectiveMs = previous.lastEffectiveMs;
      result = advanceLife(fresh, input);
    }
    session.state = result.state;
    this.append(session, result.events, input.nowMs);
    if (
      session.state.revision !== previous.revision ||
      Math.floor(session.state.lastEffectiveMs / 60_000) !==
        Math.floor(previous.lastEffectiveMs / 60_000)
    ) {
      this.queue(input.workspaceId);
    }
    return {
      workspaceId: input.workspaceId,
      revision: session.state.revision,
      activities: structuredClone(session.state.activities),
      occupancy: structuredClone(input.occupancy),
      memories: structuredClone(session.memories),
      ...(this.degraded ? { degraded: true } : {}),
    };
  }

  recordDelivery(
    workspaceId: string,
    commissionId: string,
    partnerIds: readonly string[],
    nowMs: number,
    revision = 1,
  ): void {
    const delivery = {
      workspaceId,
      commissionId,
      revision,
      partnerIds: [...new Set(partnerIds)],
      nowMs,
    };
    const session = this.sessions.get(workspaceId);
    if (session) this.applyDelivery(session, delivery);
    else {
      this.deliveries.push(delivery);
      this.schedule();
    }
  }

  private applyDelivery(session: LifeSession, delivery: AcceptedDelivery): void {
    const partners = delivery.partnerIds
      .filter((id) => id !== 'user' && (!this.roster || this.roster.has(id)))
      .sort();
    const events: LifeEvent[] = [];
    for (let i = 0; i < partners.length; i++) {
      for (const other of partners.slice(i + 1)) {
        const partnerIds = [partners[i]!, other];
        const eventId = createHash('sha256')
          .update(
            JSON.stringify([
              delivery.workspaceId,
              delivery.commissionId,
              delivery.revision,
              islandLifePairKey(partnerIds),
            ]),
          )
          .digest('hex');
        events.push({
          eventId,
          workspaceId: delivery.workspaceId,
          kind: 'joint_delivery_accepted',
          partnerIds,
          occurredAt: delivery.nowMs,
          placeId: 'delivery',
        });
      }
    }
    this.append(session, events, delivery.nowMs);
  }

  forget(workspaceId: string, eventId?: string): void {
    this.flush();
    const session = this.session(workspaceId, 0);
    this.flush();
    if (!this.degraded) {
      try {
        this.store.islandLife!.forget(workspaceId, eventId);
      } catch {
        this.degraded = true;
      }
    }
    session.state = withoutMemories(session.state, session.memories, eventId);
    session.memories =
      eventId === undefined ? [] : session.memories.filter((event) => event.eventId !== eventId);
  }

  private queue(workspaceId: string): void {
    this.dirty.add(workspaceId);
    this.schedule();
  }

  private schedule(): void {
    if (this.closed || this.flushing || this.scheduled) return;
    this.scheduled = setImmediate(() => {
      this.scheduled = undefined;
      this.flush();
    });
  }

  private flush(): void {
    if (this.scheduled) clearImmediate(this.scheduled);
    this.scheduled = undefined;
    this.flushing = true;
    try {
      for (const delivery of this.deliveries.splice(0)) {
        this.applyDelivery(this.session(delivery.workspaceId, delivery.nowMs), delivery);
      }
      if (!this.degraded) {
        const storage = this.store.islandLife!;
        for (const id of this.dirty) {
          const session = this.sessions.get(id)!;
          storage.save(session.state, session.pending, this.roster);
        }
        if (this.dirty.size > 0 || this.rosterPending)
          storage.expireMemories(this.retentionThroughMs);
        if (this.rosterPending && this.roster) {
          for (const id of storage.workspaceIds()) {
            if (!this.sessions.has(id)) storage.pruneRoster(id, this.roster);
          }
        }
      }
    } catch {
      this.degraded = true;
    } finally {
      for (const session of this.sessions.values()) session.pending = [];
      this.dirty.clear();
      this.rosterPending = false;
      this.flushing = false;
    }
  }

  close(): void {
    if (this.closed) return;
    // Preserve the latest observed clock even if no activity changed since the last checkpoint.
    for (const id of this.sessions.keys()) this.dirty.add(id);
    this.flush();
    this.closed = true;
    this.activeIsland = undefined;
  }
}
