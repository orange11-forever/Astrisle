import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  islandLifePairKey,
  type LifeCallSummary,
  type LifeEvent,
  type LifeOutcome,
  type LifeReservation,
  type LifeSettings,
  type LifeSettingsChange,
  type LifeSettingsView,
} from '../../contracts/src/island-life';
import type { TokenUsage } from '../../contracts/src/index';

const COOLDOWN_MS = 30 * 60_000;
export const LIFE_DEFAULT_SETTINGS: LifeSettings = { enabled: false, dailyLimit: 3, revision: 0 };

export function lifeLocalDay(nowMs: number): string {
  const local = new Date(nowMs);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`;
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export class LifeUsageStore {
  constructor(
    private db: DatabaseSync,
    private transaction: <T>(action: () => T) => T,
  ) {
    const hadFirstTable = !!db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='life_first_events'")
      .get();
    db.exec(`
      CREATE TABLE IF NOT EXISTS life_settings(
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        enabled INTEGER NOT NULL,
        daily_limit INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        provider_key TEXT,
        effective_day TEXT NOT NULL,
        effective_ms INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO life_settings VALUES(1,0,3,0,NULL,'',0);
      CREATE TABLE IF NOT EXISTS life_calls(
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL UNIQUE,
        workspace_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        day TEXT NOT NULL,
        reserved_at INTEGER NOT NULL,
        settings_revision INTEGER NOT NULL,
        memory_epoch INTEGER NOT NULL,
        first_key TEXT UNIQUE,
        outcome TEXT NOT NULL,
        charged INTEGER NOT NULL,
        usage TEXT
      );
      CREATE INDEX IF NOT EXISTS life_calls_by_day ON life_calls(day,charged);
      CREATE UNIQUE INDEX IF NOT EXISTS life_one_pending ON life_calls(outcome) WHERE outcome='pending';
      CREATE INDEX IF NOT EXISTS life_calls_by_reserved_at ON life_calls(reserved_at DESC);
      CREATE TABLE IF NOT EXISTS life_first_events(
        first_key TEXT PRIMARY KEY,
        event_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS life_requests(
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        result TEXT NOT NULL
      );
      INSERT OR IGNORE INTO migrations VALUES(10);
    `);
    // Preserve the original identity of a pre-upgrade meeting when that memory still exists.
    if (
      !hadFirstTable &&
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='island_memories'")
        .get()
    ) {
      const prior = db
        .prepare(
          "SELECT data FROM island_memories WHERE json_valid(data) AND json_extract(data,'$.kind')='first_tea' ORDER BY occurred_at,event_id",
        )
        .all();
      this.rememberFirstEvents(prior.map((row) => JSON.parse(String(row.data)) as LifeEvent));
    }
  }

  private record() {
    return this.db.prepare('SELECT * FROM life_settings WHERE singleton=1').get()!;
  }

  settings(): LifeSettings {
    const row = this.record();
    return {
      enabled: row.enabled === 1,
      dailyLimit: Number(row.daily_limit),
      revision: Number(row.revision),
    };
  }

  receipt<T>(id: string, payload: string): T | undefined {
    const row = this.db.prepare('SELECT payload,result FROM life_requests WHERE id=?').get(id);
    if (!row) return undefined;
    if (row.payload !== payload) throw new Error('Life request identifier conflict');
    return JSON.parse(String(row.result)) as T;
  }

  addReceipt(id: string, payload: string, result: unknown): void {
    this.db
      .prepare('INSERT INTO life_requests VALUES(?,?,?)')
      .run(id, payload, JSON.stringify(result));
  }

  updateSettings(input: LifeSettingsChange, providerKey?: string): LifeSettings {
    return this.transaction(() => {
      const payload = JSON.stringify([
        'settings',
        input.expectedRevision,
        input.enabled,
        input.dailyLimit,
      ]);
      const previous = this.receipt<LifeSettings>(input.requestId, payload);
      if (previous) return previous;
      const current = this.settings();
      if (current.revision !== input.expectedRevision) throw new Error('Life settings changed');
      if (
        !Number.isInteger(input.dailyLimit) ||
        input.dailyLimit < 0 ||
        input.dailyLimit > 10 ||
        typeof input.enabled !== 'boolean' ||
        !input.requestId
      )
        throw new Error('Invalid life settings');
      const enabled = input.enabled && input.dailyLimit > 0;
      if (enabled && !providerKey)
        throw new Error('Configure a model before enabling life dialogue');
      this.db
        .prepare(
          'UPDATE life_settings SET enabled=?, daily_limit=?, revision=revision+1, provider_key=? WHERE singleton=1',
        )
        .run(Number(enabled), input.dailyLimit, enabled ? providerKey! : null);
      const next = this.settings();
      this.addReceipt(input.requestId, payload, next);
      return next;
    });
  }

  disable(): void {
    this.transaction(() => {
      this.db.exec(
        'UPDATE life_settings SET enabled=0, revision=revision+1, provider_key=NULL WHERE singleton=1 AND enabled=1',
      );
    });
  }

  /** The grant is bound to a specific endpoint and model; the hash contains no secret. */
  checkProvider(providerKey?: string): void {
    this.transaction(() => {
      const row = this.record();
      if (row.enabled === 1 && (!providerKey || row.provider_key !== providerKey)) this.disable();
    });
  }

  private observeClock(nowMs: number): { day: string; rollback: boolean } {
    const row = this.record();
    const day = lifeLocalDay(nowMs);
    const effectiveDay = String(row.effective_day);
    const effectiveMs = Number(row.effective_ms);
    if (day < effectiveDay || nowMs < effectiveMs) return { day: effectiveDay, rollback: true };
    this.db
      .prepare('UPDATE life_settings SET effective_day=?, effective_ms=? WHERE singleton=1')
      .run(day, nowMs);
    return { day, rollback: false };
  }

  private firstKey(event: LifeEvent): string | null {
    return event.kind === 'first_tea'
      ? hash(JSON.stringify([event.workspaceId, islandLifePairKey(event.partnerIds)]))
      : null;
  }

  rememberFirstEvents(events: readonly LifeEvent[]): void {
    this.transaction(() => {
      const remember = this.db.prepare('INSERT OR IGNORE INTO life_first_events VALUES(?,?)');
      for (const event of events) {
        const key = this.firstKey(event);
        if (key) remember.run(key, event.eventId);
      }
    });
  }

  reserveLifeCall(event: LifeEvent, nowMs: number, memoryEpoch = 0): LifeReservation | undefined {
    return this.transaction(() => {
      if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(event.occurredAt)) return;
      const { day, rollback } = this.observeClock(nowMs);
      const settings = this.settings();
      if (
        rollback ||
        !settings.enabled ||
        settings.dailyLimit === 0 ||
        !['first_tea', 'appointment_kept', 'joint_delivery_accepted'].includes(event.kind) ||
        event.partnerIds.length !== 2 ||
        new Set(event.partnerIds).size !== 2 ||
        event.partnerIds.includes('user') ||
        event.occurredAt > nowMs ||
        nowMs - event.occurredAt >= 10_000
      )
        return;
      const firstKey = this.firstKey(event);
      if (firstKey) {
        this.rememberFirstEvents([event]);
        if (
          this.db.prepare('SELECT event_id FROM life_first_events WHERE first_key=?').get(firstKey)
            ?.event_id !== event.eventId
        )
          return;
      }
      const prior = this.db
        .prepare('SELECT id FROM life_calls WHERE event_id=? OR first_key=?')
        .get(event.eventId, firstKey);
      const pending = this.db.prepare("SELECT id FROM life_calls WHERE outcome='pending'").get();
      const last = this.db
        .prepare(
          'SELECT reserved_at FROM life_calls WHERE charged=1 ORDER BY reserved_at DESC LIMIT 1',
        )
        .get();
      const count = Number(
        this.db.prepare('SELECT count(*) AS n FROM life_calls WHERE day=? AND charged=1').get(day)!
          .n,
      );
      if (
        prior ||
        pending ||
        (last && nowMs - Number(last.reserved_at) < COOLDOWN_MS) ||
        count >= settings.dailyLimit
      )
        return;
      const id = randomUUID();
      this.db
        .prepare('INSERT INTO life_calls VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)')
        .run(
          id,
          event.eventId,
          event.workspaceId,
          event.kind,
          day,
          nowMs,
          settings.revision,
          memoryEpoch,
          firstKey,
          'pending',
          1,
        );
      return {
        id,
        eventId: event.eventId,
        workspaceId: event.workspaceId,
        day,
        settingsRevision: settings.revision,
        memoryEpoch,
      };
    });
  }

  finishLifeCall(id: string, outcome: LifeOutcome, usage?: TokenUsage, sent = true): void {
    this.transaction(() => {
      this.db
        .prepare(
          "UPDATE life_calls SET outcome=?, usage=?, charged=? WHERE id=? AND outcome='pending'",
        )
        .run(
          outcome,
          usage ? JSON.stringify(usage) : null,
          Number(sent || outcome !== 'cancelled'),
          id,
        );
    });
  }

  recoverInterrupted(): void {
    this.transaction(() => {
      this.db.exec("UPDATE life_calls SET outcome='interrupted' WHERE outcome='pending'");
    });
  }

  view(nowMs: number): Omit<LifeSettingsView, 'provider' | 'degraded'> {
    return this.transaction(() => {
      const { day } = this.observeClock(nowMs);
      const rows = this.db
        .prepare('SELECT * FROM life_calls WHERE day=? ORDER BY reserved_at DESC,id')
        .all(day);
      const calls: LifeCallSummary[] = [];
      const total: TokenUsage = { inputTokens: 0, outputTokens: 0 };
      let unknownUsage = 0;
      let used = 0;
      for (const row of rows) {
        const usage = row.usage ? (JSON.parse(String(row.usage)) as TokenUsage) : undefined;
        calls.push({
          id: String(row.id),
          eventId: String(row.event_id),
          workspaceId: String(row.workspace_id),
          kind: row.kind as LifeEvent['kind'],
          day: String(row.day),
          outcome: row.outcome as LifeCallSummary['outcome'],
          charged: row.charged === 1,
          ...(usage && { usage }),
        });
        if (row.charged !== 1) continue;
        used++;
        if (!usage) unknownUsage++;
        else {
          total.inputTokens += usage.inputTokens;
          total.outputTokens += usage.outputTokens;
          if (usage.cachedTokens !== undefined)
            total.cachedTokens = (total.cachedTokens ?? 0) + usage.cachedTokens;
        }
      }
      return {
        ...this.settings(),
        effectiveDay: day,
        used,
        unknownUsage,
        calls,
        ...(used > unknownUsage && { usage: total }),
      };
    });
  }
}
