import { useEffect, useRef, useState } from 'react';
import type {
  CharacterProfile,
  IslandWeatherMode,
  LifeEvent,
  LifeState,
  LifeView,
  PartnerPresence,
  ProjectSnapshot,
} from '@astrisle/contracts';
import { DEFAULT_CHARACTERS } from '@astrisle/contracts';
import { advanceLife, createLifeState } from '../../../../packages/domain/src/island-life';
import { lifeInput, projectPresence } from '../../../../packages/domain/src/island-presence';
import { observeSceneActivity } from '../render-budget';

type Preview = { state: LifeState; memories: LifeEvent[] };
const empty = new Set<string>();

export function useIslandLife(
  workspaceId: string,
  mode: IslandWeatherMode,
  characters: readonly CharacterProfile[] = DEFAULT_CHARACTERS,
  snapshot?: ProjectSnapshot,
  elsewhere: ReadonlySet<string> = empty,
): LifeView | undefined {
  const api = window.astrisle;
  const host =
    api && typeof api.onIslandLife === 'function' && typeof api.setIslandView === 'function'
      ? api
      : undefined;
  const [view, setView] = useState<LifeView>();
  const previews = useRef(new Map<string, Preview>());

  // Keep the same subscription across camera, weather, 2D and reduced-motion changes.
  useEffect(() => {
    setView(undefined);
    if (!workspaceId) return;
    if (!host) {
      return () => {
        const local = previews.current.get(workspaceId);
        if (local)
          local.state = advanceLife(
            local.state,
            lifeInput(
              workspaceId,
              mode,
              Object.keys(local.state.preferences).map((partnerId) => ({
                partnerId,
                state: 'idle',
              })),
              false,
              Date.now(),
            ),
          ).state;
      };
    }
    let current = true;
    const off = host.onIslandLife((incoming) => {
      if (current && incoming.workspaceId === workspaceId)
        setView((prev) =>
          prev && prev.workspaceId === workspaceId && prev.revision >= incoming.revision
            ? prev
            : incoming,
        );
    });
    return () => {
      current = false;
      off();
    };
  }, [workspaceId, host]);

  useEffect(() => {
    if (!host || !workspaceId) return;
    let current = true;
    void host
      .setIslandView(workspaceId, mode)
      .then((incoming) => {
        if (current && incoming.workspaceId === workspaceId)
          setView((prev) =>
            prev && prev.workspaceId === workspaceId && prev.revision >= incoming.revision
              ? prev
              : incoming,
          );
      })
      .catch(() => {
        if (current)
          setView({
            workspaceId,
            revision: -1,
            activities: [],
            occupancy: [],
            memories: [],
            degraded: true,
          });
      });
    return () => {
      current = false;
    };
  }, [workspaceId, mode, host]);

  // Browser-only previews use the domain clock, never a second simulator beside the desktop.
  useEffect(() => {
    if (host || !workspaceId) return;
    const local = previews.current.get(workspaceId) ?? {
      state: createLifeState(workspaceId),
      memories: [],
    };
    previews.current.set(workspaceId, local);
    const roster = characters.filter((p) => p.id !== 'user');
    const work =
      snapshot?.commission.workspaceId === workspaceId
        ? projectPresence({
            ...snapshot,
            agents: roster.map((p) => ({ id: p.id, name: p.displayName, temperament: 'explorer' })),
          })
        : [];
    const occupancy: PartnerPresence[] = roster.map(({ id }) =>
      elsewhere.has(id)
        ? { partnerId: id, state: 'busy_elsewhere' }
        : (work.find((p) => p.partnerId === id) ?? { partnerId: id, state: 'idle' }),
    );
    let timer: number | undefined;
    const update = (visible: boolean) => {
      window.clearTimeout(timer);
      const now = Date.now();
      const { state, events } = advanceLife(
        local.state,
        lifeInput(workspaceId, mode, occupancy, visible, now),
      );
      local.state = state;
      local.memories = [...local.memories, ...events]
        .filter(
          (entry) =>
            now - entry.occurredAt < 30 * 86400000 &&
            entry.partnerIds.every((id) => roster.some((p) => p.id === id)),
        )
        .slice(-30);
      setView({
        workspaceId,
        revision: state.revision,
        activities: state.activities,
        occupancy,
        memories: local.memories,
      });
      if (visible && state.nextAtMs > 0)
        timer = window.setTimeout(
          () => update(true),
          Math.max(1, Math.min(2147483647, state.nextAtMs - now)),
        );
    };
    const off = observeSceneActivity(update);
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [workspaceId, mode, host, characters, snapshot, elsewhere]);
  return view?.workspaceId === workspaceId ? view : undefined;
}
