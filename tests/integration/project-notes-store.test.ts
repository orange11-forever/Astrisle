import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { SaveProjectNoteInput } from '../../packages/contracts/src/index';
import { RuntimeStore } from '../../packages/persistence/src/index';

const input: SaveProjectNoteInput = {
  requestId: 'save',
  workspaceId: 'island-a',
  title: '发布约定',
  body: '内部发布记录',
  source: { commissionId: 'commission', revision: 1, kind: 'plan', id: 'plan-1' },
  sourceHash: 'a'.repeat(64),
};
const label = '项目计划';
let root: string;
let store: RuntimeStore;
let db: DatabaseSync;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-project-notes-')));
  store = new RuntimeStore(root);
  db = new DatabaseSync(join(root, 'astrisle.sqlite'));
  for (const id of ['island-a', 'island-b']) {
    store.addWorkspace({
      id,
      name: id,
      workPath: join(root, id, 'work'),
      sourcePath: join(root, id, 'source'),
      createdAt: new Date().toISOString(),
    });
  }
});

afterEach(async () => {
  store.close();
  db.close();
  await rm(root, { recursive: true, force: true });
});

function reopen() {
  store.close();
  store = new RuntimeStore(root);
  return store;
}

it('migrates a v10 database and preserves workspaces and existing receipts through restart', () => {
  db.exec(`
    DROP TABLE project_note_drafts;
    DROP TABLE project_note_requests;
    DROP TABLE project_notes;
    DELETE FROM migrations WHERE version=11;
    INSERT INTO receipts VALUES('old', 'payload', 'result');
  `);
  const workspaces = store.workspaces();
  expect(reopen().projectNotes!.list(input.workspaceId)).toEqual([]);
  expect(store.workspaces()).toEqual(workspaces);
  expect(db.prepare('SELECT * FROM receipts').all()).toEqual([
    { request_id: 'old', payload: 'payload', result: 'result' },
  ]);
  expect(db.prepare('SELECT version FROM migrations WHERE version=11').get()).toEqual({
    version: 11,
  });
});

it('rolls back a failed optional migration and keeps ordinary work available', () => {
  db.exec(`
    DROP TABLE project_note_drafts;
    DROP TABLE project_note_requests;
    DROP TABLE project_notes;
    DELETE FROM migrations WHERE version=11;
    CREATE TABLE project_notes(invalid INTEGER);
  `);
  expect(reopen().projectNotes).toBeUndefined();
  expect(db.prepare('SELECT version FROM migrations WHERE version=11').get()).toBeUndefined();
  expect(store.workspaceExists(input.workspaceId)).toBe(true);
  expect(store.beginRuntime()).toBeGreaterThan(0);
  db.exec('DROP TABLE project_notes');
  expect(reopen().projectNotes!.list(input.workspaceId)).toEqual([]);
});

it('enforces note limits and normalizes whitespace before storing and replaying', () => {
  const notes = store.projectNotes!;
  for (const invalid of [
    { title: '  ' },
    { title: 'x'.repeat(101) },
    { body: 'x'.repeat(2001) },
    { requestId: '../unsafe' },
    { sourceHash: 'invalid' },
  ]) {
    expect(notes.save({ ...input, ...invalid }, label).code).toBe('invalid_input');
  }
  expect(notes.save({ ...input, workspaceId: 'missing' }, label).code).toBe('workspace_not_found');
  expect(notes.list(input.workspaceId)).toEqual([]);
  const saved = notes.save(
    { ...input, title: ` ${input.title} `, body: ` ${input.body}\n` },
    label,
  );
  expect(notes.replay(input)).toEqual(saved);
  expect(notes.get(input.workspaceId, saved.note!.id)).toMatchObject({
    title: input.title,
    body: input.body,
  });
});

it('isolates workspaces and atomically updates only the current note at its original source', () => {
  const notes = store.projectNotes!;
  const created = notes.save(input, label);
  expect(created).toMatchObject({ ok: true, note: { version: 1 } });
  const note = created.note!;
  const original = notes.get(input.workspaceId, note.id)!;
  expect(original).toMatchObject({
    ...note,
    workspaceId: input.workspaceId,
    source: input.source,
    sourceHash: input.sourceHash,
    sourceLabel: label,
    title: input.title,
    body: input.body,
    status: 'active',
  });
  expect(notes.list('island-b')).toEqual([]);
  expect(notes.get('island-b', note.id)).toBeUndefined();
  const edit = { ...input, expected: note, requestId: 'edit', body: '新版发布说明' };
  expect(notes.save({ ...edit, workspaceId: 'island-b' }, label).ok).toBe(false);
  expect(notes.save({ ...edit, sourceHash: 'b'.repeat(64) }, label).ok).toBe(false);
  expect(notes.save({ ...edit, source: { ...input.source, id: 'plan-2' } }, label).ok).toBe(false);
  expect(
    notes.change({ requestId: 'other', workspaceId: 'island-b', note, action: 'delete' }).ok,
  ).toBe(false);
  expect(notes.save(edit, label)).toMatchObject({ ok: true, note: { id: note.id, version: 2 } });
  expect(notes.save({ ...edit, requestId: 'stale-edit' }, label).code).toBe('stale_version');
  expect(
    notes.change({
      requestId: 'stale-revoke',
      workspaceId: input.workspaceId,
      note,
      action: 'revoke',
    }).code,
  ).toBe('stale_version');
  expect(reopen().projectNotes!.list(input.workspaceId)).toEqual([
    expect.objectContaining({
      ...original,
      body: edit.body,
      version: 2,
      updatedAt: expect.any(String),
    }),
  ]);
});

it('replays committed requests after revocation and deletion without restoring or exposing bodies', () => {
  const notes = store.projectNotes!;
  const created = notes.save(input, label);
  const edit = { ...input, expected: created.note!, requestId: 'edit', body: '修订后的内部记录' };
  const edited = notes.save(edit, label);
  const revoke = {
    requestId: 'revoke',
    workspaceId: input.workspaceId,
    note: edited.note!,
    action: 'revoke' as const,
  };
  const revoked = notes.change(revoke);
  expect(revoked).toMatchObject({ ok: true, note: { id: created.note!.id, version: 3 } });
  const reopened = reopen().projectNotes!;
  expect(reopened.get(input.workspaceId, created.note!.id)).toMatchObject({
    status: 'revoked',
    title: input.title,
    sourceLabel: label,
    body: '',
  });
  expect(reopened.save({ ...edit, expected: revoked.note!, requestId: 'restore' }, label).ok).toBe(
    false,
  );
  expect(reopened.change(revoke)).toEqual(revoked);
  const remove = { ...revoke, action: 'delete' as const, requestId: 'delete', note: revoked.note! };
  const deleted = reopened.change(remove);
  expect(deleted.ok).toBe(true);
  const restarted = reopen().projectNotes!;
  expect(restarted.change(remove)).toEqual(deleted);
  expect(restarted.save(input, label)).toEqual(created);
  expect(restarted.replay(edit)).toEqual(edited);
  expect(restarted.list(input.workspaceId)).toEqual([]);
  expect(restarted.get(input.workspaceId, created.note!.id)).toBeUndefined();
  const receiptData = JSON.stringify(db.prepare('SELECT * FROM project_note_requests').all());
  for (const text of [input.title, input.body, edit.body, label]) {
    expect(receiptData).not.toContain(text);
  }
});

it('binds each request to its canonical payload, including workspace and operation', () => {
  const notes = store.projectNotes!;
  const created = notes.save(input, label);
  const { id, kind, revision, commissionId } = input.source;
  expect(notes.replay({ ...input, source: { id, kind, revision, commissionId } })).toEqual(created);
  expect(notes.save({ ...input, body: 'new content' }, label).code).toBe('request_conflict');
  expect(notes.replay({ ...input, workspaceId: 'island-b' })?.code).toBe('request_conflict');
  expect(
    notes.change({
      requestId: input.requestId,
      workspaceId: input.workspaceId,
      note: created.note!,
      action: 'delete',
    }).code,
  ).toBe('request_conflict');
  expect(notes.list(input.workspaceId)).toHaveLength(1);
});

it('rolls back a note mutation if the receipt write fails and allows a retry', () => {
  const notes = store.projectNotes!;
  db.exec(`
    CREATE TRIGGER fail_note_receipt BEFORE INSERT ON project_note_requests
    BEGIN SELECT RAISE(ABORT, 'receipt failed'); END;
  `);
  expect(() => notes.save(input, label)).toThrow('receipt failed');
  expect(notes.list(input.workspaceId)).toEqual([]);
  expect(notes.replay(input)).toBeUndefined();
  db.exec('DROP TRIGGER fail_note_receipt');
  const saved = notes.save(input, label);
  expect(saved.ok).toBe(true);
  db.exec(`
    CREATE TRIGGER fail_revoke_receipt BEFORE INSERT ON project_note_requests
    BEGIN SELECT RAISE(ABORT, 'receipt failed'); END;
  `);
  const revoke = {
    requestId: 'revoke',
    workspaceId: input.workspaceId,
    note: saved.note!,
    action: 'revoke' as const,
  };
  expect(() => notes.change(revoke)).toThrow('receipt failed');
  expect(notes.get(input.workspaceId, saved.note!.id)).toMatchObject({
    body: input.body,
    status: 'active',
    version: 1,
  });
  expect(notes.replay(revoke)).toBeUndefined();
});

it('claims a draft attempt durably without storing its contents', () => {
  const fingerprint = 'b'.repeat(64);
  expect(store.projectNotes!.claimDraft('draft', fingerprint)).toBe('claimed');
  const notes = reopen().projectNotes!;
  expect(notes.claimDraft('draft', fingerprint)).toBe('duplicate');
  expect(notes.claimDraft('draft', 'c'.repeat(64))).toBe('conflict');
  expect(notes.list(input.workspaceId)).toEqual([]);
});
