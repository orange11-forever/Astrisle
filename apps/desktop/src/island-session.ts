import type { BrowserWindow } from 'electron';
import type { IslandWeatherMode, LifeView } from '@astrisle/contracts';
import type { RuntimeBridge } from './runtime-bridge';

type Selection = { workspaceId: string; weatherMode: IslandWeatherMode; generation: string };
type Active = Selection & { rosterIds: string[]; lastRevision: number };

/** One studio window owns one subscription, even across reloads and rapid island switches. */
export class DesktopIslandSession {
  private active?: Active;
  private requested?: string;
  private rosterRead = 0;
  private suspended = false;

  constructor(
    private window: BrowserWindow,
    private bridge: RuntimeBridge,
    private roster: () => Promise<string[]>,
  ) {}

  async select(selection: Selection): Promise<LifeView> {
    this.requested = selection.generation;
    const previous = this.active;
    try {
      const rosterIds = await this.roster();
      if (this.requested !== selection.generation) throw new Error('岛屿视图已切换');
      const next = { ...selection, rosterIds, lastRevision: -1 };
      this.active = next;
      return await this.publish(next);
    } catch (error) {
      if (this.requested === selection.generation) {
        this.active = previous;
        this.requested = previous?.generation;
      }
      throw error;
    }
  }

  private publish(session: Active) {
    const { workspaceId, weatherMode, rosterIds, generation } = session;
    const visible =
      !this.suspended &&
      !this.window.isDestroyed() &&
      this.window.isVisible() &&
      !this.window.isMinimized() &&
      this.window.isFocused();
    return this.bridge.call<LifeView>('setIslandView', workspaceId, weatherMode, {
      generation,
      rosterIds,
      visible,
    });
  }

  visibilityChanged(suspended = this.suspended) {
    this.suspended = suspended;
    if (this.active) void this.publish(this.active).catch(() => {});
  }

  async refreshRoster() {
    const active = this.active;
    if (!active) return;
    const revision = ++this.rosterRead;
    const ids = await this.roster();
    if (active !== this.active || revision !== this.rosterRead) return;
    active.rosterIds = ids;
    await this.publish(active);
  }

  receive({ view, generation }: { view: LifeView; generation: string }) {
    if (
      this.requested !== generation ||
      this.active?.generation !== generation ||
      this.active.workspaceId !== view.workspaceId ||
      this.active.lastRevision >= view.revision ||
      this.window.isDestroyed()
    )
      return;
    this.active.lastRevision = view.revision;
    this.window.webContents.send('astrisle:island-life', { generation, view });
  }

  clear(generation = this.requested) {
    if (generation !== this.requested) return;
    const active = this.active;
    this.active = undefined;
    this.requested = undefined;
    if (active) return this.bridge.call<void>('clearIslandView', active.generation).catch(() => {});
  }
}
