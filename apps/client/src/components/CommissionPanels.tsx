import { memo, useMemo } from 'react';
import {
  ArrowDownToLine,
  ArrowRight,
  Check,
  ChevronRight,
  CircleHelp,
  MessageCircle,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
} from 'lucide-react';
import type {
  ApplyPreview,
  Artifact,
  CommandResult,
  HostAPI,
  ProjectNoteSource,
  ProjectSnapshot,
  ProviderSettings,
} from '@astrisle/contracts';
import { ArtifactReview } from '../ArtifactReview';
import { BudgetPanel } from '../BudgetPanel';
import { partnerLabel } from '../partner-label';
import { CommissionActivity } from '../CommissionActivity';
import { GitDeliveryPanel } from '../GitDeliveryPanel';
import { WritebackHistory } from '../WritebackHistory';
import { Empty, Status } from './StudioPrimitives';
import { ProjectNotes } from './ProjectNotes';
import { evidenceKindLabel, parseEvidenceDetail, taskKindLabel } from './evidence-format';
import {
  PlanAdjustmentHistory,
  PlanAdjustmentRequest,
  planAdjustmentStatus,
} from './PlanAdjustments';

type RunAction = (
  action: () => Promise<CommandResult | unknown>,
  success?: string,
) => Promise<unknown>;

export const GoalPanel = memo(function GoalPanel({
  snapshot,
  commissionId,
  busy,
  host,
  provider,
  onOpenNoteSource,
  characterName,
  onOpenTask,
  onOpenVersion,
  onOpenRequests,
  run,
}: {
  snapshot: ProjectSnapshot;
  commissionId: string;
  busy: boolean;
  host: Window['astrisle'];
  provider?: ProviderSettings;
  onOpenNoteSource: (source: ProjectNoteSource) => void;
  characterName: (id: string) => string;
  onOpenTask: (taskId: string) => void;
  onOpenVersion: (artifactId: string, versionId: string) => void;
  onOpenRequests: () => void;
  run: RunAction;
}) {
  const passedCount = snapshot.tasks.filter((t) => t.status === 'passed').length;
  const totalCount = snapshot.tasks.length;
  const progressPercent = totalCount > 0 ? Math.round((passedCount / totalCount) * 100) : 0;
  return (
    <>
      <div className="goal-summary">
        <Status value={snapshot.commission.status} />
        <h3>{snapshot.commission.title}</h3>
        {snapshot.commission.leadAgentId && (
          <p>负责人 · {characterName(snapshot.commission.leadAgentId)}</p>
        )}
        <p>{snapshot.commission.goal}</p>
        {snapshot.commission.leadAgentId &&
          snapshot.commission.status === 'paused' &&
          snapshot.events.some(
            (e) => e.type === 'lead_output_missing' && e.message === snapshot.commission.summary,
          ) && (
            <p role="status" className="error-text">
              {snapshot.commission.summary}
            </p>
          )}
        {totalCount > 0 && (
          <div className="goal-progress">
            <div className="goal-progress-meta">
              <span>整体进度</span>
              <span>
                {passedCount} / {totalCount} 项完成（{progressPercent}%）
              </span>
            </div>
            <div className="progress-track" aria-hidden="true">
              <span style={{ width: `${progressPercent}%` }} />
            </div>
          </div>
        )}
      </div>
      <ProjectNotes
        key={`${commissionId}:${snapshot.commission.revision}`}
        commission={snapshot.commission}
        host={host}
        provider={provider}
        onOpenSource={onOpenNoteSource}
      />
      <PlanAdjustmentHistory
        snapshot={snapshot}
        characterName={characterName}
        onOpenRequests={onOpenRequests}
      />
      <CommissionActivity
        key={commissionId}
        snapshot={snapshot}
        characterName={characterName}
        onTask={onOpenTask}
        onVersion={onOpenVersion}
      />
      <h4>验收条件</h4>
      <ul className="criteria">
        {snapshot.commission.criteria.map((c) => (
          <li key={c.id}>
            <span className="criterion-circle" />
            {c.description}
          </li>
        ))}
      </ul>
      <h4>工作边界</h4>
      <dl className="facts">
        <dt>工作副本</dt>
        <dd>{snapshot.workspace.workPath}</dd>
        <dt>可读目录</dt>
        <dd>{snapshot.commission.scope.readRoots.join('\n') || '无'}</dd>
        <dt>可写目录</dt>
        <dd>{snapshot.commission.scope.writeRoots.join('\n') || '无'}</dd>
        <dt>运行命令</dt>
        <dd>{snapshot.commission.scope.allowProcess ? '允许' : '不允许'}</dd>
        <dt>网络访问</dt>
        <dd>{snapshot.commission.scope.allowNetwork ? '允许' : '不允许'}</dd>
        {snapshot.commission.scope.allowNetwork && (
          <>
            <dt>网页来源域名</dt>
            <dd>{snapshot.commission.scope.allowedHosts.join('\n') || '无'}</dd>
            <dt>SearXNG 搜索</dt>
            <dd>{snapshot.commission.scope.searchEndpoint || '未配置'}</dd>
            <dt>Microsoft Learn MCP</dt>
            <dd>{snapshot.commission.scope.microsoftLearnMcp ? '允许只读检索' : '未授权'}</dd>
          </>
        )}
      </dl>
      <BudgetPanel
        key={commissionId}
        commission={snapshot.commission}
        reworks={snapshot.events.filter((event) => event.type === 'rework_created').length}
        busy={busy}
        onSave={(budget, revision) => run(() => host!.updateBudget(commissionId, budget, revision))}
      />
      <div className="button-row">
        {snapshot.commission.status === 'paused' ? (
          <button disabled={busy} onClick={() => run(() => host!.control(commissionId, 'resume'))}>
            <Play size={15} />
            继续
          </button>
        ) : (
          <button
            disabled={busy || snapshot.commission.status !== 'active'}
            onClick={() => run(() => host!.control(commissionId, 'pause'))}
          >
            <Pause size={15} />
            暂停
          </button>
        )}
        <button
          disabled={busy || ['accepted', 'cancelled'].includes(snapshot.commission.status)}
          onClick={() => run(() => host!.control(commissionId, 'cancel'))}
        >
          <Square size={13} />
          取消
        </button>
      </div>
      <form
        className="revision-form"
        onSubmit={(e) => {
          e.preventDefault();
          const f = e.currentTarget;
          const instruction = String(new FormData(f).get('instruction'));
          if (instruction.trim())
            run(() => host!.revise(commissionId, instruction, snapshot.commission.revision)).then(
              (result) => {
                if (result) f.reset();
              },
            );
        }}
      >
        <label htmlFor="revise">补充或调整目标</label>
        <textarea
          id="revise"
          name="instruction"
          placeholder="告诉伙伴需要保留什么、调整什么…"
          required
          rows={3}
        />
        <button type="submit" disabled={busy}>
          <RotateCcw size={14} />
          提交修订
        </button>
      </form>
    </>
  );
});

export const TasksPanel = memo(function TasksPanel({
  snapshot,
  commissionPartners,
  taskId,
  characterName,
  onSelectTask,
  onOpenDialogue,
  onOpenEvidence,
}: {
  snapshot: ProjectSnapshot;
  commissionPartners: ProjectSnapshot['agents'];
  taskId: string;
  characterName: (id: string) => string;
  onSelectTask: (id: string) => void;
  onOpenDialogue: (partnerId: string) => void;
  onOpenEvidence: () => void;
}) {
  return (
    <>
      {commissionPartners.length > 0 && (
        <div className="dialogue-entries" role="group" aria-label="委托伙伴">
          {commissionPartners.map(({ id }) => {
            const name = characterName(id);
            return (
              <button
                className="dialogue-entry"
                key={id}
                type="button"
                aria-label={`与${name}对话`}
                onClick={() => onOpenDialogue(id)}
              >
                <span className="dialogue-entry-identity">
                  <span
                    className={`partner-small ${id === 'mori' || id === 'luma' ? id : 'custom-partner'}`}
                    aria-hidden="true"
                  >
                    {[...name][0]}
                  </span>
                  <span>{name}</span>
                </span>
                <MessageCircle size={15} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      )}
      {snapshot.tasks.length === 0 ? (
        <Empty title="还没有任务">计划生成后可查看每项任务的进度。</Empty>
      ) : (
        <div className="task-list">
          {snapshot.tasks.map((t) => {
            const isSelected = taskId === t.id;
            return (
              <div className={`task-card ${isSelected ? 'selected' : ''}`} key={t.id}>
                <button
                  type="button"
                  className={`task-row ${isSelected ? 'selected' : ''}`}
                  aria-expanded={isSelected}
                  onClick={() => onSelectTask(isSelected ? '' : t.id)}
                >
                  <span
                    className={`partner-small ${t.agentId === 'mori' || t.agentId === 'luma' ? t.agentId : 'custom-partner'}`}
                  >
                    {[...characterName(t.agentId)][0]}
                  </span>
                  <span>
                    <b>{t.title}</b>
                    <small>
                      {characterName(t.agentId)} · {taskKindLabel(t.kind)}
                    </small>
                    <Status value={t.status} />
                  </span>
                  <ChevronRight className="task-row-chevron" size={15} aria-hidden="true" />
                </button>
                {isSelected && (
                  <section className="task-detail" id="focused-task-detail" tabIndex={-1}>
                    <h3>{t.title}</h3>
                    <p>{t.description}</p>
                    <h4>当前步骤</h4>
                    <p>{t.step || '尚未开始'}</p>
                    {t.error && <p className="error-text">{t.error}</p>}
                    <h4>依赖</h4>
                    <p>
                      {t.dependencies
                        .map((id) => snapshot.tasks.find((item) => item.id === id)?.title || id)
                        .join('、') || '无前置任务'}
                    </p>
                    <h4>使用的版本</h4>
                    <p className="code-text">{t.inputVersions.join('\n') || '无'}</p>
                    <button type="button" onClick={onOpenEvidence}>
                      查看检查记录
                      <ArrowRight size={14} aria-hidden="true" />
                    </button>
                  </section>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
});

export const RequestsPanel = memo(function RequestsPanel({
  snapshot,
  openRequests,
  busy,
  host,
  characterName,
  run,
  onOpenArtifacts,
}: {
  snapshot: ProjectSnapshot;
  openRequests: ProjectSnapshot['requests'];
  busy: boolean;
  host: Window['astrisle'];
  characterName: (id: string) => string;
  run: RunAction;
  onOpenArtifacts: () => void;
}) {
  return (
    <>
      {openRequests.length === 0 ? (
        <Empty title="暂时不需要回复">
          遇到信息缺口或需要授权的操作时，伙伴会把具体问题放在这里。
        </Empty>
      ) : (
        openRequests.map((r) =>
          r.purpose === 'plan_adjustment' ? (
            <PlanAdjustmentRequest
              key={r.id}
              snapshot={snapshot}
              characterName={characterName}
              request={r}
              busy={busy}
              onAnswer={(answer, approve) => void run(() => host!.answer(r.id, answer, approve))}
            />
          ) : r.purpose === 'git_delivery' ? (
            <section className="request" key={r.id}>
              <h3>{r.title}</h3>
              <p>{r.detail}</p>
              <div className="button-row">
                <button type="button" onClick={onOpenArtifacts}>
                  查看 Git 交付
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(() => host!.answer(r.id, '暂缓推送', false))}
                >
                  暂缓推送
                </button>
              </div>
            </section>
          ) : (
            <form
              className="request"
              key={r.id}
              onSubmit={(e) => {
                e.preventDefault();
                const answer = String(new FormData(e.currentTarget).get('answer') || '');
                run(() => host!.answer(r.id, answer, r.kind === 'approval' ? true : undefined));
              }}
            >
              <span className="request-type">
                {r.kind === 'approval' ? <ShieldCheck size={16} /> : <CircleHelp size={16} />}{' '}
                {r.kind === 'approval' ? '等待你授权' : '等待你补充'}
              </span>
              <h3>{r.title}</h3>
              <p className="preserve">{r.detail}</p>
              {r.title === 'Review proposed plan' && snapshot.commission.leadAgentId && (
                <section aria-label="点名分工">
                  <h4>负责人 · {partnerLabel(snapshot.commission.leadAgentId, snapshot.agents)}</h4>
                  <p className="quiet">按提交时选定的负责人分工，优先于目标中的文字指派。</p>
                  <ul className="criteria">
                    {snapshot.tasks
                      .filter((task) => task.status !== 'cancelled')
                      .map((task) => (
                        <li key={task.id}>
                          <span>
                            {partnerLabel(task.agentId, snapshot.agents)} ·{' '}
                            {taskKindLabel(task.kind)} · {task.title}
                          </span>
                        </li>
                      ))}
                  </ul>
                </section>
              )}
              <label htmlFor={`answer-${r.id}`}>
                {r.kind === 'approval' ? '授权说明（可选）' : '你的回复'}
              </label>
              <textarea
                id={`answer-${r.id}`}
                name="answer"
                rows={3}
                required={r.kind === 'input'}
              />
              <div className="button-row">
                <button type="submit" className="primary" disabled={busy}>
                  {r.kind === 'approval' ? '批准此项操作' : '发送回复'}
                </button>
                {r.kind === 'approval' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => run(() => host!.answer(r.id, '用户拒绝授权', false))}
                  >
                    拒绝
                  </button>
                )}
              </div>
            </form>
          ),
        )
      )}
      {snapshot.requests.filter((r) => r.status !== 'open').length > 0 && (
        <details>
          <summary>已处理的回复</summary>
          {snapshot.requests
            .filter((r) => r.status !== 'open')
            .map((r) => {
              const adjustment =
                r.purpose === 'plan_adjustment'
                  ? snapshot.planAdjustments?.find((item) => item.id === r.planAdjustmentId)
                  : undefined;
              return (
                <p key={r.id}>
                  {r.purpose === 'plan_adjustment' ? '计划调整审批' : r.title} ·{' '}
                  {adjustment
                    ? planAdjustmentStatus(adjustment)
                    : r.status === 'rejected'
                      ? '已拒绝'
                      : '已回复'}
                </p>
              );
            })}
        </details>
      )}
    </>
  );
});

export const EvidencePanel = memo(function EvidencePanel({
  evidence,
}: {
  evidence: ProjectSnapshot['evidence'];
}) {
  return (
    <>
      {evidence.length === 0 ? (
        <Empty title="还没有检查记录">实际检查完成后，结果和完整输出会保存在这里。</Empty>
      ) : (
        evidence.map((e) => {
          const structured = parseEvidenceDetail(e.detail);
          return (
            <details className="evidence" key={e.id} id={`evidence-${e.id}`}>
              <summary>
                <span>
                  <b>{e.summary}</b>
                  <small>
                    {evidenceKindLabel(e.kind)} ·{' '}
                    {new Date(e.createdAt).toLocaleTimeString('zh-CN')}
                  </small>
                </span>
                <Status value={e.status} />
              </summary>
              {structured ? (
                <>
                  <div className="evidence-summary">
                    {structured.fields.length > 0 && (
                      <dl className="evidence-summary-fields">
                        {structured.fields.map((field) => (
                          <div
                            key={`${field.label}:${field.value}`}
                            style={{ display: 'contents' }}
                          >
                            <dt>{field.label}</dt>
                            <dd>{field.value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    {structured.preview && (
                      <p className="evidence-summary-preview">{structured.preview}</p>
                    )}
                  </div>
                  <details className="evidence-raw">
                    <summary>查看原始详情</summary>
                    <pre>{e.detail}</pre>
                  </details>
                </>
              ) : (
                <pre>{e.detail}</pre>
              )}
              {e.artifactVersionIds.length > 0 && (
                <p className="code-text">{e.artifactVersionIds.join('\n')}</p>
              )}
            </details>
          );
        })
      )}
    </>
  );
});

export const ArtifactsPanel = memo(function ArtifactsPanel({
  snapshot,
  commissionId,
  artifactFamilies,
  accepted,
  busy,
  host,
  characterName,
  onSelectArtifact,
  onClearAccepted,
  onPreviewArtifact,
  onOpenTask,
  onApplyPreview,
  requestArtifactRework,
  run,
}: {
  snapshot: ProjectSnapshot;
  commissionId: string;
  artifactFamilies: Artifact[][];
  accepted: string[];
  busy: boolean;
  host: Window['astrisle'];
  characterName: (id: string) => string;
  onSelectArtifact: (id: string, checked: boolean) => void;
  onClearAccepted: () => void;
  onPreviewArtifact: (id: string) => void;
  onOpenTask: (taskId: string) => void;
  onApplyPreview: (preview: ApplyPreview) => void;
  requestArtifactRework: HostAPI['requestArtifactRework'];
  run: RunAction;
}) {
  const currentArtifacts = useMemo(
    () => snapshot.artifacts.filter((a) => a.validity === 'current'),
    [snapshot.artifacts],
  );
  const selectableArtifactIds = useMemo(
    () =>
      new Set(
        currentArtifacts
          .filter(
            (artifact) =>
              !snapshot.commission.acceptedArtifactIds.includes(artifact.id) &&
              snapshot.evidence.some(
                (evidence) =>
                  evidence.kind === 'review' &&
                  evidence.status === 'passed' &&
                  evidence.artifactVersionIds.includes(artifact.versionId),
              ),
          )
          .map((artifact) => artifact.id),
      ),
    [currentArtifacts, snapshot.commission.acceptedArtifactIds, snapshot.evidence],
  );
  const selectedArtifactIds = useMemo(
    () => new Set(accepted.filter((id) => selectableArtifactIds.has(id))),
    [accepted, selectableArtifactIds],
  );
  return (
    <>
      {snapshot.artifacts.length === 0 ? (
        <Empty title="暂无成果">文件提交后可在这里预览、验收和导出。</Empty>
      ) : (
        <ArtifactReview
          key={snapshot.commission.id}
          snapshot={snapshot}
          characterName={characterName}
          families={artifactFamilies}
          busy={busy}
          selectable={selectableArtifactIds}
          selected={selectedArtifactIds}
          onSelect={onSelectArtifact}
          onPreview={onPreviewArtifact}
          onTask={onOpenTask}
          compare={(input) => host!.compareArtifacts(input)}
          submitRework={requestArtifactRework}
        />
      )}
      {currentArtifacts.length > 0 && (
        <>
          <div className="accept-note">
            {selectableArtifactIds.size > 0
              ? '请选择已通过复核的当前版本。'
              : currentArtifacts.every((artifact) =>
                    snapshot.commission.acceptedArtifactIds.includes(artifact.id),
                  )
                ? '当前成果均已接受。'
                : '当前成果通过复核后可以接受。'}
          </div>
          <button
            className="primary wide"
            disabled={busy || selectedArtifactIds.size === 0}
            onClick={() =>
              run(() => host!.accept(commissionId, [...selectedArtifactIds])).then((result) => {
                if (result) onClearAccepted();
              })
            }
          >
            <Check size={16} />
            接受选中成果（{selectedArtifactIds.size}）
          </button>
          <div className="button-row">
            <button disabled={busy} onClick={() => run(() => host!.exportArtifacts(commissionId))}>
              <ArrowDownToLine size={15} />
              导出成果
            </button>
            <button
              disabled={busy}
              onClick={() =>
                run(
                  async () => onApplyPreview(await host!.prepareApply(commissionId)),
                  '写回预览已生成',
                )
              }
            >
              预览写回原项目
            </button>
          </div>
        </>
      )}
      {snapshot.commission.acceptedArtifactIds.length > 0 && (
        <p className="quiet">
          已接受 {snapshot.commission.acceptedArtifactIds.length} 项。接受成果不会自动写回原项目。
        </p>
      )}
      {snapshot.workspace.sourcePath &&
        snapshot.commission.status === 'accepted' &&
        host?.prepareGitDelivery &&
        host.latestGitDelivery && (
          <GitDeliveryPanel key={commissionId} host={host} commissionId={commissionId} />
        )}
      <WritebackHistory
        operations={snapshot.applyOperations ?? []}
        busy={busy}
        onInspect={(id) => {
          void run(async () => {
            await host!.inspectApply!(id);
          }, '已核查写回状态');
        }}
        onRollback={(id) => {
          void run(async () => {
            onApplyPreview(await host!.prepareRollback!(id));
          }, '恢复预览已生成');
        }}
        onBackups={(id) => {
          void run(() => host!.openApplyBackups!(id));
        }}
      />
    </>
  );
});
