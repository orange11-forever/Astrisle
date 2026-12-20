import type {
  CharacterId,
  IslandWeatherMode,
  LifeInput,
  PartnerPresence,
  ProjectSnapshot,
} from '../../contracts/src/index';
import { getIslandCharacterHomes } from './island/island-motion';

/** Project titles, instructions, outputs and paths never enter the life simulation. */
export function projectPresence(s: ProjectSnapshot): PartnerPresence[] {
  if (['accepted', 'cancelled', 'failed'].includes(s.commission.status)) return [];
  const open = s.requests.filter((r) => r.status === 'open');
  const approval = open.some((r) => !r.taskId && r.kind === 'approval');
  const result: PartnerPresence[] = [];
  for (const { id: partnerId } of s.agents) {
    if (partnerId === 'user') continue;
    const tasks = s.tasks.filter(
      (t) => t.agentId === partnerId && !['cancelled', 'rework_required'].includes(t.status),
    );
    const running = tasks.find((t) => t.status === 'running');
    const waiting = tasks.find(
      (t) =>
        t.status === 'waiting_input' ||
        t.status === 'waiting_approval' ||
        open.some((r) => r.taskId === t.id),
    );
    const queued = tasks.find((t) => t.status === 'queued' || t.status === 'waiting_dependency');
    const task = running ?? waiting ?? queued;
    const leadWaiting = approval && s.commission.leadAgentId === partnerId;
    if (!task && !leadWaiting) continue;
    result.push({
      partnerId,
      commissionId: s.commission.id,
      ...(task && { taskId: task.id }),
      state: running
        ? running.kind === 'review'
          ? 'reviewing'
          : 'working'
        : waiting || leadWaiting
          ? 'waiting'
          : 'queued',
    });
  }
  return result;
}

export function lifeInput(
  workspaceId: string,
  weatherMode: IslandWeatherMode,
  occupancy: PartnerPresence[],
  visible: boolean,
  nowMs: number,
): LifeInput {
  const rosterIds = occupancy.map((p) => p.partnerId);
  const homes = getIslandCharacterHomes(rosterIds as CharacterId[]);
  const local = new Date(nowMs);
  const pad = (v: number) => String(v).padStart(2, '0');
  return {
    workspaceId,
    weatherMode,
    occupancy,
    visible,
    rosterIds,
    nowMs,
    localDay: `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`,
    hour: local.getHours(),
    positions: Object.fromEntries(rosterIds.map((id) => [id, homes.get(id as CharacterId)!])),
  };
}
