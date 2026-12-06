import { Map as MapIcon, PanelRightOpen, Plus, Settings2 } from 'lucide-react';
import astrisleMark from '../../../../docs/assets/astrisle-logo.svg';
import type { Bootstrap } from '@astrisle/contracts';
import { SelectPill } from './StudioPrimitives';

export function TopHud({
  workspaces,
  workspaceId,
  overview,
  connected,
  busy,
  inspectorOpen,
  onShowOverview,
  onSelectWorkspace,
  onCreateWorkspace,
  onOpenSettings,
  onToggleInspector,
}: {
  workspaces?: Bootstrap['workspaces'];
  workspaceId: string;
  overview: boolean;
  connected: boolean;
  busy: boolean;
  inspectorOpen: boolean;
  onShowOverview: () => void;
  onSelectWorkspace: (id: string) => void;
  onCreateWorkspace: () => void;
  onOpenSettings: () => void;
  onToggleInspector: (trigger: HTMLButtonElement) => void;
}) {
  return (
    <header className="topbar">
      <div className="hud-cluster">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            onShowOverview();
          }}
          aria-label="Astrisle 星岛工作室"
        >
          <img className="brand-orbit" src={astrisleMark} alt="" width={28} height={28} />
          <span>
            Astrisle<small>星岛工作室</small>
          </span>
        </a>
        <span className="hud-divider" aria-hidden="true" />
        <div className="island-switcher">
          <MapIcon size={15} aria-hidden="true" />
          <SelectPill compact>
            <select
              aria-label="切换岛屿"
              value={workspaceId}
              disabled={!workspaces?.length}
              onChange={(e) => onSelectWorkspace(e.target.value)}
            >
              <option value="">我的星岛</option>
              {workspaces?.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </SelectPill>
          <button type="button" onClick={onShowOverview} aria-pressed={overview}>
            群岛总览
          </button>
        </div>
      </div>

      <div className="hud-cluster top-actions">
        <span className={`connection ${connected ? 'connected' : ''}`}>
          <i />
          {connected ? '桌面已连接' : '浏览器预览（内置角色）'}
        </span>
        <span className="hud-divider" aria-hidden="true" />
        <button
          type="button"
          className="create-island"
          disabled={!connected || busy}
          onClick={onCreateWorkspace}
        >
          <Plus size={14} aria-hidden="true" />
          新建岛屿
        </button>
        <button
          type="button"
          className="icon-button"
          title="工作室设置"
          aria-label="工作室设置"
          onClick={onOpenSettings}
        >
          <Settings2 size={17} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="panel-toggle"
          aria-label={inspectorOpen ? '收起工作面板' : '打开工作面板'}
          aria-expanded={inspectorOpen}
          onClick={(event) => onToggleInspector(event.currentTarget)}
        >
          <PanelRightOpen size={16} aria-hidden="true" />
          <span>工作面板</span>
        </button>
      </div>
    </header>
  );
}
