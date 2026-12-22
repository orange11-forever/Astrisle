import type {
  PeerConsultation,
  ProjectSnapshot,
  Task,
  TokenUsage,
} from '../../contracts/src/index';
import type { RuntimeStore } from '../../persistence/src/index';
import { budgetExhausted } from './budget';
import type { RunningEntry } from './runtime-helpers';

export interface BudgetClockDeps {
  readonly store: RuntimeStore;
  readonly running: ReadonlyMap<string, RunningEntry>;
  isClosing(): boolean;
  isClosed(): boolean;
  event(s: ProjectSnapshot, type: string, message: string, task?: Task, version?: string): void;
  emit(s: ProjectSnapshot): void;
}

export class RuntimeBudgetClock {
  private activeSince = new Map<string, number>();
  private activeMeta = new Map<string, { activeMs: number; maxMinutes: number }>();
  private budgetTimer: ReturnType<typeof setInterval>;

  constructor(private deps: BudgetClockDeps) {
    this.budgetTimer = setInterval(() => this.checkpointBudgets(), 1000);
    this.budgetTimer.unref();
  }

  hasActive(id: string): boolean {
    return this.activeSince.has(id);
  }

  elapsed(s: ProjectSnapshot): number {
    const since = this.activeSince.get(s.commission.id);
    return (
      (s.commission.activeMilliseconds ?? 0) +
      (since === undefined ? 0 : Math.max(0, Date.now() - since))
    );
  }

  settleTime(s: ProjectSnapshot): void {
    s.commission.activeMilliseconds = this.elapsed(s);
    if (this.activeSince.has(s.commission.id)) this.activeSince.set(s.commission.id, Date.now());
  }

  syncClock(s: ProjectSnapshot): void {
    if (s.commission.status !== 'active') {
      this.activeSince.delete(s.commission.id);
      this.activeMeta.delete(s.commission.id);
    } else {
      this.activeMeta.set(s.commission.id, {
        activeMs: s.commission.activeMilliseconds ?? 0,
        maxMinutes: s.commission.budget.maxMinutes,
      });
      if (!this.activeSince.has(s.commission.id)) this.activeSince.set(s.commission.id, Date.now());
    }
  }

  private markBudgetPaused(s: ProjectSnapshot): void {
    s.commission.status = 'paused';
    s.commission.summary = 'Budget reached; adjust the total limits before continuing';
    this.deps.event(s, 'budget_paused', 'Budget reached; no new model turns will start');
  }

  checkpointBudgets(): void {
    if (this.deps.isClosing() || this.deps.isClosed()) return;
    for (const id of [...this.activeSince.keys()]) {
      const since = this.activeSince.get(id);
      const meta = this.activeMeta.get(id);
      if (since === undefined || !meta) continue;
      const nowMs = Date.now();
      const elapsed = meta.activeMs + Math.max(0, nowMs - since);
      const expired =
        elapsed >= meta.maxMinutes * 60000 &&
        ![...this.deps.running.values()].some((run) => run.commissionId === id);
      if (expired) {
        let paused = false;
        const s = this.deps.store.transaction(() => {
          const s = this.deps.store.get(id);
          this.settleTime(s);
          // Step limits are checked at request boundaries; a reserved final turn may finish.
          if (
            s.commission.status === 'active' &&
            s.commission.activeMilliseconds! >= s.commission.budget.maxMinutes * 60000 &&
            ![...this.deps.running.values()].some((run) => run.commissionId === id)
          ) {
            this.markBudgetPaused(s);
            paused = true;
          }
          this.deps.store.save(s);
          return s;
        });
        this.syncClock(s);
        if (paused) this.deps.emit(s);
      } else if (elapsed > meta.activeMs) {
        this.deps.store.updateActiveMs(id, elapsed);
        this.activeSince.set(id, nowMs);
        this.activeMeta.set(id, { ...meta, activeMs: elapsed });
      }
    }
  }

  addTokenUsage(id: string, usage: TokenUsage | undefined): void {
    if (!usage || this.deps.isClosed()) return;
    const s = this.deps.store.transaction(() => {
      const s = this.deps.store.get(id);
      const prev = s.commission.tokenUsage;
      const cached =
        prev?.cachedTokens !== undefined || usage.cachedTokens !== undefined
          ? (prev?.cachedTokens ?? 0) + (usage.cachedTokens ?? 0)
          : undefined;
      s.commission.tokenUsage = {
        inputTokens: (prev?.inputTokens ?? 0) + usage.inputTokens,
        outputTokens: (prev?.outputTokens ?? 0) + usage.outputTokens,
        ...(cached !== undefined ? { cachedTokens: cached } : {}),
      };
      this.deps.store.save(s);
      return s;
    });
    this.deps.emit(s);
  }

  reserveStep(
    id: string,
    callId: string,
    taskId?: string,
    purpose?: PeerConsultation | 'plan_adjustment_model',
  ): boolean {
    const peer = typeof purpose === 'object' ? purpose : undefined;
    const adjusting = purpose === 'plan_adjustment_model';
    let reserved = false;
    const s = this.deps.store.transaction(() => {
      const s = this.deps.store.get(id);
      this.settleTime(s);
      if (s.commission.status === 'active') {
        if (!budgetExhausted(s.commission)) {
          if (peer) {
            const task = s.tasks.find((t) => t.id === taskId);
            const previous = s.consultations?.filter((c) => c.taskId === taskId) ?? [];
            if (
              task?.status !== 'running' ||
              task.agentId !== peer.askerId ||
              peer.revision !== s.commission.revision ||
              previous.length >= 2 ||
              previous.some((c) => c.key === peer.key)
            ) {
              this.deps.store.save(s);
              return s;
            }
            (s.consultations ??= []).push(peer);
            this.deps.event(s, 'peer_asked', 'Requested a read-only second opinion', task);
            s.events.at(-1)!.operationId = peer.id;
          }
          this.deps.store.startCall(callId, id, taskId, {
            kind: adjusting
              ? 'plan_adjustment_model'
              : peer
                ? 'peer_model'
                : taskId
                  ? 'model'
                  : 'plan',
            ...(adjusting && { name: 'propose_plan_adjustment', revision: s.commission.revision }),
          });
          s.commission.stepsUsed++;
          this.deps.event(
            s,
            'model_step',
            adjusting
              ? 'Requested a local plan adjustment'
              : peer
                ? 'Reserved one peer response'
                : taskId
                  ? 'Agent requested next action'
                  : 'Requested a project plan',
          );
          reserved = true;
        }
      }
      this.deps.store.save(s);
      return s;
    });
    this.syncClock(s);
    if (!purpose || reserved) this.deps.emit(s);
    return reserved;
  }

  stop(): void {
    clearInterval(this.budgetTimer);
  }
}
