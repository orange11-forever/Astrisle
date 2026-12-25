import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import {
  changeProjectNoteSchema,
  saveProjectNoteSchema,
  type ChangeProjectNoteInput,
  type ProjectNote,
  type ProjectNoteRef,
  type ProjectNoteResult,
  type ProjectNoteSource,
  type SaveProjectNoteInput,
} from '../../contracts/src/project-notes';
import { identifier } from '../../contracts/src/submission';

type Mutation = SaveProjectNoteInput | ChangeProjectNoteInput;

const messages = {
  save: '已保存项目笔记。',
  edit: '已更新项目笔记。',
  revoke: '已撤销项目笔记。',
  delete: '已删除项目笔记。',
};

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sourceKey(source: ProjectNoteSource): string {
  return JSON.stringify([source.commissionId, source.revision, source.kind, source.id]);
}

function fingerprint(input: Mutation): string {
  return hash(
    JSON.stringify(
      'action' in input
        ? [input.action, input.workspaceId, input.note.id, input.note.version]
        : [
            'save',
            input.workspaceId,
            input.expected?.id,
            input.expected?.version,
            sourceKey(input.source),
            input.sourceHash,
            input.title.trim(),
            input.body.trim(),
          ],
    ),
  );
}

function staleVersion(): ProjectNoteResult {
  return { ok: false, code: 'stale_version', message: '笔记版本已变化，请刷新后重试。' };
}

function readNote(row: Record<string, unknown>): ProjectNote {
  const status = row.status as 'active' | 'revoked';
  return {
    workspaceId: String(row.workspace_id),
    id: String(row.id),
    version: Number(row.version),
    title: String(row.title),
    body: status === 'active' ? String(row.body) : '',
    source: {
      commissionId: String(row.commission_id),
      revision: Number(row.revision),
      kind: row.source_kind as ProjectNoteSource['kind'],
      id: String(row.source_id),
    },
    sourceHash: String(row.source_hash),
    sourceLabel: String(row.source_label),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    status,
  };
}

export class ProjectNoteStore {
  private readonly find: StatementSync;
  private readonly receipt: StatementSync;
  private readonly draft: StatementSync;

  constructor(
    private db: DatabaseSync,
    private transaction: <T>(action: () => T) => T,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_notes(
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version > 0),
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        commission_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        source_kind TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_hash TEXT NOT NULL,
        source_label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active','revoked')),
        CHECK(status='active' OR body=''),
        PRIMARY KEY(workspace_id,id)
      );
      CREATE INDEX IF NOT EXISTS project_notes_by_workspace
        ON project_notes(workspace_id,updated_at DESC,id);
      CREATE TABLE IF NOT EXISTS project_note_requests(
        request_id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        operation TEXT NOT NULL,
        note_id TEXT NOT NULL,
        version INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_note_drafts(
        request_id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL
      );
      INSERT OR IGNORE INTO migrations VALUES(11);
    `);
    this.find = db.prepare(`
      SELECT workspace_id,id,version,title,body,commission_id,revision,source_kind,source_id,
             source_hash,source_label,created_at,updated_at,status
      FROM project_notes WHERE workspace_id=? AND id=?
    `);
    this.receipt = db.prepare(
      'SELECT fingerprint,operation,note_id,version FROM project_note_requests WHERE request_id=?',
    );
    this.draft = db.prepare('SELECT fingerprint FROM project_note_drafts WHERE request_id=?');
  }

  get(workspaceId: string, id: string): ProjectNote | undefined {
    const row = this.find.get(workspaceId, id);
    return row ? readNote(row) : undefined;
  }

  list(workspaceId: string): ProjectNote[] {
    return this.db
      .prepare('SELECT * FROM project_notes WHERE workspace_id=? ORDER BY updated_at DESC,id')
      .all(workspaceId)
      .map(readNote);
  }

  replay(input: Mutation): ProjectNoteResult | undefined {
    const prior = this.receipt.get(input.requestId);
    if (!prior) return undefined;
    if (prior.fingerprint !== fingerprint(input)) {
      return { ok: false, code: 'request_conflict', message: '请求标识已用于其他操作。' };
    }
    return {
      ok: true,
      message: messages[prior.operation as keyof typeof messages],
      note: { id: String(prior.note_id), version: Number(prior.version) },
    };
  }

  /** The receipt survives deletion and can only return the original identity and version. */
  private commit(input: Mutation, note: ProjectNoteRef): ProjectNoteResult {
    const operation = 'action' in input ? input.action : input.expected ? 'edit' : 'save';
    this.db
      .prepare('INSERT INTO project_note_requests VALUES(?,?,?,?,?)')
      .run(input.requestId, fingerprint(input), operation, note.id, note.version);
    return { ok: true, message: messages[operation], note };
  }

  save(raw: SaveProjectNoteInput, sourceLabel: string): ProjectNoteResult {
    const parsed = saveProjectNoteSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, code: 'invalid_input', message: '项目笔记内容无效。' };
    const input = parsed.data;
    const { workspaceId, expected, title, body, source, sourceHash } = input;
    return this.transaction(() => {
      const prior = this.replay(input);
      if (prior) return prior;
      const now = new Date().toISOString();
      if (!expected) {
        if (!this.db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(workspaceId)) {
          return { ok: false, code: 'workspace_not_found', message: '找不到该项目。' };
        }
        const id = randomUUID();
        this.db
          .prepare(
            `
            INSERT INTO project_notes(
              workspace_id,id,version,title,body,commission_id,revision,source_kind,source_id,
              source_hash,source_label,created_at,updated_at,status
            ) VALUES(?,?,1,?,?,?,?,?,?,?,?,?,?,'active')
          `,
          )
          .run(
            workspaceId,
            id,
            title,
            body,
            source.commissionId,
            source.revision,
            source.kind,
            source.id,
            sourceHash,
            sourceLabel,
            now,
            now,
          );
        return this.commit(input, { id, version: 1 });
      }
      const current = this.get(workspaceId, expected.id);
      if (!current || current.status !== 'active' || current.version !== expected.version) {
        return staleVersion();
      }
      if (current.sourceHash !== sourceHash || sourceKey(current.source) !== sourceKey(source)) {
        return { ok: false, code: 'source_conflict', message: '编辑时须保留笔记的原始来源。' };
      }
      this.db
        .prepare(
          `
          UPDATE project_notes SET title=?,body=?,version=version+1,updated_at=?
          WHERE workspace_id=? AND id=?
        `,
        )
        .run(title, body, now, workspaceId, expected.id);
      return this.commit(input, { id: expected.id, version: expected.version + 1 });
    });
  }

  change(raw: ChangeProjectNoteInput): ProjectNoteResult {
    const parsed = changeProjectNoteSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, code: 'invalid_input', message: '项目笔记操作无效。' };
    const input = parsed.data;
    const { workspaceId, note, action } = input;
    return this.transaction(() => {
      const prior = this.replay(input);
      if (prior) return prior;
      const current = this.get(workspaceId, note.id);
      if (!current || current.version !== note.version) return staleVersion();
      if (action === 'delete') {
        this.db
          .prepare('DELETE FROM project_notes WHERE workspace_id=? AND id=?')
          .run(workspaceId, note.id);
      } else {
        if (current.status !== 'active') return staleVersion();
        this.db
          .prepare(
            `
          UPDATE project_notes SET status='revoked',body='',version=version+1,updated_at=?
          WHERE workspace_id=? AND id=?
        `,
          )
          .run(new Date().toISOString(), workspaceId, note.id);
      }
      return this.commit(input, { id: note.id, version: note.version + 1 });
    });
  }

  claimDraft(requestId: string, fingerprint: string): 'claimed' | 'duplicate' | 'conflict' {
    identifier.parse(requestId);
    const digest = hash(fingerprint);
    return this.transaction(() => {
      const prior = this.draft.get(requestId);
      if (prior) return prior.fingerprint === digest ? 'duplicate' : 'conflict';
      this.db.prepare('INSERT INTO project_note_drafts VALUES(?,?)').run(requestId, digest);
      return 'claimed';
    });
  }
}
