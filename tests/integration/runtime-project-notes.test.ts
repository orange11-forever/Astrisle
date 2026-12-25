import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { blobPath } from '../../packages/artifacts/src/index';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi, onTestFinished } from 'vitest';
import { createRuntime } from '../../packages/runtime/src/index';
import { createExecutor } from '../../packages/executor/src/index';
import { startNoteProvider, draftResponse } from '../fixtures/project-note-provider';
import type { ProjectNoteRef, SubmitInput } from '../../packages/contracts/src/index';
import type { MockProviderHandler } from '../fixtures/mock-provider-server';

const marker = 'ONLY_THE_SELECTED_NOTE';
const prompt = (body: any) => JSON.parse(body.messages.find((m: any) => m.role === 'user').content);
async function setup(onDraft?: MockProviderHandler, onWork?: MockProviderHandler) {
  const dataRoot = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-note-')));
  const service = await startNoteProvider(onDraft, onWork);
  const options = {
    dataRoot,
    executor: createExecutor({ projectRoot: process.cwd() }),
    getCredentials: async () => ({ ...service.provider, apiKey: 'test-key-never-send' }),
  };
  const open = () => createRuntime(options);
  let runtime = open();
  onTestFinished(async () => {
    await runtime.close();
    await service.server.close();
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 5 });
  });
  const island = await runtime.createWorkspace({ name: 'PRIVATE_ISLAND' });
  const other = await runtime.createWorkspace({ name: 'OTHER_ISLAND' });
  const submitInput = (workspaceId = island.id, projectNotes?: ProjectNoteRef[]): SubmitInput => ({
    requestId: randomUUID(),
    workspaceId,
    goal: '核对费用 ' + randomUUID(),
    criteria: ['验收净额'],
    budget: { maxSteps: 20, maxMinutes: 5, maxRework: 2 },
    scope: {
      allowNetwork: false,
      allowProcess: false,
      allowedHosts: [],
      readRoots: [],
      writeRoots: [],
    },
    planningMode: 'auto',
    ...(projectNotes && { projectNotes }),
  });
  const finish = async (id: string) => {
    const ready = await vi.waitFor(
      async () => {
        const s = await runtime.snapshot(id);
        expect(s.commission.status, s.commission.summary).toBe('awaiting_acceptance');
        return s;
      },
      { timeout: 10000, interval: 50 },
    );
    expect(
      (
        await runtime.accept(
          id,
          ready.artifacts.map((a) => a.id),
        )
      ).ok,
    ).toBe(true);
    return runtime.snapshot(id);
  };
  const original = await finish((await runtime.submit(submitInput())).commissionId!);
  const previews = await runtime.getProjectNoteSources(original.commission.id);
  const accepted = previews.find((p) => p.source.kind === 'acceptance')!;
  expect(accepted.source.id).toBe(original.artifacts[0].versionId);
  const source = {
    workspaceId: island.id,
    source: accepted.source,
    sourceHash: accepted.sourceHash,
  };
  const save = { ...source, requestId: randomUUID(), title: '结算规范', body: marker };
  const draft = { ...source, requestId: randomUUID(), provider: { ...service.provider } };
  const create = async () => {
    const saved = await runtime.saveProjectNote(save);
    expect(saved.ok, saved.message).toBe(true);
    return saved.note!;
  };
  service.work.length = 0;
  return {
    ...service,
    dataRoot,
    get runtime() {
      return runtime;
    },
    async restart() {
      await runtime.close();
      runtime = open();
    },
    original,
    island,
    other,
    accepted,
    submitInput,
    finish,
    save,
    create,
    draft,
  };
}

it('defaults to no notes and only binds an exact same-island version across restart', async () => {
  const f = await setup();
  const note = await f.create();
  expect((await f.runtime.saveProjectNote(f.save)).note).toEqual(note);
  expect((await f.runtime.saveProjectNote({ ...f.save, body: 'different' })).ok).toBe(false);
  expect(
    (await f.runtime.saveProjectNote({ ...f.save, requestId: randomUUID(), body: 'NOT_SELECTED' }))
      .ok,
  ).toBe(true);
  expect(await f.runtime.listProjectNotes(f.other.id)).toEqual([]);
  expect(
    (
      await f.runtime.saveProjectNote({
        ...f.save,
        workspaceId: f.other.id,
        requestId: randomUUID(),
      })
    ).ok,
  ).toBe(false);
  await f.restart();
  await f.finish((await f.runtime.submit(f.submitInput())).commissionId!);
  expect(JSON.stringify(f.work)).not.toContain(marker);
  for (const bad of [
    f.submitInput(f.other.id, [note]),
    f.submitInput(f.island.id, [{ ...note, version: 100 }]),
    f.submitInput(f.island.id, [note, note]),
  ]) {
    expect((await f.runtime.submit(bad)).ok).toBe(false);
  }
  f.work.length = 0;
  const input = f.submitInput(f.island.id, [note]);
  const [started, retry] = await Promise.all([f.runtime.submit(input), f.runtime.submit(input)]);
  expect(started.ok).toBe(true);
  expect(retry).toEqual(started);
  expect((await f.runtime.submit({ ...input, projectNotes: [] })).code).toBe('request_conflict');
  const s = await f.finish(started.commissionId!);
  expect(s.commission.projectNotes).toEqual([note]);
  expect(JSON.stringify(s)).not.toContain(marker);
  expect(f.work).toHaveLength(5);
  for (const request of f.work) {
    expect(prompt(request).projectNotes).toEqual([
      { ...note, title: f.save.title, body: marker, sourceLabel: f.accepted.label },
    ]);
    expect(JSON.stringify(request)).not.toContain('NOT_SELECTED');
  }
  expect(s.commission.stepsUsed).toBe(5);
  expect(s.evidence.filter((e) => e.kind === 'review' && e.status === 'passed')).toHaveLength(1);
  expect(await f.runtime.snapshot(f.original.commission.id)).toEqual(f.original);
}, 25000);

it('stops offering a note when its cited immutable bytes can no longer be verified', async () => {
  const f = await setup();
  const note = await f.create();
  const path = blobPath(f.dataRoot, f.original.artifacts[0].sha256);
  await chmod(path, 0o600);
  await writeFile(path, 'replaced bytes');
  expect(await f.runtime.listProjectNotes(f.island.id)).toMatchObject([
    { ...note, status: 'stale' },
  ]);
  expect((await f.runtime.submit(f.submitInput(f.island.id, [note]))).ok).toBe(false);
  await expect(f.runtime.draftProjectNote(f.draft)).rejects.toThrow();
  expect(f.drafts).toHaveLength(0);
  expect(f.work).toHaveLength(0);
}, 22000);

it('never rehydrates a revoked note while resuming a paused commission after restart', async () => {
  const f = await setup();
  const note = await f.create();
  const started = await f.runtime.submit({
    ...f.submitInput(f.island.id, [note]),
    planningMode: 'review_first',
  });
  const id = started.commissionId!;
  const request = await vi.waitFor(
    async () => {
      const snapshot = await f.runtime.snapshot(id);
      expect(snapshot.commission.status).toBe('paused');
      return snapshot.requests[0];
    },
    { timeout: 6500 },
  );
  expect(JSON.stringify(f.work)).toContain(marker);
  expect(
    (
      await f.runtime.changeProjectNote({
        workspaceId: f.island.id,
        requestId: randomUUID(),
        action: 'revoke',
        note,
      })
    ).ok,
  ).toBe(true);
  await f.restart();
  f.work.length = 0;
  expect((await f.runtime.answer(request.id, 'go', true)).ok).toBe(true);
  const s = await f.finish(id);
  expect(JSON.stringify(f.work)).not.toContain(marker);
  expect(s.commission.projectNotes).toEqual([note]);
}, 25000);

it('discards a draft if its source is revised while the request is in flight', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await setup(async () => {
    await held;
    return draftResponse;
  });
  const note = await f.create();
  const draft = f.runtime.draftProjectNote(f.draft);
  const check = expect(draft).rejects.toThrow();
  try {
    await vi.waitFor(() => expect(f.drafts).toHaveLength(1), { timeout: 5000 });
    expect((await f.runtime.revise(f.original.commission.id, '改用新口径', 1)).ok).toBe(true);
    await f.runtime.control(f.original.commission.id, 'pause');
  } finally {
    release();
  }
  await check;
  expect(await f.runtime.listProjectNotes(f.island.id)).toMatchObject([
    { ...note, status: 'stale' },
  ]);
  expect(
    (await f.runtime.saveProjectNote({ ...f.save, requestId: randomUUID(), expected: note })).ok,
  ).toBe(false);
}, 24000);

it.each(['edit', 'revoke', 'delete'] as const)(
  'removes a note from subsequent turns on %s without changing existing snapshots',
  async (action) => {
    let invalidate: (() => Promise<void>) | undefined;
    const f = await setup(undefined, async (body) => {
      if (invalidate && prompt(body).task?.kind === 'implement') {
        const once = invalidate;
        invalidate = undefined;
        await once();
      }
    });
    const note = await f.create();
    invalidate = async () => {
      const result =
        action === 'edit'
          ? await f.runtime.saveProjectNote({
              ...f.save,
              requestId: randomUUID(),
              expected: note,
              body: 'NEW_VERSION',
            })
          : await f.runtime.changeProjectNote({
              requestId: randomUUID(),
              workspaceId: f.island.id,
              note,
              action,
            });
      expect(result.ok).toBe(true);
    };
    const input = f.submitInput(f.island.id, [note]);
    const receipt = await f.runtime.submit(input);
    const completed = await f.finish(receipt.commissionId!);
    expect(JSON.stringify(f.work.slice(0, 2))).toContain(marker);
    expect(JSON.stringify(f.work.slice(2))).not.toMatch(/ONLY_THE_SELECTED_NOTE|NEW_VERSION/);
    expect(completed.commission.projectNotes).toEqual([note]);
    await f.restart();
    expect(await f.runtime.submit(input)).toEqual(receipt);
    expect((await f.runtime.submit(f.submitInput(f.island.id, [note]))).ok).toBe(false);
    expect(JSON.stringify(await f.runtime.listProjectNotes(f.island.id))).not.toContain(marker);
  },
  25000,
);

it('rechecks consent on a transport retry without replaying a revoked body', async () => {
  let revoke: (() => Promise<void>) | undefined;
  const f = await setup(undefined, async (_body, _req, res) => {
    if (revoke) {
      const once = revoke;
      revoke = undefined;
      await once();
      res.writeHead(429, { 'retry-after': '0' });
      res.end();
    }
  });
  const note = await f.create();
  revoke = async () => {
    expect(
      (
        await f.runtime.changeProjectNote({
          requestId: 'revoke',
          workspaceId: f.island.id,
          note,
          action: 'revoke',
        })
      ).ok,
    ).toBe(true);
  };
  const submitted = await f.runtime.submit(f.submitInput(f.island.id, [note]));
  await f.finish(submitted.commissionId!);
  expect(JSON.stringify(f.work[0])).toContain(marker);
  expect(JSON.stringify(f.work.slice(1))).not.toContain(marker);
}, 25000);

it('drafts with only the previewed excerpt, once without tools or auto-save', async () => {
  const f = await setup();
  expect(f.drafts).toHaveLength(0);
  for (const invalid of [
    { workspaceId: f.other.id },
    { sourceHash: '0'.repeat(64) },
    { provider: { ...f.provider, model: 'other' } },
    { userText: 'injected' },
  ])
    await expect(f.runtime.draftProjectNote({ ...f.draft, ...invalid })).rejects.toThrow();
  expect(f.drafts).toHaveLength(0);
  expect(await f.runtime.draftProjectNote(f.draft)).toEqual({
    title: '金额口径',
    body: '手续费单独列出。',
  });
  expect(f.drafts).toHaveLength(1);
  expect(f.drafts[0]).not.toHaveProperty('tools');
  expect(f.drafts[0].messages.filter((m: any) => m.role === 'user')).toEqual([
    { role: 'user', content: f.accepted.excerpt },
  ]);
  expect(JSON.stringify(f.drafts)).not.toMatch(/PRIVATE_ISLAND|OTHER_ISLAND|test-key-never-send/);
  expect(await f.runtime.listProjectNotes(f.island.id)).toEqual([]);
  await f.restart();
  await expect(f.runtime.draftProjectNote(f.draft)).rejects.toThrow();
  expect(f.drafts).toHaveLength(1);
  expect(await f.runtime.snapshot(f.original.commission.id)).toEqual(f.original);
}, 22000);

it.each(['native-tool', 'invalid', 'retry'] as const)(
  'discards %s replies without a second draft call',
  async (mode) => {
    const f = await setup((_body, _req, res) => {
      if (mode === 'retry') {
        res.writeHead(500);
        res.end();
        return;
      }
      const tool_calls =
        mode === 'native-tool'
          ? [{ id: 'x', type: 'function', function: { name: 'workspace_write', arguments: '{}' } }]
          : [];
      return {
        choices: [
          {
            message: {
              content: mode === 'invalid' ? 'invalid' : draftResponse.choices[0].message.content,
              tool_calls,
            },
          },
        ],
      };
    });
    await expect(f.runtime.draftProjectNote(f.draft)).rejects.toThrow();
    expect(f.drafts).toHaveLength(1);
    expect(await f.runtime.listProjectNotes(f.island.id)).toEqual([]);
  },
  22000,
);
