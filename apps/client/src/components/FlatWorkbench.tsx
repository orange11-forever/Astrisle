import {
  Archive,
  ArrowRight,
  ChevronRight,
  Compass,
  Inbox,
  Layers,
  MessageCircle,
  Newspaper,
  Plus,
} from 'lucide-react';
import type { Bootstrap, HostAPI, ProjectSnapshot, Workspace, LifeView } from '@astrisle/contracts';
import { islandActivityLabel } from './IslandActivity';
import { LifeJournal } from './LifeJournal';
import type { Panel } from '../Scene';
import { islandAppearance, type IslandThemeId } from '../islands';
import { partnerLabel } from '../partner-label';
import { Status } from './StudioPrimitives';
import { taskKindLabel } from './evidence-format';

export function FlatWorkbench({
  overview,
  workspaces,
  commissions,
  workspaceId,
  workspace,
  islandThemeOverrides,
  snapshot,
  currentPartners,
  lifeView,
  forgetLife,
  commissionPartners,
  openRequestsCount,
  artifactFamilyCount,
  dailyNewsAvailable,
  connected,
  busy,
  characterName,
  onSelectWorkspace,
  onEnterIsland,
  onOpenPanel,
  onOpenTask,
  onOpenPartner,
  onOpenDialogue,
  onCreateCommission,
}: {
  overview: boolean;
  workspaces: Bootstrap['workspaces'];
  commissions: Bootstrap['commissions'];
  workspaceId: string;
  workspace?: Workspace;
  islandThemeOverrides: ReadonlyMap<string, IslandThemeId>;
  snapshot?: ProjectSnapshot;
  currentPartners: readonly { id: string; name: string; workingElsewhere?: boolean }[];
  lifeView?: LifeView;
  forgetLife?: HostAPI['forgetLife'];
  commissionPartners: ProjectSnapshot['agents'];
  openRequestsCount: number;
  artifactFamilyCount: number;
  dailyNewsAvailable: boolean;
  connected: boolean;
  busy: boolean;
  characterName: (id: string) => string;
  onSelectWorkspace: (id: string) => void;
  onEnterIsland: () => void;
  onOpenPanel: (panel: Panel) => void;
  onOpenTask: (taskId: string) => void;
  onOpenPartner: (partnerId: string) => void;
  onOpenDialogue: (partnerId: string) => void;
  onCreateCommission: () => void;
}) {
  const passedCount = snapshot?.tasks.filter((t) => t.status === 'passed').length ?? 0;
  const totalCount = snapshot?.tasks.length ?? 0;
  const progressPercent = totalCount > 0 ? Math.round((passedCount / totalCount) * 100) : 0;

  return (
    <div className="flat-world flat-workbench">
      <div className="flat-workbench-inner">
        <div className="flat-workbench-header">
          <div>
            <h2>{overview ? '群岛列表' : '工作概览'}</h2>
            <p>
              {overview
                ? `共 ${workspaces.length} 座持久岛屿 · 每座岛屿独立保存项目工作副本与委托`
                : workspace
                  ? `${workspace.name} · 2D 轻量工作台视图`
                  : '在 2D 工作台快速总览当前委托、伙伴与成果'}
            </p>
          </div>
          {overview && workspace && (
            <button type="button" className="primary" onClick={onEnterIsland}>
              进入当前岛屿
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          )}
        </div>

        {overview ? (
          workspaces.length > 0 ? (
            <div className="island-access-list">
              {workspaces.map((w) => {
                const palette = islandAppearance(w.id, islandThemeOverrides.get(w.id));
                const count = commissions.filter((c) => c.workspaceId === w.id).length;
                return (
                  <button
                    type="button"
                    key={w.id}
                    className="island-card"
                    aria-pressed={w.id === workspaceId}
                    onClick={() => onSelectWorkspace(w.id)}
                  >
                    <span className="island-card-swatches" aria-hidden="true">
                      <span style={{ backgroundColor: palette.grass }} />
                      <span style={{ backgroundColor: palette.water }} />
                      <span style={{ backgroundColor: palette.flower }} />
                      <span style={{ backgroundColor: palette.flag }} />
                    </span>
                    <span className="island-card-title">{w.name}</span>
                    <span className="island-card-meta">
                      <small className="island-theme-label">{palette.name}</small>
                      <span>{count} 份委托</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="empty">
              <h3>还没有岛屿</h3>
              <p>创建一座新岛屿或导入本地项目目录，即可开始协作。</p>
            </div>
          )
        ) : (
          <>
            <section className="flat-hero-card" aria-label="当前委托概览">
              <div className="flat-hero-top">
                <h3>{snapshot?.commission.title || '尚未选择委托'}</h3>
                {snapshot ? (
                  <Status value={snapshot.commission.status} />
                ) : (
                  connected && (
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={onCreateCommission}
                    >
                      <Plus size={14} aria-hidden="true" />
                      {workspace ? '新建委托' : '创建岛屿'}
                    </button>
                  )
                )}
              </div>
              <p className="flat-hero-goal">
                {snapshot?.commission.goal || '尚未选择委托。可从左侧列表选择或新建一份委托。'}
              </p>
              {snapshot && (
                <>
                  <div className="goal-progress">
                    <div className="goal-progress-meta">
                      <span>任务完成进度</span>
                      <span>
                        {passedCount} / {totalCount} 项（{progressPercent}%）
                      </span>
                    </div>
                    <div className="progress-track" aria-hidden="true">
                      <span style={{ width: `${progressPercent}%` }} />
                    </div>
                  </div>
                  <div className="button-row" style={{ margin: '4px 0 0' }}>
                    <button type="button" onClick={() => onOpenPanel('goal')}>
                      <Compass size={14} aria-hidden="true" />
                      查看目标与计划
                    </button>
                    <button type="button" onClick={() => onOpenPanel('evidence')}>
                      检查与证据（{snapshot.evidence.length}）
                    </button>
                  </div>
                </>
              )}
            </section>

            <div className="flat-links">
              <button type="button" onClick={() => onOpenPanel('tasks')}>
                <Layers aria-hidden="true" />
                任务 {totalCount}
              </button>
              <button
                type="button"
                className={openRequestsCount > 0 ? 'has-alert' : ''}
                onClick={() => onOpenPanel('requests')}
              >
                <Inbox aria-hidden="true" />
                待回复 {openRequestsCount}
              </button>
              <button type="button" onClick={() => onOpenPanel('artifacts')}>
                <Archive aria-hidden="true" />
                成果 {artifactFamilyCount}
              </button>
              {dailyNewsAvailable && (
                <button type="button" onClick={() => onOpenPanel('dailyNews')}>
                  <Newspaper aria-hidden="true" />
                  日报邮箱
                </button>
              )}
            </div>

            <div className={`flat-columns${snapshot ? '' : ' flat-columns-single'}`}>
              <div className="flat-partner-sections">
                <section className="flat-section-card" aria-label="当前伙伴名单">
                  <div className="flat-section-head">
                    <h3>当前伙伴</h3>
                    <span className="quiet">{currentPartners.length} 位</span>
                  </div>
                  <div className="flat-partner-list">
                    {currentPartners.map((partner) => {
                      const name = partnerLabel(partner.id, currentPartners);
                      const activity = lifeView?.activities.find((a) =>
                        a.partnerIds.includes(partner.id),
                      );
                      const description = islandActivityLabel(lifeView, partner.id, characterName);
                      const activeTask = snapshot?.tasks.find(
                        (task) => task.agentId === partner.id && task.status === 'running',
                      );
                      return (
                        <div
                          key={partner.id}
                          data-partner-id={partner.id}
                          data-life-activity-id={activity?.id}
                          data-life-seat={activity?.seats[partner.id]}
                        >
                          <button
                            className="flat-partner-row flat-partner-picker"
                            type="button"
                            aria-label={`查看${name}详情`}
                            onClick={() => onOpenPartner(partner.id)}
                          >
                            <span className="flat-partner-info">
                              <span
                                className={`partner-small ${partner.id === 'mori' || partner.id === 'luma' ? partner.id : 'custom-partner'}`}
                                aria-hidden="true"
                              >
                                {[...name][0]}
                              </span>
                              <span className="flat-partner-caption">
                                <strong>{name}</strong>
                                {partner.workingElsewhere ? (
                                  <small>在其他岛工作</small>
                                ) : (
                                  (description || activeTask) && (
                                    <small>{description || activeTask?.title}</small>
                                  )
                                )}
                              </span>
                            </span>
                            <ChevronRight size={14} aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
                <LifeJournal
                  key={workspaceId}
                  view={lifeView}
                  name={characterName}
                  forget={forgetLife}
                />
                {snapshot && (
                  <section className="flat-section-card" aria-label="委托伙伴状态">
                    <div className="flat-section-head">
                      <h3>本单伙伴</h3>
                      <span className="quiet">{commissionPartners.length} 位</span>
                    </div>
                    <div className="flat-partner-list">
                      {commissionPartners.map((partner) => {
                        const name = characterName(partner.id);
                        const activeTask = snapshot.tasks.find(
                          (t) => t.agentId === partner.id && t.status === 'running',
                        );
                        return (
                          <div className="flat-partner-row" key={partner.id}>
                            <div className="flat-partner-info">
                              <span
                                className={`partner-small ${partner.id === 'mori' || partner.id === 'luma' ? partner.id : 'custom-partner'}`}
                                aria-hidden="true"
                              >
                                {[...name][0]}
                              </span>
                              <div>
                                <strong>{name}</strong>
                                <small>{activeTask ? activeTask.title : '待命中'}</small>
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label={`打开${name}对话`}
                              onClick={() => onOpenDialogue(partner.id)}
                            >
                              <MessageCircle size={14} aria-hidden="true" />
                              对话
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>
              {snapshot && (
                <section className="flat-section-card" aria-label="任务进展">
                  <div className="flat-section-head">
                    <h3>任务进展</h3>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => onOpenPanel('tasks')}
                    >
                      查看全部
                    </button>
                  </div>
                  {snapshot.tasks.length === 0 ? (
                    <p className="quiet">计划生成后将在此显示任务列表。</p>
                  ) : (
                    <div className="flat-task-list">
                      {snapshot.tasks.slice(0, 8).map((task) => (
                        <button
                          type="button"
                          key={task.id}
                          className="flat-task-button"
                          onClick={() => onOpenTask(task.id)}
                        >
                          <span>
                            <b>{task.title}</b>
                            <small>
                              {characterName(task.agentId)} · {taskKindLabel(task.kind)}
                            </small>
                          </span>
                          <Status value={task.status} />
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
