import { createHash } from 'node:crypto';
import {
  islandLifePairKey,
  type LifeEvent,
  type LifeInput,
  type LifeState,
  type LifeSettingsView,
  type LifeSettingsChange,
  type ForgetLifeInput,
  type LifeKind,
  type LifeReservation,
  type LifeReply,
  type LifeView,
} from '../../contracts/src/island-life';
import type { CommandResult, RuntimeOptions, TokenUsage } from '../../contracts/src/index';
import { LIFE_DEFAULT_SETTINGS, lifeLocalDay } from '../../persistence/src/life-usage';
import { islandWeatherAt } from '../../domain/src/island/island-weather';
import { lifeProviderKey, tryLifeDialogue, type LifePromptContext } from './life-dialogue';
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
  input?: LifeInput;
  dialoguePending: { event: LifeEvent; revision: number; memoryEpoch: number }[];
}

interface AcceptedDelivery {
  workspaceId: string;
  commissionId: string;
  revision: number;
  partnerIds: string[];
  nowMs: number;
  modelPair?: readonly string[];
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

  private dialogue?: {
    session: LifeSession;
    event: LifeEvent;
    controller: AbortController;
    memoryEpoch: number;
  };
  private consent = LIFE_DEFAULT_SETTINGS;
  private modelUnavailable = false;

  constructor(
    private store: RuntimeStore,
    private credentials?: RuntimeOptions['getCredentials'],
    private changed?: (workspaceId: string) => void,
  ) {
    this.degraded = !store.islandLife;
    try {
      store.lifeUsage?.recoverInterrupted();
      if (store.lifeUsage) this.consent = store.lifeUsage.settings();
    } catch {
      this.modelUnavailable = true;
    }
  }

  async getLifeSettings(): Promise<LifeSettingsView> {
    const provider = (await this.credentials?.().catch(() => null)) ?? null;
    const display = provider
      ? { kind: provider.kind, model: provider.model, baseUrl: provider.baseUrl }
      : undefined;
    const fallback: LifeSettingsView = {
      ...LIFE_DEFAULT_SETTINGS,
      enabled: false,
      effectiveDay: lifeLocalDay(Date.now()),
      used: 0,
      unknownUsage: 0,
      calls: [],
      degraded: true,
      ...(display && { provider: display }),
    };
    if (this.modelUnavailable || !this.store.lifeUsage) return fallback;
    try {
      this.store.lifeUsage.checkProvider(lifeProviderKey(provider));
      const view = this.store.lifeUsage.view(Date.now());
      if (this.consent.revision !== view.revision) this.cancelDialogue();
      this.consent = {
        enabled: view.enabled,
        dailyLimit: view.dailyLimit,
        revision: view.revision,
      };
      return {
        ...view,
        ...(display && { provider: display }),
        ...(this.degraded && { enabled: false, degraded: true }),
      };
    } catch {
      this.modelUnavailable = true;
      this.cancelDialogue();
      return fallback;
    }
  }

  async updateLifeSettings(input: LifeSettingsChange): Promise<LifeSettingsView> {
    const storage = this.store.lifeUsage;
    if (this.degraded || this.modelUnavailable || !storage)
      throw new Error('Life storage unavailable');
    const provider = (await this.credentials?.().catch(() => null)) ?? null;
    storage.checkProvider(lifeProviderKey(provider));
    const current = storage.settings();
    if (this.consent.revision !== current.revision) this.cancelDialogue();
    storage.updateSettings(input, lifeProviderKey(provider));
    const next = storage.settings();
    if (next.revision !== this.consent.revision) this.cancelDialogue();
    this.consent = next;
    return this.getLifeSettings();
  }

  providerChanged(): void {
    this.cancelDialogue();
    try {
      this.store.lifeUsage?.disable();
      this.consent = this.store.lifeUsage?.settings() ?? LIFE_DEFAULT_SETTINGS;
    } catch {
      this.modelUnavailable = true;
    }
  }

  cancelDialogue(): void {
    this.dialogue?.controller.abort();
    for (const session of this.sessions.values()) session.dialoguePending = [];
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
            dialoguePending: [],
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
      dialoguePending: [],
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
    if (this.dialogue?.session === session) this.cancelDialogue();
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

  private append(
    session: LifeSession,
    events: readonly LifeEvent[],
    nowMs: number,
    modelPair?: readonly string[],
  ): void {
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
      if (this.consent.enabled && this.credentials && !this.modelUnavailable && !this.degraded) {
        for (const event of accepted.events) {
          if (
            event.kind === 'tea_completed' ||
            (event.kind === 'joint_delivery_accepted' &&
              (!modelPair || islandLifePairKey(modelPair) !== islandLifePairKey(event.partnerIds)))
          )
            continue;
          if (this.canSpeak(session, event))
            session.dialoguePending.push({
              event,
              revision: this.consent.revision,
              memoryEpoch: session.state.memoryEpoch,
            });
        }
      }
      this.queue(session.state.workspaceId);
    }
  }

  reconcile(input: LifeInput): LifeView {
    this.updateRoster(input.rosterIds);
    const session = this.session(input.workspaceId, input.nowMs);
    session.input = structuredClone(input);
    if (input.visible) {
      if (this.activeIsland && this.activeIsland !== input.workspaceId) {
        this.cancelDialogue();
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
    } else if (this.activeIsland === input.workspaceId) {
      this.cancelDialogue();
      this.activeIsland = undefined;
    }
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
    this.append(
      session,
      result.events.map((event) => ({
        ...event,
        eventId: createHash('sha256')
          .update(JSON.stringify([event.workspaceId, event.eventId]))
          .digest('hex'),
      })),
      input.nowMs,
    );
    session.dialoguePending = session.dialoguePending.filter((candidate) =>
      this.canSpeak(session, candidate.event),
    );
    if (this.dialogue && !this.canSpeak(this.dialogue.session, this.dialogue.event))
      this.cancelDialogue();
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
      memoryEpoch: session.state.memoryEpoch,
      appointments: structuredClone(session.state.appointments),
      ...(this.degraded ? { degraded: true } : {}),
    };
  }

  recordDelivery(
    workspaceId: string,
    commissionId: string,
    partnerIds: readonly string[],
    nowMs: number,
    revision = 1,
    modelPair: readonly string[] | undefined = partnerIds.slice(0, 2),
  ): void {
    const delivery = {
      workspaceId,
      commissionId,
      revision,
      partnerIds: [...new Set(partnerIds)],
      nowMs,
      modelPair:
        this.activeIsland === workspaceId && this.sessions.get(workspaceId)?.input?.visible
          ? modelPair
          : [],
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
    this.append(session, events, delivery.nowMs, delivery.modelPair);
  }

  private canSpeak(session: LifeSession, event: LifeEvent): boolean {
    const input = session.input;
    return (
      !this.closed &&
      !this.degraded &&
      !this.modelUnavailable &&
      !!input?.visible &&
      this.activeIsland === event.workspaceId &&
      input.workspaceId === event.workspaceId &&
      !input.hasQueuedWork &&
      !input.occupancy.some((p) => p.state === 'queued') &&
      event.partnerIds.every(
        (id) =>
          input.rosterIds.includes(id) &&
          input.occupancy.some((p) => p.partnerId === id && p.state === 'idle'),
      ) &&
      session.memories.some((memory) => memory.eventId === event.eventId) &&
      Date.now() >= event.occurredAt &&
      Date.now() - event.occurredAt < 10_000
    );
  }

  private canTeaAgain(session: LifeSession, event: LifeEvent): boolean {
    const input = session.input!;
    const pair = islandLifePairKey(event.partnerIds);
    const nextMinuteDay = lifeLocalDay(Date.now() + 60_000);
    return (
      !!input &&
      input.localDay === nextMinuteDay &&
      !islandWeatherAt(input.weatherMode, Date.now()).shelterNeeded &&
      (session.state.appointments.some(
        (a) => islandLifePairKey(a.partnerIds) === pair && a.localDay === input.localDay,
      ) ||
        !session.state.appointmentPairs.includes(pair))
    );
  }

  private startDialogue(
    session: LifeSession,
    candidate: LifeSession['dialoguePending'][number],
  ): void {
    const { event, revision, memoryEpoch } = candidate;
    const storage = this.store.lifeUsage;
    if (
      this.dialogue ||
      !storage ||
      !this.credentials ||
      !this.consent.enabled ||
      this.consent.revision !== revision ||
      session.state.memoryEpoch !== memoryEpoch ||
      !this.canSpeak(session, event)
    )
      return;
    const controller = new AbortController();
    const active = { session, event, controller, memoryEpoch };
    this.dialogue = active;
    const isCurrent = () =>
      this.dialogue === active &&
      !controller.signal.aborted &&
      session.state.memoryEpoch === memoryEpoch &&
      this.canSpeak(session, event);
    const pair = islandLifePairKey(event.partnerIds);
    const context: LifePromptContext = {
      interests: event.partnerIds.map((id) =>
        Object.entries(session.state.preferences[id]?.interests ?? {})
          .filter(([, weight]) => weight > 0)
          .map(([kind]) => kind as LifeKind),
      ),
      hour: session.input!.hour,
      recent: session.memories
        .filter(
          (memory) =>
            memory.eventId !== event.eventId && islandLifePairKey(memory.partnerIds) === pair,
        )
        .slice(0, 5)
        .map((memory) => memory.kind),
      canTeaAgain: this.canTeaAgain(session, event),
    };
    void tryLifeDialogue(event, context, controller.signal, {
      usage: storage,
      credentials: this.credentials,
      memoryEpoch,
      settingsRevision: revision,
      isCurrent,
      commit: (reservation, reply, usage) =>
        this.commitDialogue(session, event, reservation, reply, usage, isCurrent),
    }).finally(() => {
      if (this.dialogue === active) this.dialogue = undefined;
    });
  }

  private commitDialogue(
    session: LifeSession,
    event: LifeEvent,
    reservation: LifeReservation,
    reply: LifeReply,
    usage: TokenUsage | undefined,
    isCurrent: () => boolean,
  ): boolean {
    // Seal any newer local checkpoints before the atomic epoch/revision check.
    this.flush();
    if (!isCurrent() || (reply.teaAgain && !this.canTeaAgain(session, event))) return false;
    const state = structuredClone(session.state);
    const pair = islandLifePairKey(event.partnerIds);
    if (reply.teaAgain && !state.appointmentPairs.includes(pair)) {
      state.appointmentPairs.push(pair);
      state.appointments.push({
        id: event.eventId + ':model-tea',
        partnerIds: [...event.partnerIds],
        localDay: session.input!.localDay,
        dueAtMs: Date.now() + 60_000,
      });
    }
    state.revision++;
    const written = this.store.lifeTransaction(() => {
      if (
        !isCurrent() ||
        this.store.lifeUsage!.settings().revision !== reservation.settingsRevision
      )
        return false;
      if (
        !this.store.islandLife!.attachDialogue(state, event.eventId, reply, reservation.memoryEpoch)
      )
        return false;
      this.store.lifeUsage!.finishLifeCall(reservation.id, 'success', usage);
      return true;
    });
    if (written) {
      session.state = state;
      session.memories = session.memories.map((memory) =>
        memory.eventId === event.eventId ? { ...memory, dialogue: reply } : memory,
      );
      this.changed?.(event.workspaceId);
    }
    return written;
  }

  forgetLife(input: ForgetLifeInput): CommandResult {
    const fail = (code: string, message: string): CommandResult => ({
      ok: false,
      code,
      message,
      requestId: input.requestId,
    });
    if (
      !input.requestId ||
      !Number.isSafeInteger(input.expectedMemoryEpoch) ||
      !['island', 'event'].includes(input.scope) ||
      (input.scope === 'event' ? !input.eventId : input.eventId !== undefined)
    )
      return fail('invalid_life_request', 'Invalid life deletion');
    if (!this.store.workspaceExists(input.workspaceId))
      return fail('island_not_found', 'Island not found');
    this.flush();
    const storage = this.store.lifeUsage;
    if (this.degraded || !storage || !this.store.islandLife)
      return fail('life_storage_unavailable', 'Life storage unavailable');
    const payload = JSON.stringify([
      'forget',
      input.workspaceId,
      input.scope,
      input.eventId,
      input.expectedMemoryEpoch,
    ]);
    try {
      const receipt = storage.receipt<CommandResult>(input.requestId, payload);
      if (receipt) return receipt;
    } catch {
      return fail('request_conflict', 'Life request identifier conflict');
    }
    const session = this.session(input.workspaceId, 0);
    this.flush();
    if (this.degraded) return fail('life_storage_unavailable', 'Life storage unavailable');
    if (session.state.memoryEpoch !== input.expectedMemoryEpoch)
      return fail('life_memory_changed', 'Life memory changed');
    if (input.scope === 'event' && !session.memories.some((m) => m.eventId === input.eventId))
      return fail('life_event_not_found', 'Life event not found');
    const result: CommandResult = {
      ok: true,
      message: 'Life memories cleared',
      requestId: input.requestId,
    };
    try {
      this.store.lifeTransaction(() => {
        this.store.islandLife!.forget(input.workspaceId, input.eventId);
        storage.addReceipt(input.requestId, payload, result);
      });
    } catch {
      return fail('life_storage_unavailable', 'Life storage unavailable');
    }
    if (this.dialogue?.session === session) this.cancelDialogue();
    session.dialoguePending = [];
    session.state = withoutMemories(session.state, session.memories, input.eventId);
    session.memories =
      input.eventId === undefined
        ? []
        : session.memories.filter((m) => m.eventId !== input.eventId);
    this.changed?.(input.workspaceId);
    return result;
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
    if (this.dialogue?.session === session) this.cancelDialogue();
    session.dialoguePending = [];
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
          this.store.lifeTransaction(() => {
            storage.save(session.state, session.pending, this.roster);
            const first = session.pending.filter((event) => event.kind === 'first_tea');
            if (first.length && this.store.lifeUsage && !this.modelUnavailable) {
              // Failure of the quota table disables only model calls. The local checkpoint remains valid.
              try {
                this.store.lifeUsage.rememberFirstEvents(first);
              } catch {
                this.modelUnavailable = true;
                this.cancelDialogue();
              }
            }
          });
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
    for (const session of this.sessions.values()) {
      const candidates = session.dialoguePending.splice(0);
      if (!this.degraded && !this.closed)
        for (const candidate of candidates) this.startDialogue(session, candidate);
    }
  }

  close(): void {
    if (this.closed) return;
    this.cancelDialogue();
    this.closed = true;
    try {
      this.store.lifeUsage?.recoverInterrupted();
    } catch {
      /* Optional storage. */
    }
    // Preserve the latest observed clock even if no activity changed since the last checkpoint.
    for (const id of this.sessions.keys()) this.dirty.add(id);
    this.flush();
    this.activeIsland = undefined;
  }
}
