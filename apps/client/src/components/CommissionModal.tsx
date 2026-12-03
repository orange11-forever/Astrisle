import { useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Send } from 'lucide-react';
import type { CharacterProfile, Workspace } from '@astrisle/contracts';
import { isSearchEndpoint, isSourceHostname } from '@astrisle/contracts';
import { Modal } from './StudioPrimitives';

export function CommissionModal({
  workspace,
  characters,
  busy,
  configured,
  onClose,
  onSettings,
  onSubmit,
}: {
  workspace: Workspace;
  characters: CharacterProfile[];
  busy: boolean;
  configured: boolean;
  onClose: () => void;
  onSettings: () => void;
  onSubmit: (input: Parameters<NonNullable<Window['astrisle']>['submit']>[0]) => unknown;
}) {
  const [allowNetwork, setAllowNetwork] = useState(false);
  const [networkError, setNetworkError] = useState<'searchEndpoint' | 'hosts'>();
  const permissions = useRef<HTMLDetailsElement>(null);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    const allowedHosts = String(d.get('hosts') || '')
      .split(',')
      .map((host) => host.trim())
      .filter(Boolean);
    if (
      allowNetwork &&
      d.has('githubSkills') &&
      !allowedHosts.some((host) => host.toLowerCase() === 'api.github.com')
    )
      allowedHosts.push('api.github.com');
    const searchEndpoint = String(d.get('searchEndpoint') || '').trim();
    let invalidField: typeof networkError;
    if (searchEndpoint && !isSearchEndpoint(searchEndpoint)) invalidField = 'searchEndpoint';
    else if (searchEndpoint && (!allowedHosts.length || !allowedHosts.every(isSourceHostname)))
      invalidField = 'hosts';
    if (invalidField) {
      setNetworkError(invalidField);
      if (permissions.current) permissions.current.open = true;
      e.currentTarget.querySelector<HTMLInputElement>(`[name="${invalidField}"]`)?.focus();
      return;
    }
    onSubmit({
      requestId: crypto.randomUUID(),
      workspaceId: workspace.id,
      goal: String(d.get('goal')),
      criteria: String(d.get('criteria'))
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
      scope: {
        readRoots: [workspace.workPath],
        writeRoots: [workspace.workPath],
        allowProcess: d.has('process'),
        allowNetwork: d.has('network'),
        allowedHosts,
        ...(searchEndpoint ? { searchEndpoint } : {}),
      },
      budget: {
        maxSteps: Number(d.get('steps')),
        maxMinutes: Number(d.get('minutes')),
        maxRework: 2,
      },
      planningMode: d.has('review') ? 'review_first' : 'auto',
      ...(workspace.sourcePath && d.has('gitDelivery') ? { gitDeliveryRequested: true } : {}),
    });
  };
  return (
    <Modal title="新建委托" onClose={onClose}>
      <form onSubmit={submit}>
        <p className="modal-intro">{workspace.name}</p>
        <label htmlFor="goal">工作目标</label>
        <textarea
          id="goal"
          name="goal"
          placeholder="例如，整理本月销售记录，生成一份带图表的报告"
          required
          rows={4}
          autoFocus
        />
        {characters.some((profile) => profile.id.startsWith('partner-')) && (
          <p className="field-hint commission-partners">
            可在目标中点名分工。工作伙伴包括
            {characters
              .filter((profile) => profile.id !== 'user')
              .map((profile) => profile.displayName)
              .join('、')}
            。
          </p>
        )}
        <label htmlFor="criteria">验收条件（每行一项）</label>
        <textarea
          id="criteria"
          name="criteria"
          placeholder={'例如：\n说明数据来源与结论\n检查生成的文件能否正常打开'}
          rows={3}
          required
        />
        <details className="scope-details" ref={permissions}>
          <summary>权限与工作预算</summary>
          <p className="quiet">文件工具的读写范围限制在项目工作副本。</p>
          {workspace.sourcePath && (
            <label className="check-label">
              <input name="gitDelivery" type="checkbox" />
              全部验收后，在回信匣提醒我确认 Git 推送
            </label>
          )}
          <label className="check-label">
            <input name="process" type="checkbox" />
            允许受信任的本机命令（测试、构建及工具）
          </label>
          <p className="process-disclosure">
            命令会在你的电脑上执行，不在安全沙箱中。子程序可以自行访问原项目、其他文件与网络，文件和网络工具的权限范围无法限制它。仅对你信任的项目和命令开启。
          </p>
          <label className="check-label">
            <input
              name="network"
              type="checkbox"
              checked={allowNetwork}
              onChange={(e) => {
                setAllowNetwork(e.target.checked);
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
            disabled={!allowNetwork}
            aria-invalid={networkError === 'hosts'}
            aria-describedby={`hosts-hint${networkError === 'hosts' ? ' web-permissions-error' : ''}`}
            onChange={() => setNetworkError(undefined)}
          />
          <p className="field-hint" id="hosts-hint">
            搜索结果和网页原文限定在这里列出的域名。使用搜索时至少填写一个域名。
          </p>
          {characters.some((p) => p.id !== 'user' && p.skills?.autoDiscover) && (
            <label className="check-label">
              <input name="githubSkills" type="checkbox" disabled={!allowNetwork} />将
              api.github.com 加入授权域名，允许伙伴查找并下载热门公共仓库的技能
            </label>
          )}
          <label htmlFor="search-endpoint">SearXNG 搜索地址（可选）</label>
          <input
            id="search-endpoint"
            name="searchEndpoint"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://search.example.com/search"
            disabled={!allowNetwork}
            aria-invalid={networkError === 'searchEndpoint'}
            aria-describedby={`search-hint${networkError === 'searchEndpoint' ? ' web-permissions-error' : ''}`}
            onChange={() => setNetworkError(undefined)}
          />
          <p className="field-hint" id="search-hint">
            填写已启用 JSON 格式的 SearXNG 完整搜索地址。该服务会收到搜索关键词。
          </p>
          {networkError && (
            <p className="error-text" id="web-permissions-error" role="alert">
              {networkError === 'searchEndpoint'
                ? '请输入有效的 HTTP 或 HTTPS 搜索地址，省略凭据、查询参数和片段。'
                : '搜索需要至少一个主机名。填写 docs.example.com 这样的主机名，省略协议、端口和路径。'}
            </p>
          )}
          <label className="check-label">
            <input name="review" type="checkbox" defaultChecked />
            先审阅计划，再开始执行
          </label>
          <div className="form-columns">
            <label>
              最多步骤
              <input name="steps" type="number" min={1} max={200} defaultValue={40} />
            </label>
            <label>
              最多分钟
              <input name="minutes" type="number" min={1} max={180} defaultValue={20} />
            </label>
          </div>
        </details>
        {!configured && (
          <div className="setup-hint">
            <p>先连接模型 API，才能让伙伴开始工作。</p>
            <button type="button" onClick={onSettings}>
              配置模型
              <ArrowRight size={14} />
            </button>
          </div>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button className="primary" disabled={busy || !configured} type="submit">
            <Send size={16} />
            提交委托
          </button>
        </div>
      </form>
    </Modal>
  );
}
