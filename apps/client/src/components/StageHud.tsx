import { ArrowRight, Maximize2, PartyPopper, Plus, Volume2, VolumeX, ZoomIn } from 'lucide-react';
import type { Bootstrap, CharacterProfile, ProjectSnapshot, Workspace } from '@astrisle/contracts';
import type { IslandLightMode } from '../island-daylight';
import type { IslandWeatherMode } from '../island-weather';
import type { StudioDistrict } from '../StudioCamera';
import type { CharacterFocus, Panel } from '../Scene';
import type { DockAction } from '../dock-status';
import {
  LightOptions,
  SelectPill,
  Status,
  WeatherOptions,
  districtNames,
} from './StudioPrimitives';

export function StageTitle({
  overview,
  flat,
  characterFocus,
  district,
  snapshot,
  workspace,
  characters,
  characterName,
  lightMode,
  weatherMode,
  weatherMuted,
  celebrationBurst,
  onLightMode,
  onWeatherMode,
  onWeatherMuted,
  onCelebrate,
}: {
  overview: boolean;
  flat: boolean;
  characterFocus?: CharacterFocus;
  district?: StudioDistrict;
  snapshot?: ProjectSnapshot;
  workspace?: Workspace;
  characters: CharacterProfile[];
  characterName: (id: string) => string;
  lightMode: IslandLightMode;
  weatherMode: IslandWeatherMode;
  weatherMuted: boolean;
  celebrationBurst: number | null;
  onLightMode: (mode: IslandLightMode) => void;
  onWeatherMode: (mode: IslandWeatherMode) => void;
  onWeatherMuted: (muted: boolean) => void;
  onCelebrate: () => void;
}) {
  return (
    <>
      <div className="stage-title">
        <div>
          <h1>
            {overview
              ? '你的群岛'
              : characterFocus && !flat
                ? `${characterName(characterFocus)}的角色特写`
                : district && !flat
                  ? districtNames[district]
                  : snapshot?.commission.title || workspace?.name || '星岛工作室'}
          </h1>
          {!overview && !flat && district === 'observatory' && (
            <div className="observatory-bar">
              <SelectPill compact>
                <select
                  className="observatory-time"
                  aria-label="观星台天色"
                  value={lightMode}
                  onChange={(event) => onLightMode(event.target.value as IslandLightMode)}
                >
                  <LightOptions />
                </select>
              </SelectPill>
              <SelectPill compact>
                <select
                  className="observatory-weather"
                  aria-label="观星台天气"
                  value={weatherMode}
                  onChange={(event) => onWeatherMode(event.target.value as IslandWeatherMode)}
                >
                  <WeatherOptions />
                </select>
              </SelectPill>
              <button
                type="button"
                className="observatory-mute"
                aria-pressed={weatherMuted}
                aria-label={weatherMuted ? '开启环境雨声' : '静音环境雨声'}
                title={weatherMuted ? '开启环境雨声' : '静音环境雨声'}
                onClick={() => onWeatherMuted(!weatherMuted)}
              >
                {weatherMuted ? (
                  <VolumeX size={14} aria-hidden="true" />
                ) : (
                  <Volume2 size={14} aria-hidden="true" />
                )}
              </button>
            </div>
          )}
          {!overview && characterFocus && !flat && (
            <p>
              {characters.find((profile) => profile.id === characterFocus)?.model?.filename ||
                '蓝发女仆3d模型.glb（默认）'}
            </p>
          )}
        </div>
        {snapshot && !overview && !characterFocus && (
          <div className="stage-actions">
            {snapshot.commission.status === 'accepted' && (
              <button type="button" className="celebration-action" onClick={onCelebrate}>
                <PartyPopper size={15} aria-hidden="true" />
                庆祝一下
              </button>
            )}
            <Status value={snapshot.commission.status} />
          </div>
        )}
      </div>
      {celebrationBurst !== null && (
        <div className="completion-note" role="status">
          委托已完成
        </div>
      )}
    </>
  );
}

export function StageControls({
  overview,
  flat,
  fixed,
  characterFocus,
  viewpoint,
  bootstrap,
  workspace,
  snapshot,
  characters,
  characterName,
  dockAction,
  showDockJump,
  connected,
  busy,
  onResetView,
  onChangeViewpoint,
  onToggleFixed,
  onToggleFlat,
  onCreateWorkspace,
  onEnterIsland,
  onOpenDockPanel,
  onCreateCommission,
}: {
  overview: boolean;
  flat: boolean;
  fixed: boolean;
  characterFocus?: CharacterFocus;
  viewpoint?: CharacterFocus | StudioDistrict;
  bootstrap?: Bootstrap;
  workspace?: Workspace;
  snapshot?: ProjectSnapshot;
  characters: CharacterProfile[];
  characterName: (id: string) => string;
  dockAction: DockAction | null;
  showDockJump: boolean;
  connected: boolean;
  busy: boolean;
  onResetView: () => void;
  onChangeViewpoint: (next: CharacterFocus | StudioDistrict | undefined) => void;
  onToggleFixed: () => void;
  onToggleFlat: () => void;
  onCreateWorkspace: () => void;
  onEnterIsland: () => void;
  onOpenDockPanel: (panel: Panel) => void;
  onCreateCommission: () => void;
}) {
  const passedCount = snapshot?.tasks.filter((t) => t.status === 'passed').length ?? 0;
  const totalCount = snapshot?.tasks.length ?? 0;
  const progressPercent = totalCount > 0 ? Math.round((passedCount / totalCount) * 100) : 0;

  return (
    <>
      {(overview || !flat) && (
        <div
          className={`scene-caption${!overview && !flat && !characterFocus ? ' camera-hint' : ''}`}
        >
          <span className="caption-line" />
          <span>
            {overview
              ? `${bootstrap?.workspaces.length || 0} 座持久岛屿 · 每座对应一个项目`
              : characterFocus && !flat
                ? `${characterName(characterFocus)} · 拖动旋转，滚轮缩放`
                : fixed
                  ? '镜头已固定'
                  : '拖动环绕 · 右键平移 · 滚轮缩放 / 单指环绕 · 双指平移缩放'}
          </span>
        </div>
      )}
      <div className="view-controls">
        <button type="button" aria-label="回到全景" title="回到全景" onClick={onResetView}>
          <Maximize2 size={15} aria-hidden="true" />
        </button>
        <span className="view-divider" aria-hidden="true" />
        {!flat && !overview && (
          <SelectPill compact>
            <select
              aria-label="场景视角与角色特写"
              value={viewpoint ?? ''}
              onChange={(event) =>
                onChangeViewpoint(
                  (event.target.value || undefined) as CharacterFocus | StudioDistrict | undefined,
                )
              }
            >
              <option value="">工作室全景</option>
              <optgroup label="岛屿区域">
                {Object.entries(districtNames).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="工作室伙伴">
                {characters.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.displayName}
                  </option>
                ))}
              </optgroup>
            </select>
          </SelectPill>
        )}
        <button
          type="button"
          className={fixed ? 'selected' : ''}
          title="固定镜头"
          aria-label="固定镜头"
          aria-pressed={fixed}
          onClick={onToggleFixed}
        >
          <ZoomIn size={15} aria-hidden="true" />
        </button>
        <button type="button" className={flat ? 'selected' : ''} onClick={onToggleFlat}>
          {flat ? '3D 场景' : '2D 模式'}
        </button>
      </div>
      {overview ? (
        <div className="archipelago-dock">
          <div>
            <strong>{workspace?.name || '暂无岛屿'}</strong>
            {workspace && (
              <p>
                {bootstrap?.commissions.filter((entry) => entry.workspaceId === workspace.id)
                  .length ?? 0}{' '}
                份委托
              </p>
            )}
          </div>
          <button type="button" disabled={!connected || busy} onClick={onCreateWorkspace}>
            <Plus size={14} aria-hidden="true" />
            新建岛屿
          </button>
          {workspace && (
            <button type="button" className="primary" onClick={onEnterIsland}>
              进入岛屿
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <div className={`commission-dock${snapshot ? '' : ' empty-dock'}`}>
          {snapshot && (
            <div>
              <strong>
                已完成 {passedCount} / {totalCount} 项任务
              </strong>
              {dockAction && <p title={dockAction.summary}>{dockAction.summary}</p>}
              {totalCount > 0 && (
                <div className="dock-progress" aria-hidden="true">
                  <span style={{ width: `${progressPercent}%` }} />
                </div>
              )}
            </div>
          )}
          {snapshot && showDockJump && dockAction && (
            <button
              type="button"
              className="dock-jump"
              onClick={() => onOpenDockPanel(dockAction.targetPanel)}
            >
              {dockAction.actionLabel}
            </button>
          )}
          <button
            type="button"
            className="primary"
            disabled={!connected || busy}
            onClick={onCreateCommission}
          >
            <Plus size={15} aria-hidden="true" />
            新委托
          </button>
        </div>
      )}
    </>
  );
}
