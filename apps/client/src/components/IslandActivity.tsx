import type { LifeView } from '@astrisle/contracts';
import { Clock3 } from 'lucide-react';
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
const moments = {
  first_tea: '第一次一起喝茶',
  tea_completed: '一起喝了茶',
  appointment_kept: '如约再聚茶席',
  joint_delivery_accepted: '共同交付的成果已验收',
};
const time = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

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

export function RecentIslandLife({
  view,
  partnerId,
  name,
}: {
  view?: LifeView;
  partnerId?: string;
  name: (id: string) => string;
}) {
  if (!view) return null;
  const recent = view.memories
    .filter((e) => !partnerId || e.partnerIds.includes(partnerId))
    .sort((a, b) => b.occurredAt - a.occurredAt)
    .slice(0, 3);
  if (!recent.length && !view.degraded) return null;
  return (
    <section className="life-history" aria-label="最近活动">
      <h4>
        <Clock3 size={14} aria-hidden="true" />
        最近活动
      </h4>
      {view.degraded && (
        <p className="quiet" role="status">
          暂时无法保存岛上生活记录，委托仍可继续。
        </p>
      )}
      {recent.map((event) => (
        <p key={event.eventId}>
          <time dateTime={new Date(event.occurredAt).toISOString()}>
            {time.format(event.occurredAt)}
          </time>
          {event.partnerIds.map(name).join('、')} · {moments[event.kind]}
        </p>
      ))}
    </section>
  );
}
