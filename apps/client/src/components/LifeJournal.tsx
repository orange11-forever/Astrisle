import { useState } from 'react';
import { Clock3 } from 'lucide-react';
import type { ForgetLifeInput, HostAPI, LifeView } from '@astrisle/contracts';
import { Modal } from './StudioPrimitives';
import { lifeEventLabels } from './LifeSettingsPanel';

const time = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const deleteErrors: Record<string, string> = {
  life_memory_changed: '经历已更新，请关闭对话框后重新选择要删除的记录。',
  life_event_not_found: '这条经历已不存在。',
  life_storage_unavailable: '暂时无法写入生活记录，请稍后重试。',
  island_not_found: '找不到这座岛屿。',
};

export function LifeJournal({
  view,
  partnerId,
  name,
  forget,
}: {
  view?: LifeView;
  partnerId?: string;
  name: (id: string) => string;
  forget?: HostAPI['forgetLife'];
}) {
  const [pending, setPending] = useState<ForgetLifeInput>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [showAll, setShowAll] = useState(false);
  if (!view) return null;
  const recent = view.memories
    .filter((event) => !partnerId || event.partnerIds.includes(partnerId))
    .sort((a, b) => b.occurredAt - a.occurredAt);
  const appointments = (view.appointments ?? []).filter(
    (appointment) => !partnerId || appointment.partnerIds.includes(partnerId),
  );
  if (!recent.length && !appointments.length && !view.degraded && !forget) return null;
  const confirm = (eventId?: string) => {
    setError('');
    setPending({
      requestId: crypto.randomUUID(),
      workspaceId: view.workspaceId,
      expectedMemoryEpoch: view.memoryEpoch ?? 0,
      ...(eventId ? { scope: 'event', eventId } : { scope: 'island' }),
    });
  };
  const remove = async () => {
    if (!forget || !pending || pending.workspaceId !== view.workspaceId) return;
    setSaving(true);
    try {
      const result = await forget(pending);
      if (!result.ok) {
        setError(deleteErrors[result.code ?? ''] ?? '未能删除，请刷新后重试。');
        return;
      }
      setPending(undefined);
    } catch {
      setError('未能删除，请刷新后重试。');
    } finally {
      setSaving(false);
    }
  };
  const title = pending?.scope === 'island' ? '清空本岛经历' : '删除这条经历';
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
      {recent.length === 0 && <p className="quiet">还没有共同经历。</p>}
      {(showAll ? recent : recent.slice(0, 3)).map((event) => (
        <div key={event.eventId} className="life-memory">
          <time dateTime={new Date(event.occurredAt).toISOString()}>
            {time.format(event.occurredAt)}
          </time>
          <p>
            {event.partnerIds.map(name).join('、')} · {lifeEventLabels[event.kind]}
          </p>
          {event.dialogue?.lines.map((line) => (
            <p key={line.partnerId} className="life-dialogue-line">
              <strong>{name(line.partnerId)}</strong> {line.text}
            </p>
          ))}
          {event.dialogue?.summary && <p className="quiet">{event.dialogue.summary}</p>}
          {forget && (
            <button
              type="button"
              className="text-button"
              disabled={saving || view.degraded}
              onClick={() => confirm(event.eventId)}
            >
              删除这条经历
            </button>
          )}
        </div>
      ))}
      {recent.length > 3 && (
        <button type="button" onClick={() => setShowAll(!showAll)}>
          {showAll ? '收起较早经历' : `查看全部 ${recent.length} 条经历`}
        </button>
      )}
      {appointments.length > 0 && (
        <>
          <h4>今日约定</h4>
          {appointments.map((appointment) => (
            <p key={appointment.id}>
              {appointment.partnerIds.map(name).join('、')} · {time.format(appointment.dueAtMs)}{' '}
              再聚茶席
            </p>
          ))}
        </>
      )}
      {forget && (
        <button type="button" disabled={saving || view.degraded} onClick={() => confirm()}>
          清空本岛经历
        </button>
      )}
      {pending?.workspaceId === view.workspaceId && (
        <Modal
          title={title}
          onClose={() => {
            if (!saving) setPending(undefined);
          }}
        >
          <p>
            {pending.scope === 'island'
              ? '删除本岛保存的全部共同经历与约定。'
              : '删除这次共同经历及其生成的对话。'}
          </p>
          <p className="quiet">已使用的生活调用额度和费用记录继续保留。</p>
          {error && (
            <p className="error-text" role="alert">
              {error}
            </p>
          )}
          <div className="button-row">
            <button type="button" disabled={saving} onClick={() => setPending(undefined)}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={saving}
              onClick={() => void remove()}
            >
              确认删除
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
