import { describe, expect, it, vi } from 'vitest';
import type { CommandResult, SubmitInput } from '@astrisle/contracts';
import { rm } from 'node:fs/promises';
import { createCommissionDrafts } from '../../apps/client/src/hooks/useCommissionDraft';
import { agentsFromCharacters } from '../../packages/domain/src/index';
import { createRuntime } from '../../packages/runtime/src/index';
import { createCanonicalTempDir } from '../fixtures/temp-dir';

const payload = (workspaceId = 'island-a'): Omit<SubmitInput, 'requestId'> => ({
  workspaceId,
  goal: '核对项目资料',
  leadAgentId: 'mori',
  criteria: ['核实来源'],
  scope: {
    readRoots: ['work'],
    writeRoots: ['work'],
    allowProcess: true,
    allowNetwork: true,
    allowedHosts: ['docs.example.com'],
  },
  budget: { maxSteps: 10, maxMinutes: 20, maxRework: 2 },
  planningMode: 'review_first',
});
const success = { ok: true, commissionId: 'commission-a', message: 'Created' };

describe('Commission drafts', () => {
  it('keeps malformed input editable without treating local validation as a lost receipt', async () => {
    const drafts = createCommissionDrafts();
    drafts.openDraft('island-a', 'mori');
    const send = vi.fn(async (_input: SubmitInput) => success);
    const input = payload();
    const invalid = { ...input, scope: { ...input.scope, readRoots: ['x'.repeat(4097)] } };
    expect(await drafts.submit(invalid, send)).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(send).not.toHaveBeenCalled();
    expect(drafts.getSnapshot().draft?.status).toBe('rejected');
    drafts.updateDraft({ goal: '修改后再提交' });
    expect(await drafts.submit(input, send)).toEqual(success);
  });

  it('retains a separate editable draft for each island until submission', () => {
    const drafts = createCommissionDrafts();
    drafts.openDraft('island-a', 'mori');
    drafts.updateDraft({ goal: '核对资料', criteria: '核实来源', allowProcess: true });
    drafts.closeDraft();
    drafts.openDraft('island-b', 'luma');
    expect(drafts.getSnapshot().draft?.fields).toMatchObject({
      goal: '',
      criteria: '',
      allowProcess: false,
      leadAgentId: 'luma',
    });
    drafts.updateDraft({ goal: '整理另一座岛的材料' });
    drafts.openDraft('island-a');
    expect(drafts.getSnapshot().draft?.fields).toMatchObject({
      goal: '核对资料',
      criteria: '核实来源',
      allowProcess: true,
      leadAgentId: 'mori',
    });
  });

  it('starts a question conversion with fresh permissions and budget', () => {
    const drafts = createCommissionDrafts();
    drafts.openDraft('island-a');
    drafts.updateDraft({
      goal: '之前的工作',
      criteria: '验收',
      allowProcess: true,
      allowNetwork: true,
      hosts: 'example.com',
      gitDelivery: true,
      steps: '12',
      review: false,
    });
    drafts.openDraft('island-a', 'luma', '帮我核对这份表？');
    expect(drafts.getSnapshot().draft?.fields).toMatchObject({
      goal: '帮我核对这份表？',
      leadAgentId: 'luma',
      criteria: '',
      allowProcess: false,
      allowNetwork: false,
      hosts: '',
      gitDelivery: false,
      steps: '40',
      review: true,
    });
  });

  it('locks a single confirmation in flight and recovers an unknown receipt using the original payload', async () => {
    const drafts = createCommissionDrafts();
    drafts.openDraft('island-a', 'mori', '核对项目资料');
    let rejectFirst!: (reason: Error) => void;
    const send = vi.fn<(input: SubmitInput) => Promise<CommandResult>>();
    send.mockImplementationOnce(() => new Promise((_, reject) => (rejectFirst = reject)));
    send.mockResolvedValue(success);
    const original = payload();
    const first = drafts.submit(original, send);
    expect(await drafts.submit(original, send)).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    expect(drafts.getSnapshot().draft?.status).toBe('sending');
    const sent = structuredClone(send.mock.calls[0][0]);
    original.budget.maxSteps = 99;
    rejectFirst(new Error('response lost'));
    expect(await first).toBeUndefined();
    expect(drafts.getSnapshot().draft?.status).toBe('unknown');
    drafts.updateDraft({ goal: 'changed', leadAgentId: 'luma' });
    drafts.closeDraft();
    drafts.openDraft('island-b');
    drafts.updateDraft({ goal: 'Other island' });
    drafts.openDraft('island-a', 'luma', 'new question');
    expect(drafts.getSnapshot().draft?.fields.goal).toBe('核对项目资料');
    expect(drafts.getSnapshot().draft?.fields.leadAgentId).toBe('mori');
    expect(await drafts.submit(original, send)).toBeUndefined();
    expect(await drafts.retry(send)).toEqual(success);
    expect(send.mock.calls[1][0]).toEqual(sent);
    expect(drafts.getSnapshot().draft).toBeUndefined();
    drafts.openDraft('island-b');
    expect(drafts.getSnapshot().draft?.fields.goal).toBe('Other island');
    drafts.openDraft('island-a');
    expect(drafts.getSnapshot().draft?.fields.goal).toBe('');
  });

  it('retains a definite rejection and allocates a new request ID only for a changed confirmation', async () => {
    const drafts = createCommissionDrafts();
    drafts.openDraft('island-a', 'mori');
    const rejected = { ok: false, code: 'workspace_busy', message: 'Busy workspace' };
    const send = vi
      .fn<(input: SubmitInput) => Promise<CommandResult>>()
      .mockResolvedValue(rejected);
    expect(await drafts.submit(payload(), send)).toEqual(rejected);
    expect(drafts.getSnapshot().draft).toMatchObject({
      status: 'rejected',
      error: rejected.message,
    });
    drafts.closeDraft();
    drafts.openDraft('island-a');
    expect(drafts.getSnapshot().draft).toMatchObject({
      status: 'rejected',
      error: rejected.message,
    });
    expect(await drafts.retry(send)).toBeUndefined();
    const { workspaceId, ...rest } = payload();
    await drafts.submit({ ...rest, workspaceId }, send);
    expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
    const changedLead = { ...payload(), leadAgentId: 'luma' };
    const changedGoal = { ...changedLead, goal: '核对供应商账目' };
    const changedScope = {
      ...changedGoal,
      scope: { ...changedGoal.scope, allowNetwork: false, allowedHosts: [] },
    };
    const changedBudget = {
      ...changedScope,
      budget: { ...changedScope.budget, maxSteps: 21 },
    };
    let previousId = send.mock.calls[1][0].requestId;
    for (const confirmed of [changedLead, changedGoal, changedScope, changedBudget]) {
      await drafts.submit(confirmed, send);
      const sent = send.mock.lastCall![0];
      expect(sent).toMatchObject(confirmed);
      expect(sent.requestId).not.toBe(previousId);
      previousId = sent.requestId;
      await drafts.submit(confirmed, send);
      expect(send.mock.lastCall![0]).toEqual(sent);
    }
  });

  it('recovers a committed runtime receipt after response loss and removal of the selected partner', async () => {
    const dataRoot = await createCanonicalTempDir('astrisle-draft-receipt-');
    const runtime = createRuntime({
      dataRoot,
      getCredentials: async () => null,
      executor: {
        definitions: () => [],
        execute: async () => ({ ok: false, output: 'unexpected call' }),
        capabilities: async () => [],
      },
    });
    try {
      const workspace = await runtime.createWorkspace({ name: '回执验证岛' });
      const originalRoster = agentsFromCharacters([
        { id: 'mori', displayName: '森' },
        { id: 'luma', displayName: '露' },
        { id: 'partner-third', displayName: '星' },
      ]);
      let roster = originalRoster;
      const drafts = createCommissionDrafts();
      const confirmation = {
        ...payload(workspace.id),
        scope: {
          readRoots: [workspace.workPath],
          writeRoots: [workspace.workPath],
          allowNetwork: false,
          allowProcess: false,
          allowedHosts: [],
        },
      };
      drafts.openDraft(workspace.id, confirmation.leadAgentId, confirmation.goal);
      drafts.updateDraft({ criteria: confirmation.criteria.join('\n') });
      expect((await runtime.bootstrap()).commissions).toHaveLength(0);

      let originalReceipt: CommandResult | undefined;
      const sent: SubmitInput[] = [];
      const send = async (input: SubmitInput) => {
        sent.push(structuredClone(input));
        const receipt = await runtime.submit(input, roster);
        if (sent.length === 1) {
          originalReceipt = receipt;
          throw new Error('IPC response lost after submit');
        }
        return receipt;
      };

      const pending = drafts.submit(confirmation, send);
      expect(await drafts.submit(confirmation, send)).toBeUndefined();
      expect(await pending).toBeUndefined();
      expect(originalReceipt?.ok).toBe(true);
      expect(sent).toHaveLength(1);
      expect(drafts.getSnapshot().draft?.status).toBe('unknown');
      expect((await runtime.bootstrap()).commissions).toHaveLength(1);

      drafts.closeDraft();
      roster = originalRoster.filter((agent) => agent.id !== 'mori');
      drafts.openDraft(workspace.id, 'luma', '新的问题');
      expect(drafts.getSnapshot().draft?.fields).toMatchObject({
        leadAgentId: 'mori',
        goal: confirmation.goal,
      });
      expect(await drafts.submit({ ...confirmation, leadAgentId: 'luma' }, send)).toBeUndefined();

      const recovered = await drafts.retry(send);
      expect(recovered).toEqual(originalReceipt);
      expect(sent).toEqual([sent[0], sent[0]]);
      expect(drafts.getSnapshot().draft).toBeUndefined();
      expect((await runtime.bootstrap()).commissions).toHaveLength(1);
      const persisted = await runtime.snapshot(recovered!.commissionId!);
      expect(persisted.commission.leadAgentId).toBe('mori');
      expect(persisted.agents).toEqual(originalRoster);
    } finally {
      await runtime.close();
      await rm(dataRoot, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('does not close a different island draft when a receipt arrives', async () => {
    const drafts = createCommissionDrafts();
    drafts.openDraft('island-a');
    let resolveFirst!: (result: CommandResult) => void;
    const send = () => new Promise<CommandResult>((resolve) => (resolveFirst = resolve));
    const first = drafts.submit(payload(), send);
    drafts.openDraft('island-b');
    drafts.updateDraft({ goal: '继续编辑' });
    resolveFirst(success);
    await first;
    expect(drafts.getSnapshot()).toMatchObject({
      workspaceId: 'island-b',
      draft: { fields: { goal: '继续编辑' } },
    });
  });
});
