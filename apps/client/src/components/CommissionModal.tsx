import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Send } from 'lucide-react';
import type {
  CharacterProfile,
  Commission,
  HostAPI,
  ProviderSettings,
  SubmitInput,
  Workspace,
} from '@astrisle/contracts';
import { isSearchEndpoint, isSourceHostname, LEARN_HOST } from '@astrisle/contracts';
import type { CommissionDraft, CommissionDraftFields } from '../hooks/useCommissionDraft';
import { sameNote, useProjectNotes } from '../hooks/useProjectNotes';
import { ProjectNotePicker } from './ProjectNotePicker';
import { partnerLabel } from '../partner-label';
import { Modal } from './StudioPrimitives';
import '../styles/commission-draft.css';

export function CommissionModal({
  workspace,
  characters,
  busy,
  activeCommission,
  host,
  provider,
  draft,
  onChange,
  onClose,
  onSettings,
  onSubmit,
  onRetry,
  onOpenCommission,
}: {
  workspace: Workspace;
  characters: CharacterProfile[];
  busy: boolean;
  activeCommission?: Commission;
  host?: HostAPI;
  provider?: ProviderSettings;
  draft: CommissionDraft;
  onChange: (patch: Partial<CommissionDraftFields>) => void;
  onClose: () => void;
  onSettings: () => void;
  onSubmit: (input: Omit<SubmitInput, 'requestId'>) => unknown;
  onRetry: () => unknown;
  onOpenCommission?: (id: string) => void;
}) {
  const { fields, status } = draft;
  const configured = !!provider?.configured;
  const [showNotes, setShowNotes] = useState(fields.projectNotes.length > 0);
  const notebook = useProjectNotes(host, workspace.id, showNotes || fields.projectNotes.length > 0);
  const available = notebook.notes?.filter((note) => note.status === 'active');
  const expired = fields.projectNotes.filter(
    (ref) => !available?.some((note) => sameNote(note, ref)),
  );
  const reloadNotes = notebook.reload;
  useEffect(() => {
    if (status === 'rejected' && fields.projectNotes.length) {
      setShowNotes(true);
      reloadNotes();
    }
  }, [status, fields.projectNotes.length, reloadNotes]);
  const unknown = status === 'unknown';
  const sending = status === 'sending';
  const locked = sending || unknown;
  const partners = characters
    .filter((profile) => profile.id !== 'user')
    .map(({ id, displayName }) => ({ id, name: displayName }));
  const invalidLead = !!fields.leadAgentId && !partners.some((p) => p.id === fields.leadAgentId);
  const canDiscoverSkills = characters.some((p) => p.id !== 'user' && p.skills?.autoDiscover);
  const [networkError, setNetworkError] = useState<'searchEndpoint' | 'hosts'>();
  const [formError, setFormError] = useState('');
  const permissions = useRef<HTMLDetailsElement>(null);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (locked || busy || activeCommission || !configured || invalidLead || expired.length) return;
    const goal = fields.goal.trim();
    const criteria = fields.criteria
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!goal) {
      setFormError('请填写工作目标。');
      e.currentTarget.querySelector<HTMLTextAreaElement>('#goal')?.focus();
      return;
    }
    if (!criteria.length || criteria.length > 100 || criteria.some((c) => c.length > 2000)) {
      setFormError('请填写 1 至 100 项验收条件，每项最多 2000 字符。');
      e.currentTarget.querySelector<HTMLTextAreaElement>('#criteria')?.focus();
      return;
    }
    const allowedHosts = fields.allowNetwork
      ? fields.hosts
          .split(',')
          .map((host) => host.trim())
          .filter(Boolean)
      : [];
    if (
      fields.allowNetwork &&
      canDiscoverSkills &&
      fields.githubSkills &&
      !allowedHosts.some((host) => host.toLowerCase() === 'api.github.com')
    )
      allowedHosts.push('api.github.com');
    const learn = fields.allowNetwork && fields.microsoftLearnMcp;
    if (learn && !allowedHosts.some((host) => host.toLowerCase() === LEARN_HOST))
      allowedHosts.push(LEARN_HOST);
    const searchEndpoint = fields.allowNetwork ? fields.searchEndpoint.trim() : '';
    let invalidField: typeof networkError;
    if (searchEndpoint && !isSearchEndpoint(searchEndpoint)) invalidField = 'searchEndpoint';
    else if (
      (searchEndpoint && !allowedHosts.length) ||
      allowedHosts.length > 100 ||
      !allowedHosts.every(isSourceHostname)
    )
      invalidField = 'hosts';
    if (invalidField) {
      setNetworkError(invalidField);
      if (permissions.current) permissions.current.open = true;
      e.currentTarget.querySelector<HTMLInputElement>(`[name="${invalidField}"]`)?.focus();
      return;
    }
    onSubmit({
      workspaceId: workspace.id,
      ...(fields.projectNotes.length ? { projectNotes: fields.projectNotes } : {}),
      goal,
      ...(fields.leadAgentId ? { leadAgentId: fields.leadAgentId } : {}),
      criteria,
      scope: {
        readRoots: [workspace.workPath],
        writeRoots: [workspace.workPath],
        allowProcess: fields.allowProcess,
        allowNetwork: fields.allowNetwork,
        allowedHosts,
        ...(learn && { microsoftLearnMcp: true }),
        ...(searchEndpoint ? { searchEndpoint } : {}),
      },
      budget: {
        maxSteps: Number(fields.steps),
        maxMinutes: Number(fields.minutes),
        maxRework: 2,
      },
      planningMode: fields.review ? 'review_first' : 'auto',
      ...(workspace.sourcePath && fields.gitDelivery ? { gitDeliveryRequested: true } : {}),
    });
  };
  return (
    <Modal title="新建委托" onClose={onClose}>
      <form onSubmit={submit} aria-busy={sending}>
        <p className="modal-intro">{workspace.name}</p>
        <fieldset className="commission-draft-fields" disabled={locked}>
          <label htmlFor="commission-lead">负责人</label>
          <select
            id="commission-lead"
            value={fields.leadAgentId ?? ''}
            aria-invalid={invalidLead}
            aria-describedby="commission-lead-hint"
            onChange={(e) => onChange({ leadAgentId: e.target.value || undefined })}
          >
            <option value="">工作室分工</option>
            {invalidLead && (
              <option value={fields.leadAgentId} disabled>
                所选伙伴已不可用
              </option>
            )}
            {partners.map((partner) => (
              <option key={partner.id} value={partner.id}>
                {partnerLabel(partner.id, partners)}
              </option>
            ))}
          </select>
          <p
            id="commission-lead-hint"
            className={invalidLead ? 'error-text' : 'field-hint'}
            role={invalidLead ? 'alert' : undefined}
          >
            {invalidLead
              ? '负责人已不在当前伙伴名单中。请选择其他伙伴或工作室分工。'
              : '选定的负责人将实际产出成果，由其他伙伴独立复核。'}
          </p>
          <label htmlFor="goal">工作目标</label>
          <textarea
            id="goal"
            name="goal"
            placeholder="例如，整理本月销售记录，生成一份带图表的报告"
            required
            rows={4}
            maxLength={32000}
            autoFocus
            value={fields.goal}
            onChange={(e) => {
              onChange({ goal: e.target.value });
              setFormError('');
            }}
          />
          <label htmlFor="criteria">验收条件（每行一项）</label>
          <textarea
            id="criteria"
            name="criteria"
            placeholder={'例如：\n说明数据来源与结论\n检查生成的文件能否正常打开'}
            rows={3}
            required
            value={fields.criteria}
            onChange={(e) => {
              onChange({ criteria: e.target.value });
              setFormError('');
            }}
          />
          {formError && (
            <p className="error-text" role="alert">
              {formError}
            </p>
          )}
          <details
            className="scope-details project-notes"
            open={showNotes}
            onToggle={(event) => setShowNotes(event.currentTarget.open)}
          >
            <summary>项目笔记（已选 {fields.projectNotes.length} 条）</summary>
            {showNotes && (
              <ProjectNotePicker
                notes={available}
                error={notebook.error}
                reload={notebook.reload}
                selected={fields.projectNotes}
                expired={expired}
                provider={provider}
                onChange={(projectNotes) => onChange({ projectNotes })}
                locked={locked}
              />
            )}
          </details>
          <details className="scope-details" ref={permissions}>
            <summary>权限与工作预算</summary>
            <p className="quiet">文件工具的读写范围限制在项目工作副本。</p>
            {workspace.sourcePath && (
              <label className="check-label">
                <input
                  name="gitDelivery"
                  type="checkbox"
                  checked={fields.gitDelivery}
                  onChange={(e) => onChange({ gitDelivery: e.target.checked })}
                />
                全部验收后，在回信匣提醒我确认 Git 推送
              </label>
            )}
            <label className="check-label">
              <input
                name="process"
                type="checkbox"
                checked={fields.allowProcess}
                onChange={(e) => onChange({ allowProcess: e.target.checked })}
              />
              允许受信任的本机命令（测试、构建及工具）
            </label>
            <p className="process-disclosure">
              命令会在你的电脑上执行，不在安全沙箱中。子程序可以自行访问原项目、其他文件与网络，文件和网络工具的权限范围无法限制它。仅对你信任的项目和命令开启。
            </p>
            <label className="check-label">
              <input
                name="network"
                type="checkbox"
                checked={fields.allowNetwork}
                onChange={(e) => {
                  onChange({
                    allowNetwork: e.target.checked,
                    ...(!e.target.checked && { microsoftLearnMcp: false }),
                  });
                  setNetworkError(undefined);
                }}
              />
              允许访问网络
            </label>
            <label htmlFor="hosts">网页来源域名（英文逗号分隔）</label>
            <input
              id="hosts"
              name="hosts"
              placeholder="docs.example.com"
              disabled={!fields.allowNetwork}
              value={fields.hosts}
              aria-invalid={networkError === 'hosts'}
              aria-describedby={`hosts-hint${networkError === 'hosts' ? ' web-permissions-error' : ''}`}
              onChange={(e) => {
                onChange({ hosts: e.target.value });
                setNetworkError(undefined);
              }}
            />
            <p className="field-hint" id="hosts-hint">
              搜索结果和网页原文限定在这里列出的域名。使用搜索时至少填写一个域名。
            </p>
            {canDiscoverSkills && (
              <label className="check-label">
                <input
                  name="githubSkills"
                  type="checkbox"
                  disabled={!fields.allowNetwork}
                  checked={fields.githubSkills}
                  onChange={(e) => onChange({ githubSkills: e.target.checked })}
                />
                将 api.github.com 加入授权域名，允许伙伴查找并下载热门公共仓库的技能
              </label>
            )}
            <label className="check-label">
              <input
                name="microsoftLearnMcp"
                type="checkbox"
                disabled={!fields.allowNetwork}
                checked={fields.microsoftLearnMcp}
                aria-describedby="learn-mcp-hint"
                onChange={(e) => {
                  onChange({ microsoftLearnMcp: e.target.checked });
                  setNetworkError(undefined);
                }}
              />
              允许 Microsoft Learn MCP 只读检索
            </label>
            <p className="field-hint" id="learn-mcp-hint">
              仅本次委托。将 {LEARN_HOST}{' '}
              加入网页来源，允许伙伴向微软发送公开技术关键词并读取文档原文。请勿用它查询项目私密信息。
            </p>
            <label htmlFor="search-endpoint">SearXNG 搜索地址（可选）</label>
            <input
              id="search-endpoint"
              name="searchEndpoint"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://search.example.com/search"
              disabled={!fields.allowNetwork}
              value={fields.searchEndpoint}
              aria-invalid={networkError === 'searchEndpoint'}
              aria-describedby={`search-hint${networkError === 'searchEndpoint' ? ' web-permissions-error' : ''}`}
              onChange={(e) => {
                onChange({ searchEndpoint: e.target.value });
                setNetworkError(undefined);
              }}
            />
            <p className="field-hint" id="search-hint">
              填写已启用 JSON 格式的 SearXNG 完整搜索地址。该服务会收到搜索关键词。
            </p>
            {networkError && (
              <p className="error-text" id="web-permissions-error" role="alert">
                {networkError === 'searchEndpoint'
                  ? '请输入有效的 HTTP 或 HTTPS 搜索地址，省略凭据、查询参数和片段。'
                  : '最多填写 100 个域名，每个不超过 255 个字符。使用搜索时至少填写一个，例如 docs.example.com，省略协议、端口和路径。'}
              </p>
            )}
            <label className="check-label">
              <input
                name="review"
                type="checkbox"
                checked={fields.review}
                onChange={(e) => onChange({ review: e.target.checked })}
              />
              先审阅计划，再开始执行
            </label>
            <p className="field-hint">
              {fields.review
                ? '后续分工或依赖有调整时，也会先请你确认。'
                : '未开工任务的计划调整通过校验后会自动生效。'}
            </p>
            <div className="form-columns">
              <label>
                最多步骤
                <input
                  name="steps"
                  type="number"
                  min={1}
                  max={200}
                  required
                  value={fields.steps}
                  onChange={(e) => onChange({ steps: e.target.value })}
                />
              </label>
              <label>
                最多分钟
                <input
                  name="minutes"
                  type="number"
                  min={1}
                  max={180}
                  required
                  value={fields.minutes}
                  onChange={(e) => onChange({ minutes: e.target.value })}
                />
              </label>
            </div>
          </details>
        </fieldset>
        {!configured && (
          <div className="setup-hint">
            <p>先连接模型 API，才能让伙伴开始工作。</p>
            <button type="button" onClick={onSettings}>
              配置模型
              <ArrowRight size={14} />
            </button>
          </div>
        )}
        {activeCommission && (
          <div className="setup-hint">
            <p>本岛正在处理委托「{activeCommission.title}」，草稿已保留。</p>
            {onOpenCommission && (
              <button type="button" onClick={() => onOpenCommission(activeCommission.id)}>
                查看委托
                <ArrowRight size={14} />
              </button>
            )}
          </div>
        )}
        {draft.error && (
          <p className="error-text" role="alert">
            {draft.error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            取消
          </button>
          {unknown ? (
            <button className="primary" type="button" onClick={onRetry}>
              <Send size={16} />
              重试原请求
            </button>
          ) : (
            <button
              className="primary"
              disabled={
                sending ||
                busy ||
                !!activeCommission ||
                !configured ||
                invalidLead ||
                !!expired.length
              }
              type="submit"
            >
              <Send size={16} />
              {sending ? '正在提交…' : '提交委托'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}
