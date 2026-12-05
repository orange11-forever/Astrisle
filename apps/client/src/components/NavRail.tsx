import type { RefObject } from 'react';
import {
  Archive,
  Compass,
  FileCheck2,
  FolderOpen,
  Inbox,
  Layers,
  ListTodo,
  Map as MapIcon,
  Newspaper,
  Plus,
} from 'lucide-react';
import type { Bootstrap, Workspace } from '@astrisle/contracts';
import type { Panel } from '../Scene';
import { SelectPill, panelTitles, statusText } from './StudioPrimitives';

const navItems = [
  ['goal', Compass],
  ['tasks', Layers],
  ['requests', Inbox],
  ['dailyNews', Newspaper],
  ['artifacts', Archive],
  ['evidence', FileCheck2],
] as const;

export function NavRail({
  bootstrap,
  workspaceId,
  workspace,
  commissionId,
  connected,
  busy,
  navOpen,
  inspectorOpen,
  panel,
  openRequestCount,
  dailyNewsAvailable,
  dailyNewsNavRef,
  onShowOverview,
  onToggleNav,
  onCloseNav,
  onSelectWorkspace,
  onNewWorkspace,
  onNewCommission,
  onSelectCommission,
  onOpenPanel,
}: {
  bootstrap?: Bootstrap;
  workspaceId: string;
  workspace?: Workspace;
  commissionId: string;
  connected: boolean;
  busy: boolean;
  navOpen: boolean;
  inspectorOpen: boolean;
  panel: Panel;
  openRequestCount: number;
  dailyNewsAvailable: boolean;
  dailyNewsNavRef: RefObject<HTMLButtonElement | null>;
  onShowOverview: () => void;
  onToggleNav: () => void;
  onCloseNav: () => void;
  onSelectWorkspace: (id: string) => void;
  onNewWorkspace: () => void;
  onNewCommission: () => void;
  onSelectCommission: (id: string) => void;
  onOpenPanel: (panel: Panel) => void;
}) {
  const workspaceCommissions =
    bootstrap?.commissions.filter((c) => c.workspaceId === workspaceId) ?? [];

  return (
    <>
      {navOpen && <div className="nav-backdrop" aria-hidden="true" onClick={onCloseNav} />}
      <aside className="navigator">
        <div className="rail-tools">
          <button type="button" aria-label="查看群岛" title="查看群岛" onClick={onShowOverview}>
            <MapIcon size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="展开项目与委托"
            title="项目与委托"
            aria-expanded={navOpen}
            onClick={onToggleNav}
          >
            <ListTodo size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="project-switch">
          <FolderOpen size={16} aria-hidden="true" />
          <SelectPill>
            <select
              aria-label="选择工作空间"
              value={workspaceId}
              onChange={(e) => onSelectWorkspace(e.target.value)}
              disabled={!bootstrap?.workspaces.length}
            >
              <option value="">选择工作空间</option>
              {bootstrap?.workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </SelectPill>
        </div>
        <button
          type="button"
          className="new-project"
          disabled={!connected || busy}
          onClick={onNewWorkspace}
        >
          <Plus size={15} aria-hidden="true" />
          新建 / 导入岛屿
        </button>
        <div className="nav-label">
          我的委托
          <button
            type="button"
            className="icon-button"
            disabled={!connected || !workspace}
            aria-label="新建委托"
            onClick={onNewCommission}
          >
            <Plus size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="commission-list">
          {workspaceCommissions.map((c) => (
            <button
              type="button"
              key={c.id}
              className={`commission-item ${commissionId === c.id ? 'selected' : ''}`}
              onClick={() => onSelectCommission(c.id)}
            >
              <span className={`commission-dot dot-${c.status}`} />
              <span>
                {c.title}
                <small>{statusText[c.status] || c.status}</small>
              </span>
            </button>
          ))}
          {workspaceCommissions.length === 0 && <p className="nav-empty">暂无委托</p>}
        </div>
        <div className="nav-spacer" />
        <nav aria-label="工作室导航">
          {navItems
            .filter(([key]) => key !== 'dailyNews' || dailyNewsAvailable)
            .map(([key, Icon]) => (
              <button
                type="button"
                key={key}
                ref={key === 'dailyNews' ? dailyNewsNavRef : undefined}
                title={panelTitles[key]}
                aria-label={panelTitles[key]}
                className={panel === key && inspectorOpen ? 'active' : ''}
                onClick={() => onOpenPanel(key)}
              >
                <Icon size={17} aria-hidden="true" />
                {panelTitles[key]}
                {key === 'requests' && openRequestCount > 0 && (
                  <span className="count">{openRequestCount}</span>
                )}
              </button>
            ))}
        </nav>
      </aside>
    </>
  );
}
