import type { LifeView } from '@astrisle/contracts';
import { participantPhase } from '../island-activities';

const labels = {
  walk: '沿岛散步',
  tea: '喝茶中',
  sit: '在长椅休息',
  swing: '荡秋千',
  tend: '照看幼苗',
  shelter: '避雨中',
};
const destinations = {
  walk: '散步',
  tea: '茶席',
  sit: '花园长椅',
  swing: '秋千',
  tend: '育苗台',
  shelter: '避雨处',
};

export function islandActivityLabel(
  view: LifeView | undefined,
  id: string,
  name: (id: string) => string,
) {
  const state = view?.occupancy.find((p) => p.partnerId === id)?.state;
  if (state === 'busy_elsewhere') return '在其他岛工作';
  if (state === 'working') return '工作中';
  if (state === 'reviewing') return '正在复核';
  const activity = view?.activities.find((a) => a.partnerIds.includes(id));
  const partner = activity?.partnerIds.find((p) => p !== id);
  const reminder = state === 'waiting' ? '等你确认' : state === 'queued' ? '任务排队中' : '';
  if (!activity) return reminder;
  const phase = participantPhase(activity, id);
  const description =
    phase === 'waiting' && partner
      ? `在茶席等${name(partner)}`
      : phase !== 'active' && activity.kind !== 'walk'
        ? `前往${destinations[activity.kind]}`
        : partner && activity.kind === 'tea'
          ? `与${name(partner)}喝茶中`
          : labels[activity.kind];
  return [reminder, description].filter(Boolean).join(' · ');
}
