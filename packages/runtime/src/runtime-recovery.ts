import { randomUUID } from 'node:crypto';
import { normalizeReviewGateDependencies } from '../../domain/src/index';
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
    const abandoned = snapshot.consultations?.filter((c) => c.status === 'pending') ?? [];
    for (const peer of abandoned) {
      peer.status = 'cancelled';
      ctx.event(
        snapshot,
        'peer_cancelled',
        'Interrupted consultation was not replayed',
        snapshot.tasks.find((t) => t.id === peer.taskId),
      );
      snapshot.events.at(-1)!.operationId = peer.id;
    }
    const uncertain = calls.filter(
      (call) => !safelyInterruptibleCalls.has(call.request.kind ?? ''),
    );
    if (['accepted', 'cancelled', 'failed'].includes(snapshot.commission.status)) {
      const runningCalls = calls.filter((call) => call.state === 'running');
      if (runningCalls.length || abandoned.length) {
        ctx.store.transaction(() => {
          if (abandoned.length) ctx.store.save(snapshot);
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
    let restoredGates = false;
    if (['active', 'paused'].includes(snapshot.commission.status)) {
      const findTask = (id: string) =>
        snapshot.tasks.find(
          (task) => task.id === id && !['cancelled', 'rework_required'].includes(task.status),
        );
      for (const task of snapshot.tasks) {
        // A saved task workspace or receipt may have been created with different inputs.
        // Only repair a consumer that has never started; keep interrupted recovery intact.
        if (
          !['queued', 'waiting_dependency'].includes(task.status) ||
          task.attempts !== 0 ||
          task.inputVersions.length ||
          task.outputArtifactIds.length ||
          !task.dependencies.some((id) => findTask(id)?.kind === 'review') ||
          calls.some((call) => call.taskId === task.id) ||
          snapshot.requests.some((request) => request.taskId === task.id) ||
          snapshot.evidence.some((evidence) => evidence.taskId === task.id) ||
          snapshot.events.some(
            (event) =>
              event.taskId === task.id && ['task_started', 'task_inputs'].includes(event.type),
          ) ||
          ctx.store.taskPath(task.id) ||
          ctx.store.recentTaskCalls(snapshot.commission.id, task.id).length ||
          ctx.store.taskGitHubSkillCalls(snapshot.commission.id, task.id).length
        )
          continue;
        if (normalizeReviewGateDependencies(task, findTask)) {
          restoredGates = true;
          ctx.event(
            snapshot,
            'review_gate_restored',
            'Restored reviewed author inputs for an unstarted task',
            task,
          );
        }
      }
    }
    if (
      ['active', 'cancelling'].includes(snapshot.commission.status) ||
      calls.length ||
      abandoned.length ||
      snapshot.tasks.some((t) => t.status === 'running')
    ) {
      snapshot.commission.status = 'paused';
      snapshot.commission.summary =
        'Runtime restarted. Saved actions are available; inspect any unknown outcomes before resuming.';
      let changed =
        restoredGates ||
        abandoned.length > 0 ||
        calls.some(
          (call) =>
            call.state === 'running' || safelyInterruptibleCalls.has(call.request.kind ?? ''),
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
    } else if (restoredGates) ctx.store.transaction(() => ctx.store.save(snapshot));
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
