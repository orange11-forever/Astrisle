import { useState } from 'react';
import {
  findArtifactVersion,
  type ProjectSnapshot,
  type PeerConsultation,
} from '@astrisle/contracts';

const eventLabels: Record<string, string> = {
  commission_created: '已创建委托',
  plan_created: '任务计划已就绪',
  plan_rejected: '计划需要修正',
  plan_adjustment_proposed: '已提出计划调整',
  plan_adjustment_applied: '计划调整已生效',
  plan_adjustment_rejected: '计划调整已拒绝',
  plan_adjustment_expired: '计划调整已失效',
  plan_adjustment_failed: '计划调整未能生成',
  lead_output_missing: '负责人尚缺已复核的成果',
  provider_required: '等待配置模型',
  model_step: '已发起模型调用',
  task_started: '伙伴开始工作',
  task_waiting: '任务正在等待',
  task_stopped: '任务已停止',
  task_failed: '任务执行失败',
  task_inputs: '已锁定输入版本',
  task_completed: '伙伴已提交任务结果',
  tool_started: '开始调用工具',
  tool_finished: '已收到工具回执',
  tool_outcome_unknown: '工具结果待核查',
  input_requested: '需要你的回复',
  request_answered: '已收到回复',
  artifact_available: '已发布成果版本',
  artifact_reused: '已沿用上游成果版本',
  review_gate_restored: '已恢复待执行任务的上游依赖',
  review_submitted: '已提交复核意见',
  rework_created: '已创建返工任务',
  dependent_requeued: '上游已返工，下游任务重新排队',
  delivery_ready: '成果等待验收',
  artifacts_accepted: '已接受所选成果',
  requirements_revised: '已修订委托目标',
  commission_pause: '已请求暂停',
  commission_resume: '已请求继续',
  commission_cancel: '已请求取消',
  commission_cancelled: '委托已取消',
  budget_paused: '已达到运行预算',
  budget_updated: '已调整运行预算',
  recovery: '重启后已暂停',
  runtime_error: '运行发生错误',
  runtime_closing: '运行时正在关闭',
  writeback_result: '写回或恢复已返回结果',
  writeback_inspected: '已核查写回记录',
  peer_asked: '已发起伙伴求助',
  peer_answered: '已收到伙伴答复',
  peer_adopted: '已采纳伙伴意见',
  peer_declined: '未采纳伙伴意见',
  peer_expired: '咨询依据已过期',
  peer_unavailable: '伙伴暂无法答复',
  peer_stale: '咨询请求已失效',
  peer_cancelled: '咨询已取消',
  peer_timeout: '咨询已超时',
};

const consultationLabels: Record<PeerConsultation['status'], string> = {
  pending: '等待答复',
  answered: '已答复',
  unavailable: '暂不可用',
  stale: '依据已过期',
  cancelled: '已取消',
  timeout: '已超时',
  adopted: '已采纳',
  declined: '未采纳',
  expired: '依据已过期',
};

function PeerActivity({
  snapshot,
  characterName,
  onTask,
  onVersion,
}: {
  snapshot: ProjectSnapshot;
  characterName: (id: string) => string;
  onTask: (id: string) => void;
  onVersion: (artifactId: string, versionId: string) => void;
}) {
  if (!snapshot.consultations?.length) return null;
  return (
    <section aria-label="伙伴求助" className="peer-activity">
      <h4>伙伴求助</h4>
      <p className="quiet">咨询意见仅供任务判断，成果须经过独立复核。</p>
      {[...snapshot.consultations].reverse().map((record) => (
        <details key={record.id} className="peer-record">
          <summary>
            <strong>{record.question}</strong>
            <span>
              {characterName(record.askerId)} → {characterName(record.partnerId)} ·{' '}
              {consultationLabels[record.status]}
            </span>
          </summary>
          {record.answer && <p>{record.answer}</p>}
          {record.citations && (
            <p className="quiet">答复所引资料 · {record.citations.join('、') || '无'}</p>
          )}
          {record.decision && (
            <p>
              <b>{record.decision.adopted ? '采纳理由' : '未采纳理由'}</b> ·{' '}
              {record.decision.reason}
            </p>
          )}
          <h5>咨询时的资料</h5>
          {record.evidence.map((evidence) => {
            const artifact =
              evidence.ref.kind === 'version'
                ? findArtifactVersion(snapshot, evidence.ref.versionId)
                : undefined;
            return (
              <div key={evidence.id} className="peer-source">
                <p>
                  <b>{evidence.id}</b> ·{' '}
                  {evidence.ref.kind === 'read'
                    ? (evidence.relativePath ?? '文件读取回执')
                    : '成果版本'}
                </p>
                {artifact && evidence.ref.kind === 'version' && (
                  <button type="button" onClick={() => onVersion(artifact.id, artifact.versionId)}>
                    查看固定版本 · {artifact.name}
                  </button>
                )}
                <p className="quiet">
                  {evidence.ref.kind === 'version'
                    ? `版本 ${evidence.ref.versionId}`
                    : `回执 ${evidence.ref.evidenceId}`}
                </p>
                <pre>{evidence.excerpt}</pre>
                <p className="quiet peer-hash">SHA-256 {evidence.sha256}</p>
              </div>
            );
          })}
          <button type="button" onClick={() => onTask(record.taskId)}>
            查看提问任务
          </button>
        </details>
      ))}
    </section>
  );
}

const timestamp = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function CommissionActivity({
  snapshot,
  characterName,
  onTask,
  onVersion,
}: {
  snapshot: ProjectSnapshot;
  characterName: (id: string) => string;
  onTask: (id: string) => void;
  onVersion: (artifactId: string, versionId: string) => void;
}) {
  const [limit, setLimit] = useState(4);
  const events = snapshot.events.slice(-limit).reverse();
  return (
    <section aria-label="委托动态" className="commission-activity">
      <h4>委托动态</h4>
      <PeerActivity
        snapshot={snapshot}
        characterName={characterName}
        onTask={onTask}
        onVersion={onVersion}
      />
      {events.length === 0 && <p className="quiet">还没有运行记录。</p>}
      <ol>
        {events.map((event) => {
          const task = event.taskId && snapshot.tasks.find((item) => item.id === event.taskId);
          const date = Date.parse(event.createdAt);
          return (
            <li key={event.id}>
              <details>
                <summary>
                  <strong>{eventLabels[event.type] ?? event.type}</strong>
                  <span>
                    {event.agentId && <>{characterName(event.agentId)} · </>}
                    {Number.isFinite(date) && (
                      <time dateTime={event.createdAt}>{timestamp.format(date)}</time>
                    )}
                  </span>
                </summary>
                <p>{event.message}</p>
                {task && (
                  <button type="button" onClick={() => onTask(task.id)}>
                    查看任务 · {task.title}
                  </button>
                )}
              </details>
            </li>
          );
        })}
      </ol>
      {events.length < snapshot.events.length && (
        <button type="button" onClick={() => setLimit((count) => count + 20)}>
          查看更早动态
        </button>
      )}
    </section>
  );
}
