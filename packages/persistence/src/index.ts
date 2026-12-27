import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type {
  CommandResult,
  Commission,
  PartnerDialogueRecord,
  ProjectSnapshot,
  Workspace,
} from '../../contracts/src/index';
import { DailyNewsStore } from './daily-news';
import { LifeStore } from './island-life';
import { LifeUsageStore } from './life-usage';
import { ProjectNoteStore } from './project-notes';
export interface StoredCall {
  id: string;
  runtimeEpoch: number;
  projectId: string;
  taskId?: string;
  state: 'running' | 'finished' | 'outcome_unknown' | 'reconciled';
  request: { kind?: string; name?: string; args?: Record<string, unknown>; revision?: number };
  result?: unknown;
}
export interface StoredApplyOperation {
  id: string;
  workspaceId: string;
  commissionId: string;
  state: string;
  data: unknown;
  summary?: unknown;
}
export interface StoredApplyOperationSummary {
  id: string;
  workspaceId: string;
  commissionId: string;
  state: string;
  summary: unknown;
  hasSummary: boolean;
  data?: unknown;
}
const MAX_PARTNER_DIALOGUE_TURNS = 50;

function extractApplySummary(row: Record<string, unknown>): Record<string, unknown> | null {
  try {
    const plan = JSON.parse(String(row.data)) as {
      version?: unknown;
      operationId?: unknown;
      workspace?: { id?: unknown; sourcePath?: unknown; workPath?: unknown };
      commissionId?: unknown;
      status?: unknown;
      createdAt?: unknown;
      updatedAt?: unknown;
      message?: unknown;
      directory?: unknown;
      changes?: unknown;
      files?: unknown;
      native?: { files?: unknown; conflicts?: unknown; canRollback?: unknown };
    } | null;
    const workspace = plan?.workspace;
    if (
      !plan ||
      !workspace ||
      plan.version !== 1 ||
      plan.operationId !== row.id ||
      plan.status !== row.state ||
      workspace.id !== row.workspace_id ||
      plan.commissionId !== row.commission_id ||
      typeof workspace.sourcePath !== 'string' ||
      typeof workspace.workPath !== 'string' ||
      typeof plan.directory !== 'string' ||
      typeof plan.createdAt !== 'string' ||
      typeof plan.updatedAt !== 'string' ||
      typeof plan.message !== 'string' ||
      !Array.isArray(plan.changes) ||
      !Array.isArray(plan.files) ||
      plan.files.length > 512
    ) {
      return null;
    }
    return {
      operationId: plan.operationId,
      workspaceId: workspace.id,
      commissionId: plan.commissionId,
      sourcePath: workspace.sourcePath,
      status: plan.status,
      createdAt: plan.createdAt,
      updatedAt: plan.updatedAt,
      message: plan.message,
      files: Array.isArray(plan.native?.files) ? plan.native.files : [],
      conflicts: Array.isArray(plan.native?.conflicts) ? plan.native.conflicts : [],
      canRollback: typeof plan.native?.canRollback === 'boolean' ? plan.native.canRollback : false,
    };
  } catch {
    return null;
  }
}

function normalizeActiveMs(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Runtime is the sole database writer. Every snapshot and its outbox are one transaction. */
export class RuntimeStore {
  private db: DatabaseSync;
  private runtimeEpoch = 0;
  private transactionDepth = 0;
  readonly dailyNews: DailyNewsStore;
  readonly islandLife: LifeStore | undefined;
  readonly lifeUsage: LifeUsageStore | undefined;
  readonly projectNotes: ProjectNoteStore | undefined;
  constructor(dataRoot: string) {
    mkdirSync(dataRoot, {
      recursive: true,
    });
    this.db = new DatabaseSync(join(dataRoot, 'astrisle.sqlite'));
    try {
      this.initialize();
      this.dailyNews = this.transaction(() => new DailyNewsStore(this.db));
    } catch (error) {
      this.db.close();
      throw error;
    }
    try {
      this.islandLife = this.lifeTransaction(
        () => new LifeStore(this.db, (action) => this.lifeTransaction(action)),
      );
    } catch {
      this.islandLife = undefined;
    }
    try {
      this.lifeUsage = this.lifeTransaction(
        () => new LifeUsageStore(this.db, (action) => this.lifeTransaction(action)),
      );
    } catch {
      this.lifeUsage = undefined;
    }
    try {
      this.projectNotes = this.transaction(
        () => new ProjectNoteStore(this.db, (action) => this.transaction(action)),
      );
    } catch {
      this.projectNotes = undefined;
    }
  }

  /** Optional life writes must never wait for the shared database lock. */
  lifeTransaction<T>(action: () => T): T {
    if (this.transactionDepth > 0) return this.transaction(action);
    this.db.exec('PRAGMA busy_timeout=0');
    try {
      return this.transaction(action);
    } finally {
      this.db.exec('PRAGMA busy_timeout=5000');
    }
  }

  private initialize(): void {
    this.db
      .exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY);
      INSERT OR IGNORE INTO migrations VALUES(1);
      CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), writable INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS one_writable_project ON projects(workspace_id) WHERE writable=1;
      CREATE TABLE IF NOT EXISTS receipts(request_id TEXT PRIMARY KEY, payload TEXT NOT NULL, result TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox(event_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), sequence INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(project_id,sequence));
      CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), task_id TEXT, state TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_paths(task_id TEXT PRIMARY KEY, path TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS apply_operations(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),commission_id TEXT NOT NULL REFERENCES projects(id),state TEXT NOT NULL,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS applies_by_workspace ON apply_operations(workspace_id);
      INSERT OR IGNORE INTO migrations VALUES(4);`);
    this.transaction(() => {
      const columns = this.db.prepare('PRAGMA table_info(calls)').all();
      if (!columns.some((column) => column.name === 'request_data')) {
        this.db.exec(`ALTER TABLE calls ADD COLUMN request_data TEXT;
          UPDATE calls SET request_data=data WHERE state='running';`);
        // Version 1 overwrote requests on completion; tool evidence retains their identity.
        const restore = this.db.prepare(
          'UPDATE calls SET request_data=? WHERE id=? AND project_id=? AND task_id=? AND request_data IS NULL',
        );
        for (const row of this.db.prepare('SELECT data FROM projects ORDER BY rowid').all()) {
          const snapshot = JSON.parse(row.data as string) as ProjectSnapshot;
          for (const evidence of snapshot.evidence) {
            if (evidence.kind !== 'tool' || !evidence.taskId) continue;
            try {
              const detail = JSON.parse(evidence.detail);
              if (typeof detail.runId === 'string' && typeof detail.name === 'string') {
                restore.run(
                  JSON.stringify({ kind: 'tool', name: detail.name, args: detail.args }),
                  detail.runId,
                  snapshot.commission.id,
                  evidence.taskId,
                );
              }
            } catch {
              /* Older free-text evidence cannot reconstruct a request. */
            }
          }
        }
      }
      this.db.exec(`CREATE INDEX IF NOT EXISTS calls_by_task ON calls(project_id,task_id);
        INSERT OR IGNORE INTO migrations VALUES(2);`);
      if (!columns.some((column) => column.name === 'runtime_epoch'))
        this.db.exec('ALTER TABLE calls ADD COLUMN runtime_epoch INTEGER NOT NULL DEFAULT 0');
      this.db
        .exec(`CREATE TABLE IF NOT EXISTS runtime_generation(id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER NOT NULL);
        INSERT OR IGNORE INTO runtime_generation VALUES(1,0);
        INSERT OR IGNORE INTO migrations VALUES(3);`);
      const projectColumns = this.db.prepare('PRAGMA table_info(projects)').all();
      if (!projectColumns.some((column) => column.name === 'summary_data')) {
        this.db.exec('ALTER TABLE projects ADD COLUMN summary_data TEXT');
        const backfill = this.db.prepare('UPDATE projects SET summary_data=? WHERE id=?');
        for (const row of this.db
          .prepare('SELECT id, data FROM projects WHERE summary_data IS NULL')
          .all()) {
          const snapshot = JSON.parse(row.data as string) as ProjectSnapshot;
          backfill.run(JSON.stringify(snapshot.commission), row.id as string);
        }
      }
      // Migrations 5 and 6 are recorded by DailyNewsStore.
      this.db.exec('INSERT OR IGNORE INTO migrations VALUES(7)');
      if (!projectColumns.some((column) => column.name === 'active_ms')) {
        this.db.exec(`ALTER TABLE projects ADD COLUMN active_ms INTEGER NOT NULL DEFAULT 0;
          UPDATE projects SET active_ms=CAST(COALESCE(json_extract(summary_data, '$.activeMilliseconds'), 0) AS INTEGER);`);
      }
      const applyColumns = this.db.prepare('PRAGMA table_info(apply_operations)').all();
      if (!applyColumns.some((column) => column.name === 'summary_data')) {
        this.db.exec('ALTER TABLE apply_operations ADD COLUMN summary_data TEXT');
        const backfillApply = this.db.prepare(
          'UPDATE apply_operations SET summary_data=? WHERE id=?',
        );
        for (const row of this.db
          .prepare(
            'SELECT id, workspace_id, commission_id, state, data FROM apply_operations WHERE summary_data IS NULL',
          )
          .all()) {
          const summary = extractApplySummary(row);
          if (summary !== null) {
            backfillApply.run(JSON.stringify(summary), row.id as string);
          }
        }
      }
      this.db.exec(`CREATE INDEX IF NOT EXISTS calls_by_state ON calls(state);
        CREATE TABLE IF NOT EXISTS partner_dialogues(
          commission_id TEXT NOT NULL REFERENCES projects(id),
          partner_id TEXT NOT NULL,
          turns_data TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY(commission_id, partner_id)
        );
        INSERT OR IGNORE INTO migrations VALUES(8);`);
    });
    this.runtimeEpoch = this.db.prepare('SELECT epoch FROM runtime_generation WHERE id=1').get()!
      .epoch as number;
  }
  /** Called only after acquiring exclusive runtime ownership, before recovering old calls. */
  beginRuntime(): number {
    this.runtimeEpoch = this.transaction(() => {
      const row = this.db
        .prepare('UPDATE runtime_generation SET epoch=epoch+1 WHERE id=1 RETURNING epoch')
        .get()!;
      return row.epoch as number;
    });
    return this.runtimeEpoch;
  }
  transaction<T>(fn: () => T): T {
    if (this.transactionDepth === 0) {
      this.db.exec('BEGIN IMMEDIATE');
      this.transactionDepth = 1;
      try {
        const value = fn();
        this.db.exec('COMMIT');
        return value;
      } catch (e) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          /* ignore rollback failure if connection already rolled back */
        }
        throw e;
      } finally {
        this.transactionDepth = 0;
      }
    }
    const savepoint = `sp_${this.transactionDepth}`;
    this.transactionDepth += 1;
    this.db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const value = fn();
      this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return value;
    } catch (e) {
      try {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      } catch {
        /* ignore savepoint rollback failure */
      }
      throw e;
    } finally {
      this.transactionDepth -= 1;
    }
  }
  workspaces(): Workspace[] {
    return this.db
      .prepare('SELECT data FROM workspaces ORDER BY rowid')
      .all()
      .map((r) => JSON.parse(r.data as string));
  }
  workspaceExists(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(id);
  }
  addWorkspace(workspace: Workspace): void {
    this.db
      .prepare('INSERT INTO workspaces VALUES(?,?)')
      .run(workspace.id, JSON.stringify(workspace));
  }
  putApplyOperation(record: StoredApplyOperation, summary?: unknown): void {
    const summaryValue = summary !== undefined ? summary : record.summary;
    const summaryJson = summaryValue !== undefined ? JSON.stringify(summaryValue) : null;
    const changes = this.db
      .prepare(
        `INSERT INTO apply_operations(id,workspace_id,commission_id,state,data,summary_data)
         VALUES(?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET state=excluded.state,data=excluded.data,summary_data=excluded.summary_data
         WHERE workspace_id=excluded.workspace_id AND commission_id=excluded.commission_id`,
      )
      .run(
        record.id,
        record.workspaceId,
        record.commissionId,
        record.state,
        JSON.stringify(record.data),
        summaryJson,
      ).changes;
    if (changes !== 1) throw new Error('Writeback operation binding changed');
  }
  private applyRow(row: Record<string, unknown>): StoredApplyOperation {
    let data: unknown = null;
    try {
      data = JSON.parse(String(row.data));
    } catch {
      /* corrupt operations remain visible and block new work */
    }
    let summary: unknown = undefined;
    if (row.summary_data !== undefined && row.summary_data !== null) {
      try {
        summary = JSON.parse(String(row.summary_data));
      } catch {
        summary = null;
      }
    }
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      commissionId: String(row.commission_id),
      state: String(row.state),
      data,
      ...(summary !== undefined ? { summary } : {}),
    };
  }
  private applySummaryRow(row: Record<string, unknown>): StoredApplyOperationSummary {
    const hasSummary = row.summary_data !== undefined && row.summary_data !== null;
    let summary: unknown = null;
    if (hasSummary) {
      try {
        summary = JSON.parse(String(row.summary_data));
      } catch {
        summary = null;
      }
    }
    let data: unknown = undefined;
    if (!hasSummary && row.data !== undefined && row.data !== null) {
      try {
        data = JSON.parse(String(row.data));
      } catch {
        data = null;
      }
    }
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      commissionId: String(row.commission_id),
      state: String(row.state),
      summary,
      hasSummary,
      ...(data !== undefined ? { data } : {}),
    };
  }
  applyOperation(id: string): StoredApplyOperation | undefined {
    const row = this.db.prepare('SELECT * FROM apply_operations WHERE id=?').get(id);
    return row ? this.applyRow(row) : undefined;
  }
  applyOperations(workspaceId?: string): StoredApplyOperation[] {
    const rows = workspaceId
      ? this.db
          .prepare('SELECT * FROM apply_operations WHERE workspace_id=? ORDER BY rowid DESC')
          .all(workspaceId)
      : this.db.prepare('SELECT * FROM apply_operations ORDER BY rowid DESC').all();
    return rows.map((row) => this.applyRow(row));
  }
  applyOperationSummaries(workspaceId?: string): StoredApplyOperationSummary[] {
    const rows = workspaceId
      ? this.db
          .prepare(
            `SELECT id, workspace_id, commission_id, state, summary_data,
               CASE WHEN summary_data IS NULL THEN data END AS data
             FROM apply_operations WHERE workspace_id=? ORDER BY rowid DESC`,
          )
          .all(workspaceId)
      : this.db
          .prepare(
            `SELECT id, workspace_id, commission_id, state, summary_data,
               CASE WHEN summary_data IS NULL THEN data END AS data
             FROM apply_operations ORDER BY rowid DESC`,
          )
          .all();
    return rows.map((row) => this.applySummaryRow(row));
  }
  private mergeActiveMs(commission: Commission, activeMs: unknown): Commission {
    if (typeof activeMs === 'number' && activeMs > (commission.activeMilliseconds ?? 0)) {
      commission.activeMilliseconds = activeMs;
    }
    return commission;
  }
  updateActiveMs(projectId: string, activeMs: number): void {
    this.db
      .prepare('UPDATE projects SET active_ms=? WHERE id=?')
      .run(normalizeActiveMs(activeMs), projectId);
  }
  projects(): ProjectSnapshot[] {
    return this.db
      .prepare('SELECT data, active_ms FROM projects ORDER BY rowid')
      .all()
      .map((r) => {
        const snapshot = JSON.parse(r.data as string) as ProjectSnapshot;
        this.mergeActiveMs(snapshot.commission, r.active_ms);
        return snapshot;
      });
  }
  commissions(): Commission[] {
    return this.db
      .prepare(
        'SELECT summary_data, CASE WHEN summary_data IS NULL THEN data END AS data, active_ms FROM projects ORDER BY rowid',
      )
      .all()
      .map((r) => {
        const commission = r.summary_data
          ? (JSON.parse(r.summary_data as string) as Commission)
          : (JSON.parse(r.data as string) as ProjectSnapshot).commission;
        return this.mergeActiveMs(commission, r.active_ms);
      });
  }
  get(id: string): ProjectSnapshot {
    const project = this.findProject(id);
    if (!project) throw new Error('Commission not found');
    return project;
  }
  findProject(id: string): ProjectSnapshot | undefined {
    const row = this.db.prepare('SELECT data, active_ms FROM projects WHERE id=?').get(id);
    if (!row) return undefined;
    const snapshot = JSON.parse(row.data as string) as ProjectSnapshot;
    this.mergeActiveMs(snapshot.commission, row.active_ms);
    return snapshot;
  }
  busy(workspaceId: string): boolean {
    return !!this.db
      .prepare('SELECT id FROM projects WHERE workspace_id=? AND writable=1')
      .get(workspaceId);
  }
  save(snapshot: ProjectSnapshot): void {
    const writable = ['accepted', 'cancelled', 'failed'].includes(snapshot.commission.status)
      ? 0
      : 1;
    const activeMs = normalizeActiveMs(snapshot.commission.activeMilliseconds);
    this.db
      .prepare(
        `INSERT INTO projects(id,workspace_id,writable,data,summary_data,active_ms)
         VALUES(?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET writable=excluded.writable,data=excluded.data,summary_data=excluded.summary_data,active_ms=excluded.active_ms`,
      )
      .run(
        snapshot.commission.id,
        snapshot.workspace.id,
        writable,
        JSON.stringify(snapshot),
        JSON.stringify(snapshot.commission),
        activeMs,
      );
    if (snapshot.events.length === 0) return;
    const stats = this.db
      .prepare(
        'SELECT count(*) AS cnt, min(sequence) AS min_seq, coalesce(max(sequence), 0) AS max_seq FROM outbox WHERE project_id=?',
      )
      .get(snapshot.commission.id)!;
    const cnt = stats.cnt as number;
    const minSeq = stats.min_seq as number | null;
    const maxSeq = stats.max_seq as number;
    const contiguous = cnt > 0 && minSeq === 1 && cnt === maxSeq;
    let slicedEvents: ProjectSnapshot['events'] | null = null;
    if (
      contiguous &&
      snapshot.events.length >= maxSeq &&
      snapshot.events[0]?.sequence === 1 &&
      snapshot.events[0]?.commissionId === snapshot.commission.id &&
      snapshot.events[maxSeq - 1]?.sequence === maxSeq &&
      snapshot.events[maxSeq - 1]?.commissionId === snapshot.commission.id
    ) {
      const tail = snapshot.events.slice(maxSeq);
      let ordered = true;
      for (let i = 0; i < tail.length; i++) {
        if (
          tail[i]!.sequence !== maxSeq + 1 + i ||
          tail[i]!.commissionId !== snapshot.commission.id
        ) {
          ordered = false;
          break;
        }
      }
      if (ordered) slicedEvents = tail;
    }
    const insert = this.db.prepare('INSERT OR IGNORE INTO outbox VALUES(?,?,?,?)');
    if (slicedEvents !== null) {
      for (const event of slicedEvents) {
        insert.run(event.id, event.commissionId, event.sequence, JSON.stringify(event));
      }
      return;
    }
    for (const event of snapshot.events) {
      if (
        contiguous &&
        event.commissionId === snapshot.commission.id &&
        event.sequence >= 1 &&
        event.sequence <= maxSeq
      ) {
        continue;
      }
      insert.run(event.id, event.commissionId, event.sequence, JSON.stringify(event));
    }
  }
  getPartnerDialogue(commissionId: string, partnerId: string): PartnerDialogueRecord[] {
    const row = this.db
      .prepare('SELECT turns_data FROM partner_dialogues WHERE commission_id=? AND partner_id=?')
      .get(commissionId, partnerId);
    if (!row || typeof row.turns_data !== 'string') return [];
    try {
      const parsed = JSON.parse(row.turns_data);
      return Array.isArray(parsed) ? (parsed as PartnerDialogueRecord[]) : [];
    } catch {
      return [];
    }
  }
  savePartnerDialogue(
    commissionId: string,
    partnerId: string,
    turns: PartnerDialogueRecord[],
  ): void {
    const bounded =
      turns.length > MAX_PARTNER_DIALOGUE_TURNS ? turns.slice(-MAX_PARTNER_DIALOGUE_TURNS) : turns;
    this.db
      .prepare(
        `INSERT INTO partner_dialogues(commission_id,partner_id,turns_data,updated_at)
         VALUES(?,?,?,?)
         ON CONFLICT(commission_id,partner_id) DO UPDATE SET turns_data=excluded.turns_data,updated_at=excluded.updated_at`,
      )
      .run(commissionId, partnerId, JSON.stringify(bounded), new Date().toISOString());
  }
  receipt(id: string):
    | {
        payload: string;
        result: CommandResult;
      }
    | undefined {
    const row = this.db.prepare('SELECT payload,result FROM receipts WHERE request_id=?').get(id);
    return row
      ? {
          payload: row.payload as string,
          result: JSON.parse(row.result as string),
        }
      : undefined;
  }
  addReceipt(id: string, payload: string, result: CommandResult): void {
    this.db.prepare('INSERT INTO receipts VALUES(?,?,?)').run(id, payload, JSON.stringify(result));
  }
  startCall(id: string, projectId: string, taskId: string | undefined, data: unknown): void {
    this.db
      .prepare(
        'INSERT INTO calls(id,project_id,task_id,state,data,request_data,runtime_epoch) VALUES(?,?,?,?,?,?,?)',
      )
      .run(
        id,
        projectId,
        taskId ?? null,
        'running',
        JSON.stringify(data),
        JSON.stringify(data),
        this.runtimeEpoch,
      );
  }
  endCall(id: string, data: unknown, runtimeEpoch = this.runtimeEpoch): void {
    const outcome = data as { code?: string; metadata?: { stopStatus?: string } } | null;
    const unknown =
      outcome?.code?.toLowerCase() === 'outcome_unknown' ||
      outcome?.metadata?.stopStatus === 'outcome_unknown';
    const changes =
      runtimeEpoch === this.runtimeEpoch
        ? this.db
            .prepare(
              "UPDATE calls SET state=?,data=? WHERE id=? AND runtime_epoch=? AND state='running' AND runtime_epoch=(SELECT epoch FROM runtime_generation WHERE id=1)",
            )
            .run(unknown ? 'outcome_unknown' : 'finished', JSON.stringify(data), id, runtimeEpoch)
            .changes
        : 0;
    if (changes !== 1)
      throw Object.assign(
        new Error('Call result belongs to an inactive runtime or completed call'),
        {
          code: 'stale_runtime_call',
        },
      );
  }
  /** Recovery is deliberately separate from accepting a worker's completion receipt. */
  interruptCall(id: string, reason: 'interrupted' | 'outcome_unknown'): void {
    this.db
      .prepare(
        "UPDATE calls SET state=?,data=? WHERE id=? AND state IN ('running','outcome_unknown')",
      )
      .run(
        reason === 'interrupted' ? 'finished' : 'outcome_unknown',
        JSON.stringify({
          ok: false,
          code: reason,
          output:
            reason === 'interrupted'
              ? 'Read-only request interrupted before a durable result.'
              : 'Runtime stopped before a durable tool receipt.',
        }),
        id,
      );
  }
  private callRow(row: Record<string, unknown>): StoredCall {
    return {
      id: row.id as string,
      runtimeEpoch: row.runtime_epoch as number,
      projectId: row.project_id as string,
      taskId: (row.task_id as string | null) ?? undefined,
      state: row.state as StoredCall['state'],
      request: row.request_data ? JSON.parse(row.request_data as string) : {},
      result: row.state === 'running' ? undefined : JSON.parse(row.data as string),
    };
  }
  getCall(id: string): StoredCall | undefined {
    const row = this.db.prepare('SELECT * FROM calls WHERE id=?').get(id);
    return row && this.callRow(row);
  }
  /** Only project the activity fields, never deserialize saved prompts, arguments, or bodies here. */
  recentSkillCalls(workspaceId: string) {
    return this.db
      .prepare(
        `
      SELECT c.id,c.project_id,c.task_id,c.state,
        json_extract(c.request_data,'$.kind') AS kind,
        json_extract(c.request_data,'$.name') AS name,
        CASE WHEN json_extract(c.request_data,'$.kind')='model'
          THEN json_extract(c.data,'$.skillTrace')
          ELSE json_extract(c.request_data,'$.skillTrace') END AS trace,
        json_extract(c.data,'$.ok') AS ok,
        json_extract(c.data,'$.code') AS code,
        json_extract(c.data,'$.status') AS status,
        json_extract(c.data,'$.metadata.discovered') AS discovered,
        json_extract(c.data,'$.metadata.resultCount') AS resultCount,
        CASE WHEN json_extract(c.request_data,'$.kind')='github_skill'
          AND json_extract(c.request_data,'$.name')='github_skill_acquire'
          AND c.state='finished' AND json_extract(c.data,'$.ok')=1
          THEN json_object('name',json_extract(c.data,'$.skill.name'),
            'path',json_extract(c.data,'$.skill.path'),'repository',json_extract(c.data,'$.skill.repository'),
            'commit',json_extract(c.data,'$.skill.commit'),'blob',json_extract(c.data,'$.skill.blob'),
            'size',json_extract(c.data,'$.skill.size')) END AS github
      FROM calls c
      WHERE c.project_id IN (SELECT id FROM projects WHERE workspace_id=?)
        AND c.task_id IS NOT NULL AND json_valid(c.request_data) AND json_valid(c.data)
        AND trace IS NOT NULL
      ORDER BY c.rowid DESC LIMIT 160
    `,
      )
      .all(workspaceId);
  }
  taskIdsWithCalls(projectId: string): Set<string> {
    const rows = this.db
      .prepare('SELECT DISTINCT task_id FROM calls WHERE project_id=? AND task_id IS NOT NULL')
      .all(projectId);
    return new Set(rows.map((row) => String(row.task_id)));
  }
  unknownCalls(): StoredCall[] {
    return this.db
      .prepare(
        `SELECT * FROM calls WHERE state IN ('running','outcome_unknown') OR (state='finished' AND
          (lower(json_extract(data,'$.code'))='outcome_unknown' OR json_extract(data,'$.metadata.stopStatus')='outcome_unknown'))`,
      )
      .all()
      .map((r) => this.callRow(r));
  }
  recentTaskCalls(projectId: string, taskId: string, limit = 24): StoredCall[] {
    return this.db
      .prepare(
        `SELECT * FROM calls WHERE project_id=? AND task_id=?
      AND coalesce(json_extract(request_data,'$.kind'),'legacy') NOT IN ('model','plan','github_skill')
      ORDER BY rowid DESC LIMIT ?`,
      )
      .all(projectId, taskId, limit)
      .map((r) => this.callRow(r))
      .reverse();
  }
  taskGitHubSkillCalls(projectId: string, taskId: string): StoredCall[] {
    return this.db
      .prepare(
        `SELECT * FROM calls WHERE project_id=? AND task_id=?
      AND json_extract(request_data,'$.kind')='github_skill' ORDER BY rowid`,
      )
      .all(projectId, taskId)
      .map((r) => this.callRow(r));
  }
  reconcileCalls(projectId: string, taskId: string | undefined, answer: string): void {
    for (const call of this.unknownCalls()) {
      if (call.projectId !== projectId || call.taskId !== taskId) continue;
      this.db
        .prepare('UPDATE calls SET state=?,data=? WHERE id=?')
        .run(
          'reconciled',
          JSON.stringify({ previousResult: call.result, reconciliation: answer }),
          call.id,
        );
    }
  }
  taskPath(taskId: string): string | undefined {
    return this.db.prepare('SELECT path FROM task_paths WHERE task_id=?').get(taskId)?.path as
      | string
      | undefined;
  }
  setTaskPath(taskId: string, path: string): void {
    this.db.prepare('INSERT INTO task_paths VALUES(?,?)').run(taskId, path);
  }
  close(): void {
    this.db.close();
  }
}
