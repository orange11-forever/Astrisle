import { randomUUID } from 'node:crypto';
import {
  agents,
  interruptedTitle,
  now,
  OutcomeUnknownError,
  safelyInterruptibleCalls,
  waitForTaskRequests,
  type RuntimeContext,
} from './runtime-helpers';

export function recoverRuntimeState(ctx: Pick<RuntimeContext, 'store' | 'event'>): void {
  const unknown = ctx.store.unknownCalls();
  for (const snapshot of ctx.store.projects()) {
    if (!snapshot.agents?.length) {
      snapshot.agents = structuredClone(agents);
      ctx.store.transaction(() => ctx.store.save(snapshot));
    }
    const calls = unknown.filter((call) => call.projectId === snapshot.commission.id);
    const uncertain = calls.filter(
      (call) => !safelyInterruptibleCalls.has(call.request.kind ?? ''),
    );
    if (['accepted', 'cancelled', 'failed'].includes(snapshot.commission.status)) {
      const runningCalls = calls.filter((call) => call.state === 'running');
      if (runningCalls.length) {
        ctx.store.transaction(() => {
          for (const call of runningCalls) {
            ctx.store.interruptCall(
              call.id,
              safelyInterruptibleCalls.has(call.request.kind ?? '')
                ? 'interrupted'
                : 'outcome_unknown',
            );
          }
        });
      }
      continue;
    }
    if (
      ['active', 'cancelling'].includes(snapshot.commission.status) ||
      calls.length ||
      snapshot.tasks.some((t) => t.status === 'running')
    ) {
      snapshot.commission.status = 'paused';
      snapshot.commission.summary =
        'Runtime restarted. Saved actions are available; inspect any unknown outcomes before resuming.';
      let changed = calls.some(
        (call) => call.state === 'running' || safelyInterruptibleCalls.has(call.request.kind ?? ''),
      );
      for (const task of snapshot.tasks) {
        const taskCalls = calls.filter((call) => call.taskId === task.id);
        const unresolved = uncertain.filter((call) => call.taskId === task.id);
        const legacyUnknown =
          task.status === 'running' &&
          !taskCalls.length &&
          !ctx.store.recentTaskCalls(snapshot.commission.id, task.id).length &&
          !ctx.store.taskGitHubSkillCalls(snapshot.commission.id, task.id).length;
        if (unresolved.length || legacyUnknown) {
          if (task.status !== 'waiting_approval' || task.error !== 'outcome_unknown')
            changed = true;
          task.status = 'waiting_approval';
          task.error = 'outcome_unknown';
          task.step = 'Inspect previous tool output before resuming';
          if (
            !snapshot.requests.some(
              (r) => r.taskId === task.id && r.status === 'open' && r.title === interruptedTitle,
            )
          ) {
            changed = true;
            snapshot.requests.push({
              id: randomUUID(),
              commissionId: snapshot.commission.id,
              taskId: task.id,
              kind: 'approval',
              title: 'Inspect interrupted task',
              detail: `Previous execution outcome is unknown. Inspect calls ${unresolved.map((call) => `${call.id} (${call.request.name ?? 'unknown tool'})`).join(', ') || 'without a saved receipt'}, processes and files. Describe the observed state before approving continuation; old calls will not be replayed.`,
              status: 'open',
              createdAt: now(),
            });
          }
        } else if (task.status === 'running') {
          changed = true;
          task.status = 'queued';
          delete task.error;
          task.step = 'Ready to continue from saved actions';
          waitForTaskRequests(snapshot, task);
        }
      }
      for (const call of uncertain.filter(
        (call) => !snapshot.tasks.some((task) => task.id === call.taskId),
      )) {
        if (
          !snapshot.requests.some(
            (r) => r.status === 'open' && r.title === interruptedTitle && r.taskId === call.taskId,
          )
        ) {
          changed = true;
          snapshot.requests.push({
            id: randomUUID(),
            commissionId: snapshot.commission.id,
            taskId: call.taskId,
            kind: 'approval',
            title: interruptedTitle,
            detail: `Inspect interrupted call ${call.id} before continuing.`,
            status: 'open',
            createdAt: now(),
          });
        }
      }
      const original = ctx.store.get(snapshot.commission.id);
      if (!changed && original.commission.status === 'paused') continue;
      ctx.event(
        snapshot,
        'recovery',
        'Paused after restart; no interrupted tool call was replayed',
      );
      ctx.store.transaction(() => {
        ctx.store.save(snapshot);
        for (const call of calls) {
          if (safelyInterruptibleCalls.has(call.request.kind ?? ''))
            ctx.store.interruptCall(call.id, 'interrupted');
          else if (call.state === 'running') ctx.store.interruptCall(call.id, 'outcome_unknown');
        }
      });
    }
  }
}

export function requireCallReconciliation(
  ctx: Pick<RuntimeContext, 'change' | 'running'>,
  id: string,
  taskId: string,
  runId: string,
  name: string,
): never {
  ctx.change(
    id,
    'tool_outcome_unknown',
    'Tool returned without confirmation that its external effects or process have stopped',
    (s) => {
      s.commission.status = 'paused';
      s.commission.summary =
        'A tool outcome is unknown. Inspect its process, files and logs before continuing or confirming cancellation.';
      const t = s.tasks.find((t) => t.id === taskId)!;
      t.status = 'waiting_approval';
      t.error = 'outcome_unknown';
      t.step = 'Outcome unknown; reconciliation required';
      if (
        !s.requests.some(
          (r) => r.taskId === taskId && r.status === 'open' && r.title === interruptedTitle,
        )
      )
        s.requests.push({
          id: randomUUID(),
          commissionId: id,
          taskId,
          kind: 'approval',
          title: interruptedTitle,
          detail: `Call ${runId} (${name}) could not confirm its outcome. Inspect the actual process, files and logs. Describe the observed state and approve only after reconciliation.`,
          status: 'open',
          createdAt: now(),
        });
    },
    { taskId },
  );
  for (const run of ctx.running.values())
    if (run.commissionId === id)
      run.controller.abort(new OutcomeUnknownError('Tool outcome unknown'));
  throw new OutcomeUnknownError('Tool outcome unknown');
}
