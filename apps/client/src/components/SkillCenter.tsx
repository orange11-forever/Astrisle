import { useEffect, useState } from 'react';
import type {
  CharacterProfile,
  Commission,
  GitHubSkillVersion,
  HostAPI,
  LocalSkillVersion,
  SkillActivity,
  SkillCenterView,
  SkillToolAccess,
  TaskKind,
  TaskSkillView,
  Workspace,
} from '@astrisle/contracts';
import {
  enabledPartnerSkills,
  PARTNER_SKILL_TASK_KINDS,
  SKILL_TOOL_CATALOG,
} from '@astrisle/contracts';
import { PartnerSkills, SkillVersion } from '../PartnerSkills';
import { partnerLabel } from '../partner-label';
import { taskKindLabel } from './evidence-format';
import { SelectPill, Status } from './StudioPrimitives';

interface EditorProps {
  host?: HostAPI;
  busy: boolean;
  run: (fn: () => Promise<unknown>, message?: string) => Promise<unknown>;
}

export function ProfileSkillEditor({
  profile,
  host,
  busy,
  run,
  expanded,
}: EditorProps & { profile: CharacterProfile; expanded?: boolean }) {
  if (!host?.updateCharacter) return <p className="field-hint">请在桌面版中编辑伙伴技能。</p>;
  return (
    <PartnerSkills
      saved={profile.skills}
      busy={busy}
      expanded={expanded}
      onSave={(skills) =>
        run(() => host.updateCharacter!(profile.id, { skills }), '伙伴技能已保存')
      }
    />
  );
}

const sections = ['伙伴配置', '委托任务', '近期使用'] as const;
type Section = (typeof sections)[number];

function scopeLabel(kinds?: TaskKind[]) {
  return !kinds || kinds.length === PARTNER_SKILL_TASK_KINDS.length
    ? '全部任务'
    : kinds.map(taskKindLabel).join('、');
}

interface PartnerChoice {
  id: string;
  name: string;
}

function PartnerSelect({
  roster,
  selected,
  onSelect,
}: {
  roster: PartnerChoice[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  return (
    <SelectPill>
      <select
        aria-label="选择伙伴"
        value={selected}
        onChange={(event) => onSelect(event.target.value)}
      >
        <option value="">全部伙伴</option>
        {roster.map(({ id }) => (
          <option key={id} value={id}>
            {partnerLabel(id, roster)}
          </option>
        ))}
      </select>
    </SelectPill>
  );
}

function ProfileOverview({
  profile,
  name,
  onEdit,
}: {
  profile: CharacterProfile;
  name: string;
  onEdit: () => void;
}) {
  const skills = profile.skills;
  return (
    <article className="skill-profile">
      <div className="skill-line">
        <strong>{name}</strong>
        <button
          type="button"
          className="text-button"
          aria-label={`管理 ${name} 的技能`}
          onClick={onEdit}
        >
          管理技能
        </button>
      </div>
      {skills?.instructions.length ? (
        <ul>
          {skills.instructions.map((instruction, index) => (
            <li key={index}>
              <div className="skill-line">
                <span>{instruction.name}</span>
                <span
                  className={instruction.enabled === false ? 'status' : 'status status-current'}
                >
                  {instruction.enabled === false ? '已停用' : '已启用'}
                </span>
              </div>
              <SkillVersion instruction={instruction} />
              <span className="quiet">{scopeLabel(instruction.taskKinds)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">未添加本地技能</p>
      )}
      <p className="quiet">
        {skills?.autoDiscover
          ? `GitHub 自动发现 · ${scopeLabel(skills.discoveryTaskKinds)} · ${skills.discoveryScope === 'public' ? '热门公共仓库' : skills.repositories.join('、')}`
          : 'GitHub 自动发现已关闭'}
      </p>
    </article>
  );
}

function PartnerProfiles({
  characters,
  host,
  run,
  busy,
  active,
}: EditorProps & { characters: CharacterProfile[]; active: boolean }) {
  const partners = characters.filter((p) => p.id !== 'user');
  const roster = partners.map((p) => ({ id: p.id, name: p.displayName }));
  const [selected, setSelected] = useState('');
  const [edited, setEdited] = useState<string[]>([]);
  const profile = partners.find((p) => p.id === selected);
  const select = (id: string) => {
    setSelected(id);
    if (id && !edited.includes(id)) setEdited([...edited, id]);
  };
  if (!partners.length) return <p className="quiet">请先在角色设置中添加工作伙伴。</p>;
  return (
    <>
      {active && <PartnerSelect roster={roster} selected={profile?.id ?? ''} onSelect={select} />}
      {!active ? null : profile ? (
        <p className="field-hint">此处的设置适用于新委托。</p>
      ) : (
        <>
          <p className="field-hint">
            {partners.length} 位伙伴 ·{' '}
            {partners.reduce((count, p) => count + enabledPartnerSkills(p.skills).length, 0)}{' '}
            项启用的本地技能
          </p>
          {partners.map((p) => (
            <ProfileOverview
              key={p.id}
              profile={p}
              name={partnerLabel(p.id, roster)}
              onEdit={() => select(p.id)}
            />
          ))}
        </>
      )}
      {partners
        .filter((p) => edited.includes(p.id))
        .map((p) => (
          <div key={p.id} hidden={!active || profile?.id !== p.id}>
            <ProfileSkillEditor profile={p} host={host} run={run} busy={busy} expanded />
          </div>
        ))}
    </>
  );
}

const sources = { manual: '手动添加', import: 'SKILL.md 导入', local: '本地技能' };
const discoveryLabels = {
  disabled: '已关闭',
  blocked: '受任务或权限限制',
  public: '热门公共仓库',
  selected: '指定仓库',
};
const accessLabels = { available: '可用', conditional: '有条件可用', blocked: '受限' };
const activityLabels = {
  success: '成功',
  failed: '失败',
  interrupted: '已中断',
  running: '进行中',
  unknown: '结果未知',
};

function GitHubVersion({ guide }: { guide: GitHubSkillVersion }) {
  return (
    <div className="skill-remote">
      <span>
        {guide.repository} / {guide.path}
      </span>
      <span className="quiet">{guide.size.toLocaleString()} 字节</span>
      <dl>
        <dt>提交</dt>
        <dd>{guide.commit}</dd>
        <dt>Blob</dt>
        <dd>{guide.blob}</dd>
      </dl>
    </div>
  );
}

function TaskGuide({ guide }: { guide: LocalSkillVersion }) {
  return (
    <li>
      <div className="skill-line">
        <strong>{guide.name}</strong>
        <span className={guide.applicable ? 'status status-current' : 'status'}>
          {!guide.enabled ? '已停用' : guide.applicable ? '适用' : '不适用'}
        </span>
      </div>
      <span className="quiet" title={guide.version}>
        {sources[guide.source]} · 版本 {guide.version.slice(0, 12)}
      </span>
      <span className="quiet">{scopeLabel(guide.taskKinds)}</span>
    </li>
  );
}

function ToolAccess({ tool }: { tool: SkillToolAccess }) {
  return (
    <li>
      <div className="skill-line">
        <strong>{tool.label}</strong>
        <span
          className={`status ${tool.access === 'available' ? 'status-current' : 'status-paused'}`}
        >
          {accessLabels[tool.access]}
        </span>
      </div>
      <p className="quiet">{tool.requirement}</p>
      {tool.reason && <p className="skill-reason">{tool.reason}</p>}
    </li>
  );
}

function ToolCatalog() {
  return (
    <details className="skill-task">
      <summary>工具目录</summary>
      <p className="field-hint">实际权限以各任务的授权和限制为准。</p>
      <ul>
        {Object.entries(SKILL_TOOL_CATALOG).map(([name, tool]) => (
          <li key={name}>
            <strong>{tool.label}</strong>
            <span className="quiet">{name}</span>
            <p className="quiet">{tool.requirement}</p>
            {tool.restriction && <p className="quiet">{tool.restriction}</p>}
          </li>
        ))}
      </ul>
    </details>
  );
}

function TaskDetails({ task, name, open }: { task: TaskSkillView; name: string; open: boolean }) {
  return (
    <details className="skill-task" open={open}>
      <summary>
        <span>
          <strong>{task.title}</strong>
          <span className="quiet">
            {name} · {taskKindLabel(task.kind)}
          </span>
        </span>
        <Status value={task.status} />
      </summary>
      <h4>本地技能</h4>
      {task.local.length ? (
        <ul>
          {task.local.map((guide, i) => (
            <TaskGuide key={i} guide={guide} />
          ))}
        </ul>
      ) : (
        <p className="quiet">提交时未配置本地技能</p>
      )}
      <h4>GitHub 自动发现</h4>
      <p className="quiet">
        {task.discovery === 'disabled' && task.discoveryConfigured
          ? '此任务未启用'
          : discoveryLabels[task.discovery]}
        {task.discovery !== 'disabled' &&
          task.discovery !== 'public' &&
          task.repositories.length > 0 &&
          ` · ${task.repositories.join('、')}`}
      </p>
      {task.github.length ? (
        <ul>
          {task.github.map((guide) => (
            <li key={`${guide.repository}/${guide.path}@${guide.commit}`}>
              <strong>{guide.name}</strong>
              <GitHubVersion guide={guide} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">暂无固定版本</p>
      )}
      <h4>工具与权限</h4>
      {task.tools.length ? (
        <ul>
          {task.tools.map((tool) => (
            <ToolAccess key={tool.name} tool={tool} />
          ))}
        </ul>
      ) : (
        <p className="quiet">暂无可用工具</p>
      )}
    </details>
  );
}

function ActivityRow({ item, name }: { item: SkillActivity; name: string }) {
  const tool =
    item.kind === 'tool' && Object.hasOwn(SKILL_TOOL_CATALOG, item.name)
      ? SKILL_TOOL_CATALOG[item.name]
      : undefined;
  return (
    <li>
      <div className="skill-line">
        <strong>{tool?.label ?? item.name}</strong>
        <span className="quiet">
          {item.kind === 'local'
            ? '已提供给模型'
            : item.kind === 'github'
              ? '已固定版本'
              : `工具 · ${activityLabels[item.status]}`}
        </span>
      </div>
      {tool && <span className="quiet">{item.name}</span>}
      {item.learnMcp && (
        <p className="quiet">
          发现 {item.learnMcp.discovered} 个工具，仅启用只读文档检索
          {item.learnMcp.resultCount !== undefined && ` · ${item.learnMcp.resultCount} 条文档线索`}
        </p>
      )}
      <p className="quiet">
        {name} · {item.commissionTitle} · {item.taskTitle}
      </p>
      {item.version && !item.github && (
        <span className="quiet" title={item.version}>
          版本 {item.version.slice(0, 12)}
        </span>
      )}
      {item.github && <GitHubVersion guide={item.github} />}
      <time dateTime={item.at}>{new Date(item.at).toLocaleString('zh-CN')}</time>
    </li>
  );
}

interface RecordsProps {
  host?: HostAPI;
  commission?: Commission;
  workspace: Workspace;
  section: Section;
  visible: boolean;
  sequence?: number;
}

function SkillRecords({ host, commission, workspace, section, visible, sequence }: RecordsProps) {
  const [view, setView] = useState<SkillCenterView>();
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState('');
  const [request, setRequest] = useState(0);
  const workspaceId = workspace.id;
  const commissionId = commission?.id;
  const tasks = section === '委托任务';
  useEffect(() => {
    if (!visible || !host?.getSkillCenter) return;
    let current = true;
    setError(false);
    void host.getSkillCenter({ workspaceId, ...(commissionId && { commissionId }) }).then(
      (result) => {
        if (!current) return;
        if (result.workspaceId === workspaceId && result.commissionId === commissionId)
          setView(result);
        else setError(true);
      },
      () => {
        if (current) setError(true);
      },
    );
    return () => {
      current = false;
    };
  }, [host, visible, workspaceId, commissionId, sequence, request]);
  if (!host?.getSkillCenter) return <p className="quiet">技能记录暂不可用，请在新版桌面端查看。</p>;
  if (tasks && !commission) return <p className="quiet">请先选择一个委托。</p>;
  const entries = tasks ? (view?.tasks ?? []) : (view?.recent ?? []);
  const partners = new Map<string, PartnerChoice>();
  for (const { agentId, agentName } of entries) {
    if (!partners.has(agentId)) partners.set(agentId, { id: agentId, name: agentName });
  }
  const roster = [...partners.values()];
  const selected = partners.has(filter) ? filter : '';
  const matches = (item: { agentId: string }) => !selected || item.agentId === selected;
  return (
    <>
      <div className="skill-line">
        <strong>
          {workspace.name}
          {tasks && ` · ${commission?.title}`}
        </strong>
        <button type="button" className="text-button" onClick={() => setRequest((n) => n + 1)}>
          刷新
        </button>
      </div>
      {error ? (
        <p className="error-text" role="alert">
          技能记录暂不可用，请刷新重试。
        </p>
      ) : !view ? (
        <p role="status" className="quiet">
          正在读取技能记录…
        </p>
      ) : !entries.length ? (
        <p className="quiet">{tasks ? '本次委托暂无任务' : '暂无使用记录'}</p>
      ) : (
        <>
          <PartnerSelect roster={roster} selected={selected} onSelect={setFilter} />
          {tasks ? (
            <>
              <p className="field-hint">任务沿用提交时的技能配置，工具权限随任务状态更新。</p>
              {view.tasks.filter(matches).map((task, i) => (
                <TaskDetails
                  key={task.taskId}
                  task={task}
                  name={partnerLabel(task.agentId, roster)}
                  open={i === 0}
                />
              ))}
            </>
          ) : (
            <>
              <p className="field-hint">本岛最近 40 条。模型收到指南后可自行判断是否采用。</p>
              <ol className="skill-recent">
                {view.recent.filter(matches).map((item) => (
                  <ActivityRow
                    key={item.id}
                    item={item}
                    name={
                      item.agentName === partners.get(item.agentId)?.name
                        ? partnerLabel(item.agentId, roster)
                        : item.agentName
                    }
                  />
                ))}
              </ol>
            </>
          )}
        </>
      )}
    </>
  );
}

export function SkillCenter({
  characters,
  host,
  busy,
  run,
  workspace,
  commission,
  sequence,
  visible,
}: EditorProps & {
  characters: CharacterProfile[];
  workspace?: Workspace;
  commission?: Commission;
  sequence?: number;
  visible: boolean;
}) {
  const [section, setSection] = useState<Section>('伙伴配置');
  return (
    <>
      <nav aria-label="技能中心分区">
        {sections.map((name) => (
          <button
            type="button"
            key={name}
            aria-pressed={section === name}
            onClick={() => setSection(name)}
          >
            {name}
          </button>
        ))}
      </nav>
      <PartnerProfiles
        characters={characters}
        host={host}
        run={run}
        busy={busy}
        active={visible && section === '伙伴配置'}
      />
      {section === '委托任务' && <ToolCatalog />}
      {section !== '伙伴配置' &&
        (workspace ? (
          <SkillRecords
            key={JSON.stringify([workspace.id, commission?.id])}
            host={host}
            workspace={workspace}
            commission={commission}
            sequence={sequence}
            section={section}
            visible={visible}
          />
        ) : (
          <p className="quiet">请先选择一座岛屿。</p>
        ))}
    </>
  );
}
