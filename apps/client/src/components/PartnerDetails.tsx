import { useEffect, useRef } from 'react';
import { MessageCircle, Plus } from 'lucide-react';
import type { Task } from '@astrisle/contracts';
import { Status } from './StudioPrimitives';

export function PartnerDetails({
  name,
  canAssign,
  canAsk,
  assignmentHint,
  workingElsewhere,
  task,
  activity,
  onAssign,
  onAsk,
}: {
  name: string;
  canAssign: boolean;
  canAsk: boolean;
  assignmentHint?: string;
  workingElsewhere?: boolean;
  task?: Task;
  activity?: string;
  onAssign: () => void;
  onAsk: () => void;
}) {
  const card = useRef<HTMLElement>(null);
  const assign = useRef<HTMLButtonElement>(null);
  const ask = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const target = assign.current?.disabled
      ? ask.current?.disabled
        ? card.current
        : ask.current
      : assign.current;
    target?.focus({ preventScroll: true });
  }, [name]);

  return (
    <section className="panel-card partner-details" ref={card} tabIndex={-1}>
      <div className="partner-details-identity">
        <span className="partner-small custom-partner" aria-hidden="true">
          {[...name][0]}
        </span>
        <h3>{name}</h3>
      </div>
      {workingElsewhere ? (
        <p className="quiet">在其他岛工作</p>
      ) : task ? (
        <div className="partner-details-work">
          <Status value={task.status} />
          <p>{task.title}</p>
        </div>
      ) : (
        <p className="quiet">{activity ? `选中时活动 · ${activity}` : '暂未显示当前任务'}</p>
      )}
      <div className="partner-details-actions">
        <button
          ref={assign}
          className="primary"
          type="button"
          onClick={onAssign}
          disabled={!canAssign}
        >
          <Plus size={15} aria-hidden="true" />
          交给她做
        </button>
        <button ref={ask} type="button" onClick={onAsk} disabled={!canAsk}>
          <MessageCircle size={15} aria-hidden="true" />
          询问当前工作
        </button>
      </div>
      {!canAssign && <p className="quiet">{assignmentHint ?? '当前无法指派这位伙伴。'}</p>}
      {!canAsk && <p className="quiet">选择她参与的委托后，即可询问工作记录。</p>}
    </section>
  );
}
