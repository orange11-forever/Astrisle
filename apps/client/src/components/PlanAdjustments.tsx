import { Check, ShieldCheck, X } from 'lucide-react';
import type {
  PlanAdjustment,
  PlanTaskChange,
  PlanTaskState,
  ProjectSnapshot,
  UserRequest,
} from '@astrisle/contracts';
import { Status } from './StudioPrimitives';

type AdjustmentContext = {
  snapshot: ProjectSnapshot;
  characterName: (id: string) => string;
};

export function planAdjustmentStatus(adjustment: PlanAdjustment): string {
  switch (adjustment.status) {
    case 'proposed':
      return '等待审批';
    case 'applied':
      return adjustment.requestId ? '已批准并生效' : '自动生效';
    case 'rejected':
      return '已拒绝';
    case 'expired':
      return '已失效';
  }
}

function taskName(snapshot: ProjectSnapshot, id: string): string {
  return snapshot.tasks.find((task) => task.id === id)?.title ?? id;
}

function dependencyLabels(snapshot: ProjectSnapshot, dependencies: PlanTaskState['dependencies']) {
  return (
    dependencies
      .map(
        ({ taskId, when }) =>
          `${taskName(snapshot, taskId)} · ${when === 'artifact_available' ? '成果可用' : '任务通过'}`,
      )
      .join('\n') || '无前置任务'
  );
}

function TaskDiff({
  snapshot,
  characterName,
  change,
}: AdjustmentContext & { change: PlanTaskChange }) {
  const { before, after } = change;
  const dependencyKeys = (dependencies: PlanTaskState['dependencies']) =>
    dependencies
      .map(({ taskId, when }) => `${taskId}:${when}`)
      .sort()
      .join('\n');
  const fields = [
    {
      label: '负责人',
      from: characterName(before.agentId),
      to: characterName(after.agentId),
      changed: before.agentId !== after.agentId,
    },
    {
      label: '任务名称',
      from: before.title,
      to: after.title,
      changed: before.title !== after.title,
    },
    {
      label: '任务说明',
      from: before.description,
      to: after.description,
      changed: before.description !== after.description,
    },
    {
      label: '前置依赖',
      from: dependencyLabels(snapshot, before.dependencies),
      to: dependencyLabels(snapshot, after.dependencies),
      changed: dependencyKeys(before.dependencies) !== dependencyKeys(after.dependencies),
    },
  ].filter((field) => field.changed);

  return (
    <section className="plan-task-diff" aria-label={`任务调整 · ${before.title}`}>
      <h5>{before.title}</h5>
      <dl>
        {fields.map((field) => (
          <div key={field.label}>
            <dt>{field.label}</dt>
            <dd className="plan-diff-values">
              <div className="plan-diff-before">
                <small>调整前</small>
                <span>{field.from || '无'}</span>
              </div>
              <div className="plan-diff-after">
                <small>调整后</small>
                <span>{field.to || '无'}</span>
              </div>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function AdjustmentSources({
  snapshot,
  characterName,
  adjustment,
}: AdjustmentContext & { adjustment: PlanAdjustment }) {
  if (!adjustment.evidenceIds.length && !adjustment.consultationIds.length) return null;
  return (
    <div className="plan-adjustment-sources">
      <h5>调整依据</h5>
      {adjustment.evidenceIds.map((id) => {
        const evidence = snapshot.evidence.find((item) => item.id === id);
        return (
          <details key={id} className="plan-adjustment-source">
            <summary>
              <span>{evidence?.summary ?? '检查记录暂不可用'}</span>
            </summary>
            <p className="quiet code-text">{id}</p>
            {evidence && <Status value={evidence.status} />}
            {evidence?.readProof && (
              <>
                <p className="quiet">{evidence.readProof.relativePath}</p>
                <p className="quiet code-text">SHA-256 {evidence.readProof.sha256}</p>
              </>
            )}
          </details>
        );
      })}
      {adjustment.consultationIds.map((id) => {
        const consultation = snapshot.consultations?.find((item) => item.id === id);
        return (
          <details key={id} className="plan-adjustment-source">
            <summary>
              <span>{consultation?.question ?? '伙伴求助记录暂不可用'}</span>
            </summary>
            <p className="quiet code-text">{id}</p>
            {consultation && (
              <p>
                {characterName(consultation.askerId)} → {characterName(consultation.partnerId)}
              </p>
            )}
            {consultation?.decision && <p className="quiet">{consultation.decision.reason}</p>}
          </details>
        );
      })}
    </div>
  );
}

function AdjustmentDetails({
  snapshot,
  characterName,
  adjustment,
}: AdjustmentContext & { adjustment: PlanAdjustment }) {
  return (
    <div className="plan-adjustment-details">
      <p className="quiet">
        委托修订 {adjustment.revision} · 基于计划版本 {adjustment.planRevision}
      </p>
      <dl className="plan-adjustment-facts">
        <dt>发起伙伴</dt>
        <dd>{characterName(adjustment.requesterId)}</dd>
        <dt>发起任务</dt>
        <dd>{taskName(snapshot, adjustment.taskId)}</dd>
        <dt>提案人</dt>
        <dd>
          {adjustment.proposer.kind === 'lead'
            ? `负责人 · ${characterName(adjustment.proposer.agentId)}`
            : '自动规划器'}
        </dd>
        <dt>发起原因</dt>
        <dd>{adjustment.reason}</dd>
        <dt>调整理由</dt>
        <dd>{adjustment.rationale}</dd>
      </dl>
      <h5>后续任务变更（{adjustment.changes.length} 项）</h5>
      {adjustment.changes.map((change) => (
        <TaskDiff
          key={change.taskId}
          snapshot={snapshot}
          characterName={characterName}
          change={change}
        />
      ))}
      <AdjustmentSources
        snapshot={snapshot}
        characterName={characterName}
        adjustment={adjustment}
      />
      {adjustment.decidedAt && (
        <p className="quiet">
          处理时间 ·{' '}
          <time dateTime={adjustment.decidedAt}>
            {new Date(adjustment.decidedAt).toLocaleString('zh-CN')}
          </time>
        </p>
      )}
      {adjustment.decision && <p className="plan-adjustment-decision">{adjustment.decision}</p>}
    </div>
  );
}

export function PlanAdjustmentHistory({
  snapshot,
  characterName,
  onOpenRequests,
}: AdjustmentContext & { onOpenRequests: () => void }) {
  if (!snapshot.planAdjustments && snapshot.commission.planRevision === undefined) return null;
  const adjustments = [...(snapshot.planAdjustments ?? [])].reverse();
  return (
    <section className="plan-adjustment-history" aria-label="计划调整记录">
      <div className="plan-adjustment-heading">
        <h4>计划调整记录</h4>
        <span className="revision">计划版本 {snapshot.commission.planRevision ?? 0}</span>
      </div>
      {adjustments.length === 0 && <p className="quiet">尚无计划调整。</p>}
      {adjustments.map((adjustment, index) => (
        <details
          className="plan-adjustment-entry"
          id={`plan-${adjustment.id}`}
          key={adjustment.id}
          open={index === 0}
        >
          <summary>
            <span className="plan-adjustment-entry-title">
              <strong>{taskName(snapshot, adjustment.taskId)}</strong>
              <small>
                <time dateTime={adjustment.createdAt}>
                  {new Date(adjustment.createdAt).toLocaleString('zh-CN')}
                </time>
                {' · '}
                {adjustment.changes.length} 项任务
              </small>
            </span>
            <span className={`plan-adjustment-status is-${adjustment.status}`}>
              {planAdjustmentStatus(adjustment)}
            </span>
          </summary>
          <AdjustmentDetails
            snapshot={snapshot}
            characterName={characterName}
            adjustment={adjustment}
          />
          {adjustment.status === 'proposed' && adjustment.requestId && (
            <button type="button" onClick={onOpenRequests}>
              前往审批
            </button>
          )}
        </details>
      ))}
    </section>
  );
}

export function PlanAdjustmentRequest({
  snapshot,
  characterName,
  request,
  busy,
  onAnswer,
}: AdjustmentContext & {
  request: UserRequest;
  busy: boolean;
  onAnswer: (answer: string, approve: boolean) => void;
}) {
  const adjustment = snapshot.planAdjustments?.find(
    (item) =>
      item.id === request.planAdjustmentId &&
      item.requestId === request.id &&
      item.commissionId === snapshot.commission.id &&
      item.status === 'proposed',
  );
  if (!adjustment) {
    return (
      <section className="request">
        <h3>计划调整审批</h3>
        <p role="status">调整记录暂不可用，等待同步后即可处理。</p>
      </section>
    );
  }
  return (
    <form
      className="request plan-adjustment-request"
      aria-label="审批计划调整"
      onSubmit={(event) => {
        event.preventDefault();
        const choice = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
        if (choice !== 'approve' && choice !== 'reject') return;
        const answer = String(new FormData(event.currentTarget).get('answer') || '');
        onAnswer(answer, choice === 'approve');
      }}
    >
      <span className="request-type">
        <ShieldCheck size={16} aria-hidden="true" /> 等待审批
      </span>
      <h3>计划调整审批</h3>
      <AdjustmentDetails
        snapshot={snapshot}
        characterName={characterName}
        adjustment={adjustment}
      />
      <label htmlFor={`answer-${request.id}`}>审批说明（可选）</label>
      <textarea id={`answer-${request.id}`} name="answer" rows={3} disabled={busy} />
      <div className="button-row">
        <button type="submit" value="approve" className="primary" disabled={busy}>
          <Check size={15} aria-hidden="true" /> 批准计划调整
        </button>
        <button type="submit" value="reject" disabled={busy}>
          <X size={15} aria-hidden="true" /> 拒绝计划调整
        </button>
      </div>
    </form>
  );
}
