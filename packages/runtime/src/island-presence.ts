import type {
  IslandWeatherMode,
  LifeView,
  PartnerPresence,
  ProjectSnapshot,
  RuntimeOptions,
  LifeSettingsChange,
  ForgetLifeInput,
} from '../../contracts/src/index';
import { lifeInput, projectPresence } from '../../domain/src/island-presence';
import type { RuntimeStore } from '../../persistence/src/index';
import { IslandLifeService } from './island-life';
import type { RunningEntry } from './runtime-helpers';

/** Set by the trusted desktop process, never accepted from the page. */
export interface IslandSession {
  generation: string;
  rosterIds: string[];
  visible: boolean;
}
type Session = IslandSession & { workspaceId: string; weatherMode: IslandWeatherMode };
type Listener = (view: LifeView, generation: string) => void;
const isWorking = (p: PartnerPresence) => p.state === 'working' || p.state === 'reviewing';

export class IslandPresence {
  private readonly life: IslandLifeService;
  private readonly listeners = new Set<Listener>();
  private readonly work = new Map<string, { workspaceId: string; partners: PartnerPresence[] }>();
  private initialized = false;
  private session?: Session;
  private view?: LifeView;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private queuedWork = false;

  constructor(
    private store: RuntimeStore,
    private running: ReadonlyMap<string, RunningEntry>,
    credentials?: RuntimeOptions['getCredentials'],
    private consulting: ReadonlyMap<string, { commissionId: string; taskId: string }> = new Map(),
    private planningLeads: ReadonlyMap<
      string,
      { commissionId: string; taskId: string }
    > = new Map(),
  ) {
    this.life = new IslandLifeService(store, credentials, (workspaceId) => {
      if (!this.closed && this.session?.workspaceId === workspaceId) this.reconcile();
    });
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private capture(snapshot: ProjectSnapshot) {
    const id = snapshot.commission.id;
    const next = projectPresence(snapshot);
    // A superseded task may still own a model call when the first view connects.
    for (const [partnerId, run] of this.running) {
      if (run.commissionId !== id || !run.taskId) continue;
      const task = snapshot.tasks.find((t) => t.id === run.taskId);
      const entry: PartnerPresence = {
        partnerId,
        commissionId: id,
        taskId: run.taskId,
        state: task?.kind === 'review' ? 'reviewing' : 'working',
      };
      const current = next.findIndex((p) => p.partnerId === partnerId);
      if (current < 0) next.push(entry);
      else next[current] = entry;
    }
    for (const [partnerId, call] of [...this.consulting, ...this.planningLeads]) {
      if (call.commissionId !== id || this.running.has(partnerId)) continue;
      const entry: PartnerPresence = {
        partnerId,
        commissionId: id,
        taskId: call.taskId,
        state: 'working',
      };
      const current = next.findIndex((p) => p.partnerId === partnerId);
      if (current < 0) next.push(entry);
      else next[current] = entry;
    }
    if (next.length) this.work.set(id, { workspaceId: snapshot.workspace.id, partners: next });
    else this.work.delete(id);
  }

  getOccupancy(workspaceId: string): PartnerPresence[] {
    const byId = new Map<string, PartnerPresence>();
    for (const work of this.work.values())
      for (const entry of work.partners) {
        const local = work.workspaceId === workspaceId;
        if (isWorking(entry))
          byId.set(
            entry.partnerId,
            local ? entry : { partnerId: entry.partnerId, state: 'busy_elsewhere' },
          );
        else if (local && !byId.has(entry.partnerId)) byId.set(entry.partnerId, entry);
      }
    return (this.session?.rosterIds ?? []).map(
      (partnerId) => byId.get(partnerId) ?? { partnerId, state: 'idle' },
    );
  }

  observe(snapshot: ProjectSnapshot) {
    if (this.closed || !this.initialized) return;
    this.capture(snapshot);
    if (!this.session) return;
    const occupancy = this.getOccupancy(this.session.workspaceId);
    if (
      !this.view ||
      this.hasQueuedWork() !== this.queuedWork ||
      JSON.stringify(this.view.occupancy) !== JSON.stringify(occupancy)
    )
      this.reconcile();
  }

  private hasQueuedWork(): boolean {
    return [...this.work.values()].some((work) => work.partners.some((p) => p.state === 'queued'));
  }

  getLifeSettings() {
    return this.life.getLifeSettings();
  }
  updateLifeSettings(input: LifeSettingsChange) {
    return this.life.updateLifeSettings(input);
  }
  forgetLife(input: ForgetLifeInput) {
    return this.life.forgetLife(input);
  }
  providerChanged() {
    this.life.providerChanged();
  }

  delivered(s: ProjectSnapshot) {
    if (this.closed) return;
    const versions = new Set(
      s.artifacts.filter((a) => a.validity === 'current').map((a) => a.versionId),
    );
    const participants = new Set(
      s.artifacts.filter((a) => versions.has(a.versionId)).map((a) => a.taskId),
    );
    for (const e of s.evidence)
      if (
        e.kind === 'review' &&
        e.status === 'passed' &&
        e.taskId &&
        e.artifactVersionIds.some((v) => versions.has(v))
      )
        participants.add(e.taskId);
    const ids = [
      ...new Set(
        s.tasks.filter((t) => participants.has(t.id) && t.agentId !== 'user').map((t) => t.agentId),
      ),
    ];
    if (ids.length < 2) return;
    // A model conversation is restricted to the first verified producer/reviewer pair.
    // The local journal retains the shared acceptance memories for all collaborators.
    let modelPair: string[] = [];
    for (const producer of [...s.tasks].sort((a, b) => a.id.localeCompare(b.id))) {
      const produced = new Set(
        s.artifacts
          .filter((a) => a.taskId === producer.id && versions.has(a.versionId))
          .map((a) => a.versionId),
      );
      if (!produced.size || producer.agentId === 'user') continue;
      for (const evidence of [...s.evidence].sort((a, b) => a.id.localeCompare(b.id))) {
        if (
          evidence.kind !== 'review' ||
          evidence.status !== 'passed' ||
          !evidence.artifactVersionIds.some((v) => produced.has(v))
        )
          continue;
        const reviewer = s.tasks.find((t) => t.id === evidence.taskId && t.kind === 'review');
        if (reviewer && reviewer.agentId !== 'user' && reviewer.agentId !== producer.agentId) {
          modelPair = [producer.agentId, reviewer.agentId];
          break;
        }
      }
      if (modelPair.length) break;
    }
    // Acceptance happens before the normal work snapshot emit. Capture the new
    // occupancy now, so a stale queue cannot incorrectly authorise an event.
    if (this.initialized) {
      this.capture(s);
      if (this.session?.workspaceId === s.workspace.id) this.reconcile();
    }
    const { workspaceId, id, updatedAt, revision } = s.commission;
    this.life.recordDelivery(workspaceId, id, ids, Date.parse(updatedAt), revision, modelPair);
    if (this.session?.workspaceId === workspaceId) this.reconcile();
  }

  set(workspaceId: string, weatherMode: IslandWeatherMode, session: IslandSession) {
    if (!this.store.workspaces().some((w) => w.id === workspaceId))
      throw new Error('Island not found');
    if (!this.initialized) {
      const occupied = new Set([...this.running.values()].map((r) => r.commissionId));
      for (const c of this.store.commissions())
        if (occupied.has(c.id) || !['accepted', 'cancelled', 'failed'].includes(c.status))
          this.capture(this.store.get(c.id));
      this.initialized = true;
    }
    if (this.session && this.session.workspaceId !== workspaceId)
      this.clear(this.session.generation);
    else if (this.session && this.session.generation !== session.generation)
      this.life.cancelDialogue();
    const rosterIds = [...new Set(session.rosterIds.filter((id) => id !== 'user'))];
    if (!this.session || this.session.rosterIds.join() !== rosterIds.join())
      this.life.updateRoster(rosterIds);
    this.session = {
      workspaceId,
      weatherMode,
      visible: session.visible,
      generation: session.generation,
      rosterIds,
    };
    return this.reconcile();
  }

  get(workspaceId: string) {
    if (!this.view || this.session?.workspaceId !== workspaceId)
      throw new Error('No active island view');
    return structuredClone(this.view);
  }

  private reconcile() {
    clearTimeout(this.timer);
    const session = this.session!;
    const { workspaceId, weatherMode, visible, generation } = session;
    const occupancy = this.getOccupancy(workspaceId);
    let next: LifeView;
    try {
      this.queuedWork = this.hasQueuedWork();
      next = this.life.reconcile({
        ...lifeInput(workspaceId, weatherMode, occupancy, visible, Date.now()),
        hasQueuedWork: this.queuedWork,
      });
      const at = this.life.nextAtMs;
      if (visible && Number.isFinite(at) && at > 0) {
        this.timer = setTimeout(
          () => {
            if (!this.closed && this.session === session) this.reconcile();
          },
          Math.max(1, Math.min(2_147_483_647, at - Date.now())),
        );
        this.timer.unref();
      }
    } catch {
      next = {
        workspaceId,
        revision: (this.view?.revision ?? 0) + 1,
        occupancy,
        activities: [],
        memories: [],
        memoryEpoch: 0,
        appointments: [],
        degraded: true,
      };
    }
    if (
      this.view &&
      this.view.workspaceId === next.workspaceId &&
      next.revision <= this.view.revision
    ) {
      if (JSON.stringify(this.view) === JSON.stringify(next)) return structuredClone(this.view);
      next.revision = this.view.revision + 1;
    }
    this.view = next;
    for (const listener of this.listeners) {
      try {
        listener(structuredClone(next), generation);
      } catch {
        /* A disconnected view cannot stop work. */
      }
    }
    return structuredClone(next);
  }

  clear(generation: string) {
    if (!this.session || generation !== this.session.generation) return;
    this.session.visible = false;
    this.reconcile();
    this.session = undefined;
    this.view = undefined;
  }

  close() {
    this.closed = true;
    this.life.cancelDialogue();
    clearTimeout(this.timer);
    this.listeners.clear();
    if (this.session) this.clear(this.session.generation);
    this.life.close();
  }
}
