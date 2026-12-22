import { expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import type { LifeView } from '../../packages/contracts/src/index';
import { DesktopIslandSession } from '../../apps/desktop/src/island-session';
import type { RuntimeBridge } from '../../apps/desktop/src/runtime-bridge';

const first = { workspaceId: 'a', weatherMode: 'clear' as const, generation: 'first' };
const second = { ...first, workspaceId: 'b', generation: 'second' };
const view = (workspaceId: string, revision = 1): LifeView => ({
  workspaceId,
  revision,
  activities: [],
  memories: [],
  occupancy: [],
});

function fixture() {
  const send = vi.fn();
  const window = {
    isVisible: vi.fn(() => true),
    isFocused: vi.fn(() => true),
    isMinimized: vi.fn(() => false),
    isDestroyed: vi.fn(() => false),
    webContents: { send },
  };
  const call = vi.fn(async (_method: string, workspaceId: string, ..._args: unknown[]) =>
    view(workspaceId),
  );
  const roster = vi.fn(async () => ['mori', 'luma']);
  const session = new DesktopIslandSession(
    window as unknown as BrowserWindow,
    { call } as unknown as RuntimeBridge,
    roster,
  );
  return { session, roster, window, call, send };
}

it('ignores late roster lookups, stale events, duplicate revisions and old unsubscribes', async () => {
  const { session, roster, call, send } = fixture();
  let resolve!: (ids: string[]) => void;
  roster.mockReturnValueOnce(
    new Promise((r) => {
      resolve = r;
    }),
  );
  const pending = session.select(first);
  await session.select(second);
  resolve(['old']);
  await expect(pending).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(1);
  await session.clear(first.generation);
  session.receive({ generation: 'first', view: view('b', 7) });
  session.receive({ generation: 'second', view: view('a', 8) });
  for (const revision of [4, 3, 4, 5])
    session.receive({ generation: 'second', view: view('b', revision) });
  expect(send.mock.calls.map(([, packet]) => packet.view.revision)).toEqual([4, 5]);
  await session.clear('second');
  session.receive({ generation: 'second', view: view('b', 6) });
  session.visibilityChanged();
  expect(send).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenLastCalledWith('clearIslandView', 'second');
});

it('keeps the live subscription intact if a new roster cannot be read', async () => {
  const { session, roster, send } = fixture();
  await session.select(first);
  roster.mockRejectedValueOnce(new Error('Roster unavailable'));
  await expect(session.select(second)).rejects.toThrow('Roster unavailable');
  session.receive({ generation: 'first', view: view('a', 2) });
  expect(send).toHaveBeenCalledTimes(1);
});

it('trusts native visibility, minimization, focus and system suspend even when the renderer stays mounted', async () => {
  const { session, window, call, roster } = fixture();
  await session.select(first);
  window.isMinimized.mockReturnValue(true);
  session.visibilityChanged();
  window.isMinimized.mockReturnValue(false);
  window.isFocused.mockReturnValue(false);
  session.visibilityChanged();
  window.isFocused.mockReturnValue(true);
  window.isVisible.mockReturnValue(false);
  session.visibilityChanged();
  window.isVisible.mockReturnValue(true);
  session.visibilityChanged(true);
  session.visibilityChanged();
  session.visibilityChanged(false);
  expect(call.mock.calls.map(([, , , info]) => (info as { visible: boolean }).visible)).toEqual([
    true,
    false,
    false,
    false,
    false,
    false,
    true,
  ]);
  roster.mockResolvedValueOnce(['mori', 'partner-new']);
  await session.refreshRoster();
  expect(call).toHaveBeenLastCalledWith('setIslandView', 'a', 'clear', {
    visible: true,
    rosterIds: ['mori', 'partner-new'],
    generation: 'first',
  });
});
